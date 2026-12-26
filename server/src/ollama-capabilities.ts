import type { ModelInfo } from "./types.js";

export const OLLAMA_CAPABILITY_TTL_MS = 60_000;

export interface OllamaShowInfo {
  name: string;
  capabilities: string[];
  supportsTools?: boolean;
}

interface CacheEntry {
  expiresAt: number;
  value: OllamaShowInfo;
}

const cache = new Map<string, CacheEntry>();

export function clearOllamaCapabilityCache() {
  cache.clear();
}

export function parseOllamaShow(name: string, payload: unknown): OllamaShowInfo {
  const capabilities = extractCapabilities(payload);
  return {
    name,
    capabilities,
    ...(capabilities.length ? { supportsTools: capabilities.includes("tools") } : {}),
  };
}

export function looksLikeNonToolModel(model: { id?: string; name?: string; modelID?: string }): boolean {
  const hay = `${model.id ?? ""} ${model.modelID ?? ""} ${model.name ?? ""}`.toLowerCase();
  return hay.includes("deepseek-r1") || hay.includes("deepseek-r1:");
}

export function modelSupportsTools(model: {
  id?: string;
  name?: string;
  modelID?: string;
  supportsTools?: boolean;
}): boolean {
  if (model.supportsTools === false) return false;
  if (model.supportsTools === true) return true;
  return !looksLikeNonToolModel(model);
}

export async function inspectOllamaModel(
  base: string,
  name: string,
  now = Date.now(),
): Promise<OllamaShowInfo> {
  const key = `${base}::${name}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > now) return cached.value;

  const payload = await postShow(base, name);
  const value = payload ? parseOllamaShow(name, payload) : { name, capabilities: [] };
  cache.set(key, { expiresAt: now + OLLAMA_CAPABILITY_TTL_MS, value });
  return value;
}

export async function annotateModelsWithToolSupport(
  models: ModelInfo[],
  ollamaUrl: string,
): Promise<ModelInfo[]> {
  const ollamaModels = models.filter((model) => model.providerID === "ollama");
  const inspections = await Promise.all(
    ollamaModels.map(async (model) => {
      const info = await inspectOllamaModel(ollamaUrl, model.id || model.modelID || model.name);
      return [modelKey(model), info] as const;
    }),
  );
  const byKey = new Map(inspections);

  return models.map((model) => {
    if (model.providerID !== "ollama") return model;
    const info = byKey.get(modelKey(model));
    if (!info || info.supportsTools === undefined) {
      return looksLikeNonToolModel(model) ? { ...model, supportsTools: false } : model;
    }
    return { ...model, supportsTools: info.supportsTools };
  });
}

function modelKey(model: ModelInfo): string {
  return `${model.providerID}/${model.id}`;
}

function extractCapabilities(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  const raw = record.capabilities ?? record.capability;
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => String(item).toLowerCase()).filter(Boolean);
}

async function postShow(base: string, name: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/api/show`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ name, model: name }),
      signal: controller.signal,
    });
    if (!response.ok) return undefined;
    return await response.json();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
