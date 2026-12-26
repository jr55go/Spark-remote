import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { AutomationsView } from "./AutomationsView";
import { DemoEngine } from "./demo";
import { renderMarkdown } from "./markdown";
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
  ModelInfo,
  PermissionCard,
  SessionInfo,
  SessionStatus,
  SettingsState,
  SkillInfo,
  ToolActivity,
} from "./types";

const demo = new DemoEngine();

export default function App() {
  const [settings, setSettings] = useState<SettingsState>(() => loadSettings());
  const [mode, setMode] = useState<ConnectionMode>("demo");
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [sessions, setSessions] = useState<SessionInfo[]>([]);
  const [activeId, setActiveId] = useState<string>("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [models, setModels] = useState<ModelInfo[]>([]);
  const [draft, setDraft] = useState("");
  const [agentMode, setAgentMode] = useState<AgentMode>("build");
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
  const speechRef = useRef<SpeechHandle | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const liveMessages = useRef<ChatMessage[]>([]);

  const active = sessions.find((session) => session.id === activeId) ?? sessions[0];
  const selectedModel = active?.model ?? models[0];

  useEffect(() => {
    saveSettings(settings);
  }, [settings]);

  useEffect(() => {
    void refreshConnection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.bridgeUrl, settings.token, settings.forceDemo]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView?.({ behavior: "smooth" });
  }, [messages, permission]);

  useEffect(() => {
    if (mode !== "live") return;
    const source = new EventSource(api.eventsUrl(settings));
    source.onmessage = (event) => {
      try {
        handleEvent(JSON.parse(event.data) as BridgeEvent);
      } catch {
        // Ignore keep-alives and malformed frames.
      }
    };
    source.onerror = () => {
      setError("Live event stream disconnected. Demo Mode stays available in Settings.");
    };
    return () => source.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, settings.bridgeUrl, settings.token]);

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
      setModels(modelPayload.models);
      const nextId = sessionPayload.sessions[0]?.id ?? "";
      setActiveId(nextId);
      if (nextId) await loadLiveMessages(nextId);
      else setMessages([]);
      await loadLibrary("live", sessionPayload.sessions[0]?.directory);
    } catch (err) {
      enterDemo("No live bridge responded, so Demo Mode is on.");
    }
  }

  function enterDemo(reason?: string) {
    setMode("demo");
    demo.resetLibrary();
    setSessions(demo.listSessions());
    setModels(demo.models);
    const first = demo.listSessions()[0];
    setActiveId(first?.id ?? "");
    setMessages(first ? demo.getMessages(first.id) : []);
    setSkills(demo.listSkills());
    setCatalogs([...demo.catalogs]);
    setAutomations(demo.listAutomations());
    setAutomationVia("demo");
    setLibraryError("");
    if (reason) setError(reason);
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

  function handleEvent(event: BridgeEvent) {
    if (event.type === "error") {
      setError(event.message);
      return;
    }
    if (event.type === "session.status") {
      setSessions((current) =>
        current.map((session) => (session.id === event.sessionID ? { ...session, status: event.status } : session)),
      );
      if (settings.notifications && (event.status === "completed" || event.status === "waiting")) {
        notify(
          event.status === "waiting" ? "Approval needed" : "Session finished",
          event.status === "waiting" ? "OpenCode is waiting for permission." : "The agent completed its turn.",
        );
      }
    }
    if (event.type === "permission.asked") {
      setPermission(event.permission);
      setSessions((current) =>
        current.map((session) =>
          session.id === event.sessionID ? { ...session, status: "waiting" } : session,
        ),
      );
    }
    if (event.type === "permission.replied") setPermission(null);
    if ("sessionID" in event && event.sessionID && event.sessionID !== activeId) return;
    if (event.type === "text.delta") appendAssistant(event.delta, event.messageID);
    if (event.type === "tool") upsertTool(event.tool);
    if (event.type === "execution" && event.state !== "started" && mode === "live" && activeId) {
      void loadLiveMessages(activeId);
    }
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
        last = { id: `stream_${Date.now()}`, role: "assistant", text: "", createdAt: Date.now(), parts: [] };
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
    setSheet(null);
    setPermission(null);
    if (mode === "demo") {
      setMessages(demo.getMessages(id));
      return;
    }
    await loadLiveMessages(id);
  }

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || !active) return;
    setDraft("");
    setError("");
    if (mode === "demo") {
      setMessages(demo.getMessages(active.id));
      await demo.runTurn(active.id, text, agentMode, (bridgeEvent) => {
        handleEvent(bridgeEvent);
        setMessages([...demo.getMessages(active.id)]);
        setSessions(demo.listSessions());
      });
      setMessages([...demo.getMessages(active.id)]);
      setSessions(demo.listSessions());
      return;
    }
    setMessages((current) => [
      ...current,
      { id: `local_${Date.now()}`, role: "user", text, createdAt: Date.now() },
    ]);
    try {
      await api.prompt(settings, active.id, {
        text,
        mode: agentMode,
        model: selectedModel
          ? { id: selectedModel.id, providerID: selectedModel.providerID }
          : undefined,
      });
    } catch (err) {
      setError(err instanceof ApiError ? `${err.message}${err.hint ? `\n${err.hint}` : ""}` : "Could not send prompt.");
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
    if (!model || !active) return;
    const ref = { id: model.id, providerID: model.providerID };
    setSessions((current) => current.map((session) => (session.id === active.id ? { ...session, model: ref } : session)));
    if (mode === "live") await api.setModel(settings, active.id, ref);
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
      const session = demo.createSession({ directory, title: newTitle, mode: agentMode });
      setSessions(demo.listSessions());
      setActiveId(session.id);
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
    setMessages([]);
    setSheet(null);
  }

  const statusLabel = useMemo(() => statusText(active?.status ?? "idle"), [active?.status]);

  useEffect(() => {
    if (view === "chat") return;
    void loadLibrary();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, mode, active?.directory]);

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
          <i className={`dot ${active?.status ?? "idle"}`} />
          {statusLabel}
        </span>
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
          {error ? <div className="banner warn">{error}</div> : null}
          <div className="messages">
            {messages.length === 0 ? (
              <div className="empty">Ask the agent to inspect a folder, plan a change, or build it.</div>
            ) : (
              messages.map((message) => <MessageBubble key={message.id} message={message} />)
            )}
            {permission ? <ApprovalCard permission={permission} onDecide={decide} /> : null}
            <div ref={bottomRef} />
          </div>
          <form className="composer" onSubmit={send}>
            <div className="composer-row">
              <div className="mode-toggle" role="group" aria-label="Agent mode">
                <button type="button" className={agentMode === "plan" ? "active" : ""} onClick={() => void changeMode("plan")}>
                  Plan
                </button>
                <button type="button" className={agentMode === "build" ? "active" : ""} onClick={() => void changeMode("build")}>
                  Build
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
                    {model.providerID}/{model.name}
                  </option>
                ))}
              </select>
            </div>
            <textarea
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={listening ? "Listening…" : "Message the agent"}
              rows={2}
            />
            <div className="composer-row">
              <button type="button" className={`ghost ${listening ? "chip active" : ""}`} onClick={toggleVoice}>
                {listening ? "Stop" : speechSupported() ? "Talk" : "Voice unavailable"}
              </button>
              {active?.status === "running" ? (
                <button
                  type="button"
                  className="danger"
                  onClick={() => (mode === "demo" ? demo.interrupt() : active && void api.interrupt(settings, active.id))}
                >
                  Stop
                </button>
              ) : null}
              <button className="primary" type="submit" disabled={!draft.trim()}>
                Send
              </button>
            </div>
          </form>
        </section>
        )}

        <aside className="inspector hide-mobile">
          <strong>Health</strong>
          <HealthPanel health={health} mode={mode} />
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
            <HealthPanel health={health} mode={mode} />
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

function MessageBubble({ message }: { message: ChatMessage }) {
  return (
    <article className={`bubble ${message.role}`}>
      {message.role === "user" ? (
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
              <div key={index} dangerouslySetInnerHTML={{ __html: renderMarkdown(part.text || message.text) }} />
            ),
          )}
        </>
      )}
    </article>
  );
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

function HealthPanel({ health, mode }: { health: HealthReport | null; mode: ConnectionMode }) {
  return (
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
  );
}

function mergeTextPart(parts: ChatPart[] | undefined, delta: string): ChatPart[] {
  const next = [...(parts ?? [])];
  const last = next[next.length - 1];
  if (last?.type === "text") next[next.length - 1] = { type: "text", text: (last.text ?? "") + delta };
  else next.push({ type: "text", text: delta });
  return next;
}

function statusText(status: SessionStatus) {
  if (status === "running") return "Running";
  if (status === "waiting") return "Waiting";
  if (status === "completed") return "Completed";
  if (status === "failed") return "Failed";
  return "Idle";
}
