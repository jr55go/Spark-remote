import fs from "node:fs/promises";
import os from "node:os";
import type { BridgeConfig } from "./config.js";
import type { HealthReport, LoadedOllamaModel, MemoryStats, RuntimeHealth } from "./types.js";
import { OpenCodeClient, OpenCodeError, opencodeHint, unwrapData } from "./opencode.js";

async function probeJson(url: string, timeoutMs = 2500): Promise<{ ok: boolean; json?: unknown; error?: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const text = await response.text();
    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }
    if (!response.ok) {
      return { ok: false, error: `HTTP ${response.status}` };
    }
    return { ok: true, json };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}

async function probeVllm(base: string): Promise<RuntimeHealth> {
  const health = await probeJson(`${base}/health`);
  const models = await probeJson(`${base}/v1/models`);
  const reachable = health.ok || models.ok;
  const ids = extractModelIds(models.json);
  return {
    reachable,
    url: base,
    models: ids,
    error: reachable ? undefined : health.error || models.error,
  };
}

async function probeOllama(base: string): Promise<RuntimeHealth> {
  const [tags, running] = await Promise.all([
    probeJson(`${base}/api/tags`),
    probeJson(`${base}/api/ps`, 2000),
  ]);
  const ids = extractOllamaModels(tags.json);
  return {
    reachable: tags.ok,
    url: base,
    models: ids,
    loaded: running.ok ? parseOllamaPs(running.json) : [],
    error: tags.ok ? undefined : tags.error,
  };
}

function extractModelIds(payload: unknown): string[] | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const data = (payload as { data?: Array<{ id?: string }> }).data;
  if (!Array.isArray(data)) return undefined;
  return data.map((item) => item.id).filter((id): id is string => Boolean(id));
}

function extractOllamaModels(payload: unknown): string[] | undefined {
  if (!payload || typeof payload !== "object") return undefined;
  const models = (payload as { models?: Array<{ name?: string }> }).models;
  if (!Array.isArray(models)) return undefined;
  return models.map((item) => item.name).filter((id): id is string => Boolean(id));
}

export function parseOllamaPs(payload: unknown): LoadedOllamaModel[] {
  if (!payload || typeof payload !== "object") return [];
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const loaded: LoadedOllamaModel[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const model = item as Record<string, unknown>;
    const name = String(model.name ?? model.model ?? "").trim();
    if (!name) continue;
    const sizeBytes = asFiniteNumber(model.size) ?? 0;
    const sizeVramBytes = asFiniteNumber(model.size_vram ?? model.sizeVram);
    const expiresAt = typeof model.expires_at === "string" && model.expires_at ? model.expires_at : undefined;
    loaded.push({
      name,
      sizeBytes,
      ...(sizeVramBytes !== undefined ? { sizeVramBytes } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    });
  }
  return loaded;
}

export function parseMeminfo(text: string): MemoryStats | undefined {
  const totalKb = readMeminfoKb(text, "MemTotal");
  if (totalKb === undefined) return undefined;
  const availableKb = readMeminfoKb(text, "MemAvailable") ?? readMeminfoKb(text, "MemFree");
  if (availableKb === undefined) return undefined;
  return memoryFromBytes(totalKb * 1024, availableKb * 1024);
}

export async function readMemoryStats(
  readFile: (path: string) => Promise<string> = (path) => fs.readFile(path, "utf8"),
): Promise<MemoryStats> {
  try {
    const parsed = parseMeminfo(await readFile("/proc/meminfo"));
    if (parsed) return parsed;
  } catch {
    // Fall through to the portable Node APIs on non-Linux hosts.
  }
  return memoryFromBytes(os.totalmem(), os.freemem());
}

function memoryFromBytes(totalBytes: number, availableBytes: number): MemoryStats {
  const total = Math.max(0, totalBytes);
  const available = Math.min(total, Math.max(0, availableBytes));
  const usedBytes = Math.max(0, total - available);
  return {
    totalBytes: total,
    usedBytes,
    availableBytes: available,
    usedPercent: total ? Math.round((usedBytes / total) * 1000) / 10 : 0,
  };
}

function readMeminfoKb(text: string, key: string): number | undefined {
  const match = text.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
  if (!match) return undefined;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
}

export async function buildHealth(config: BridgeConfig, client: OpenCodeClient): Promise<HealthReport> {
  const [opencode, vllm, ollama, memory] = await Promise.all([
    probeOpenCode(config, client),
    probeVllm(config.vllmUrl),
    probeOllama(config.ollamaUrl),
    readMemoryStats(),
  ]);

  return {
    ok: true,
    bridge: {
      ok: true,
      version: config.version,
      host: config.host,
      port: config.port,
      authRequired: Boolean(config.token),
    },
    opencode,
    memory,
    vllm,
    ollama,
  };
}

async function probeOpenCode(config: BridgeConfig, client: OpenCodeClient) {
  try {
    const info = unwrapData<{ version?: string }>(await client.request("GET", "/api/info", { timeoutMs: 2500 }));
    return {
      reachable: true,
      url: config.opencodeUrl,
      version: info?.version,
    };
  } catch (error) {
    const hint = error instanceof OpenCodeError ? error.hint ?? opencodeHint(config) : opencodeHint(config);
    return {
      reachable: false,
      url: config.opencodeUrl,
      error: error instanceof Error ? error.message : "unreachable",
      hint,
    };
  }
}
