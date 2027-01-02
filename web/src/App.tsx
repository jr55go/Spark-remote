import { DragEvent, FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import {
  ATTACH_ACCEPT,
  collectMessageArtifacts,
  formatBytes,
  isImageAttachment,
  MAX_CLIENT_UPLOAD_BYTES,
  pendingFromFiles,
  revokePending,
  type PendingAttachment,
} from "./attachments";
import { AUTO_MODEL, isAutoModel, withAutoModel } from "./auto-route";
import { AutomationsView } from "./AutomationsView";
import { DemoEngine } from "./demo";
import { downloadBlob, downloadFromUrl, filenameFromPath } from "./download";
import { FileCreatedCard } from "./FileCreatedCard";
import { FilePreview, type FilePreviewState } from "./FilePreview";
import { ManualView } from "./ManualView";
import { formatElapsed, previewKindFor, truncatePreviewText } from "./preview";
import { renderMarkdown } from "./markdown";
import { extractLocalImagePaths, localPathFromSrc, rewriteMarkdownMedia, rewriteRenderedMedia } from "./media";
import { ensureNotificationPermission, notify } from "./notify";
import { SkillsView } from "./SkillsView";
import { TerminalView } from "./TerminalView";
import { speechSupported, startSpeech, type SpeechHandle } from "./speech";
import { loadSettings, saveSettings } from "./storage";
import type {
  AgentMode,
  AppView,
  AutomationInfo,
  AutomationWrite,
  BridgeEvent,
  ChatAttachment,
  ChatMessage,
  ChatPart,
  ConnectionMode,
  FolderListing,
  HealthReport,
  MemoryStats,
  ModelInfo,
  ModelRef,
  ModelSyncResult,
  PermissionCard,
  RoutedModel,
  SessionInfo,
  SessionStatus,
  SettingsState,
  SkillInfo,
  ToolActivity,
  WorkspaceFile,
} from "./types";

const demo = new DemoEngine();
const WAITING_FOR_FIRST_TOKEN =
  "Still waiting for the first token. A large local model may still be loading into unified memory — check the RAM chip if this stays quiet.";
const LIVE_STREAM_DISCONNECTED = "Live event stream disconnected. Demo Mode stays available in Settings.";
const STARTER_CHIPS = [
  { label: "Analyze a PDF or image", prompt: "Analyze the attached PDF or image and summarize what it contains." },
  { label: "Research the web", prompt: "Research this topic on the web and give me a short, sourced summary:" },
  { label: "Build or fix something on Spark", prompt: "Build or fix this on the Spark:" },
];

export default function App() {
  const [settings, setSettings] = useState<SettingsState>(() => loadSettings());
  const [mode, setMode] = useState<ConnectionMode>("demo");
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [preferredModel, setPreferredModel] = useState<ModelRef | undefined>(AUTO_MODEL);
  const [lastRoute, setLastRoute] = useState<RoutedModel | null>(null);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  const [attachMenu, setAttachMenu] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  const [agentMode, setAgentMode] = useState<AgentMode>("build");
  const [thinkingSince, setThinkingSince] = useState<number | null>(null);
  const [slowFirstToken, setSlowFirstToken] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [permission, setPermission] = useState<PermissionCard | null>(null);
  const [sheet, setSheet] = useState<"sessions" | "settings" | "new" | "files" | null>(null);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [folders, setFolders] = useState<FolderListing | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [view, setView] = useState<AppView>("chat");
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const [terminalCwd, setTerminalCwd] = useState("");
  const [terminalOutput, setTerminalOutput] = useState("");
  const [manualOutput, setManualOutput] = useState("");
  const [terminalRunning, setTerminalRunning] = useState(false);
  const [manualElapsedMs, setManualElapsedMs] = useState(0);
  const [terminalCreated, setTerminalCreated] = useState<WorkspaceFile[]>([]);
  const [manualCreated, setManualCreated] = useState<WorkspaceFile[]>([]);
  const [chatCreated, setChatCreated] = useState<WorkspaceFile[]>([]);
  const [preview, setPreview] = useState<FilePreviewState | null>(null);
  const [notice, setNotice] = useState("");
  const terminalAbortRef = useRef<AbortController | null>(null);
  const terminalRunIdRef = useRef<string>("");
  const filesBeforeRunRef = useRef<WorkspaceFile[]>([]);
  const manualStartedAtRef = useRef(0);
  const terminalId = "pwa";
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [catalogs, setCatalogs] = useState<string[]>([]);
  const [automations, setAutomations] = useState<AutomationInfo[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState("");
  const [automationVia, setAutomationVia] = useState<"rest" | "fallback" | "demo">("demo");
  const [syncingModels, setSyncingModels] = useState(false);
  const [syncStatus, setSyncStatus] = useState("");
  const speechRef = useRef<SpeechHandle | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pendingRef = useRef<PendingAttachment[]>([]);
  pendingRef.current = pending;
  const messagesRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottomRef = useRef(true);
  const composerInteractingRef = useRef(false);
  const composerInteractTimerRef = useRef(0);
  const liveMessages = useRef<ChatMessage[]>([]);
  const activeIdRef = useRef(activeId);
  const lastRouteRef = useRef<RoutedModel | null>(null);
  const handleEventRef = useRef<(event: BridgeEvent) => void>(() => undefined);
  const steeringRef = useRef(false);
  const steerSawNewTurnRef = useRef(false);
  const steerPromptAcceptedRef = useRef(false);

  const active = sessions.find((session) => session.id === activeId) ?? sessions[0];
  const selectedModelInfo = isAutoModel(preferredModel)
    ? models.find((model) => isAutoModel(model)) ?? models[0]
    : models.find((model) => preferredModel && model.id === preferredModel.id && model.providerID === preferredModel.providerID) ??
      models.find((model) => active?.model && model.id === active.model.id && model.providerID === active.model.providerID) ??
      models[0];
  const selectedModel = selectedModelInfo
    ? { id: selectedModelInfo.id, providerID: selectedModelInfo.providerID }
    : preferredModel ?? active?.model;
  activeIdRef.current = active?.id ?? activeId;

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    void refreshConnection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.bridgeUrl, settings.token, settings.forceDemo]);

  useEffect(() => {
    void refreshWorkspaceFiles();
    void refreshTerminalState();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, active?.directory, active?.id, settings.bridgeUrl, settings.token]);

  useEffect(() => {
    scrollMessagesToBottom();
  }, [messages, permission, thinkingSince]);

  useEffect(() => {
    if (!terminalRunning || !manualStartedAtRef.current) return;
    const timer = window.setInterval(() => {
      setManualElapsedMs(Date.now() - manualStartedAtRef.current);
    }, 200);
    return () => window.clearInterval(timer);
  }, [terminalRunning]);

  useEffect(() => {
    if (!attachMenu) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setAttachMenu(false);
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".attach-menu, [aria-label='Add attachment']")) return;
      setAttachMenu(false);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [attachMenu]);

  useEffect(() => {
    if (!thinkingSince) {
      setSlowFirstToken(false);
      return;
    }
    const timer = window.setTimeout(() => setSlowFirstToken(true), 25000);
    return () => window.clearTimeout(timer);
  }, [thinkingSince]);

  useEffect(() => {
    if (mode !== "live") return;
    let closed = false;
    let source: EventSource | null = null;
    let retryTimer = 0;
    let attempt = 0;

    const clearDisconnectBanner = () => {
      setError((current) => (current === LIVE_STREAM_DISCONNECTED ? "" : current));
    };

    const connect = () => {
      if (closed) return;
      window.clearTimeout(retryTimer);
      source?.close();
      const next = new EventSource(api.eventsUrl(settings));
      source = next;
      next.onopen = () => {
        attempt = 0;
        clearDisconnectBanner();
      };
      next.onmessage = (event) => {
        clearDisconnectBanner();
        try {
          handleEventRef.current(JSON.parse(event.data) as BridgeEvent);
        } catch {
          // Ignore keep-alives and malformed frames.
        }
      };
      next.onerror = () => {
        if (closed || source !== next) return;
        setThinkingSince(null);
        setError(LIVE_STREAM_DISCONNECTED);
        next.close();
        const delay = Math.min(30000, 1000 * 2 ** attempt);
        attempt += 1;
        retryTimer = window.setTimeout(connect, delay);
      };
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") connect();
    };

    connect();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      closed = true;
      window.clearTimeout(retryTimer);
      document.removeEventListener("visibilitychange", onVisible);
      source?.close();
    };
  }, [mode, settings.bridgeUrl, settings.token]);

  useEffect(() => {
    if (mode !== "live") return;
    const timer = window.setInterval(() => {
      void api.health(settings).then(setHealth).catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(timer);
  }, [mode, settings]);

  async function refreshConnection() {
    setError("");
    if (settings.forceDemo) {
      enterDemo();
      return;
    }
    try {
      const report = await api.health(settings);
      setHealth(report);
      if (!report.opencode.reachable) {
        enterDemo("OpenCode is not reachable, so Demo Mode is on. Start opencode serve on the Spark, then reconnect.");
        return;
      }
      setMode("live");
      const [sessionPayload, modelPayload] = await Promise.all([api.sessions(settings), api.models(settings)]);
      setSessions(sessionPayload.sessions);
      setModels(withAutoModel(modelPayload.models));
      const nextId = sessionPayload.sessions[0]?.id ?? "";
      setActiveId(nextId);
      setPreferredModel((current) => current ?? AUTO_MODEL);
      if (nextId) await loadLiveMessages(nextId);
      else setMessages([]);
      await loadLibrary("live", sessionPayload.sessions[0]?.directory);
    } catch (err) {
      enterDemo("No live bridge responded, so Demo Mode is on.");
    }
  }

  function enterDemo(reason?: string) {
    setMode("demo");
    demo.reset();
    setHealth(demo.health());
    setSessions(demo.listSessions());
    setModels(withAutoModel(demo.models));
    const first = demo.listSessions()[0];
    setActiveId(first?.id ?? "");
    setPreferredModel(AUTO_MODEL);
    lastRouteRef.current = null;
    setLastRoute(null);
    setMessages(first ? demo.getMessages(first.id) : []);
    setThinkingSince(null);
    setSlowFirstToken(false);
    setSkills(demo.listSkills());
    setCatalogs([...demo.catalogs]);
    setAutomations(demo.listAutomations());
    setAutomationVia("demo");
    setLibraryError("");
    setSyncStatus("");
    setTerminalCwd(demo.terminalState().cwd);
    setTerminalOutput("");
    setManualOutput("");
    setTerminalRunning(false);
    setTerminalCreated([]);
    setManualCreated([]);
    setChatCreated([]);
    setWorkspaceFiles(demo.listWorkspaceFiles());
    if (reason) setError(reason);
  }

  async function syncModels() {
    setSyncingModels(true);
    setSyncStatus("");
    try {
      const result = mode === "demo" ? demo.syncModels() : await api.syncModels(settings);
      setSyncStatus(formatSyncStatus(result));
      if (mode === "demo") {
        setModels(withAutoModel(demo.models));
        setHealth(demo.health());
      } else {
        const [modelPayload, report] = await Promise.all([api.models(settings), api.health(settings)]);
        setModels(withAutoModel(modelPayload.models));
        setHealth(report);
      }
    } catch (err) {
      setSyncStatus(err instanceof Error ? err.message : "Could not sync models.");
    } finally {
      setSyncingModels(false);
    }
  }

  async function loadLibrary(nextMode: ConnectionMode = mode, directory = active?.directory) {
    setLibraryLoading(true);
    setLibraryError("");
    try {
      if (nextMode === "demo") {
        setSkills(demo.listSkills());
        setCatalogs([...demo.catalogs]);
        setAutomations(demo.listAutomations());
        setAutomationVia("demo");
        return;
      }
      const [skillPayload, automationPayload] = await Promise.all([
        api.skills(settings, directory),
        api.automations(settings, directory),
      ]);
      setSkills(skillPayload.skills);
      setCatalogs(skillPayload.catalogs);
      setAutomations(automationPayload.automations);
      setAutomationVia(automationPayload.via);
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : "Could not load skills or automations.");
    } finally {
      setLibraryLoading(false);
    }
  }

  async function loadLiveMessages(id: string) {
    const payload = await api.messages(settings, id);
    liveMessages.current = payload.messages;
    setMessages(payload.messages);
    const pending = await api.permissions(settings, id).catch(() => ({ permissions: [] as PermissionCard[] }));
    setPermission(pending.permissions[0] ?? null);
  }

  function stopThinking() {
    setThinkingSince(null);
    setSlowFirstToken(false);
  }

  function handleEvent(event: BridgeEvent) {
    if (event.type === "error") {
      if (isSteerInterruptNoise(event.message)) {
        return;
      }
      if (!/retry/i.test(event.message)) stopThinking();
      setError(event.message);
      return;
    }
    if (event.type === "model.routed") {
      const routed = {
        providerID: event.providerID,
        id: event.id,
        category: event.category,
        reason: event.reason,
        label: event.label,
      };
      lastRouteRef.current = routed;
      setLastRoute(routed);
      setMessages((current) => attachRoute(current, routed));
      return;
    }
    if (event.type === "session.status") {
      if (shouldHoldSteer(event.sessionID, event.status)) {
        setSessions((current) =>
          current.map((session) => (session.id === event.sessionID ? { ...session, status: "running" } : session)),
        );
        return;
      }
      setSessions((current) =>
        current.map((session) => (session.id === event.sessionID ? { ...session, status: event.status } : session)),
      );
      if (event.status === "completed" || event.status === "failed" || event.status === "idle" || event.status === "waiting") {
        if (event.sessionID === activeIdRef.current) stopThinking();
        if (event.sessionID === activeIdRef.current) steeringRef.current = false;
      }
      if (event.status === "failed" && event.sessionID === activeIdRef.current) {
        setError((current) => current || "The agent turn failed.");
      }
      if (settings.notifications && (event.status === "completed" || event.status === "waiting")) {
        notify(
          event.status === "waiting" ? "Approval needed" : "Session finished",
          event.status === "waiting" ? "OpenCode is waiting for permission." : "The agent completed its turn.",
        );
      }
    }
    if (event.type === "permission.asked") {
      stopThinking();
      setPermission(event.permission);
      setSessions((current) =>
        current.map((session) =>
          session.id === event.sessionID ? { ...session, status: "waiting" } : session,
        ),
      );
    }
    if (event.type === "permission.replied") setPermission(null);
    if ("sessionID" in event && event.sessionID && event.sessionID !== activeIdRef.current) return;
    if (event.type === "text.delta") {
      markSteerTurnStarted();
      settleThinkingAfterOutput();
      appendAssistant(event.delta, event.messageID);
    }
    if (event.type === "reasoning.delta") {
      markSteerTurnStarted();
      settleThinkingAfterOutput();
      appendReasoning(event.delta, event.messageID);
    }
    if (event.type === "tool") {
      markSteerTurnStarted();
      settleThinkingAfterOutput();
      upsertTool(event.tool);
    }
    if (event.type === "execution" && event.state === "started") {
      markSteerTurnStarted();
    }
    if (event.type === "execution" && event.state === "failed") {
      steeringRef.current = false;
      stopThinking();
      setError(event.error || "OpenCode execution failed.");
    }
    if (event.type === "execution" && event.state !== "started") {
      if (steeringRef.current && !steerSawNewTurnRef.current) {
        return;
      }
      steeringRef.current = false;
      steerPromptAcceptedRef.current = false;
      stopThinking();
      if (mode === "live" && activeIdRef.current) void loadLiveMessages(activeIdRef.current);
      void refreshCreatedChatFiles();
    }
  }

  function shouldHoldSteer(sessionID: string, status: SessionStatus) {
    if (!steeringRef.current || steerSawNewTurnRef.current) return false;
    if (sessionID !== activeIdRef.current) return false;
    return status === "idle" || status === "completed" || status === "failed";
  }

  function markSteerTurnStarted() {
    if (!steeringRef.current || !steerPromptAcceptedRef.current) return;
    steerSawNewTurnRef.current = true;
  }

  function settleThinkingAfterOutput() {
    if (steeringRef.current && !steerSawNewTurnRef.current) return;
    stopThinking();
  }
  handleEventRef.current = handleEvent;

  function appendReasoning(delta: string, messageID?: string) {
    setMessages((current) => {
      const next = [...current];
      const last = next[next.length - 1];
      if (last?.role === "assistant" && (!messageID || last.id === messageID || last.id.startsWith("stream_"))) {
        next[next.length - 1] = { ...last, parts: mergeReasoningPart(last.parts, delta) };
      } else {
        next.push({
          id: messageID || `stream_${Date.now()}`,
          role: "assistant",
          text: "",
          createdAt: Date.now(),
          parts: [{ type: "reasoning", text: delta }],
          routed: lastRouteRef.current ?? undefined,
        });
      }
      liveMessages.current = next;
      return next;
    });
  }

  function appendAssistant(delta: string, messageID?: string) {
    setMessages((current) => {
      const next = [...current];
      const last = next[next.length - 1];
      if (last?.role === "assistant" && (!messageID || last.id === messageID || last.id.startsWith("stream_"))) {
        const updated = { ...last, text: last.text + delta, parts: mergeTextPart(last.parts, delta) };
        next[next.length - 1] = updated;
      } else {
        next.push({
          id: messageID || `stream_${Date.now()}`,
          role: "assistant",
          text: delta,
          createdAt: Date.now(),
          parts: [{ type: "text", text: delta }],
          routed: lastRouteRef.current ?? undefined,
        });
      }
      liveMessages.current = next;
      return next;
    });
  }

  function upsertTool(tool: ToolActivity) {
    setMessages((current) => {
      const next = [...current];
      let last = next[next.length - 1];
      if (!last || last.role !== "assistant") {
        last = {
          id: `stream_${Date.now()}`,
          role: "assistant",
          text: "",
          createdAt: Date.now(),
          parts: [],
          routed: lastRouteRef.current ?? undefined,
        };
        next.push(last);
      }
      const parts = [...(last.parts ?? [])];
      const index = parts.findIndex((part) => part.tool?.id === tool.id);
      if (index >= 0) parts[index] = { type: "tool", tool };
      else parts.push({ type: "tool", tool });
      next[next.length - 1] = { ...last, parts };
      liveMessages.current = next;
      return next;
    });
  }

  async function selectSession(id: string) {
    setActiveId(id);
    activeIdRef.current = id;
    setSheet(null);
    setPermission(null);
    stopThinking();
    const session = sessions.find((item) => item.id === id);
    lastRouteRef.current = null;
    setLastRoute(null);
    if (session?.model && !isAutoModel(preferredModel)) setPreferredModel(session.model);
    if (mode === "demo") {
      setMessages(demo.getMessages(id));
      return;
    }
    await loadLiveMessages(id);
  }

  async function defaultDirectory() {
    if (mode === "demo") return "/home/spark/src/spark-remote";
    const listing = await api.folders(settings).catch(() => null);
    return listing?.path || "/home/spark/src/spark-remote";
  }

  async function ensureSession(): Promise<SessionInfo> {
    if (active) return active;
    const directory = await defaultDirectory();
    if (mode === "demo") {
      const session = demo.createSession({
        directory,
        mode: agentMode,
        model: selectedModel,
      });
      setSessions(demo.listSessions());
      setActiveId(session.id);
      activeIdRef.current = session.id;
      setMessages([]);
      return session;
    }
    const created = await api.createSession(settings, {
      directory,
      mode: agentMode,
      model: selectedModel ? { id: selectedModel.id, providerID: selectedModel.providerID } : undefined,
    });
    setSessions((current) => [created.session, ...current]);
    setActiveId(created.session.id);
    activeIdRef.current = created.session.id;
    setMessages([]);
    return created.session;
  }

  async function send(event?: FormEvent, overrideText?: string) {
    event?.preventDefault();
    const text = (overrideText ?? draft).trim();
    const files = pendingRef.current;
    if ((!text && !files.length) || sending) return;
    const steer = Boolean(active && (active.status === "running" || thinkingSince));
    setSending(true);
    setDraft("");
    setPending([]);
    setAttachMenu(false);
    setError("");
    if (!steer) {
      lastRouteRef.current = null;
      setLastRoute(null);
    }
    filesBeforeRunRef.current = workspaceFiles;
    setChatCreated([]);
    setThinkingSince(Date.now());
    setSlowFirstToken(false);
    stickToBottomRef.current = true;
    composerInteractingRef.current = false;
    if (steer) {
      steeringRef.current = true;
      steerSawNewTurnRef.current = false;
      steerPromptAcceptedRef.current = false;
      if (active) {
        setSessions((current) =>
          current.map((session) => (session.id === active.id ? { ...session, status: "running" } : session)),
        );
      }
    }
    try {
      const session = await ensureSession();
      const demoAttachments: ChatAttachment[] = files.map((item) => ({
        name: item.name,
        mime: item.mime,
        size: item.size,
        kind: item.kind,
        previewUrl: item.previewUrl,
      }));
      if (mode === "demo") {
        setMessages(demo.getMessages(session.id));
        if (steer) steerPromptAcceptedRef.current = true;
        void demo
          .runTurn(
            session.id,
            text || "Please look at the attached file(s).",
            agentMode,
            (bridgeEvent) => {
              handleEvent(bridgeEvent);
              setMessages([...demo.getMessages(session.id)]);
              setSessions(demo.listSessions());
            },
            selectedModel,
            { interrupt: steer, attachments: demoAttachments },
          )
          .then(() => {
            setMessages([...demo.getMessages(session.id)]);
            setSessions(demo.listSessions());
            if (!steeringRef.current) stopThinking();
          })
          .catch((err) => {
            stopThinking();
            setError(err instanceof Error ? err.message : "Could not send prompt.");
          });
        return;
      }
      const uploaded: ChatAttachment[] = [];
      for (const item of files) {
        const saved = await api.upload(settings, session.id, item.file);
        uploaded.push({
          ...saved.upload,
          previewUrl: item.previewUrl,
        });
      }
      setMessages((current) => [
        ...current,
        {
          id: `local_${Date.now()}`,
          role: "user",
          text: text || "Please look at the attached file(s).",
          createdAt: Date.now(),
          attachments: uploaded.length ? uploaded : demoAttachments,
        },
      ]);
      const result = await api.prompt(settings, session.id, {
        text: text || "Please look at the attached file(s).",
        mode: agentMode,
        interrupt: steer || undefined,
        attachmentIds: uploaded.map((item) => item.id).filter((id): id is string => Boolean(id)),
        model: selectedModel
          ? { id: selectedModel.id, providerID: selectedModel.providerID }
          : undefined,
      });
      if (result.aborted) {
        if (steer && steeringRef.current) {
          setThinkingSince((current) => current ?? Date.now());
          setSessions((current) =>
            current.map((item) => (item.id === session.id ? { ...item, status: "running" } : item)),
          );
          return;
        }
        stopThinking();
        setSessions((current) =>
          current.map((item) => (item.id === session.id ? { ...item, status: "idle" } : item)),
        );
        return;
      }
      if (steer) {
        steerPromptAcceptedRef.current = true;
        setSessions((current) =>
          current.map((item) => (item.id === session.id ? { ...item, status: "running" } : item)),
        );
      }
      setThinkingSince((current) => current ?? Date.now());
      if (result.routed) {
        const routed = result.routed as RoutedModel;
        lastRouteRef.current = routed;
        setLastRoute(routed);
        setMessages((current) => attachRoute(current, routed));
      }
    } catch (err) {
      steeringRef.current = false;
      steerPromptAcceptedRef.current = false;
      stopThinking();
      setPending(files);
      const message =
        err instanceof ApiError ? `${err.message}${err.hint ? `\n${err.hint}` : ""}` : "Could not send prompt.";
      setError(message);
      setMessages((current) => [
        ...current,
        { id: `err_${Date.now()}`, role: "system", text: message, createdAt: Date.now() },
      ]);
    } finally {
      setSending(false);
    }
  }

  async function stopTurn() {
    if (stopping) return;
    const sessionId = active?.id ?? activeId;
    setStopping(true);
    steeringRef.current = false;
    steerPromptAcceptedRef.current = false;
    stopThinking();
    setPermission(null);
    try {
      if (mode === "demo") {
        demo.interrupt();
      } else if (sessionId) {
        await Promise.race([
          api.abort(settings, sessionId).catch(() => api.interrupt(settings, sessionId)),
          new Promise((resolve) => window.setTimeout(resolve, 1500)),
        ]);
      }
    } finally {
      stopThinking();
      setPermission(null);
      if (sessionId) {
        setSessions((current) =>
          current.map((session) => (session.id === sessionId ? { ...session, status: "idle" } : session)),
        );
        if (mode === "demo") {
          setMessages([...demo.getMessages(sessionId)]);
          setSessions(demo.listSessions().map((session) => (session.id === sessionId ? { ...session, status: "idle" } : session)));
        } else {
          await loadLiveMessages(sessionId).catch(() => undefined);
        }
      }
      setStopping(false);
    }
  }

  async function decide(decision: "once" | "always" | "reject") {
    if (!permission) return;
    if (mode === "demo") {
      demo.reply(permission.id, decision);
      setPermission(null);
      return;
    }
    await api.reply(settings, permission.sessionID, permission.id, decision);
    setPermission(null);
  }

  async function changeMode(next: AgentMode) {
    setAgentMode(next);
    if (mode === "live" && active) {
      await api.setMode(settings, active.id, next).catch((err) => setError(String(err.message ?? err)));
    }
  }

  async function changeModel(value: string) {
    const model = models.find((item) => `${item.providerID}/${item.id}` === value);
    if (!model) return;
    const ref = { id: model.id, providerID: model.providerID };
    setPreferredModel(ref);
    if (!active) return;
    setSessions((current) => current.map((session) => (session.id === active.id ? { ...session, model: ref } : session)));
    if (mode === "live" && !isAutoModel(ref)) {
      await api.setModel(settings, active.id, ref).catch((err) => setError(String(err.message ?? err)));
    }
  }

  function toggleVoice() {
    if (listening) {
      speechRef.current?.stop();
      setListening(false);
      return;
    }
    const prefix = draft.trim();
    const handle = startSpeech({
      onText: (text) => setDraft(prefix ? `${prefix} ${text}` : text),
      onError: (message) => setError(message),
      onEnd: () => setListening(false),
    });
    if (handle) {
      speechRef.current = handle;
      setListening(true);
    }
  }

  async function openNewSession() {
    setSheet("new");
    if (mode === "live") {
      setFolders(await api.folders(settings).catch(() => null));
    } else {
      setFolders({
        path: "/home/spark/src",
        parent: "/home/spark",
        entries: [
          { name: "spark-remote", path: "/home/spark/src/spark-remote", type: "directory" },
          { name: "models", path: "/home/spark/src/models", type: "directory" },
        ],
      });
    }
  }

  async function createSession() {
    const directory = folders?.path || "/home/spark/src/spark-remote";
    if (mode === "demo") {
      const session = demo.createSession({ directory, title: newTitle, mode: agentMode, model: selectedModel });
      setSessions(demo.listSessions());
      setActiveId(session.id);
      activeIdRef.current = session.id;
      setMessages([]);
      setSheet(null);
      return;
    }
    const created = await api.createSession(settings, {
      directory,
      title: newTitle,
      mode: agentMode,
      model: selectedModel ? { id: selectedModel.id, providerID: selectedModel.providerID } : undefined,
    });
    setSessions((current) => [created.session, ...current]);
    setActiveId(created.session.id);
    activeIdRef.current = created.session.id;
    setMessages([]);
    setSheet(null);
  }

  const statusLabel = useMemo(() => statusText(active?.status ?? "idle"), [active?.status]);
  const turnRunning = active?.status === "running" || Boolean(thinkingSince);

  useEffect(() => {
    if (view === "chat") return;
    void loadLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, mode, active?.directory]);

  function markComposerInteracting() {
    composerInteractingRef.current = true;
    window.clearTimeout(composerInteractTimerRef.current);
    composerInteractTimerRef.current = window.setTimeout(() => {
      composerInteractingRef.current = false;
    }, 400);
  }

  function scrollMessagesToBottom() {
    const el = messagesRef.current;
    if (!el) return;
    if (!stickToBottomRef.current) return;
    if (composerInteractingRef.current) return;
    el.scrollTop = el.scrollHeight;
  }

  function onMessagesScroll() {
    const el = messagesRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 48;
  }

  function addFiles(fileList: FileList | File[] | null) {
    const incoming = [...(fileList ?? [])];
    if (!incoming.length) return;
    const tooBig = incoming.find((file) => file.size > MAX_CLIENT_UPLOAD_BYTES);
    if (tooBig) {
      setError(`${tooBig.name} is larger than 25 MB.`);
      return;
    }
    setPending((current) => [...current, ...pendingFromFiles(incoming)].slice(0, 8));
    setAttachMenu(false);
  }

  function removePending(localId: string) {
    setPending((current) => {
      const next = current.filter((item) => item.localId !== localId);
      const removed = current.find((item) => item.localId === localId);
      if (removed) revokePending([removed]);
      return next;
    });
  }

  async function copyText(value: string) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        return;
      }
      throw new Error("clipboard unavailable");
    } catch {
      setError("Could not copy to the clipboard.");
    }
  }

  async function refreshWorkspaceFiles() {
    try {
      if (mode === "demo") {
        setWorkspaceFiles(demo.listWorkspaceFiles());
        return;
      }
      const payload = await api.workspaceFiles(settings, active?.directory, active?.id);
      setWorkspaceFiles(payload.files);
    } catch {
      setWorkspaceFiles([]);
    }
  }

  async function refreshTerminalState() {
    try {
      if (mode === "demo") {
        setTerminalCwd(demo.terminalState().cwd);
        return;
      }
      const state = await api.terminalState(settings, terminalId, active?.directory);
      setTerminalCwd(state.cwd);
    } catch {
      setTerminalCwd(active?.directory ?? "");
    }
  }

  async function downloadPath(filePath: string) {
    const name = filenameFromPath(filePath);
    try {
      const result =
        mode === "demo"
          ? await downloadBlob(
              new Blob([demo.readDemoFile(filePath) ?? `Demo Mode placeholder for ${name}\n`], { type: "text/plain" }),
              name,
            )
          : await downloadFromUrl(api.fileUrl(settings, filePath, true, active?.directory), name, settings.token);
      setNotice(result.message);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not download that file.");
    }
  }

  async function openPreview(filePath: string) {
    setSheet(null);
    const name = filenameFromPath(filePath);
    const listed = workspaceFiles.find((file) => file.path === filePath);
    setPreview({
      name,
      path: filePath,
      size: listed?.size,
      kind: previewKindFor(name),
      loading: true,
    });
    try {
      if (mode === "demo") {
        const kind = previewKindFor(name);
        const raw = demo.readDemoFile(filePath) ?? "";
        const previewText = kind === "text" ? truncatePreviewText(raw) : { text: undefined, truncated: false };
        setPreview({
          name,
          path: filePath,
          size: listed?.size ?? raw.length,
          kind,
          text: previewText.text,
          truncated: previewText.truncated,
          src: kind === "image" || kind === "pdf" ? undefined : undefined,
        });
        return;
      }
      const payload = await api.filePreview(settings, filePath, active?.directory);
      setPreview({
        name: payload.name,
        path: payload.path,
        size: payload.size,
        kind: payload.kind,
        text: payload.text,
        truncated: payload.truncated,
        src:
          payload.kind === "image"
            ? api.mediaUrl(settings, payload.path)
            : payload.kind === "pdf"
              ? api.fileUrl(settings, payload.path, false, active?.directory)
              : undefined,
      });
    } catch (err) {
      setPreview({
        name,
        path: filePath,
        size: listed?.size,
        kind: "binary",
        error: err instanceof Error ? err.message : "Could not preview that file.",
      });
    }
  }

  function createdSince(before: WorkspaceFile[], after: WorkspaceFile[]): WorkspaceFile[] {
    const previous = new Map(before.map((file) => [file.path, file]));
    return after.filter((file) => {
      const prior = previous.get(file.path);
      return !prior || prior.mtime !== file.mtime || prior.size !== file.size;
    });
  }

  async function refreshCreatedChatFiles() {
    const before = filesBeforeRunRef.current.length ? filesBeforeRunRef.current : workspaceFiles;
    await refreshWorkspaceFiles();
    const after = mode === "demo" ? demo.listWorkspaceFiles() : (await api.workspaceFiles(settings, active?.directory, active?.id).catch(() => ({ files: [] }))).files;
    setChatCreated(createdSince(before, after));
  }

  async function runHostCommand(command: string, target: "terminal" | "manual") {
    const before = workspaceFiles;
    filesBeforeRunRef.current = before;
    setTerminalRunning(true);
    if (target === "manual") {
      manualStartedAtRef.current = Date.now();
      setManualElapsedMs(0);
      setManualCreated([]);
      setManualOutput((current) => `${current}${current ? "\n" : ""}$ ${command}\n`);
    } else {
      setTerminalCreated([]);
      setTerminalOutput((current) => `${current}${current ? "\n" : ""}$ ${command}\n`);
    }
    const abort = new AbortController();
    terminalAbortRef.current = abort;
    const append = (text: string) => {
      if (target === "manual") setManualOutput((current) => current + text);
      else setTerminalOutput((current) => current + text);
    };
    try {
      const onChunk = (chunk: { type: string; data?: string; cwd?: string; id?: string; code?: number | null; message?: string; truncated?: boolean }) => {
        if (chunk.type === "started" && chunk.id) terminalRunIdRef.current = chunk.id;
        if (chunk.cwd) setTerminalCwd(chunk.cwd);
        if (chunk.type === "stdout" || chunk.type === "stderr") append(chunk.data ?? "");
        if (chunk.type === "error" && chunk.message) append(`${chunk.message}\n`);
        if (chunk.type === "exit") {
          const code = chunk.code ?? 0;
          const elapsed = target === "manual" ? ` in ${formatElapsed(Date.now() - manualStartedAtRef.current)}` : "";
          append(`${chunk.truncated ? "\n[output truncated]\n" : ""}[exit ${code}]${elapsed}\n`);
        }
      };
      if (mode === "demo") await demo.runTerminal(command, onChunk);
      else {
        await api.runTerminal(
          settings,
          { terminalId, command, cwd: terminalCwd || active?.directory, directory: active?.directory },
          onChunk,
          abort.signal,
        );
      }
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        append(`${err instanceof Error ? err.message : "Command failed."}\n`);
      }
    } finally {
      terminalAbortRef.current = null;
      setTerminalRunning(false);
      if (target === "manual") setManualElapsedMs(Date.now() - manualStartedAtRef.current);
      await refreshWorkspaceFiles();
      const after = mode === "demo" ? demo.listWorkspaceFiles() : (await api.workspaceFiles(settings, active?.directory, active?.id).catch(() => ({ files: workspaceFiles }))).files;
      const created = createdSince(before, after);
      if (target === "manual") setManualCreated(created);
      else setTerminalCreated(created);
    }
  }

  async function stopTerminalCommand() {
    terminalAbortRef.current?.abort();
    if (mode === "demo") demo.cancelTerminal();
    else await api.cancelTerminal(settings, terminalId, terminalRunIdRef.current).catch(() => undefined);
    setTerminalRunning(false);
  }

  async function retryMessage(message: ChatMessage) {
    const source =
      message.role === "user"
        ? message
        : [...messages].reverse().find((item) => item.role === "user");
    if (!source) return;
    const next = source.text === "Please look at the attached file(s)." ? "" : source.text;
    setDraft(next);
    await send(undefined, next || source.text);
  }

  function editMessage(message: ChatMessage) {
    setDraft(message.text === "Please look at the attached file(s)." ? "" : message.text);
    composerRef.current?.focus();
  }

  async function renameSession(id: string, title: string) {
    const next = title.trim();
    if (!next) return;
    setSessions((current) => current.map((session) => (session.id === id ? { ...session, title: next } : session)));
    if (mode === "demo") demo.renameSession(id, next);
    else await api.renameSession(settings, id, next).catch((err) => setError(String(err.message ?? err)));
  }

  async function deleteSession(id: string) {
    if (mode === "demo") demo.deleteSession(id);
    else await api.deleteSession(settings, id).catch((err) => setError(String(err.message ?? err)));
    const remaining = mode === "demo" ? demo.listSessions() : sessions.filter((session) => session.id !== id);
    setSessions(remaining);
    if (activeId === id) {
      const next = remaining[0];
      setActiveId(next?.id ?? "");
      setMessages(next ? (mode === "demo" ? demo.getMessages(next.id) : []) : []);
      if (next && mode === "live") await loadLiveMessages(next.id).catch(() => undefined);
    }
  }

  function insertSkill(skill: SkillInfo) {
    setDraft((current) => {
      const mention = `@${skill.id}`;
      if (!current.trim()) return mention;
      return current.includes(mention) ? current : `${current.trim()} ${mention}`;
    });
    setView("chat");
  }

  async function addCatalog(url: string) {
    setLibraryError("");
    try {
      if (mode === "demo") {
        setCatalogs(demo.addCatalog(url));
        setSkills(demo.listSkills());
        return;
      }
      await api.addCatalog(settings, url);
      await loadLibrary("live");
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : "Could not add catalog.");
    }
  }

  async function installStarterPack(overwrite = false) {
    setLibraryError("");
    try {
      if (mode === "demo") {
        demo.installStarterPack(overwrite);
        setSkills(demo.listSkills());
        return;
      }
      await api.installSkillPack(settings, overwrite);
      await loadLibrary("live");
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not install starter skills.";
      setLibraryError(message);
      throw err instanceof Error ? err : new Error(message);
    }
  }

  async function removeCatalog(url: string) {
    setLibraryError("");
    try {
      if (mode === "demo") {
        setCatalogs(demo.removeCatalog(url));
        setSkills(demo.listSkills());
        return;
      }
      await api.removeCatalog(settings, url);
      await loadLibrary("live");
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : "Could not remove catalog.");
    }
  }

  async function createAutomationJob(input: AutomationWrite) {
    setLibraryError("");
    if (mode === "demo") {
      demo.createAutomation(input);
      setAutomations(demo.listAutomations());
      return;
    }
    try {
      await api.createAutomation(settings, {
        ...input,
        sessionID: active?.id,
        directory: active?.directory,
      });
      await loadLibrary("live");
    } catch (err) {
      setLibraryError(err instanceof Error ? err.message : "Could not create automation.");
      throw err;
    }
  }

  async function pauseAutomationJob(id: string) {
    if (mode === "demo") {
      demo.setAutomationStatus(id, "paused");
      setAutomations(demo.listAutomations());
      return;
    }
    await api.pauseAutomation(settings, id, { sessionID: active?.id, directory: active?.directory });
    await loadLibrary("live");
  }

  async function resumeAutomationJob(id: string) {
    if (mode === "demo") {
      demo.setAutomationStatus(id, "active");
      setAutomations(demo.listAutomations());
      return;
    }
    await api.resumeAutomation(settings, id, { sessionID: active?.id, directory: active?.directory });
    await loadLibrary("live");
  }

  async function deleteAutomationJob(id: string) {
    if (mode === "demo") {
      demo.deleteAutomation(id);
      setAutomations(demo.listAutomations());
      return;
    }
    await api.deleteAutomation(settings, id);
    await loadLibrary("live");
  }

  return (
    <div className="app">
      <header className="topbar">
        <button className="icon-btn hide-desktop" onClick={() => setSheet("sessions")} aria-label="Open sessions">
          ☰
        </button>
        <div className="brand">
          <strong>{active?.title ?? "Spark Remote"}</strong>
          <span>
            {mode === "demo" ? "Demo Mode" : "Live OpenCode"} · {active?.directory || "No project selected"}
          </span>
        </div>
        <span className="status">
          <i className={`dot ${thinkingSince ? "running" : active?.status ?? "idle"}`} />
          {thinkingSince ? "Thinking" : statusLabel}
        </span>
        <RamChip memory={health?.memory} onOpen={() => setSheet("settings")} />
        <button
          className="ghost files-btn"
          onClick={() => {
            setSheet("files");
            void refreshWorkspaceFiles();
          }}
          aria-label="Open files"
        >
          Files
        </button>
        <button className="icon-btn" onClick={() => setSheet("settings")} aria-label="Open settings">
          ⚙
        </button>
      </header>

      {notice && view !== "chat" ? <div className="banner">{notice}</div> : null}
      {error && view !== "chat" ? <div className="banner warn">{error}</div> : null}

      <div className="layout">
        <aside className="sidebar hide-mobile">
          <SessionList
            sessions={sessions}
            activeId={active?.id}
            onSelect={selectSession}
            onNew={openNewSession}
            query={sessionQuery}
            onQuery={setSessionQuery}
            onRename={renameSession}
            onDelete={deleteSession}
          />
        </aside>

        {view === "skills" ? (
          <SkillsView
            skills={skills}
            catalogs={catalogs}
            loading={libraryLoading}
            error={libraryError}
            onInsert={insertSkill}
            onAddCatalog={addCatalog}
            onRemoveCatalog={removeCatalog}
            onInstallPack={installStarterPack}
          />
        ) : view === "automations" ? (
          <AutomationsView
            automations={automations}
            loading={libraryLoading}
            error={libraryError}
            via={automationVia}
            onCreate={createAutomationJob}
            onPause={pauseAutomationJob}
            onResume={resumeAutomationJob}
            onDelete={deleteAutomationJob}
          />
        ) : view === "terminal" ? (
          <TerminalView
            mode={mode}
            cwd={terminalCwd || active?.directory || ""}
            running={terminalRunning}
            output={terminalOutput}
            files={workspaceFiles}
            createdFiles={terminalCreated}
            onRun={(command) => runHostCommand(command, "terminal")}
            onStop={() => void stopTerminalCommand()}
            onClear={() => {
              setTerminalOutput("");
              setTerminalCreated([]);
            }}
            onCopy={(value) => void copyText(value)}
            onPreview={(filePath) => void openPreview(filePath)}
            onDownload={(filePath) => void downloadPath(filePath)}
          />
        ) : view === "manual" ? (
          <ManualView
            mode={mode}
            cwd={terminalCwd || active?.directory || ""}
            running={terminalRunning}
            output={manualOutput}
            elapsedMs={manualElapsedMs}
            createdFiles={manualCreated}
            onRun={(command) => runHostCommand(command, "manual")}
            onStop={() => void stopTerminalCommand()}
            onClear={() => {
              setManualOutput("");
              setManualCreated([]);
              setManualElapsedMs(0);
            }}
            onCopy={(value) => void copyText(value)}
            onPreview={(filePath) => void openPreview(filePath)}
            onDownload={(filePath) => void downloadPath(filePath)}
          />
        ) : (
        <section className="chat">
          {mode === "demo" ? (
            <div className="banner">
              Demo Mode is interactive and local. Connect a live bridge in Settings when OpenCode is running on the Spark.
            </div>
          ) : null}
          {slowFirstToken && thinkingSince ? <div className="banner warn">{WAITING_FOR_FIRST_TOKEN}</div> : null}
          {error ? <div className="banner warn">{error}</div> : null}
          {notice ? <div className="banner">{notice}</div> : null}
          <div
            className="messages"
            ref={messagesRef}
            onScroll={onMessagesScroll}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event: DragEvent<HTMLDivElement>) => {
              event.preventDefault();
              addFiles(event.dataTransfer.files);
            }}
          >
            {messages.length === 0 && !thinkingSince ? (
              <div className="empty">Ask a question, or tell the agent what to inspect, build, or fix.</div>
            ) : (
              messages.map((message, index) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  mediaUrl={(absPath) => api.mediaUrl(settings, absPath)}
                  fileUrl={(absPath, download) => api.fileUrl(settings, absPath, download, active?.directory)}
                  uploadUrl={(uploadId) => (active?.id ? api.uploadUrl(settings, active.id, uploadId) : "")}
                  directory={active?.directory}
                  onDownload={(filePath) => void downloadPath(filePath)}
                  onPreview={(filePath) => void openPreview(filePath)}
                  createdFiles={
                    message.role === "assistant" && index === messages.length - 1 ? chatCreated : []
                  }
                  workspaceFiles={workspaceFiles}
                  onCopy={copyText}
                  onRetry={() => void retryMessage(message)}
                  onEdit={() => editMessage(message)}
                  onOpenImage={setLightbox}
                />
              ))
            )}
            {!thinkingSince && !messages.some((message) => message.role === "user") ? (
              <div className="starter-chips">
                {STARTER_CHIPS.map((chip) => (
                  <button
                    key={chip.label}
                    type="button"
                    className="chip"
                    onClick={() => {
                      setDraft(chip.prompt);
                      if (chip.label.startsWith("Analyze")) setAttachMenu(true);
                      composerRef.current?.focus();
                    }}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            ) : null}
            {lastRoute && thinkingSince && lastAssistantRoute(messages)?.id !== lastRoute.id ? (
              <RoutePill routed={lastRoute} />
            ) : null}
            {thinkingSince ? <ThinkingBubble startedAt={thinkingSince} /> : null}
            {permission ? <ApprovalCard permission={permission} onDecide={decide} /> : null}
          </div>
          <form className="composer" onSubmit={send}>
            <div className="composer-row">
              <div className="agent-mode" role="group" aria-label="Agent mode">
                <span className={`chip ${agentMode === "build" ? "active" : ""}`}>Agent</span>
                <button
                  type="button"
                  className={`chip subtle ${agentMode === "plan" ? "active" : ""}`}
                  aria-pressed={agentMode === "plan"}
                  onClick={() => void changeMode(agentMode === "plan" ? "build" : "plan")}
                >
                  Read-only
                </button>
              </div>
              <select
                className="chip"
                aria-label="Model"
                value={selectedModel ? `${selectedModel.providerID}/${selectedModel.id}` : ""}
                onChange={(event) => void changeModel(event.target.value)}
              >
                {models.map((model) => (
                  <option key={`${model.providerID}/${model.id}`} value={`${model.providerID}/${model.id}`}>
                    {isAutoModel(model)
                      ? "Auto (Best for task)"
                      : `${model.providerID}/${model.name}${model.supportsTools === false ? " (no tools)" : ""}`}
                  </option>
                ))}
              </select>
            </div>
            {pending.length ? (
              <div className="attach-preview" aria-label="Attachments">
                {pending.map((item) => (
                  <div key={item.localId} className={`attach-chip ${item.kind ?? ""}`}>
                    {item.previewUrl ? <img src={item.previewUrl} alt="" /> : <span className="attach-ext">{(item.kind ?? "file").toUpperCase()}</span>}
                    <span>
                      <strong>{item.name}</strong>
                      <em>
                        {formatBytes(item.size)} · {item.kind}
                      </em>
                    </span>
                    <button type="button" className="ghost" aria-label={`Remove ${item.name}`} onClick={() => removePending(item.localId)}>
                      ×
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
            {attachMenu ? (
              <div className="attach-menu" role="menu">
                <button type="button" onClick={() => photoInputRef.current?.click()}>
                  Photo library
                </button>
                <button type="button" onClick={() => cameraInputRef.current?.click()}>
                  Take photo
                </button>
                <button type="button" onClick={() => fileInputRef.current?.click()}>
                  Files
                </button>
              </div>
            ) : null}
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onPointerDown={markComposerInteracting}
              onFocus={markComposerInteracting}
              onPaste={(event) => {
                const images = [...event.clipboardData.files].filter((file) => file.type.startsWith("image/"));
                if (images.length) {
                  event.preventDefault();
                  addFiles(images);
                }
              }}
              placeholder={
                listening ? "Listening…" : turnRunning ? "Course-correct or add instructions..." : "Message the agent"
              }
              rows={2}
              inputMode="text"
              enterKeyHint="send"
              autoComplete="off"
            />
            <div className="composer-row">
              <button
                type="button"
                className={`icon-btn ${attachMenu ? "chip active" : ""}`}
                aria-label="Add attachment"
                onClick={() => setAttachMenu((open) => !open)}
              >
                +
              </button>
              <button
                type="button"
                className={`icon-btn ${listening ? "chip active listening" : ""}`}
                aria-label={listening ? "Stop voice input" : "Start voice input"}
                title={speechSupported() ? "Dictate a message" : "Voice input is not available in this browser. Type your message instead."}
                disabled={!speechSupported() && !listening}
                onClick={toggleVoice}
              >
                {listening ? "●" : "Mic"}
              </button>
              {turnRunning || stopping ? (
                <button
                  type="button"
                  className="danger"
                  disabled={stopping}
                  onClick={() => void stopTurn()}
                >
                  {stopping ? "Stopping…" : "Stop"}
                </button>
              ) : null}
              <button
                className="primary"
                type="submit"
                disabled={(!draft.trim() && !pending.length) || sending}
                title={turnRunning ? "Adds guidance to the active run" : undefined}
              >
                {turnRunning ? "Steer" : "Send"}
              </button>
              {turnRunning ? <span className="muted steer-hint">Adds guidance to the active run</span> : null}
            </div>
          </form>
        </section>
        )}

        <aside className="inspector hide-mobile">
          <strong>Health</strong>
          <HealthPanel
            health={health}
            mode={mode}
            syncing={syncingModels}
            syncStatus={syncStatus}
            onSync={() => void syncModels()}
          />
          <strong>Session</strong>
          <div className="muted">{active?.directory}</div>
          <div className="status">
            <i className={`dot ${active?.status ?? "idle"}`} />
            {statusLabel}
          </div>
        </aside>
      </div>

      <nav className="tabbar" aria-label="Primary">
        <button type="button" className={view === "chat" ? "active" : ""} onClick={() => setView("chat")}>
          Chat
        </button>
        <button type="button" className={view === "terminal" ? "active" : ""} onClick={() => setView("terminal")}>
          Terminal
        </button>
        <button type="button" className={view === "manual" ? "active" : ""} onClick={() => setView("manual")}>
          Manual
        </button>
        <button type="button" className={view === "skills" ? "active" : ""} onClick={() => setView("skills")}>
          Skills
        </button>
        <button type="button" className={view === "automations" ? "active" : ""} onClick={() => setView("automations")}>
          Automations
        </button>
      </nav>

      {sheet === "sessions" ? (
        <div className="sheet" onClick={() => setSheet(null)}>
          <div className="sheet-card" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2>Sessions</h2>
              <button className="ghost" onClick={() => setSheet(null)}>
                Close
              </button>
            </div>
            <SessionList
              sessions={sessions}
              activeId={active?.id}
              onSelect={selectSession}
              onNew={openNewSession}
              query={sessionQuery}
              onQuery={setSessionQuery}
              onRename={renameSession}
              onDelete={deleteSession}
            />
          </div>
        </div>
      ) : null}

      {sheet === "settings" ? (
        <div className="drawer" onClick={() => setSheet(null)}>
          <div className="drawer-card" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2>Settings</h2>
              <button className="ghost" onClick={() => setSheet(null)}>
                Close
              </button>
            </div>
            <label className="field">
              Bridge URL
              <input
                value={settings.bridgeUrl}
                placeholder="Leave empty for this host"
                onChange={(event) => setSettings({ ...settings, bridgeUrl: event.target.value })}
              />
            </label>
            <label className="field">
              Auth token
              <input
                value={settings.token}
                placeholder="Optional BRIDGE_TOKEN"
                onChange={(event) => setSettings({ ...settings, token: event.target.value })}
              />
            </label>
            <label className="field">
              <span>
                <input
                  type="checkbox"
                  checked={settings.forceDemo}
                  onChange={(event) => setSettings({ ...settings, forceDemo: event.target.checked })}
                />{" "}
                Force Demo Mode
              </span>
            </label>
            <label className="field">
              <span>
                <input
                  type="checkbox"
                  checked={settings.notifications}
                  onChange={async (event) => {
                    const enabled = event.target.checked ? await ensureNotificationPermission() : false;
                    setSettings({ ...settings, notifications: enabled });
                  }}
                />{" "}
                Notify when a session finishes or needs approval
              </span>
            </label>
            <button className="primary" onClick={() => void refreshConnection()}>
              Reconnect
            </button>
            <h3>Health</h3>
            <HealthPanel
              health={health}
              mode={mode}
              syncing={syncingModels}
              syncStatus={syncStatus}
              onSync={() => void syncModels()}
            />
            {health?.opencode.hint ? <p className="muted">{health.opencode.hint}</p> : null}
          </div>
        </div>
      ) : null}

      {sheet === "files" ? (
        <div className="sheet" onClick={() => setSheet(null)}>
          <div className="sheet-card" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2>Files</h2>
              <button className="ghost" onClick={() => setSheet(null)}>
                Close
              </button>
            </div>
            <FilesDrawer
              messages={messages}
              files={workspaceFiles}
              directory={active?.directory}
              mediaUrl={(absPath) => api.mediaUrl(settings, absPath)}
              onDownload={(filePath) => void downloadPath(filePath)}
              onPreview={(filePath) => void openPreview(filePath)}
              onOpenImage={setLightbox}
            />
          </div>
        </div>
      ) : null}

      {lightbox ? (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="Attachment preview" />
        </div>
      ) : null}

      {preview ? (
        <FilePreview preview={preview} onClose={() => setPreview(null)} onDownload={(filePath) => void downloadPath(filePath)} />
      ) : null}

      {sheet === "new" ? (
        <div className="sheet" onClick={() => setSheet(null)}>
          <div className="sheet-card" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2>New session</h2>
              <button className="ghost" onClick={() => setSheet(null)}>
                Close
              </button>
            </div>
            <label className="field">
              Title
              <input value={newTitle} onChange={(event) => setNewTitle(event.target.value)} placeholder="Optional title" />
            </label>
            <div className="muted">{folders?.path}</div>
            {folders?.parent ? (
              <button
                className="folder-item"
                onClick={() =>
                  mode === "live"
                    ? void api.folders(settings, folders.parent ?? undefined).then(setFolders)
                    : setFolders({ ...folders, path: folders.parent ?? folders.path, parent: null })
                }
              >
                ..
              </button>
            ) : null}
            {folders?.entries.map((entry) => (
              <button
                key={entry.path}
                className="folder-item"
                onClick={() =>
                  mode === "live"
                    ? void api.folders(settings, entry.path).then(setFolders)
                    : setFolders({ path: entry.path, parent: folders.path, entries: [] })
                }
              >
                {entry.name}
              </button>
            ))}
            <div className="sheet-actions">
              <button className="primary" onClick={() => void createSession()}>
                Start in this folder
              </button>
            </div>
          </div>
        </div>
      ) : null}

      <input
        ref={photoInputRef}
        className="sr-file"
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={cameraInputRef}
        className="sr-file"
        type="file"
        accept="image/*"
        capture="environment"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={fileInputRef}
        className="sr-file"
        type="file"
        accept={ATTACH_ACCEPT}
        multiple
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          addFiles(event.target.files);
          event.target.value = "";
        }}
      />
    </div>
  );
}

function SessionList({
  sessions,
  activeId,
  onSelect,
  onNew,
  query,
  onQuery,
  onRename,
  onDelete,
}: {
  sessions: SessionInfo[];
  activeId?: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  query: string;
  onQuery: (value: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}) {
  const filtered = sessions.filter((session) => {
    const hay = `${session.title} ${session.directory}`.toLowerCase();
    return hay.includes(query.trim().toLowerCase());
  });
  return (
    <>
      <div className="composer-row" style={{ marginBottom: 12 }}>
        <strong>Sessions</strong>
        <button className="primary" onClick={onNew}>
          New
        </button>
      </div>
      <input
        className="session-search"
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        placeholder="Search sessions"
        aria-label="Search sessions"
      />
      {filtered.map((session) => (
        <div key={session.id} className={`session-item ${session.id === activeId ? "active" : ""}`}>
          <button type="button" className="session-main" onClick={() => onSelect(session.id)}>
            <div>{session.title}</div>
            <div className="muted">{session.directory}</div>
            <div className="status">
              <i className={`dot ${session.status}`} />
              {statusText(session.status)}
            </div>
          </button>
          <div className="session-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                const title = window.prompt("Rename session", session.title);
                if (title) onRename(session.id, title);
              }}
            >
              Rename
            </button>
            <button type="button" className="danger" onClick={() => onDelete(session.id)}>
              Delete
            </button>
          </div>
        </div>
      ))}
    </>
  );
}

function lastAssistantRoute(messages: ChatMessage[]): RoutedModel | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "assistant") return messages[index]?.routed;
  }
  return undefined;
}

function RoutePill({ routed }: { routed: RoutedModel }) {
  return (
    <div className="route-pill" title={routed.reason}>
      Auto → {routed.id} · {routed.category}
    </div>
  );
}

function attachRoute(messages: ChatMessage[], routed: RoutedModel): ChatMessage[] {
  const next = [...messages];
  for (let index = next.length - 1; index >= 0; index -= 1) {
    if (next[index]?.role === "assistant") {
      next[index] = { ...next[index], routed };
      return next;
    }
  }
  return next;
}

function MessageBubble({
  message,
  mediaUrl,
  fileUrl,
  uploadUrl,
  directory,
  onDownload,
  onPreview,
  createdFiles,
  workspaceFiles,
  onCopy,
  onRetry,
  onEdit,
  onOpenImage,
}: {
  message: ChatMessage;
  mediaUrl: (absPath: string) => string;
  fileUrl: (absPath: string, download?: boolean) => string;
  uploadUrl: (uploadId: string) => string;
  directory?: string;
  onDownload: (filePath: string) => void;
  onPreview: (filePath: string) => void;
  createdFiles: WorkspaceFile[];
  workspaceFiles: WorkspaceFile[];
  onCopy: (value: string) => void;
  onRetry: () => void;
  onEdit: () => void;
  onOpenImage: (src: string) => void;
}) {
  const assistantText = [
    message.text,
    ...(message.parts ?? []).flatMap((part) => [part.text ?? "", part.tool?.summary ?? "", part.tool?.detail ?? ""]),
  ].join("\n");
  const markdownLinked = new Set(
    [...assistantText.matchAll(/!\[[^\]]*]\(([^)\s]+)\)/g)]
      .map((match) => localPathFromSrc(match[1] ?? ""))
      .filter((value): value is string => Boolean(value)),
  );
  const previewPaths =
    message.role === "assistant" ? extractLocalImagePaths(assistantText).filter((item) => !markdownLinked.has(item)) : [];
  const artifacts = message.role === "assistant" ? collectMessageArtifacts(message, directory) : [];
  return (
    <article className={`bubble ${message.role}`}>
      {message.routed ? <RoutePill routed={message.routed} /> : null}
      {message.role === "user" || message.role === "system" ? (
        <>
          <AttachmentList
            attachments={message.attachments ?? []}
            mediaUrl={mediaUrl}
            fileUrl={fileUrl}
            uploadUrl={uploadUrl}
            onDownload={onDownload}
            onOpenImage={onOpenImage}
          />
          {message.text ? <div>{message.text}</div> : null}
        </>
      ) : (
        <>
          {(message.parts?.length ? message.parts : [{ type: "text", text: message.text } as ChatPart]).map((part, index) =>
            part.type === "tool" && part.tool ? (
              <ToolBlock key={part.tool.id} tool={part.tool} />
            ) : part.type === "reasoning" ? (
              <details key={index} className="tool">
                <summary>Reasoning</summary>
                <pre>{part.text}</pre>
              </details>
            ) : (
              <div
                key={index}
                onClick={(event) => {
                  const button = (event.target as HTMLElement).closest(".code-copy");
                  if (!button) return;
                  const code = button.parentElement?.querySelector("pre")?.textContent ?? "";
                  onCopy(code);
                  button.textContent = "Copied";
                  window.setTimeout(() => {
                    button.textContent = "Copy";
                  }, 1200);
                }}
                dangerouslySetInnerHTML={{
                  __html: rewriteRenderedMedia(
                    renderMarkdown(rewriteMarkdownMedia(part.text || message.text, mediaUrl)),
                    mediaUrl,
                  ),
                }}
              />
            ),
          )}
          {previewPaths.map((absPath) => (
            <InlineMedia key={absPath} src={mediaUrl(absPath)} alt={absPath} onOpen={onOpenImage} />
          ))}
          {artifacts
            .filter((item) => !previewPaths.includes(item))
            .map((absPath) => (
              <FileCreatedCard
                key={absPath}
                name={absPath.split("/").at(-1) ?? absPath}
                path={absPath}
                size={workspaceFiles.find((file) => file.path === absPath)?.size}
                onPreview={onPreview}
                onDownload={onDownload}
              />
            ))}
          {createdFiles
            .filter((file) => !artifacts.includes(file.path) && !previewPaths.includes(file.path))
            .map((file) => (
              <FileCreatedCard
                key={`created-${file.path}`}
                name={file.name}
                path={file.path}
                size={file.size}
                onPreview={onPreview}
                onDownload={onDownload}
              />
            ))}
        </>
      )}
      {message.role !== "system" ? (
        <div className="msg-actions">
          <button type="button" className="ghost" onClick={() => onCopy(message.text)}>
            Copy
          </button>
          {message.role === "assistant" ? (
            <button type="button" className="ghost" onClick={onRetry}>
              Retry
            </button>
          ) : null}
          {message.role === "user" ? (
            <button type="button" className="ghost" onClick={onEdit}>
              Edit
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function AttachmentList({
  attachments,
  mediaUrl,
  fileUrl,
  uploadUrl,
  onDownload,
  onOpenImage,
}: {
  attachments: ChatAttachment[];
  mediaUrl: (absPath: string) => string;
  fileUrl: (absPath: string, download?: boolean) => string;
  uploadUrl: (uploadId: string) => string;
  onDownload: (filePath: string) => void;
  onOpenImage: (src: string) => void;
}) {
  if (!attachments.length) return null;
  return (
    <div className="attach-list">
      {attachments.map((item, index) => {
        const src =
          item.previewUrl ||
          (item.id ? uploadUrl(item.id) : "") ||
          (item.path ? (isImageAttachment(item) ? mediaUrl(item.path) : fileUrl(item.path)) : "");
        if (isImageAttachment(item) && src) {
          return (
            <button key={`${item.name}-${index}`} type="button" className="attach-image" onClick={() => onOpenImage(src)}>
              <img src={src} alt={item.name} />
            </button>
          );
        }
        return (
          <div key={`${item.name}-${index}`} className="attach-chip">
            <span className="attach-ext">{(item.kind ?? "file").toString().toUpperCase()}</span>
            <span>
              <strong>{item.name}</strong>
              <em>
                {formatBytes(item.size)} {item.mime ? `· ${item.mime}` : ""}
              </em>
            </span>
            {item.path ? (
              <button type="button" className="ghost" onClick={() => onDownload(item.path!)}>
                Download
              </button>
            ) : src ? (
              <a href={src} target="_blank" rel="noreferrer">
                Open
              </a>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function FilesDrawer({
  messages,
  files,
  directory,
  mediaUrl,
  onDownload,
  onPreview,
  onOpenImage,
}: {
  messages: ChatMessage[];
  files: WorkspaceFile[];
  directory?: string;
  mediaUrl: (absPath: string) => string;
  onDownload: (filePath: string) => void;
  onPreview: (filePath: string) => void;
  onOpenImage: (src: string) => void;
}) {
  const seen = new Set<string>();
  const items: Array<{
    name: string;
    path?: string;
    previewUrl?: string;
    kind?: string;
  }> = [];
  const push = (item: { name: string; path?: string; previewUrl?: string; kind?: string }) => {
    const key = item.path || item.name;
    if (seen.has(key)) return;
    seen.add(key);
    items.push(item);
  };
  for (const message of messages) {
    for (const item of message.attachments ?? []) {
      push({ name: item.name, path: item.path, previewUrl: item.previewUrl, kind: item.kind });
    }
    for (const item of collectMessageArtifacts(message, directory)) {
      push({
        name: item.split("/").at(-1) ?? item,
        path: item,
        kind: /\.(png|jpe?g|webp|gif)$/i.test(item) ? "image" : "file",
      });
    }
  }
  for (const file of files) {
    push({ name: file.name, path: file.path, kind: file.kind });
  }
  if (!items.length) {
    return <p className="muted">No files in this session yet. Attach a PDF or photo, create one in Terminal, or wait for the agent to write a file.</p>;
  }
  return (
    <div className="files-list">
      {items.map((item, index) => {
        const image = item.kind === "image" || /\.(png|jpe?g|webp|gif)$/i.test(item.name);
        const src = item.previewUrl || (item.path ? (image ? mediaUrl(item.path) : "") : "");
        return (
          <div key={`${item.path ?? item.name}-${index}`} className="artifact-card">
            {image && src ? (
              <button type="button" className="attach-image" onClick={() => (item.path ? onPreview(item.path) : onOpenImage(src))}>
                <img src={src} alt={item.name} />
              </button>
            ) : (
              <span className="attach-ext">{item.name.split(".").at(-1)?.toUpperCase()}</span>
            )}
            <button
              type="button"
              className="file-created-main"
              onClick={() => (item.path ? onPreview(item.path) : undefined)}
            >
              <strong>{item.name}</strong>
              <em>{item.path}</em>
            </button>
            {item.path ? (
              <button type="button" className="ghost" onClick={() => onDownload(item.path!)}>
                Download
              </button>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function InlineMedia({ src, alt, onOpen }: { src: string; alt: string; onOpen?: (src: string) => void }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return (
    <button type="button" className="inline-media-btn" onClick={() => onOpen?.(src)}>
      <img className="inline-media" src={src} alt={alt} onError={() => setHidden(true)} />
    </button>
  );
}

function ToolBlock({ tool }: { tool: ToolActivity }) {
  const mark = tool.status === "running" ? "…" : tool.status === "error" ? "!" : "✓";
  return (
    <details className={`tool ${tool.status}`} open={tool.status === "running"}>
      <summary>
        <span className={`tool-status ${tool.status}`}>{mark}</span>
        <span className="kind">{tool.name || tool.kind}</span>
        <span>{tool.summary}</span>
        <span className="muted">{tool.status}</span>
      </summary>
      {tool.detail ? <pre>{tool.detail}</pre> : <div className="muted" style={{ padding: 12 }}>{tool.name}</div>}
    </details>
  );
}

function ApprovalCard({
  permission,
  onDecide,
}: {
  permission: PermissionCard;
  onDecide: (decision: "once" | "always" | "reject") => void;
}) {
  return (
    <section className="approval" aria-live="polite">
      <header>
        <span className="kind">approval</span>
        <strong>{permission.action}</strong>
      </header>
      <div style={{ padding: "0 12px 12px" }}>
        <p>{permission.message || "The agent wants permission to continue."}</p>
        <pre>{permission.resources.join("\n")}</pre>
        <div className="actions">
          <button className="primary" onClick={() => onDecide("once")}>
            Approve
          </button>
          <button className="ghost" onClick={() => onDecide("always")}>
            Always
          </button>
          <button className="danger" onClick={() => onDecide("reject")}>
            Deny
          </button>
        </div>
      </div>
    </section>
  );
}

function HealthPanel({
  health,
  mode,
  syncing,
  syncStatus,
  onSync,
}: {
  health: HealthReport | null;
  mode: ConnectionMode;
  syncing?: boolean;
  syncStatus?: string;
  onSync?: () => void;
}) {
  const memory = health?.memory;
  const loaded = health?.ollama.loaded ?? [];
  const tight = (memory?.usedPercent ?? 0) >= 85;
  return (
    <div className="health-stack">
      <div className="health-grid">
        <div>
          <span>Bridge</span>
          <span>{health?.bridge.ok ? "online" : mode === "demo" ? "preview" : "offline"}</span>
        </div>
        <div>
          <span>OpenCode</span>
          <span>{health?.opencode.reachable ? health.opencode.version || "reachable" : "offline"}</span>
        </div>
        <div>
          <span>vLLM</span>
          <span>{health?.vllm.reachable ? "reachable" : "offline"}</span>
        </div>
        <div>
          <span>Ollama</span>
          <span>{health?.ollama.reachable ? "reachable" : "offline"}</span>
        </div>
      </div>
      {memory ? (
        <div className="memory-card">
          <div className="memory-card-head">
            <strong>Unified memory</strong>
            <span>
              {formatGb(memory.usedBytes)} / {formatGb(memory.totalBytes)} GB · {Math.round(memory.usedPercent)}%
            </span>
          </div>
          <div className="memory-bar" aria-hidden="true">
            <i className={memoryTone(memory.usedPercent)} style={{ width: `${Math.min(100, memory.usedPercent)}%` }} />
          </div>
        </div>
      ) : null}
      <div className="loaded-models">
        <strong>Loaded in memory (Ollama)</strong>
        {loaded.length === 0 ? (
          <div className="muted">No Ollama models are currently loaded.</div>
        ) : (
          loaded.map((model) => (
            <div key={model.name} className="loaded-model">
              <span>{model.name}</span>
              <span>{formatGb(model.sizeBytes)} GB</span>
            </div>
          ))
        )}
      </div>
      {tight ? (
        <p className="memory-warn">
          Unified memory is tight ({Math.round(memory?.usedPercent ?? 0)}%). Other loaded models may slow or block
          responses until they unload.
        </p>
      ) : null}
      {onSync ? (
        <div className="sync-models">
          <button type="button" className="ghost" onClick={onSync} disabled={syncing}>
            {syncing ? "Syncing models…" : "Sync models"}
          </button>
          {syncStatus ? <span className="muted">{syncStatus}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

function formatSyncStatus(result: ModelSyncResult): string {
  if (!result.changed) return "Models up to date";
  if (result.added.length === 1) return "Synced 1 new model";
  if (result.added.length > 1) return `Synced ${result.added.length} new models`;
  if (result.removed.length === 1) return "Removed 1 missing model";
  if (result.removed.length > 1) return `Removed ${result.removed.length} missing models`;
  return "Updated model list";
}

function RamChip({ memory, onOpen }: { memory?: MemoryStats; onOpen: () => void }) {
  if (!memory) return null;
  return (
    <button
      type="button"
      className={`ram-chip ${memoryTone(memory.usedPercent)}`}
      onClick={onOpen}
      aria-label="Open memory health"
    >
      RAM {formatGb(memory.usedBytes)}/{formatGb(memory.totalBytes)} GB
    </button>
  );
}

export function ThinkingBubble({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  return (
    <article className="bubble assistant thinking" aria-live="polite">
      <span className="thinking-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      Thinking… {seconds}s
    </article>
  );
}

function memoryTone(usedPercent: number) {
  if (usedPercent >= 90) return "danger";
  if (usedPercent >= 80) return "warn";
  return "ok";
}

function formatGb(bytes: number) {
  const gb = bytes / 1024 ** 3;
  return gb >= 10 ? String(Math.round(gb)) : gb.toFixed(1);
}

function mergeTextPart(parts: ChatPart[] | undefined, delta: string): ChatPart[] {
  const next = [...(parts ?? [])];
  const last = next[next.length - 1];
  if (last?.type === "text") next[next.length - 1] = { type: "text", text: (last.text ?? "") + delta };
  else next.push({ type: "text", text: delta });
  return next;
}

function mergeReasoningPart(parts: ChatPart[] | undefined, delta: string): ChatPart[] {
  const next = [...(parts ?? [])];
  const last = next[next.length - 1];
  if (last?.type === "reasoning") next[next.length - 1] = { type: "reasoning", text: (last.text ?? "") + delta };
  else next.push({ type: "reasoning", text: delta });
  return next;
}

function isSteerInterruptNoise(message: string) {
  return /step interrupted|tool execution interrupted/i.test(message);
}

function statusText(status: SessionStatus) {
  if (status === "running") return "Running";
  if (status === "waiting") return "Waiting";
  if (status === "completed") return "Completed";
  if (status === "failed") return "Failed";
  return "Idle";
}
