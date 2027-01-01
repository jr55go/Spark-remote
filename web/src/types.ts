export type SessionStatus = "idle" | "running" | "waiting" | "completed" | "failed";
export type AgentMode = "plan" | "build";
export type ConnectionMode = "demo" | "live";

export interface ModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

export interface ModelInfo {
  id: string;
  modelID: string;
  providerID: string;
  name: string;
  enabled?: boolean;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface ChatAttachment {
  id?: string;
  name: string;
  mime?: string;
  size?: number;
  path?: string;
  kind?: "image" | "pdf" | "text" | "office" | "archive" | "other" | string;
  previewUrl?: string;
}

export interface SessionInfo {
  id: string;
  title: string;
  directory: string;
  projectID?: string;
  agent?: string;
  model?: ModelRef;
  status: SessionStatus;
  updatedAt: number;
  createdAt: number;
}

export interface ToolActivity {
  id: string;
  name: string;
  kind: "read" | "edit" | "shell" | "git" | "search" | "other";
  status: "running" | "completed" | "error";
  summary: string;
  detail?: string;
}

export interface ChatPart {
  type: "text" | "reasoning" | "tool";
  text?: string;
  tool?: ToolActivity;
}

export type TaskCategory = "coding" | "reasoning" | "quick" | "chat" | "media" | "vision";

export interface RoutedModel {
  providerID: string;
  id: string;
  category: TaskCategory;
  reason: string;
  label?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: number;
  parts?: ChatPart[];
  routed?: RoutedModel;
  attachments?: ChatAttachment[];
}

export interface PermissionCard {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  message?: string;
}

export type BridgeEvent =
  | { type: "connected"; demo?: boolean }
  | { type: "session.status"; sessionID: string; status: SessionStatus }
  | { type: "text.delta"; sessionID: string; messageID?: string; delta: string }
  | { type: "text.ended"; sessionID: string; messageID?: string; text?: string }
  | { type: "reasoning.delta"; sessionID: string; messageID?: string; delta: string }
  | { type: "tool"; sessionID: string; tool: ToolActivity }
  | { type: "permission.asked"; sessionID: string; permission: PermissionCard }
  | { type: "permission.replied"; sessionID: string; requestID: string; decision?: string }
  | {
      type: "execution";
      sessionID: string;
      state: "started" | "succeeded" | "failed" | "interrupted";
      error?: string;
    }
  | { type: "error"; sessionID?: string; message: string }
  | {
      type: "model.routed";
      sessionID: string;
      providerID: string;
      id: string;
      category: TaskCategory;
      reason: string;
      label?: string;
    };

export interface HealthReport {
  ok: boolean;
  bridge: {
    ok: true;
    version: string;
    host: string;
    port: number;
    authRequired: boolean;
  };
  opencode: {
    reachable: boolean;
    url: string;
    version?: string;
    error?: string;
    hint?: string;
  };
  memory: MemoryStats;
  vllm: { reachable: boolean; url: string; models?: string[]; error?: string };
  ollama: {
    reachable: boolean;
    url: string;
    models?: string[];
    loaded?: LoadedOllamaModel[];
    error?: string;
  };
}

export interface MemoryStats {
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
}

export interface LoadedOllamaModel {
  name: string;
  sizeBytes: number;
  sizeVramBytes?: number;
  expiresAt?: string;
}

export interface SettingsState {
  bridgeUrl: string;
  token: string;
  notifications: boolean;
  forceDemo: boolean;
}

export interface FolderListing {
  path: string;
  parent: string | null;
  entries: Array<{ name: string; path: string; type: "directory" }>;
}

export type SkillSource = "global" | "project" | "catalog";

export interface SkillInfo {
  id: string;
  name: string;
  description: string;
  source: SkillSource;
  location?: string;
}

export type AutomationStatus = "active" | "paused" | "done";
export type AutomationScheduleType = "cron" | "interval" | "once";
export type AutomationActionType = "prompt" | "shell";

export interface AutomationInfo {
  id: string;
  name: string;
  description?: string;
  status: AutomationStatus;
  directory?: string;
  sessionID?: string;
  trigger: {
    type: "cron" | "every" | "at" | "event";
    cron?: string;
    every?: string;
    at?: string;
    tz?: string;
  };
  action: {
    type: AutomationActionType;
    prompt?: string;
    command?: string;
  };
  lastRunAt?: number;
  nextDueAt?: number;
  lastOutcome?: string;
  runCount: number;
}

export interface AutomationWrite {
  name: string;
  description?: string;
  scheduleType: AutomationScheduleType;
  schedule: string;
  actionType: AutomationActionType;
  action: string;
  tz?: string;
}

export interface ModelSyncResult {
  changed: boolean;
  added: string[];
  removed: string[];
  restarted: boolean;
  models?: string[];
}

export type AppView = "chat" | "terminal" | "manual" | "skills" | "automations";

export interface FilePreviewPayload {
  name: string;
  path: string;
  size: number;
  mime: string;
  kind: "text" | "image" | "pdf" | "binary";
  text?: string;
  truncated?: boolean;
}

export interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  mtime: number;
  kind: "image" | "file";
}

export interface TerminalState {
  terminalId: string;
  cwd: string;
  running: boolean;
  runId?: string;
}

export type TerminalChunk =
  | { type: "started"; id: string; cwd: string }
  | { type: "stdout"; data: string }
  | { type: "stderr"; data: string }
  | { type: "exit"; id: string; cwd: string; code: number | null; signal?: string | null; truncated?: boolean }
  | { type: "error"; message: string };
