import type { BridgeConfig } from "./config.js";
import type { HealthReport, RuntimeHealth } from "./types.js";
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
  const tags = await probeJson(`${base}/api/tags`);
  const ids = extractOllamaModels(tags.json);
  return {
    reachable: tags.ok,
    url: base,
    models: ids,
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

export async function buildHealth(config: BridgeConfig, client: OpenCodeClient): Promise<HealthReport> {
  const [opencode, vllm, ollama] = await Promise.all([
    probeOpenCode(config, client),
    probeVllm(config.vllmUrl),
    probeOllama(config.ollamaUrl),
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
