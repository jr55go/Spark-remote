import type {
  AutomationInfo,
  AutomationWrite,
  ChatAttachment,
  ChatMessage,
  FolderListing,
  HealthReport,
  ModelInfo,
  ModelRef,
  ModelSyncResult,
  PermissionCard,
  SessionInfo,
  SettingsState,
  FilePreviewPayload,
  SkillInfo,
  TerminalChunk,
  TerminalState,
  WorkspaceFile,
} from "./types";

export class ApiError extends Error {
  status: number;
  hint?: string;
  constructor(message: string, status: number, hint?: string) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

export function apiBase(settings: SettingsState): string {
  return settings.bridgeUrl.replace(/\/$/, "");
}

function headers(settings: SettingsState, extra: Record<string, string> = {}): HeadersInit {
  const result: Record<string, string> = { accept: "application/json", ...extra };
  if (settings.token) result.authorization = `Bearer ${settings.token}`;
  return result;
}

async function request<T>(settings: SettingsState, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiBase(settings)}${path}`, {
    ...init,
    headers: {
      ...headers(settings, init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
  const text = await response.text();
  const json = text ? safeJson(text) : undefined;
  if (!response.ok) {
    const message =
      json && typeof json === "object" && "message" in json
        ? String((json as { message: unknown }).message)
        : `Request failed (${response.status})`;
    const hint =
      json && typeof json === "object" && "hint" in json ? String((json as { hint: unknown }).hint) : undefined;
    throw new ApiError(message, response.status, hint);
  }
  return json as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}

export const api = {
  health: (settings: SettingsState) => request<HealthReport>(settings, "/api/health"),
  models: (settings: SettingsState) => request<{ models: ModelInfo[] }>(settings, "/api/models"),
  syncModels: (settings: SettingsState) =>
    request<ModelSyncResult>(settings, "/api/models/sync", { method: "POST", body: "{}" }),
  sessions: (settings: SettingsState) => request<{ sessions: SessionInfo[] }>(settings, "/api/sessions"),
  createSession: (
    settings: SettingsState,
    body: { directory: string; title?: string; mode: "plan" | "build"; model?: ModelRef },
  ) =>
    request<{ session: SessionInfo }>(settings, "/api/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  messages: (settings: SettingsState, id: string) =>
    request<{ messages: ChatMessage[] }>(settings, `/api/sessions/${id}/messages`),
  prompt: (
    settings: SettingsState,
    id: string,
    body: { text: string; mode: "plan" | "build"; model?: ModelRef; interrupt?: boolean; attachmentIds?: string[] },
  ) =>
    request<{
      ok: true;
      aborted?: boolean;
      routed?: { providerID: string; id: string; category: string; reason: string };
      attachments?: ChatAttachment[];
    }>(
      settings,
      `/api/sessions/${id}/prompt`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
  abort: (settings: SettingsState, id: string) =>
    request<{ ok: true; aborted: true }>(settings, `/api/sessions/${id}/abort`, { method: "POST", body: "{}" }),
  interrupt: (settings: SettingsState, id: string) =>
    request<{ ok: true; aborted?: boolean }>(settings, `/api/sessions/${id}/interrupt`, { method: "POST", body: "{}" }),
  setMode: (settings: SettingsState, id: string, mode: "plan" | "build") =>
    request<{ ok: true }>(settings, `/api/sessions/${id}/mode`, {
      method: "POST",
      body: JSON.stringify({ mode }),
    }),
  setModel: (settings: SettingsState, id: string, model: ModelRef) =>
    request<{ ok: true }>(settings, `/api/sessions/${id}/model`, {
      method: "POST",
      body: JSON.stringify({ model }),
    }),
  permissions: (settings: SettingsState, id: string) =>
    request<{ permissions: PermissionCard[] }>(settings, `/api/sessions/${id}/permissions`),
  reply: (settings: SettingsState, id: string, requestId: string, decision: "once" | "always" | "reject") =>
    request<{ ok: true }>(settings, `/api/sessions/${id}/permissions/${requestId}`, {
      method: "POST",
      body: JSON.stringify({ decision }),
    }),
  folders: (settings: SettingsState, path?: string) =>
    request<FolderListing>(settings, `/api/folders${path ? `?path=${encodeURIComponent(path)}` : ""}`),
  skills: (settings: SettingsState, directory?: string) =>
    request<{ skills: SkillInfo[]; catalogs: string[]; sources: string[] }>(
      settings,
      `/api/skills${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
    ),
  installSkillPack: (settings: SettingsState, overwrite = false) =>
    request<{
      installed: string[];
      updated: string[];
      skipped: string[];
      targetDir: string;
      overwrite: boolean;
    }>(settings, "/api/skills/install-pack", {
      method: "POST",
      body: JSON.stringify({ overwrite }),
    }),
  catalogs: (settings: SettingsState) => request<{ catalogs: string[]; path: string }>(settings, "/api/skills/catalogs"),
  addCatalog: (settings: SettingsState, url: string) =>
    request<{ catalogs: string[]; path: string }>(settings, "/api/skills/catalogs", {
      method: "POST",
      body: JSON.stringify({ url }),
    }),
  removeCatalog: (settings: SettingsState, url: string) =>
    request<{ catalogs: string[]; path: string }>(settings, "/api/skills/catalogs", {
      method: "DELETE",
      body: JSON.stringify({ url }),
    }),
  automations: (settings: SettingsState, directory?: string) =>
    request<{ automations: AutomationInfo[]; via: "rest" | "fallback" }>(
      settings,
      `/api/automations${directory ? `?directory=${encodeURIComponent(directory)}` : ""}`,
    ),
  createAutomation: (settings: SettingsState, body: AutomationWrite & { sessionID?: string; directory?: string }) =>
    request<{ automation?: AutomationInfo; via: "rest" | "fallback" }>(settings, "/api/automations", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  pauseAutomation: (settings: SettingsState, id: string, body: { sessionID?: string; directory?: string } = {}) =>
    request<{ automation?: AutomationInfo; via: "rest" | "fallback" }>(settings, `/api/automations/${id}/pause`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resumeAutomation: (settings: SettingsState, id: string, body: { sessionID?: string; directory?: string } = {}) =>
    request<{ automation?: AutomationInfo; via: "rest" | "fallback" }>(settings, `/api/automations/${id}/resume`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  deleteAutomation: (settings: SettingsState, id: string) =>
    request<{ via: "rest" | "fallback" }>(settings, `/api/automations/${id}`, { method: "DELETE" }),
  eventsUrl: (settings: SettingsState) => {
    const url = new URL(`${apiBase(settings) || window.location.origin}/api/events`, window.location.origin);
    if (settings.token) url.searchParams.set("token", settings.token);
    return url.toString();
  },
  mediaUrl: (settings: SettingsState, absPath: string) => {
    const url = new URL(`${apiBase(settings) || window.location.origin}/api/media`, window.location.origin);
    url.searchParams.set("path", absPath);
    if (settings.token) url.searchParams.set("token", settings.token);
    return url.toString();
  },
  fileUrl: (settings: SettingsState, absPath: string, download = false, directory?: string) => {
    const url = new URL(`${apiBase(settings) || window.location.origin}/api/files`, window.location.origin);
    url.searchParams.set("path", absPath);
    if (download) url.searchParams.set("download", "1");
    if (directory) url.searchParams.set("directory", directory);
    if (settings.token) url.searchParams.set("token", settings.token);
    return url.toString();
  },
  filePreview: (settings: SettingsState, absPath: string, directory?: string) => {
    const params = new URLSearchParams({ path: absPath });
    if (directory) params.set("directory", directory);
    return request<FilePreviewPayload>(settings, `/api/files/preview?${params.toString()}`);
  },
  workspaceFiles: (settings: SettingsState, directory?: string, sessionID?: string) => {
    const params = new URLSearchParams();
    if (directory) params.set("directory", directory);
    if (sessionID) params.set("sessionID", sessionID);
    const query = params.toString();
    return request<{ directory: string; files: WorkspaceFile[] }>(
      settings,
      `/api/workspace/files${query ? `?${query}` : ""}`,
    );
  },
  terminalState: (settings: SettingsState, terminalId: string, directory?: string) => {
    const params = new URLSearchParams({ terminalId });
    if (directory) params.set("directory", directory);
    return request<TerminalState>(settings, `/api/terminal?${params.toString()}`);
  },
  cancelTerminal: (settings: SettingsState, terminalId: string, runId?: string) =>
    request<{ ok: true; cancelled: boolean }>(settings, "/api/terminal/cancel", {
      method: "POST",
      body: JSON.stringify({ terminalId, runId }),
    }),
  runTerminal: async (
    settings: SettingsState,
    body: { terminalId: string; command: string; cwd?: string; directory?: string },
    onChunk: (chunk: TerminalChunk) => void,
    signal?: AbortSignal,
  ) => {
    const response = await fetch(`${apiBase(settings)}/api/terminal/exec`, {
      method: "POST",
      headers: headers(settings, { "content-type": "application/json", accept: "application/x-ndjson" }),
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      const text = await response.text();
      const json = text ? safeJson(text) : undefined;
      const message =
        json && typeof json === "object" && "message" in json
          ? String((json as { message: unknown }).message)
          : `Request failed (${response.status})`;
      throw new ApiError(message, response.status);
    }
    if (!response.body) return;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        onChunk(JSON.parse(line) as TerminalChunk);
      }
      if (done) break;
    }
    if (buffer.trim()) onChunk(JSON.parse(buffer) as TerminalChunk);
  },
  uploadUrl: (settings: SettingsState, sessionId: string, uploadId: string) => {
    const url = new URL(
      `${apiBase(settings) || window.location.origin}/api/sessions/${sessionId}/uploads/${uploadId}`,
      window.location.origin,
    );
    if (settings.token) url.searchParams.set("token", settings.token);
    return url.toString();
  },
  upload: async (settings: SettingsState, sessionId: string, file: File) => {
    const url = `${apiBase(settings)}/api/sessions/${sessionId}/uploads?filename=${encodeURIComponent(file.name)}`;
    const headers: Record<string, string> = {
      accept: "application/json",
      "content-type": file.type || "application/octet-stream",
      "x-filename": encodeURIComponent(file.name),
    };
    if (settings.token) headers.authorization = `Bearer ${settings.token}`;
    const response = await fetch(url, { method: "POST", headers, body: file });
    const text = await response.text();
    const json = text ? safeJson(text) : undefined;
    if (!response.ok) {
      const message =
        json && typeof json === "object" && "message" in json
          ? String((json as { message: unknown }).message)
          : `Upload failed (${response.status})`;
      throw new ApiError(message, response.status);
    }
    return json as { upload: ChatAttachment & { id: string; path: string } };
  },
  renameSession: (settings: SettingsState, id: string, title: string) =>
    request<{ ok: true }>(settings, `/api/sessions/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),
  deleteSession: (settings: SettingsState, id: string) =>
    request<{ ok: true }>(settings, `/api/sessions/${id}`, { method: "DELETE" }),
  sessionUploads: (settings: SettingsState, id: string) =>
    request<{ uploads: ChatAttachment[] }>(settings, `/api/sessions/${id}/uploads`),
};
