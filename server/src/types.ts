export type SessionStatus = "idle" | "running" | "waiting" | "completed" | "failed";

export type AgentMode = "plan" | "build";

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

export interface AgentInfo {
  id: string;
  name: string;
  description?: string;
  mode?: string;
  hidden?: boolean;
}

export interface ProjectInfo {
  id: string;
  name?: string;
  directory: string;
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
  outcome?: string;
}

export interface ToolActivity {
  id: string;
  name: string;
  kind: "read" | "edit" | "shell" | "git" | "search" | "other";
  status: "running" | "completed" | "error";
  summary: string;
  detail?: string;
  input?: Record<string, unknown>;
}

export interface ChatPart {
  type: "text" | "reasoning" | "tool";
  text?: string;
  tool?: ToolActivity;
}

export interface ChatAttachment {
  id?: string;
  name: string;
  mime?: string;
  size?: number;
  path?: string;
  kind?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  text: string;
  createdAt: number;
  parts?: ChatPart[];
  attachments?: ChatAttachment[];
}

export interface PermissionCard {
  id: string;
  sessionID: string;
  action: string;
  resources: string[];
  message?: string;
  save?: string[];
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
      category: "coding" | "reasoning" | "quick" | "chat" | "media" | "vision";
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
  vllm: RuntimeHealth;
  ollama: RuntimeHealth;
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

export interface RuntimeHealth {
  reachable: boolean;
  url: string;
  models?: string[];
  loaded?: LoadedOllamaModel[];
  error?: string;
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
