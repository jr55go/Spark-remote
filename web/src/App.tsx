import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { AUTO_MODEL, isAutoModel, withAutoModel } from "./auto-route";
import { AutomationsView } from "./AutomationsView";
import { DemoEngine } from "./demo";
import { renderMarkdown } from "./markdown";
import { extractLocalImagePaths, localPathFromSrc, rewriteMarkdownMedia, rewriteRenderedMedia } from "./media";
import { ensureNotificationPermission, notify } from "./notify";
import { SkillsView } from "./SkillsView";
import { speechSupported, startSpeech, type SpeechHandle } from "./speech";
import { loadSettings, saveSettings } from "./storage";
import type {
  AgentMode,
  AppView,
  AutomationInfo,
  AutomationWrite,
  BridgeEvent,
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
} from "./types";

const demo = new DemoEngine();
const WAITING_FOR_FIRST_TOKEN =
  "Still waiting for the first token. A large local model may still be loading into unified memory — check the RAM chip if this stays quiet.";
const LIVE_STREAM_DISCONNECTED = "Live event stream disconnected. Demo Mode stays available in Settings.";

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
  const [agentMode, setAgentMode] = useState<AgentMode>("build");
  const [thinkingSince, setThinkingSince] = useState<number | null>(null);
  const [courseCorrecting, setCourseCorrecting] = useState(false);
  const [slowFirstToken, setSlowFirstToken] = useState(false);
  const [sending, setSending] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [permission, setPermission] = useState<PermissionCard | null>(null);
  const [sheet, setSheet] = useState<"sessions" | "settings" | "new" | null>(null);
  const [error, setError] = useState("");
  const [listening, setListening] = useState(false);
  const [folders, setFolders] = useState<FolderListing | null>(null);
  const [newTitle, setNewTitle] = useState("");
  const [view, setView] = useState<AppView>("chat");
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [catalogs, setCatalogs] = useState<string[]>([]);
  const [automations, setAutomations] = useState<AutomationInfo[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState("");
  const [automationVia, setAutomationVia] = useState<"rest" | "fallback" | "demo">("demo");
  const [syncingModels, setSyncingModels] = useState(false);
  const [syncStatus, setSyncStatus] = useState("");
  const speechRef = useRef<SpeechHandle | null>(null);
  const appRef = useRef<HTMLDivElement | null>(null);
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
    const applyViewportHeight = () => {
      const viewport = window.visualViewport;
      const height = Math.round(viewport?.height ?? window.innerHeight);
      const target = appRef.current ?? document.documentElement;
      target.style.setProperty("--app-height", `${height}px`);
    };
    applyViewportHeight();
    const viewport = window.visualViewport;
    viewport?.addEventListener("resize", applyViewportHeight);
    viewport?.addEventListener("scroll", applyViewportHeight);
    window.addEventListener("resize", applyViewportHeight);
    return () => {
      viewport?.removeEventListener("resize", applyViewportHeight);
      viewport?.removeEventListener("scroll", applyViewportHeight);
      window.removeEventListener("resize", applyViewportHeight);
    };
  }, []);

  useEffect(() => {
    scrollMessagesToBottom();
  }, [messages, permission, thinkingSince]);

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
    const messages = softenInterruptMessages(payload.messages);
    liveMessages.current = messages;
    setMessages(messages);
    const pending = await api.permissions(settings, id).catch(() => ({ permissions: [] as PermissionCard[] }));
    setPermission(pending.permissions[0] ?? null);
  }

  function stopThinking() {
    setThinkingSince(null);
    setCourseCorrecting(false);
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

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    const steer = Boolean(active && (active.status === "running" || thinkingSince || courseCorrecting));
    if (!text) return;
    if (sending && !steer) return;
    setSending(true);
    setDraft("");
    setError("");
    if (!steer) {
      lastRouteRef.current = null;
      setLastRoute(null);
    }
    setThinkingSince(Date.now());
    setCourseCorrecting(steer);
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
      if (mode === "demo") {
        setMessages(demo.getMessages(session.id));
        if (steer) steerPromptAcceptedRef.current = true;
        void demo
          .runTurn(
            session.id,
            text,
            agentMode,
            (bridgeEvent) => {
              handleEvent(bridgeEvent);
              setMessages([...demo.getMessages(session.id)]);
              setSessions(demo.listSessions());
            },
            selectedModel,
            { interrupt: steer },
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
      setMessages((current) => [
        ...current,
        { id: `local_${Date.now()}`, role: "user", text, createdAt: Date.now() },
      ]);
      const result = await api.prompt(settings, session.id, {
        text,
        mode: agentMode,
        interrupt: steer || undefined,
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
    const handle = startSpeech({
      onText: (text) => setDraft(text),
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
  const turnRunning = active?.status === "running" || Boolean(thinkingSince) || courseCorrecting;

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

  function focusComposer() {
    composerRef.current?.focus();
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
    <div className="app" ref={appRef}>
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
          {courseCorrecting ? "Course-correcting" : thinkingSince ? "Thinking" : statusLabel}
        </span>
        <RamChip memory={health?.memory} onOpen={() => setSheet("settings")} />
        <button className="icon-btn" onClick={() => setSheet("settings")} aria-label="Open settings">
          ⚙
        </button>
      </header>

      <div className="layout">
        <aside className="sidebar hide-mobile">
          <SessionList
            sessions={sessions}
            activeId={active?.id}
            onSelect={selectSession}
            onNew={openNewSession}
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
        ) : (
        <section className="chat">
          {mode === "demo" ? (
            <div className="banner">
              Demo Mode is interactive and local. Connect a live bridge in Settings when OpenCode is running on the Spark.
            </div>
          ) : null}
          {slowFirstToken && thinkingSince ? <div className="banner warn">{WAITING_FOR_FIRST_TOKEN}</div> : null}
          {error ? <div className="banner warn">{error}</div> : null}
          <div className="messages" ref={messagesRef} onScroll={onMessagesScroll}>
            {messages.length === 0 && !thinkingSince ? (
              <div className="empty">Ask a question, or tell the agent what to inspect, build, or fix.</div>
            ) : (
              messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  mediaUrl={(absPath) => api.mediaUrl(settings, absPath)}
                />
              ))
            )}
            {lastRoute && thinkingSince && lastAssistantRoute(messages)?.id !== lastRoute.id ? (
              <RoutePill routed={lastRoute} />
            ) : null}
            {thinkingSince ? (
              <ThinkingBubble startedAt={thinkingSince} label={courseCorrecting ? "Course-correcting" : "Thinking"} />
            ) : null}
            {permission ? <ApprovalCard permission={permission} onDecide={decide} /> : null}
          </div>
          <form
            className="composer"
            onSubmit={send}
            onPointerDown={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest("button, select, a, input, textarea")) return;
              markComposerInteracting();
              focusComposer();
            }}
            onClick={(event) => {
              const target = event.target as HTMLElement;
              if (target.closest("button, select, a, input, textarea")) return;
              focusComposer();
            }}
          >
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
            <textarea
              ref={composerRef}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onPointerDown={markComposerInteracting}
              onFocus={markComposerInteracting}
              placeholder={
                listening ? "Listening…" : turnRunning ? "Course-correct or add instructions..." : "Message the agent"
              }
              rows={2}
              inputMode="text"
              enterKeyHint="send"
              autoComplete="off"
            />
            <div className="composer-row">
              <button type="button" className={`ghost ${listening ? "chip active" : ""}`} onClick={toggleVoice}>
                {listening ? "Stop" : speechSupported() ? "Talk" : "Voice unavailable"}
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
                disabled={!draft.trim() || (sending && !turnRunning)}
                title={turnRunning ? "Course-correct the active run" : undefined}
              >
                {turnRunning ? "Steer" : "Send"}
              </button>
              {turnRunning ? <span className="muted steer-hint">Course-correct the active run</span> : null}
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
            <SessionList sessions={sessions} activeId={active?.id} onSelect={selectSession} onNew={openNewSession} />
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
    </div>
  );
}

function SessionList({
  sessions,
  activeId,
  onSelect,
  onNew,
}: {
  sessions: SessionInfo[];
  activeId?: string;
  onSelect: (id: string) => void;
  onNew: () => void;
}) {
  return (
    <>
      <div className="composer-row" style={{ marginBottom: 12 }}>
        <strong>Sessions</strong>
        <button className="primary" onClick={onNew}>
          New
        </button>
      </div>
      {sessions.map((session) => (
        <button
          key={session.id}
          className={`session-item ${session.id === activeId ? "active" : ""}`}
          onClick={() => onSelect(session.id)}
        >
          <div>{session.title}</div>
          <div className="muted">{session.directory}</div>
          <div className="status">
            <i className={`dot ${session.status}`} />
            {statusText(session.status)}
          </div>
        </button>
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
}: {
  message: ChatMessage;
  mediaUrl: (absPath: string) => string;
}) {
  const assistantText = [message.text, ...(message.parts ?? []).map((part) => part.text ?? "")].join("\n");
  const markdownLinked = new Set(
    [...assistantText.matchAll(/!\[[^\]]*]\(([^)\s]+)\)/g)]
      .map((match) => localPathFromSrc(match[1] ?? ""))
      .filter((value): value is string => Boolean(value)),
  );
  const previewPaths =
    message.role === "assistant" ? extractLocalImagePaths(assistantText).filter((item) => !markdownLinked.has(item)) : [];
  return (
    <article className={`bubble ${message.role}`}>
      {message.routed ? <RoutePill routed={message.routed} /> : null}
      {message.role === "user" || message.role === "system" ? (
        <div>{message.text}</div>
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
            <InlineMedia key={absPath} src={mediaUrl(absPath)} alt={absPath} />
          ))}
        </>
      )}
    </article>
  );
}

function InlineMedia({ src, alt }: { src: string; alt: string }) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  return <img className="inline-media" src={src} alt={alt} onError={() => setHidden(true)} />;
}

function ToolBlock({ tool }: { tool: ToolActivity }) {
  return (
    <details className="tool">
      <summary>
        <span className="kind">{tool.kind}</span>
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

export function ThinkingBubble({
  startedAt,
  label = "Thinking",
}: {
  startedAt: number;
  label?: "Thinking" | "Course-correcting";
}) {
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
      {label}… {seconds}s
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

function softenInterruptMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages
    .map((message) => {
      if (message.role !== "assistant") return message;
      const text = isSteerInterruptNoise(message.text) ? "" : message.text;
      const parts = (message.parts ?? []).filter((part) => !part.text || !isSteerInterruptNoise(part.text));
      return { ...message, text, parts };
    })
    .filter((message) => message.role !== "assistant" || Boolean(message.text.trim()) || Boolean(message.parts?.length));
}

function statusText(status: SessionStatus) {
  if (status === "running") return "Running";
  if (status === "waiting") return "Waiting";
  if (status === "completed") return "Completed";
  if (status === "failed") return "Failed";
  return "Idle";
}
