import type { ModelInfo } from "./types.js";

export const OLLAMA_CAPABILITY_TTL_MS = 60_000;

export interface OllamaShowInfo {
  name: string;
  capabilities: string[];
  families: string[];
  supportsTools?: boolean;
  supportsVision?: boolean;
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
  const families = extractFamilies(payload);
  const vision = capabilities.includes("vision") || families.some((family) => /clip|mllama|vision/.test(family));
  return {
    name,
    capabilities,
    families,
    ...(capabilities.length ? { supportsTools: capabilities.includes("tools") } : {}),
    ...(capabilities.length || families.length ? { supportsVision: vision || looksLikeVisionModel({ id: name, name }) } : {}),
  };
}

export function looksLikeVisionModel(model: { id?: string; name?: string; modelID?: string }): boolean {
  const hay = `${model.id ?? ""} ${model.modelID ?? ""} ${model.name ?? ""}`.toLowerCase();
  return /llava|bakllava|moondream|minicpm-v|qwen2(\.5)?-vl|qwen3-vl|llama3\.2-vision|gemma3|gemma4|gemma-4|gemma 4|vision/.test(
    hay,
  );
}

export function modelSupportsVision(model: {
  id?: string;
  name?: string;
  modelID?: string;
  supportsVision?: boolean;
}): boolean {
  if (model.supportsVision === true) return true;
  if (model.supportsVision === false) return false;
  return looksLikeVisionModel(model);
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
  const value = payload ? parseOllamaShow(name, payload) : { name, capabilities: [], families: [] };
  cache.set(key, { expiresAt: now + OLLAMA_CAPABILITY_TTL_MS, value });
  return value;
}

export async function annotateModelsWithToolSupport(
  models: ModelInfo[],
  ollamaUrl: string,
): Promise<ModelInfo[]> {
  return annotateModelsWithCapabilities(models, ollamaUrl);
}

export async function annotateModelsWithCapabilities(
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
    if (model.providerID !== "ollama") {
      return looksLikeVisionModel(model) ? { ...model, supportsVision: true } : model;
    }
    const info = byKey.get(modelKey(model));
    const supportsTools =
      info?.supportsTools ?? (looksLikeNonToolModel(model) ? false : model.supportsTools);
    const supportsVision = info?.supportsVision ?? looksLikeVisionModel(model);
    return {
      ...model,
      ...(supportsTools === undefined ? {} : { supportsTools }),
      supportsVision,
    };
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

function extractFamilies(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  const details = record.details && typeof record.details === "object" ? (record.details as Record<string, unknown>) : {};
  const raw = details.families ?? record.families ?? details.family ?? record.family;
  if (Array.isArray(raw)) return raw.map((item) => String(item).toLowerCase()).filter(Boolean);
  if (typeof raw === "string" && raw.trim()) return [raw.trim().toLowerCase()];
  return [];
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
