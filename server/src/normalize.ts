import { parseAttachmentContext, stripAttachmentContext } from "./attachments.js";
import type {
  AgentInfo,
  BridgeEvent,
  ChatMessage,
  ChatPart,
  ModelInfo,
  PermissionCard,
  ProjectInfo,
  SessionInfo,
  SessionStatus,
  ToolActivity,
} from "./types.js";

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

export function sessionStatusFrom(input: {
  active?: boolean;
  waiting?: boolean;
  outcome?: string;
  busy?: number;
  idle?: number;
}): SessionStatus {
  if (input.waiting) return "waiting";
  if (input.active) return "running";
  if (input.outcome === "failed") return "failed";
  if (input.outcome === "succeeded") return "completed";
  if (input.busy && (!input.idle || input.busy > input.idle)) return "running";
  return "idle";
}

export function normalizeSession(
  raw: unknown,
  extras: { active?: boolean; waiting?: boolean } = {},
): SessionInfo {
  const session = asRecord(raw);
  const time = asRecord(session.time);
  const location = asRecord(session.location);
  const model = asRecord(session.model);
  return {
    id: String(session.id ?? ""),
    title: String(session.title || "Untitled session"),
    directory: String(location.directory ?? ""),
    projectID: session.projectID ? String(session.projectID) : undefined,
    agent: session.agent ? String(session.agent) : undefined,
    model:
      model.id && model.providerID
        ? {
            id: String(model.id),
            providerID: String(model.providerID),
            variant: model.variant ? String(model.variant) : undefined,
          }
        : undefined,
    status: sessionStatusFrom({
      active: extras.active,
      waiting: extras.waiting,
      outcome: session.outcome ? String(session.outcome) : undefined,
      busy: typeof time.busy === "number" ? time.busy : undefined,
      idle: typeof time.idle === "number" ? time.idle : undefined,
    }),
    updatedAt: Number(time.updated ?? Date.now()),
    createdAt: Number(time.created ?? Date.now()),
    outcome: session.outcome ? String(session.outcome) : undefined,
  };
}

export function normalizeModels(raw: unknown): ModelInfo[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((item) => {
    const model = asRecord(item);
    return {
      id: String(model.id ?? model.modelID ?? ""),
      modelID: String(model.modelID ?? model.id ?? ""),
      providerID: String(model.providerID ?? ""),
      name: String(model.name ?? model.id ?? "model"),
      enabled: model.enabled !== false,
    };
  });
}

export function normalizeAgents(raw: unknown): AgentInfo[] {
  const list = Array.isArray(raw) ? raw : [];
  return list
    .map((item) => {
      const agent = asRecord(item);
      return {
        id: String(agent.id ?? ""),
        name: String(agent.name ?? agent.id ?? ""),
        description: agent.description ? String(agent.description) : undefined,
        mode: agent.mode ? String(agent.mode) : undefined,
        hidden: Boolean(agent.hidden),
      };
    })
    .filter((agent) => agent.id && !agent.hidden);
}

export function normalizeProjects(raw: unknown): ProjectInfo[] {
  const list = Array.isArray(raw) ? raw : [];
  return list.map((item) => {
    const project = asRecord(item);
    return {
      id: String(project.id ?? ""),
      name: project.name ? String(project.name) : undefined,
      directory: String(project.canonical ?? project.directory ?? ""),
    };
  });
}

export function toolKind(name: string): ToolActivity["kind"] {
  const value = name.toLowerCase();
  if (value.includes("read") || value.includes("cat")) return "read";
  if (value.includes("edit") || value.includes("write") || value.includes("patch")) return "edit";
  if (value.includes("bash") || value.includes("shell") || value.includes("command")) return "shell";
  if (value.includes("git") || value.includes("diff")) return "git";
  if (value.includes("grep") || value.includes("glob") || value.includes("find") || value.includes("search")) {
    return "search";
  }
  return "other";
}

export function summarizeTool(name: string, input: Record<string, unknown> | undefined, output?: string): string {
  const data = input ?? {};
  const pathValue = data.path ?? data.filePath ?? data.file ?? data.target;
  const command = data.command ?? data.cmd;
  if (typeof command === "string" && command.trim()) return command.trim();
  if (typeof pathValue === "string" && pathValue.trim()) return pathValue.trim();
  if (output) return output.split("\n")[0]?.slice(0, 140) || name;
  return name;
}

export function toolFromUnknown(raw: unknown): ToolActivity | undefined {
  const tool = asRecord(raw);
  const name = String(tool.name ?? tool.tool ?? "tool");
  const state = asRecord(tool.state);
  const input = asRecord(state.input ?? tool.input);
  const statusRaw = String(state.status ?? tool.status ?? "running");
  const status: ToolActivity["status"] =
    statusRaw === "completed" || statusRaw === "success"
      ? "completed"
      : statusRaw === "error" || statusRaw === "failed"
        ? "error"
        : "running";
  const output = extractToolOutput(state.content ?? tool.content ?? tool.output);
  return {
    id: String(tool.id ?? tool.callID ?? `${name}-${Date.now()}`),
    name,
    kind: toolKind(name),
    status,
    summary: summarizeTool(name, input, output),
    detail: output,
    input,
  };
}

function extractToolOutput(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const texts = content
    .map((item) => {
      const part = asRecord(item);
      if (typeof part.text === "string") return part.text;
      if (typeof item === "string") return item;
      return "";
    })
    .filter(Boolean);
  return texts.join("\n") || undefined;
}

export function normalizeMessages(raw: unknown): ChatMessage[] {
  const list = Array.isArray(raw) ? raw : [];
  const messages: ChatMessage[] = [];
  for (const item of list) {
    const message = asRecord(item);
    const type = String(message.type ?? "");
    const time = asRecord(message.time);
    if (type === "user") {
      const rawText = String(message.text ?? "");
      messages.push({
        id: String(message.id ?? cryptoRandom()),
        role: "user",
        text: stripAttachmentContext(rawText),
        createdAt: Number(time.created ?? Date.now()),
        attachments: parseAttachmentContext(rawText).map((item) => ({
          name: item.name,
          path: item.path,
          mime: item.mime,
          kind: item.kind,
          size: item.size,
        })),
      });
      continue;
    }
    if (type === "assistant") {
      const content = Array.isArray(message.content) ? message.content : [];
      const parts: ChatPart[] = [];
      const texts: string[] = [];
      for (const part of content) {
        const chunk = asRecord(part);
        if (chunk.type === "text" && typeof chunk.text === "string") {
          parts.push({ type: "text", text: chunk.text });
          texts.push(chunk.text);
        } else if (chunk.type === "reasoning" && typeof chunk.text === "string") {
          parts.push({ type: "reasoning", text: chunk.text });
        } else if (chunk.type === "tool") {
          const tool = toolFromUnknown(chunk);
          if (tool) parts.push({ type: "tool", tool });
        }
      }
      messages.push({
        id: String(message.id ?? cryptoRandom()),
        role: "assistant",
        text: texts.join("\n\n"),
        createdAt: Number(time.created ?? Date.now()),
        parts,
      });
    }
  }
  return messages;
}

export function normalizePermission(raw: unknown): PermissionCard | undefined {
  const permission = asRecord(raw);
  const id = String(permission.id ?? "");
  const sessionID = String(permission.sessionID ?? "");
  if (!id || !sessionID) return undefined;
  return {
    id,
    sessionID,
    action: String(permission.action ?? "ask"),
    resources: Array.isArray(permission.resources) ? permission.resources.map(String) : [],
    message: permission.message ? String(permission.message) : undefined,
    save: Array.isArray(permission.save) ? permission.save.map(String) : undefined,
  };
}

export function normalizeOpenCodeEvent(raw: unknown): BridgeEvent[] {
  const event = asRecord(raw);
  const type = String(event.type ?? "");
  const data = asRecord(event.data);
  const sessionID = String(data.sessionID ?? data.sessionId ?? "");

  if (type === "server.connected") return [{ type: "connected" }];
  if (!type) return [];

  if (type === "session.text.started") {
    return sessionID ? [{ type: "session.status", sessionID, status: "running" }] : [];
  }
  if (type === "session.text.delta") {
    return [{ type: "text.delta", sessionID, messageID: stringOrUndef(data.assistantMessageID), delta: String(data.delta ?? "") }];
  }
  if (type === "session.text.ended") {
    return [{ type: "text.ended", sessionID, messageID: stringOrUndef(data.assistantMessageID), text: stringOrUndef(data.text) }];
  }
  if (type === "session.reasoning.started") {
    return sessionID ? [{ type: "session.status", sessionID, status: "running" }] : [];
  }
  if (type === "session.reasoning.delta") {
    return [
      {
        type: "reasoning.delta",
        sessionID,
        messageID: stringOrUndef(data.assistantMessageID),
        delta: String(data.delta ?? ""),
      },
    ];
  }
  if (type === "session.reasoning.ended") {
    return [];
  }
  if (type === "session.tool.called" || type === "session.tool.input.started") {
    const tool = toolFromUnknown({
      id: data.callID ?? data.id,
      name: data.name ?? data.tool,
      state: { status: "running", input: data.input ?? data },
    });
    return tool && sessionID ? [{ type: "tool", sessionID, tool }] : [];
  }
  if (type === "session.tool.progress") {
    const tool = toolFromUnknown({
      id: data.callID ?? data.id,
      name: data.name ?? data.tool ?? "tool",
      state: { status: "running", input: data.input ?? {} },
      content: data.content ?? data.output,
    });
    return tool && sessionID ? [{ type: "tool", sessionID, tool }] : [];
  }
  if (type === "session.tool.success") {
    const tool = toolFromUnknown({
      id: data.callID ?? data.id,
      name: data.name ?? data.tool ?? "tool",
      state: { status: "completed", input: data.input ?? {}, content: data.content },
    });
    return tool && sessionID ? [{ type: "tool", sessionID, tool }] : [];
  }
  if (type === "session.tool.failed") {
    const tool = toolFromUnknown({
      id: data.callID ?? data.id,
      name: data.name ?? data.tool ?? "tool",
      state: { status: "error", input: data.input ?? {}, content: data.content ?? data.error },
    });
    return tool && sessionID ? [{ type: "tool", sessionID, tool }] : [];
  }
  if (type === "permission.asked") {
    const permission = normalizePermission(data);
    return permission ? [{ type: "permission.asked", sessionID: permission.sessionID, permission }] : [];
  }
  if (type === "permission.replied") {
    return [
      {
        type: "permission.replied",
        sessionID,
        requestID: String(data.requestID ?? data.id ?? ""),
        decision: stringOrUndef(data.reply ?? data.decision),
      },
    ];
  }
  if (type === "session.execution.started") {
    return [
      { type: "execution", sessionID, state: "started" },
      { type: "session.status", sessionID, status: "running" },
    ];
  }
  if (type === "session.execution.succeeded" || type === "session.idle") {
    return [
      { type: "execution", sessionID, state: "succeeded" },
      { type: "session.status", sessionID, status: "completed" },
    ];
  }
  if (type === "session.execution.failed") {
    const error = errorText(data.error ?? data.message) ?? "OpenCode execution failed.";
    return [
      { type: "execution", sessionID, state: "failed", error },
      { type: "session.status", sessionID, status: "failed" },
      { type: "error", sessionID, message: error },
    ];
  }
  if (type === "session.execution.interrupted") {
    return [
      { type: "execution", sessionID, state: "interrupted" },
      { type: "session.status", sessionID, status: "idle" },
    ];
  }
  if (type === "session.step.failed" || type === "session.compaction.failed" || type === "session.error") {
    const error = errorText(data.error ?? data.message) ?? `OpenCode reported ${type}.`;
    if (isInterruptedStepError(data.error ?? data.message, error)) return [];
    return [{ type: "error", sessionID: sessionID || undefined, message: error }];
  }
  if (type === "session.retry.scheduled") {
    const attempt = typeof data.attempt === "number" ? data.attempt : undefined;
    const detail = errorText(data.message ?? data.error) ?? "The model request is being retried.";
    const message = attempt ? `OpenCode retry ${attempt}: ${detail}` : `OpenCode retry: ${detail}`;
    return [
      { type: "error", sessionID: sessionID || undefined, message },
      ...(sessionID ? [{ type: "session.status" as const, sessionID, status: "running" as const }] : []),
    ];
  }
  if (type === "session.status") {
    const status = asRecord(data.status);
    const kind = String(status.type ?? data.status ?? "");
    if (kind === "busy" || kind === "running") {
      return [{ type: "session.status", sessionID, status: "running" }];
    }
    if (kind === "idle") {
      return [{ type: "session.status", sessionID, status: "idle" }];
    }
    if (kind === "retry") {
      const detail = errorText(status.message ?? data.message) ?? "The model request is being retried.";
      return [
        { type: "error", sessionID: sessionID || undefined, message: `OpenCode retry: ${detail}` },
        { type: "session.status", sessionID, status: "running" },
      ];
    }
  }
  return [];
}

export function parseSseChunk(buffer: string): { events: unknown[]; rest: string } {
  const events: unknown[] = [];
  const parts = buffer.split("\n\n");
  const rest = parts.pop() ?? "";
  for (const part of parts) {
    const dataLines = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());
    if (!dataLines.length) continue;
    const payload = dataLines.join("\n");
    try {
      events.push(JSON.parse(payload));
    } catch {
      // Ignore malformed frames; OpenCode may send comments or keep-alives.
    }
  }
  return { events, rest };
}

function stringOrUndef(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function errorText(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (value && typeof value === "object") {
    const record = asRecord(value);
    return stringOrUndef(record.message) ?? stringOrUndef(record.name) ?? stringOrUndef(record.error);
  }
  return undefined;
}

function isInterruptedStepError(raw: unknown, message: string): boolean {
  if (/step interrupted|tool execution interrupted/i.test(message)) return true;
  if (!raw || typeof raw !== "object") return false;
  const record = asRecord(raw);
  return String(record.type ?? "") === "aborted";
}

function cryptoRandom(): string {
  return `msg_${Math.random().toString(36).slice(2, 10)}`;
}
