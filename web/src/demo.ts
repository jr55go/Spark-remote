import { AUTO_MODEL, chooseDemoAutoModel, isAutoModel } from "./auto-route";
import type {
  AgentMode,
  AutomationInfo,
  AutomationWrite,
  BridgeEvent,
  ChatAttachment,
  ChatMessage,
  HealthReport,
  ModelInfo,
  ModelSyncResult,
  ModelRef,
  PermissionCard,
  RoutedModel,
  SessionInfo,
  SkillInfo,
  TerminalChunk,
  ToolActivity,
  WorkspaceFile,
} from "./types";

const STARTER_SKILLS: SkillInfo[] = [
  {
    id: "web-search",
    name: "web-search",
    description: "Search the live web and fetch webpage text with a local keyless Python helper.",
    source: "global",
    location: "~/.config/opencode/skills/web-search/SKILL.md",
  },
  {
    id: "browser-automation",
    name: "browser-automation",
    description: "Drive local headless Chromium or Playwright for screenshots and forms.",
    source: "global",
    location: "~/.config/opencode/skills/browser-automation/SKILL.md",
  },
  {
    id: "local-media-gen",
    name: "local-media-gen",
    description: "Check local image and video generators and save outputs under /tmp/opencode.",
    source: "global",
    location: "~/.config/opencode/skills/local-media-gen/SKILL.md",
  },
  {
    id: "model-manager",
    name: "model-manager",
    description: "Search, compare, and pull local models, then sync them into the WebUI.",
    source: "global",
    location: "~/.config/opencode/skills/model-manager/SKILL.md",
  },
  {
    id: "skill-builder",
    name: "skill-builder",
    description: "Create a new OpenCode skill when a needed tool is missing, then use it.",
    source: "global",
    location: "~/.config/opencode/skills/skill-builder/SKILL.md",
  },
  {
    id: "self-improve-and-revert",
    name: "self-improve-and-revert",
    description: "Safely edit a local repo, log the commit, and revert when asked.",
    source: "global",
    location: "~/.config/opencode/skills/self-improve-and-revert/SKILL.md",
  },
  {
    id: "dgx-system-ops",
    name: "dgx-system-ops",
    description: "Run fast DGX Spark diagnostics for memory, GPU, models, and services.",
    source: "global",
    location: "~/.config/opencode/skills/dgx-system-ops/SKILL.md",
  },
];

const DEMO_SKILLS: SkillInfo[] = [
  {
    id: "dgx-health",
    name: "DGX Health",
    description: "Check vLLM, Ollama, GPU memory, and OpenCode serve status on the Spark.",
    source: "global",
    location: "~/.config/opencode/skills/dgx-health/SKILL.md",
  },
  {
    id: "spark-remote",
    name: "Spark Remote",
    description: "Project conventions for the mobile PWA, bridge auth, and Tailscale Serve.",
    source: "project",
    location: "/home/spark/src/spark-remote/.opencode/skills/spark-remote/SKILL.md",
  },
  {
    id: "git-release",
    name: "Git Release",
    description: "Draft a changelog, tag, and GitHub release from conventional commits.",
    source: "catalog",
    location: "https://opencodeskills.dev/catalog/",
  },
  {
    id: "internal-comms",
    name: "Internal Comms",
    description: "Write status updates and incident notes in a consistent team voice.",
    source: "catalog",
    location: "https://opencodeskills.dev/catalog/",
  },
];

const DEMO_AUTOMATIONS: AutomationInfo[] = [
  {
    id: "atm_nightly",
    name: "Nightly typecheck",
    description: "Run the workspace typecheck after hours.",
    status: "active",
    directory: "/home/spark/src/spark-remote",
    trigger: { type: "cron", cron: "0 2 * * *", tz: "America/Los_Angeles" },
    action: { type: "shell", command: "npm run typecheck" },
    lastRunAt: Date.now() - 1000 * 60 * 60 * 9,
    lastOutcome: "succeeded",
    runCount: 14,
  },
  {
    id: "atm_standup",
    name: "Morning standup prompt",
    description: "Ask the agent to summarize overnight session results.",
    status: "paused",
    directory: "/home/spark/src/spark-remote",
    trigger: { type: "every", every: "1 day" },
    action: { type: "prompt", prompt: "Summarize overnight OpenCode sessions and failing tests." },
    lastRunAt: Date.now() - 1000 * 60 * 60 * 30,
    lastOutcome: "succeeded",
    runCount: 6,
  },
  {
    id: "atm_once",
    name: "Warm vLLM cache",
    description: "One-off prompt to load the coder model before a demo.",
    status: "active",
    directory: "/home/spark/src/spark-remote",
    trigger: { type: "at", at: "in 45 minutes" },
    action: { type: "prompt", prompt: "Load qwen3-coder and confirm /api/health is green." },
    runCount: 0,
  },
];

const DEMO_MODELS: ModelInfo[] = [
  { id: "qwen3-coder-next:latest", modelID: "qwen3-coder-next:latest", providerID: "ollama", name: "Qwen3 Coder Next", supportsTools: true },
  { id: "qwen2.5-coder:32b", modelID: "qwen2.5-coder:32b", providerID: "ollama", name: "Qwen2.5 Coder 32B", supportsTools: true },
  { id: "qwen3-coder", modelID: "qwen3-coder", providerID: "ollama", name: "Qwen3 Coder 32B", supportsTools: true },
  { id: "gemma4:31b", modelID: "gemma4:31b", providerID: "ollama", name: "Gemma 4 31B", supportsTools: true },
  { id: "qwen3:latest", modelID: "qwen3:latest", providerID: "ollama", name: "Qwen3 Latest", supportsTools: true },
  { id: "deepseek-r1:32b", modelID: "deepseek-r1:32b", providerID: "ollama", name: "DeepSeek R1 32B", supportsTools: false },
  { id: "llama3.2:latest", modelID: "llama3.2:latest", providerID: "ollama", name: "Llama 3.2", supportsTools: true },
  { id: "nemotron-70b", modelID: "nemotron-70b", providerID: "vllm", name: "Nemotron 70B", supportsTools: true },
];

const GB = 1024 ** 3;

export const DEMO_HEALTH: HealthReport = {
  ok: true,
  bridge: { ok: true, version: "1.0.0", host: "127.0.0.1", port: 8787, authRequired: false },
  opencode: { reachable: true, url: "http://127.0.0.1:4096", version: "2.6.7" },
  memory: {
    totalBytes: 128 * GB,
    usedBytes: 97.4 * GB,
    availableBytes: 30.6 * GB,
    usedPercent: 76.1,
  },
  vllm: { reachable: true, url: "http://127.0.0.1:8000", models: ["nemotron-70b"] },
  ollama: {
    reachable: true,
    url: "http://127.0.0.1:11434",
    models: ["qwen3-coder-next:latest", "qwen2.5-coder:32b", "qwen3-coder", "gemma4:31b", "qwen3:latest", "llama3.1:70b"],
    loaded: [
      {
        name: "qwen3-coder:32b",
        sizeBytes: 22.4 * GB,
        sizeVramBytes: 22.4 * GB,
        expiresAt: new Date(Date.now() + 1000 * 60 * 4).toISOString(),
      },
      {
        name: "llama3.1:70b",
        sizeBytes: 48.6 * GB,
        sizeVramBytes: 48.6 * GB,
        expiresAt: new Date(Date.now() + 1000 * 60 * 12).toISOString(),
      },
    ],
  },
};

function resolveDemoPath(cwd: string, requested: string): string {
  if (requested === "~") return "/home/spark/src/spark-remote";
  if (requested.startsWith("/")) return requested.replace(/\/+$/, "") || "/";
  const parts = `${cwd}/${requested}`.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") stack.pop();
    else stack.push(part);
  }
  return `/${stack.join("/")}`;
}

function unquote(value: string): string {
  return value.replace(/^['"]|['"]$/g, "");
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });
}

export class DemoEngine {
  sessions: SessionInfo[] = [
    {
      id: "demo_spark",
      title: "spark-remote",
      directory: "/home/spark/src/spark-remote",
      status: "idle",
      createdAt: Date.now() - 1000 * 60 * 12,
      updatedAt: Date.now() - 1000 * 60 * 2,
      agent: "build",
      model: AUTO_MODEL,
    },
  ];
  messages = new Map<string, ChatMessage[]>([
    [
      "demo_spark",
      [
        {
          id: "demo_hello",
          role: "assistant",
          text: "Demo Mode is running locally in this browser. Send a message to watch a simulated OpenCode turn with tool calls and an approval card.",
          createdAt: Date.now() - 1000 * 60 * 2,
        },
      ],
    ],
  ]);
  models = DEMO_MODELS;
  skills = DEMO_SKILLS.map((skill) => ({ ...skill }));
  catalogs = ["https://opencodeskills.dev/catalog/"];
  automations = DEMO_AUTOMATIONS.map((item) => ({ ...item, trigger: { ...item.trigger }, action: { ...item.action } }));
  private pending = new Map<string, (decision: "once" | "always" | "reject") => void>();
  private abort: AbortController | null = null;
  private terminalAbort: AbortController | null = null;
  private terminalCwd = "/home/spark/src/spark-remote";
  private terminalFiles = new Map<string, string>([
    ["/home/spark/src/spark-remote/README.md", "# Spark Remote\nDemo workspace file.\n"],
    ["/tmp/opencode/demo-report.txt", "Demo Mode sample output.\n"],
  ]);
  private terminalFileTimes = new Map<string, number>([
    ["/home/spark/src/spark-remote/README.md", Date.now() - 60_000],
    ["/tmp/opencode/demo-report.txt", Date.now() - 30_000],
  ]);
  private turnSeq = 0;
  private syncedOnce = false;

  reset() {
    this.interrupt();
    this.turnSeq += 1;
    this.sessions = [
      {
        id: "demo_spark",
        title: "spark-remote",
        directory: "/home/spark/src/spark-remote",
        status: "idle",
        createdAt: Date.now() - 1000 * 60 * 12,
        updatedAt: Date.now() - 1000 * 60 * 2,
        agent: "build",
        model: AUTO_MODEL,
      },
    ];
    this.messages = new Map<string, ChatMessage[]>([
      [
        "demo_spark",
        [
          {
            id: "demo_hello",
            role: "assistant",
            text: "Demo Mode is running locally in this browser. Send a message to watch a simulated OpenCode turn with tool calls and an approval card.",
            createdAt: Date.now() - 1000 * 60 * 2,
          },
        ],
      ],
    ]);
    this.resetLibrary();
    this.terminalAbort?.abort();
    this.terminalAbort = null;
    this.terminalCwd = "/home/spark/src/spark-remote";
    this.terminalFiles = new Map<string, string>([
      ["/home/spark/src/spark-remote/README.md", "# Spark Remote\nDemo workspace file.\n"],
      ["/tmp/opencode/demo-report.txt", "Demo Mode sample output.\n"],
    ]);
    this.terminalFileTimes = new Map<string, number>([
      ["/home/spark/src/spark-remote/README.md", Date.now() - 60_000],
      ["/tmp/opencode/demo-report.txt", Date.now() - 30_000],
    ]);
  }

  terminalState() {
    return { terminalId: "demo", cwd: this.terminalCwd, running: Boolean(this.terminalAbort) };
  }

  listWorkspaceFiles(): WorkspaceFile[] {
    return [...this.terminalFiles.entries()]
      .map(([filePath, content]) => ({
        name: filePath.split("/").at(-1) ?? filePath,
        path: filePath,
        size: content.length,
        mtime: this.terminalFileTimes.get(filePath) ?? Date.now(),
        kind: /\.(png|jpe?g|webp|gif)$/i.test(filePath) ? ("image" as const) : ("file" as const),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  readDemoFile(filePath: string): string | undefined {
    return this.terminalFiles.get(filePath);
  }

  cancelTerminal() {
    this.terminalAbort?.abort();
    this.terminalAbort = null;
  }

  async runTerminal(command: string, onChunk: (chunk: TerminalChunk) => void): Promise<void> {
    const trimmed = command.trim();
    if (!trimmed) throw new Error("command is required");
    this.terminalAbort?.abort();
    const abort = new AbortController();
    this.terminalAbort = abort;
    onChunk({ type: "started", id: "demo_run", cwd: this.terminalCwd });
    try {
      await wait(40, abort.signal);
      const result = trimmed.includes("\n")
        ? this.executeDemoScript(trimmed)
        : this.executeDemoCommand(trimmed);
      if (result.stdout) onChunk({ type: "stdout", data: result.stdout });
      if (result.stderr) onChunk({ type: "stderr", data: result.stderr });
      onChunk({ type: "exit", id: "demo_run", cwd: this.terminalCwd, code: result.code });
    } catch (error) {
      if (abort.signal.aborted) {
        onChunk({ type: "stderr", data: "Command cancelled.\n" });
        onChunk({ type: "exit", id: "demo_run", cwd: this.terminalCwd, code: 130, signal: "SIGTERM" });
        return;
      }
      throw error;
    } finally {
      if (this.terminalAbort === abort) this.terminalAbort = null;
    }
  }

  private executeDemoScript(script: string): { stdout: string; stderr: string; code: number } {
    let stdout = "";
    let stderr = "";
    let code = 0;
    for (const line of script.split("\n")) {
      const command = line.trim();
      if (!command || command.startsWith("#")) continue;
      const result = this.executeDemoCommand(command);
      stdout += result.stdout;
      stderr += result.stderr;
      code = result.code;
      if (code !== 0) break;
    }
    return { stdout, stderr, code };
  }

  private executeDemoCommand(command: string): { stdout: string; stderr: string; code: number } {
    if (command === "pwd") return { stdout: `${this.terminalCwd}\n`, stderr: "", code: 0 };
    if (command === "help" || command === "spark-help") {
      return {
        stdout: "Demo terminal: pwd, ls, cd, echo, cat, touch, and simple redirects like echo hi > notes.txt\n",
        stderr: "",
        code: 0,
      };
    }
    if (command === "ls" || command.startsWith("ls ")) {
      const names = this.listWorkspaceFiles()
        .filter((file) => file.path.startsWith(`${this.terminalCwd}/`) || file.path.startsWith("/tmp/opencode/"))
        .map((file) => file.name);
      return { stdout: `${names.join("\n")}${names.length ? "\n" : ""}`, stderr: "", code: 0 };
    }
    const cd = command.match(/^cd(?:\s+(.*))?$/);
    if (cd) {
      const target = (cd[1] ?? "~").trim() || "~";
      const next = resolveDemoPath(this.terminalCwd, target);
      if (!next.startsWith("/home/spark") && !next.startsWith("/tmp/opencode")) {
        return { stdout: "", stderr: `cd: ${target}: outside the demo workspace\n`, code: 1 };
      }
      this.terminalCwd = next;
      return { stdout: "", stderr: "", code: 0 };
    }
    const redirect = command.match(/^echo\s+(.+?)\s+>\s+(\S+)$/);
    if (redirect) {
      const filePath = resolveDemoPath(this.terminalCwd, redirect[2] ?? "notes.txt");
      this.terminalFiles.set(filePath, `${unquote(redirect[1] ?? "")}\n`);
      this.terminalFileTimes.set(filePath, Date.now());
      return { stdout: "", stderr: "", code: 0 };
    }
    const touch = command.match(/^touch\s+(\S+)$/);
    if (touch) {
      const filePath = resolveDemoPath(this.terminalCwd, touch[1] ?? "untitled.txt");
      if (!this.terminalFiles.has(filePath)) {
        this.terminalFiles.set(filePath, "");
        this.terminalFileTimes.set(filePath, Date.now());
      }
      return { stdout: "", stderr: "", code: 0 };
    }
    const cat = command.match(/^cat\s+(\S+)$/);
    if (cat) {
      const filePath = resolveDemoPath(this.terminalCwd, cat[1] ?? "");
      const content = this.terminalFiles.get(filePath);
      if (content === undefined) return { stdout: "", stderr: `cat: ${cat[1]}: No such file\n`, code: 1 };
      return { stdout: content.endsWith("\n") ? content : `${content}\n`, stderr: "", code: 0 };
    }
    const echo = command.match(/^echo(?:\s+(.*))?$/);
    if (echo) return { stdout: `${unquote(echo[1] ?? "")}\n`, stderr: "", code: 0 };
    if (command === "uname" || command === "uname -a") {
      return { stdout: "Linux spark-demo aarch64 Demo Mode\n", stderr: "", code: 0 };
    }
    return {
      stdout: "",
      stderr: `Demo Mode cannot run "${command}". Connect a live bridge to use a real Spark shell.\n`,
      code: 127,
    };
  }

  resetLibrary() {
    this.skills = DEMO_SKILLS.map((skill) => ({ ...skill }));
    this.catalogs = ["https://opencodeskills.dev/catalog/"];
    this.automations = DEMO_AUTOMATIONS.map((item) => ({
      ...item,
      trigger: { ...item.trigger },
      action: { ...item.action },
    }));
    this.models = DEMO_MODELS.map((model) => ({ ...model }));
    this.syncedOnce = false;
  }

  syncModels(): ModelSyncResult {
    if (this.syncedOnce) {
      return { changed: false, added: [], removed: [], restarted: false, models: this.models.map((model) => model.id) };
    }
    this.syncedOnce = true;
    const extras: ModelInfo[] = [
      { id: "llama3.1:70b", modelID: "llama3.1:70b", providerID: "ollama", name: "Llama 3.1 70B", supportsTools: true },
      { id: "mistral:latest", modelID: "mistral:latest", providerID: "ollama", name: "Mistral Latest", supportsTools: true },
    ];
    const added = extras.filter((model) => !this.models.some((item) => item.id === model.id)).map((model) => model.id);
    this.models = [...this.models, ...extras.filter((model) => added.includes(model.id))];
    return {
      changed: added.length > 0,
      added,
      removed: [],
      restarted: added.length > 0,
      models: this.models.filter((model) => model.providerID === "ollama").map((model) => model.id),
    };
  }

  listSkills() {
    return [...this.skills].sort((a, b) => a.name.localeCompare(b.name));
  }

  installStarterPack(overwrite = false) {
    const installed: string[] = [];
    const updated: string[] = [];
    const skipped: string[] = [];
    for (const skill of STARTER_SKILLS) {
      const index = this.skills.findIndex((item) => item.id === skill.id);
      if (index < 0) {
        this.skills.push({ ...skill });
        installed.push(skill.id);
        continue;
      }
      if (overwrite) {
        this.skills[index] = { ...skill };
        updated.push(skill.id);
        continue;
      }
      skipped.push(skill.id);
    }
    return {
      installed,
      updated,
      skipped,
      targetDir: "~/.config/opencode/skills",
      overwrite,
    };
  }

  addCatalog(url: string) {
    const normalized = url.trim();
    if (!this.catalogs.includes(normalized)) this.catalogs.push(normalized);
    if (!this.skills.some((skill) => skill.id === "docs-writer")) {
      this.skills.push({
        id: "docs-writer",
        name: "Docs Writer",
        description: `Published skill from ${normalized}`,
        source: "catalog",
        location: normalized,
      });
    }
    return [...this.catalogs];
  }

  removeCatalog(url: string) {
    this.catalogs = this.catalogs.filter((item) => item !== url);
    this.skills = this.skills.filter((skill) => skill.source !== "catalog" || skill.location !== url);
    return [...this.catalogs];
  }

  listAutomations() {
    return [...this.automations];
  }

  createAutomation(input: AutomationWrite) {
    const automation: AutomationInfo = {
      id: `atm_${Math.random().toString(36).slice(2, 8)}`,
      name: input.name,
      description: input.description,
      status: "active",
      directory: "/home/spark/src/spark-remote",
      trigger:
        input.scheduleType === "interval"
          ? { type: "every", every: input.schedule }
          : input.scheduleType === "once"
            ? { type: "at", at: input.schedule }
            : { type: "cron", cron: input.schedule },
      action:
        input.actionType === "shell"
          ? { type: "shell", command: input.action }
          : { type: "prompt", prompt: input.action },
      runCount: 0,
    };
    this.automations.unshift(automation);
    return automation;
  }

  setAutomationStatus(id: string, status: AutomationInfo["status"]) {
    this.automations = this.automations.map((item) => (item.id === id ? { ...item, status } : item));
  }

  deleteAutomation(id: string) {
    this.automations = this.automations.filter((item) => item.id !== id);
  }

  health(): HealthReport {
    return {
      ...DEMO_HEALTH,
      memory: { ...DEMO_HEALTH.memory },
      ollama: {
        ...DEMO_HEALTH.ollama,
        loaded: DEMO_HEALTH.ollama.loaded?.map((model) => ({ ...model })),
      },
    };
  }

  listSessions() {
    return [...this.sessions].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  renameSession(id: string, title: string) {
    this.sessions = this.sessions.map((session) => (session.id === id ? { ...session, title, updatedAt: Date.now() } : session));
  }

  deleteSession(id: string) {
    this.sessions = this.sessions.filter((session) => session.id !== id);
    this.messages.delete(id);
  }

  createSession(input: { directory: string; title?: string; mode: AgentMode; model?: SessionInfo["model"] }) {
    const session: SessionInfo = {
      id: `demo_${Math.random().toString(36).slice(2, 8)}`,
      title: input.title || input.directory.split("/").filter(Boolean).at(-1) || "New session",
      directory: input.directory,
      status: "idle",
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agent: input.mode,
      model: input.model ?? AUTO_MODEL,
    };
    this.sessions.unshift(session);
    this.messages.set(session.id, []);
    return session;
  }

  getMessages(id: string) {
    return this.messages.get(id) ?? [];
  }

  reply(requestId: string, decision: "once" | "always" | "reject") {
    this.pending.get(requestId)?.(decision);
    this.pending.delete(requestId);
  }

  interrupt() {
    this.abort?.abort();
    this.rejectPending("reject");
  }

  async runTurn(
    sessionID: string,
    text: string,
    mode: AgentMode,
    emit: (event: BridgeEvent) => void,
    selectedModel?: ModelRef,
    options: { interrupt?: boolean; attachments?: ChatAttachment[] } = {},
  ): Promise<void> {
    const turnId = ++this.turnSeq;
    this.abort?.abort();
    this.rejectPending("reject");
    this.abort = new AbortController();
    const signal = this.abort.signal;
    const session = this.sessions.find((item) => item.id === sessionID);
    if (!session) throw new Error("Demo session not found");
    if (options.interrupt) {
      session.status = "running";
    }
    const auto = isAutoModel(selectedModel ?? session.model);
    const previousRoute = [...(this.messages.get(sessionID) ?? [])]
      .reverse()
      .find((message) => message.routed)?.routed;
    const needsVision = Boolean(options.attachments?.some((item) => item.kind === "image" || item.kind === "pdf"));
    const routed: RoutedModel | undefined = auto
      ? options.interrupt && previousRoute && !needsVision
        ? {
            ...previousRoute,
            reason: `Keeping the already-loaded session model ${previousRoute.id} for course correction so unified RAM stays unchanged.`,
          }
        : chooseDemoAutoModel(text, mode, this.models, this.health(), needsVision)
      : undefined;
    if (routed) {
      emit({
        type: "model.routed",
        sessionID,
        providerID: routed.providerID,
        id: routed.id,
        category: routed.category,
        reason: routed.reason,
        label: routed.label,
      });
    }

    const user: ChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      text,
      createdAt: Date.now(),
      attachments: options.attachments,
    };
    this.push(sessionID, user);
    session.status = "running";
    session.updatedAt = Date.now();
    emit({ type: "session.status", sessionID, status: "running" });
    emit({ type: "execution", sessionID, state: "started" });

    const assistantId = `a_${Date.now()}`;
    const assistant: ChatMessage = {
      id: assistantId,
      role: "assistant",
      text: "",
      createdAt: Date.now(),
      parts: [],
      routed,
    };
    this.push(sessionID, assistant);

    try {
      await wait(420, signal);
      await this.streamReasoning(
        sessionID,
        assistant,
        "Checking the Spark workspace and which local model is loaded.",
        emit,
        signal,
      );
      await this.streamText(
        sessionID,
        assistant,
        mode === "plan"
          ? "Plan mode is read-only. I’ll inspect the project and propose a change without editing files."
          : "I’ll inspect the project, draft the change, and ask before running anything on the Spark.",
        emit,
        signal,
      );

      await wait(280, signal);
      this.emitTool(sessionID, assistant, emit, {
        id: "tool_read",
        name: "read",
        kind: "read",
        status: "running",
        summary: "README.md",
      });
      await wait(420, signal);
      this.emitTool(sessionID, assistant, emit, {
        id: "tool_read",
        name: "read",
        kind: "read",
        status: "completed",
        summary: "README.md",
        detail: "# Spark Remote\n\nMobile PWA for OpenCode on DGX Spark.",
      });

      if (mode === "plan") {
        await this.streamText(
          sessionID,
          assistant,
          `\n\nProposed plan:\n1. Add a compact \`/api/health\` check.\n2. Keep the bridge on loopback.\n3. Switch to Build when you want me to apply it.`,
          emit,
          signal,
        );
      } else {
        await wait(240, signal);
        this.emitTool(sessionID, assistant, emit, {
          id: "tool_edit",
          name: "edit",
          kind: "edit",
          status: "completed",
          summary: "server/src/health.ts",
          detail: "@@ -12,6 +12,9 @@\n export async function buildHealth() {\n+  // Report vLLM and Ollama reachability for the phone UI.\n   return report;\n }",
        });

        const permission: PermissionCard = {
          id: `per_${Date.now()}`,
          sessionID,
          action: "shell",
          resources: ["npm test"],
          message: "Run the bridge and PWA tests on the Spark?",
        };
        session.status = "waiting";
        emit({ type: "session.status", sessionID, status: "waiting" });
        emit({ type: "permission.asked", sessionID, permission });
        const decision = await new Promise<"once" | "always" | "reject">((resolve, reject) => {
          const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
          if (signal.aborted) {
            onAbort();
            return;
          }
          signal.addEventListener("abort", onAbort, { once: true });
          this.pending.set(permission.id, (value) => {
            signal.removeEventListener("abort", onAbort);
            resolve(value);
          });
        });
        emit({ type: "permission.replied", sessionID, requestID: permission.id, decision });

        if (decision === "reject") {
          await this.streamText(
            sessionID,
            assistant,
            "\n\nOkay — I skipped `npm test`. The edit is still only in this demo transcript.",
            emit,
            signal,
          );
        } else {
          session.status = "running";
          emit({ type: "session.status", sessionID, status: "running" });
          this.emitTool(sessionID, assistant, emit, {
            id: "tool_shell",
            name: "bash",
            kind: "shell",
            status: "running",
            summary: "npm test",
          });
          await wait(700, signal);
          this.emitTool(sessionID, assistant, emit, {
            id: "tool_shell",
            name: "bash",
            kind: "shell",
            status: "completed",
            summary: "npm test",
            detail: "✓ server  6 tests\n✓ web     4 tests",
          });
          this.emitTool(sessionID, assistant, emit, {
            id: "tool_git",
            name: "git",
            kind: "git",
            status: "completed",
            summary: "git diff --stat",
            detail: " server/src/health.ts | 3 +++\n 1 file changed, 3 insertions(+)",
          });
          await this.streamText(
            sessionID,
            assistant,
            "\n\nTests passed in the demo. On the Spark this would be a real OpenCode turn against your local model.",
            emit,
            signal,
          );
        }
      }

      session.status = "completed";
      session.updatedAt = Date.now();
      emit({ type: "text.ended", sessionID, messageID: assistantId, text: assistant.text });
      emit({ type: "execution", sessionID, state: "succeeded" });
      emit({ type: "session.status", sessionID, status: "completed" });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        if (turnId !== this.turnSeq) return;
        session.status = "idle";
        emit({ type: "execution", sessionID, state: "interrupted" });
        emit({ type: "session.status", sessionID, status: "idle" });
        return;
      }
      throw error;
    }
  }

  private rejectPending(decision: "once" | "always" | "reject") {
    for (const resolve of this.pending.values()) resolve(decision);
    this.pending.clear();
  }

  private push(sessionID: string, message: ChatMessage) {
    const list = this.messages.get(sessionID) ?? [];
    list.push(message);
    this.messages.set(sessionID, list);
  }

  private emitTool(sessionID: string, assistant: ChatMessage, emit: (event: BridgeEvent) => void, tool: ToolActivity) {
    const parts = assistant.parts ?? [];
    const index = parts.findIndex((part) => part.tool?.id === tool.id);
    if (index >= 0) parts[index] = { type: "tool", tool };
    else parts.push({ type: "tool", tool });
    assistant.parts = parts;
    emit({ type: "tool", sessionID, tool });
  }

  private async streamReasoning(
    sessionID: string,
    assistant: ChatMessage,
    text: string,
    emit: (event: BridgeEvent) => void,
    signal: AbortSignal,
  ) {
    for (const chunk of text.split(/(\s+)/)) {
      await wait(22, signal);
      const parts = assistant.parts ?? [];
      const last = parts[parts.length - 1];
      if (last?.type === "reasoning") last.text = (last.text ?? "") + chunk;
      else parts.push({ type: "reasoning", text: chunk });
      assistant.parts = parts;
      emit({ type: "reasoning.delta", sessionID, messageID: assistant.id, delta: chunk });
    }
  }

  private async streamText(
    sessionID: string,
    assistant: ChatMessage,
    text: string,
    emit: (event: BridgeEvent) => void,
    signal: AbortSignal,
  ) {
    for (const chunk of text.split(/(\s+)/)) {
      await wait(28, signal);
      assistant.text += chunk;
      const parts = assistant.parts ?? [];
      const last = parts[parts.length - 1];
      if (last?.type === "text") last.text = (last.text ?? "") + chunk;
      else parts.push({ type: "text", text: chunk });
      assistant.parts = parts;
      emit({ type: "text.delta", sessionID, messageID: assistant.id, delta: chunk });
    }
  }
}
