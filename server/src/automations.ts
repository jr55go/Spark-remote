import { asRecord } from "./normalize.js";
import { OpenCodeClient, OpenCodeError, unwrapData } from "./opencode.js";
import type { AutomationInfo, AutomationWrite } from "./types.js";

export class AutomationFallbackStore {
  private items = new Map<string, AutomationInfo>();

  list(): AutomationInfo[] {
    return [...this.items.values()];
  }

  create(input: AutomationWrite, directory?: string, sessionID?: string): AutomationInfo {
    const automation: AutomationInfo = {
      id: `atm_${Math.random().toString(36).slice(2, 10)}`,
      name: input.name,
      description: input.description,
      status: "active",
      directory,
      sessionID,
      trigger: triggerFromWrite(input),
      action: actionFromWrite(input),
      runCount: 0,
    };
    this.items.set(automation.id, automation);
    return automation;
  }

  setStatus(id: string, status: AutomationInfo["status"]): AutomationInfo | undefined {
    const current = this.items.get(id);
    if (!current) return undefined;
    const next = { ...current, status };
    this.items.set(id, next);
    return next;
  }

  delete(id: string): boolean {
    return this.items.delete(id);
  }
}

export function normalizeAutomation(raw: unknown): AutomationInfo | undefined {
  const item = asRecord(raw);
  const id = String(item.id ?? "");
  if (!id) return undefined;
  const trigger = asRecord(item.trigger);
  const action = asRecord(item.action);
  return {
    id,
    name: String(item.name ?? id),
    description: item.description ? String(item.description) : undefined,
    status: normalizeStatus(item.status),
    directory: item.directory ? String(item.directory) : undefined,
    sessionID: item.sessionID ? String(item.sessionID) : undefined,
    trigger: {
      type: normalizeTrigger(trigger.type),
      cron: trigger.cron ? String(trigger.cron) : undefined,
      every: trigger.every ? String(trigger.every) : undefined,
      at: trigger.at ? String(trigger.at) : undefined,
      tz: trigger.tz ? String(trigger.tz) : item.tz ? String(item.tz) : undefined,
    },
    action: {
      type: action.type === "shell" ? "shell" : "prompt",
      prompt: action.prompt ? String(action.prompt) : undefined,
      command: action.command ? String(action.command) : undefined,
    },
    lastRunAt: typeof item.lastRunAt === "number" ? item.lastRunAt : undefined,
    nextDueAt: typeof item.nextDueAt === "number" ? item.nextDueAt : undefined,
    lastOutcome: item.lastOutcome ? String(item.lastOutcome) : undefined,
    runCount: typeof item.runCount === "number" ? item.runCount : 0,
  };
}

export function toCreatePayload(input: AutomationWrite, sessionID?: string, directory?: string) {
  return {
    name: input.name,
    trigger: triggerFromWrite(input),
    action: actionFromWrite(input),
    sessionID,
    directory,
  };
}

export function parseAutomationWrite(body: unknown): AutomationWrite {
  const input = asRecord(body);
  const name = String(input.name ?? "").trim();
  const scheduleType = input.scheduleType === "interval" || input.scheduleType === "once" ? input.scheduleType : "cron";
  const schedule = String(input.schedule ?? "").trim();
  const actionType = input.actionType === "shell" ? "shell" : "prompt";
  const action = String(input.action ?? "").trim();
  if (!name) throw Object.assign(new Error("name is required"), { status: 400 });
  if (!schedule) throw Object.assign(new Error("schedule is required"), { status: 400 });
  if (!action) throw Object.assign(new Error("action is required"), { status: 400 });
  if (scheduleType === "cron" && schedule.split(/\s+/).length < 5) {
    throw Object.assign(new Error("cron schedule needs at least 5 fields"), { status: 400 });
  }
  return {
    name,
    description: input.description ? String(input.description).trim() : undefined,
    scheduleType,
    schedule,
    actionType,
    action,
    tz: input.tz ? String(input.tz) : undefined,
  };
}

export async function listAutomations(
  client: OpenCodeClient,
  fallback: AutomationFallbackStore,
  directory?: string,
): Promise<{ automations: AutomationInfo[]; via: "rest" | "fallback" }> {
  try {
    const payload = await client.request<unknown>("GET", "/api/experimental/automation", {
      query: directory ? { directory } : undefined,
    });
    const list = unwrapData<unknown[]>(payload) ?? [];
    return { automations: list.map(normalizeAutomation).filter((item): item is AutomationInfo => Boolean(item)), via: "rest" };
  } catch (error) {
    if (!shouldFallback(error)) throw error;
    return { automations: fallback.list(), via: "fallback" };
  }
}

export async function createAutomation(
  client: OpenCodeClient,
  fallback: AutomationFallbackStore,
  input: AutomationWrite,
  sessionID?: string,
  directory?: string,
): Promise<{ automation?: AutomationInfo; via: "rest" | "fallback" }> {
  try {
    const payload = await client.request<unknown>("POST", "/api/experimental/automation", {
      body: toCreatePayload(input, sessionID, directory),
    });
    return { automation: normalizeAutomation(unwrapData(payload)), via: "rest" };
  } catch (error) {
    if (!shouldFallback(error)) throw error;
    await runAutomationCommand(client, sessionID, directory, fallbackCreateText(input));
    return { automation: fallback.create(input, directory, sessionID), via: "fallback" };
  }
}

export async function mutateAutomation(
  client: OpenCodeClient,
  fallback: AutomationFallbackStore,
  id: string,
  action: "pause" | "resume" | "delete",
  sessionID?: string,
  directory?: string,
): Promise<{ automation?: AutomationInfo; via: "rest" | "fallback" }> {
  try {
    if (action === "delete") {
      await client.request("DELETE", `/api/experimental/automation/${encodeURIComponent(id)}`);
      return { via: "rest" };
    }
    const payload = await client.request<unknown>(
      "POST",
      `/api/experimental/automation/${encodeURIComponent(id)}/${action}`,
      { body: {} },
    );
    return { automation: normalizeAutomation(unwrapData(payload)), via: "rest" };
  } catch (error) {
    if (!shouldFallback(error)) throw error;
    await runAutomationCommand(client, sessionID, directory, `${action} ${id}`);
    if (action === "delete") {
      fallback.delete(id);
      return { via: "fallback" };
    }
    return { automation: fallback.setStatus(id, action === "pause" ? "paused" : "active"), via: "fallback" };
  }
}

function triggerFromWrite(input: AutomationWrite): AutomationInfo["trigger"] {
  if (input.scheduleType === "interval") return { type: "every", every: input.schedule, tz: input.tz };
  if (input.scheduleType === "once") return { type: "at", at: input.schedule, tz: input.tz };
  return { type: "cron", cron: input.schedule, tz: input.tz };
}

function actionFromWrite(input: AutomationWrite): AutomationInfo["action"] {
  if (input.actionType === "shell") return { type: "shell", command: input.action };
  return { type: "prompt", prompt: input.action };
}

async function runAutomationCommand(
  client: OpenCodeClient,
  sessionID: string | undefined,
  directory: string | undefined,
  text: string,
) {
  const id = sessionID || (await ensureSession(client, directory));
  await client.request("POST", `/api/session/${encodeURIComponent(id)}/command`, {
    body: { name: "automation", text },
  });
}

async function ensureSession(client: OpenCodeClient, directory?: string): Promise<string> {
  const created = unwrapData<{ id?: string }>(
    await client.request("POST", "/api/session", {
      body: {
        title: "Spark Remote automations",
        location: directory ? { directory } : undefined,
      },
    }),
  );
  if (!created?.id) {
    throw new OpenCodeError("Could not create a session for the /automation fallback.", 502);
  }
  return created.id;
}

function fallbackCreateText(input: AutomationWrite): string {
  const schedule =
    input.scheduleType === "interval"
      ? `every ${input.schedule}`
      : input.scheduleType === "once"
        ? `at ${input.schedule}`
        : `cron ${input.schedule}`;
  const action = input.actionType === "shell" ? `shell ${input.action}` : `prompt ${input.action}`;
  return `create ${input.name} ${schedule} ${action}`;
}

function shouldFallback(error: unknown): boolean {
  if (!(error instanceof OpenCodeError)) return false;
  return error.status === 403 || error.status === 404 || error.status === 405 || error.status === 501;
}

function normalizeStatus(value: unknown): AutomationInfo["status"] {
  if (value === "paused" || value === "done") return value;
  return "active";
}

function normalizeTrigger(value: unknown): AutomationInfo["trigger"]["type"] {
  if (value === "every" || value === "at" || value === "event") return value;
  return "cron";
}
