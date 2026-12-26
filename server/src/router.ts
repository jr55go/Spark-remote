import type { BridgeConfig } from "./config.js";
import { parseOllamaPs, readMemoryStats } from "./health.js";
import { detectMediaRequest } from "./media-capabilities.js";
import {
  annotateModelsWithCapabilities,
  looksLikeVisionModel,
  modelSupportsTools,
  modelSupportsVision,
} from "./ollama-capabilities.js";
import type { AgentMode, LoadedOllamaModel, ModelInfo } from "./types.js";

export const AUTO_PROVIDER_ID = "auto";
export const AUTO_MODEL_ID = "auto";
export const RAM_HEADROOM_BYTES = 6 * 1024 ** 3;
export const NEMOTRON_MIN_AVAILABLE_BYTES = 95 * 1024 ** 3;
export const SMALL_MODEL_MAX_BYTES = 8 * 1024 ** 3;

const GB = 1024 ** 3;

export type TaskCategory = "coding" | "reasoning" | "quick" | "chat" | "media" | "vision";

export interface RouterModel {
  providerID: string;
  id: string;
  name: string;
  modelID?: string;
  sizeBytes?: number;
  supportsTools?: boolean;
  supportsVision?: boolean;
}

export interface OllamaTagInfo {
  name: string;
  sizeBytes?: number;
}

export interface ChooseAutoModelInput {
  text: string;
  mode: AgentMode;
  models: RouterModel[];
  availableBytes: number;
  loaded?: Array<Pick<LoadedOllamaModel, "name" | "sizeBytes">>;
  tags?: OllamaTagInfo[];
  needsVision?: boolean;
}

export interface AutoModelChoice {
  model: { providerID: string; id: string };
  category: TaskCategory;
  reason: string;
  label: string;
}

export interface AutoRouteContext {
  models: RouterModel[];
  availableBytes: number;
  loaded: LoadedOllamaModel[];
  tags: OllamaTagInfo[];
}

const CODE_INTENT =
  /\b(code|coding|coder|build|fix|debug|script|repo|repository|file|files|terminal|deploy|api|html|css|typescript|javascript|python|bash|compile|refactor|implement|function|component|bug|npm|git|commit|dockerfile|sql|regex|lint|typecheck|unittest|pytest)\b/i;
const CODE_FILE = /\.(ts|tsx|js|jsx|py|sh|bash|css|html|json|go|rs|java|yml|yaml|md)\b/i;
const ACTION_REQUEST =
  /\b(add|make|create|write|change|update|implement|run|install|delete|remove|edit|generate|build|fix|debug|deploy|refactor|rename|move|wire|hook|patch|ship)\b/i;
const REASONING_INTENT =
  /\b(plan|planning|architecture|design|compare|analyze|analyse|strategy|math|proof|prove|why|trade-?offs?|versus|evaluate|assess|reason|reasoning)\b/i;
const HEAVY_REASONING = /\b(maximum|deepest|heavyweight|heaviest|strongest|most powerful)\b/i;
const QUICK_EXACT =
  /^(hi|hello|hey|yo|thanks|thank you|thx|ok|okay|cool|bye|goodbye|good morning|good afternoon|good evening|good night|sup|ping|test|yes|no|yep|nope)[\s!.?]*$/i;
const QUICK_PHRASE = /^(what time is it|how's it going|how are you|you there|got it|sounds good)\??$/i;
const WHY_QUESTION = /^(why\b|why is\b|why are\b|why does\b|why did\b)/i;

export function isAutoModel(model: unknown, autoModel?: unknown): boolean {
  if (autoModel === true) return true;
  if (!model || typeof model !== "object") return false;
  const ref = model as { id?: unknown; providerID?: unknown };
  return String(ref.providerID ?? "") === AUTO_PROVIDER_ID || String(ref.id ?? "") === AUTO_MODEL_ID;
}

export function classifyTask(text: string, mode: AgentMode, needsVision = false): TaskCategory {
  if (needsVision) return "vision";
  const trimmed = text.trim();
  if (!trimmed) return mode === "plan" ? "reasoning" : "coding";

  const words = trimmed.split(/\s+/).filter(Boolean);
  if (detectMediaRequest(trimmed)) return "media";
  const hasCodeIntent = CODE_INTENT.test(trimmed) || CODE_FILE.test(trimmed) || /[{};=<>]/.test(trimmed);
  const isQuick =
    !hasCodeIntent &&
    (QUICK_EXACT.test(trimmed) ||
      QUICK_PHRASE.test(trimmed) ||
      (words.length <= 5 && !REASONING_INTENT.test(trimmed) && !ACTION_REQUEST.test(trimmed)));

  if (isQuick) return "quick";

  if (WHY_QUESTION.test(trimmed) && !/\b(fix|debug|patch|implement)\b/i.test(trimmed)) {
    return "reasoning";
  }

  if (hasCodeIntent || (mode === "build" && ACTION_REQUEST.test(trimmed))) {
    return "coding";
  }

  if (REASONING_INTENT.test(trimmed) || (mode === "plan" && words.length > 5)) {
    return "reasoning";
  }

  return "chat";
}

export function chooseAutoModel(input: ChooseAutoModelInput): AutoModelChoice {
  const enriched = enrichModels(input.models, input.tags ?? [], input.loaded ?? []);
  const toolCapable = enriched.filter((model) => modelSupportsTools(model));
  const models = toolCapable.length ? toolCapable : enriched.filter((model) => model.supportsTools !== false);
  if (!models.length) {
    throw new Error("No tool-capable models are available to route this message.");
  }

  const category = classifyTask(input.text, input.mode, Boolean(input.needsVision));
  const loaded = input.loaded ?? [];
  const availableBytes = Math.max(0, input.availableBytes);
  const visionModels = enriched.filter((model) => modelSupportsVision(model) || looksLikeVisionModel(model));
  const pool = category === "vision" && visionModels.length ? visionModels : models;
  const ranked = rankModels(category, pool, input.text);
  const usable = ranked.filter((model) => canUseModel(model, availableBytes, loaded));
  const preferred = usable[0] ?? smallestFitting(models, availableBytes, loaded) ?? models[0];
  const loadedClose = usable.find((model) => isLoaded(model, loaded) && isCloseLoadedMatch(category, model));
  const picked =
    loadedClose && preferred && !isLoaded(preferred, loaded) && category !== "chat" && category !== "vision"
      ? loadedClose
      : preferred;
  const missingVision = category === "vision" && !visionModels.length;

  return {
    model: { providerID: picked.providerID, id: picked.id },
    category,
    reason: missingVision
      ? "No vision-capable model is installed. Attachments will use extracted text; pull gemma4:31b to let a local model see images."
      : explainChoice({
          category,
          picked,
          preferredTop: ranked[0],
          availableBytes,
          loaded,
        }),
    label: picked.id,
  };
}

export async function loadAutoRouteContext(
  config: BridgeConfig,
  models: ModelInfo[],
): Promise<AutoRouteContext> {
  const [memory, ollama, annotated] = await Promise.all([
    readMemoryStats(),
    readOllamaSnapshot(config.ollamaUrl),
    annotateModelsWithCapabilities(models, config.ollamaUrl),
  ]);
  return {
    models: annotated.map((model) => ({
      providerID: model.providerID,
      id: model.id,
      name: model.name,
      modelID: model.modelID,
      supportsTools: model.supportsTools,
      supportsVision: model.supportsVision,
    })),
    availableBytes: memory.availableBytes,
    loaded: ollama.loaded,
    tags: ollama.tags,
  };
}

export async function readOllamaSnapshot(
  base: string,
): Promise<{ tags: OllamaTagInfo[]; loaded: LoadedOllamaModel[] }> {
  const [tags, running] = await Promise.all([fetchJson(`${base}/api/tags`), fetchJson(`${base}/api/ps`)]);
  return {
    tags: parseOllamaTags(tags),
    loaded: parseOllamaPs(running),
  };
}

export function parseOllamaTags(payload: unknown): OllamaTagInfo[] {
  if (!payload || typeof payload !== "object") return [];
  const models = (payload as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const tags: OllamaTagInfo[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const model = item as Record<string, unknown>;
    const name = String(model.name ?? model.model ?? "").trim();
    if (!name) continue;
    const sizeBytes = asFiniteNumber(model.size);
    tags.push({ name, ...(sizeBytes !== undefined ? { sizeBytes } : {}) });
  }
  return tags;
}

function rankModels(category: TaskCategory, models: RouterModel[], text: string): RouterModel[] {
  if (category === "vision") {
    return uniqueModels([
      ...matchNeedles(models, ["gemma4", "gemma-4", "gemma 4"]),
      ...matchNeedles(models, ["qwen2.5-vl", "qwen3-vl", "qwen2-vl"]),
      ...matchNeedles(models, ["llama3.2-vision", "llava", "minicpm-v", "moondream"]),
      ...models.filter((model) => modelSupportsVision(model) || looksLikeVisionModel(model)),
      ...models,
    ]);
  }

  if (category === "coding" || category === "media") {
    return uniqueModels([
      ...matchNeedles(models, ["qwen3-coder-next"]),
      ...matchNeedles(models, ["qwen2.5-coder"]),
      ...models.filter((model) => isCoderFamily(model) && !matchesAny(model, ["qwen3-coder-next", "qwen2.5-coder"])),
      ...matchNeedles(models, ["gemma4", "gemma-4", "gemma 4"]),
      ...models.filter((model) => isPlainQwen3(model)),
      ...models,
    ]);
  }

  if (category === "reasoning") {
    const heavy = HEAVY_REASONING.test(text);
    return uniqueModels([
      ...(heavy ? matchNeedles(models, ["nemotron-3.5-super", "nemotron:70b", "nemotron-70b", "nemotron 70"]) : []),
      ...matchNeedles(models, ["deepseek-r1", "deepseek-r1:"]),
      ...matchNeedles(models, ["gemma4", "gemma-4", "gemma 4"]),
      ...models.filter((model) => isPlainQwen3(model)),
      ...models,
    ]);
  }

  if (category === "quick") {
    return uniqueModels([
      ...matchNeedles(models, ["qwen3:latest"]),
      ...models.filter((model) => isPlainQwen3(model) && /latest/i.test(haystack(model))),
      ...matchNeedles(models, ["llama3.2:latest", "llama3.2:1b", "llama3.2"]),
      ...matchNeedles(models, ["mistral:7b-instruct", "mistral:7b"]),
      ...models.filter((model) => estimateSizeBytes(model) <= SMALL_MODEL_MAX_BYTES),
      ...[...models].sort((a, b) => estimateSizeBytes(a) - estimateSizeBytes(b)),
    ]);
  }

  return uniqueModels([
    ...matchNeedles(models, ["gemma4", "gemma-4", "gemma 4"]),
    ...matchNeedles(models, ["qwen3:latest"]),
    ...models.filter((model) => isPlainQwen3(model)),
    ...matchNeedles(models, ["nemotron"]),
    ...models,
  ]);
}

function explainChoice(input: {
  category: TaskCategory;
  picked: RouterModel;
  preferredTop?: RouterModel;
  availableBytes: number;
  loaded: Array<Pick<LoadedOllamaModel, "name" | "sizeBytes">>;
}): string {
  const ram = `${formatGb(input.availableBytes)} GB RAM free`;
  const loaded = isLoaded(input.picked, input.loaded);
  const top = input.preferredTop;
  const usedFallback = Boolean(top && modelKey(top) !== modelKey(input.picked));

  if (usedFallback && top && !canFit(top, input.availableBytes) && !isLoaded(top, input.loaded)) {
    if (input.category === "coding" || input.category === "media") {
      return "Using lighter coder model because RAM is tight";
    }
    if (input.category === "reasoning") return "Using a lighter reasoning model because RAM is tight";
    return `Using a lighter model because RAM is tight (${ram})`;
  }

  if (loaded && top && modelKey(top) !== modelKey(input.picked)) {
    return `Using already-loaded ${input.category} model (${ram})`;
  }

  if (input.category === "coding") return `Best local coding model (${ram})`;
  if (input.category === "media") return `Best local tool-capable model for media generation (${ram})`;
  if (input.category === "vision") return `Best local vision-capable model (${ram})`;
  if (input.category === "reasoning") return `Best local reasoning model (${ram})`;
  if (input.category === "quick") return `Fast small model for a short message (${ram})`;
  return `Best local chat model (${ram})`;
}

function enrichModels(
  models: RouterModel[],
  tags: OllamaTagInfo[],
  loaded: Array<Pick<LoadedOllamaModel, "name" | "sizeBytes">>,
): RouterModel[] {
  return models
    .filter((model) => model.id && model.providerID && model.providerID !== AUTO_PROVIDER_ID)
    .map((model) => {
      const tag = tags.find((item) => namesMatch(item.name, model.id) || namesMatch(item.name, model.name));
      const live = loaded.find((item) => namesMatch(item.name, model.id) || namesMatch(item.name, model.name));
      const sizeBytes = model.sizeBytes ?? tag?.sizeBytes ?? live?.sizeBytes ?? estimateSizeBytes(model);
      return { ...model, sizeBytes };
    });
}

function canUseModel(
  model: RouterModel,
  availableBytes: number,
  loaded: Array<Pick<LoadedOllamaModel, "name" | "sizeBytes">>,
): boolean {
  if (isLoaded(model, loaded)) return true;
  if (isHeavyNemotron(model) && availableBytes <= NEMOTRON_MIN_AVAILABLE_BYTES) return false;
  return canFit(model, availableBytes);
}

function canFit(model: RouterModel, availableBytes: number): boolean {
  return availableBytes >= estimateSizeBytes(model) + RAM_HEADROOM_BYTES;
}

function smallestFitting(
  models: RouterModel[],
  availableBytes: number,
  loaded: Array<Pick<LoadedOllamaModel, "name" | "sizeBytes">>,
): RouterModel | undefined {
  return [...models]
    .filter((model) => canUseModel(model, availableBytes, loaded))
    .sort((a, b) => estimateSizeBytes(a) - estimateSizeBytes(b))[0];
}

function isCloseLoadedMatch(category: TaskCategory, model: RouterModel): boolean {
  if (category === "vision") return modelSupportsVision(model) || looksLikeVisionModel(model);
  if (category === "coding" || category === "media") return isCoderFamily(model);
  if (category === "quick") return estimateSizeBytes(model) <= SMALL_MODEL_MAX_BYTES;
  if (category === "reasoning") {
    const hay = haystack(model);
    return !isCoderFamily(model) && /deepseek-r1|gemma4|gemma-4|qwen3|nemotron/.test(hay);
  }
  return false;
}

function isLoaded(model: RouterModel, loaded: Array<Pick<LoadedOllamaModel, "name">>): boolean {
  return loaded.some((item) => namesMatch(item.name, model.id) || namesMatch(item.name, model.name) || namesMatch(item.name, model.modelID ?? ""));
}

export function estimateSizeBytes(model: Pick<RouterModel, "id" | "name" | "modelID" | "sizeBytes">): number {
  if (model.sizeBytes && model.sizeBytes > 0) return model.sizeBytes;
  const hay = haystack(model);
  if (hay.includes("qwen3-coder-next")) return 56 * GB;
  if (isHeavyNemotron(model)) return 90 * GB;
  if (hay.includes("qwen2.5-coder") || hay.includes("deepseek-r1") || hay.includes("gemma4") || hay.includes("gemma-4")) {
    return 24 * GB;
  }
  if (/\bqwen3:latest\b/.test(hay) || hay === "qwen3" || hay.endsWith("/qwen3")) return 5 * GB;
  if (hay.includes("llama3.2:1b") || hay.includes("1b")) return 2 * GB;
  if (hay.includes("llama3.2") || hay.includes("mistral:7b") || hay.includes("7b")) return 5 * GB;
  if (/\b(70|72)b\b/.test(hay)) return 48 * GB;
  if (/\b(32|31|34)b\b/.test(hay)) return 24 * GB;
  if (/\b(14|13)b\b/.test(hay)) return 12 * GB;
  if (/\b(8|7)b\b/.test(hay)) return 6 * GB;
  if (/\b(3|1)b\b/.test(hay)) return 3 * GB;
  return 8 * GB;
}

function isHeavyNemotron(model: Pick<RouterModel, "id" | "name" | "modelID">): boolean {
  const hay = haystack(model);
  return hay.includes("nemotron-3.5-super") || hay.includes("nemotron:70b") || hay.includes("nemotron-70b") || hay.includes("nemotron 70");
}

function isCoderFamily(model: RouterModel): boolean {
  return /coder|codestral|starcoder/.test(haystack(model));
}

function isPlainQwen3(model: RouterModel): boolean {
  const hay = haystack(model);
  return hay.includes("qwen3") && !isCoderFamily(model);
}

function matchNeedles(models: RouterModel[], needles: string[]): RouterModel[] {
  return models.filter((model) => matchesAny(model, needles));
}

function matchesAny(model: RouterModel, needles: string[]): boolean {
  const hay = haystack(model);
  return needles.some((needle) => hay.includes(needle.toLowerCase()));
}

function haystack(model: Pick<RouterModel, "id" | "name" | "modelID"> & { providerID?: string }): string {
  return `${model.providerID ?? ""} ${model.id} ${model.modelID ?? ""} ${model.name}`.toLowerCase();
}

function uniqueModels(models: RouterModel[]): RouterModel[] {
  const seen = new Set<string>();
  const unique: RouterModel[] = [];
  for (const model of models) {
    const key = `${model.providerID}/${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(model);
  }
  return unique;
}

function namesMatch(left: string, right: string): boolean {
  const a = normalizeName(left);
  const b = normalizeName(right);
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}:`) || b.startsWith(`${a}:`);
}

function normalizeName(value: string): string {
  return value.toLowerCase().replace(/:latest$/, "").trim();
}

function modelKey(model: RouterModel): string {
  return `${model.providerID}/${normalizeName(model.id)}`;
}

function formatGb(bytes: number): string {
  return String(Math.max(0, Math.round(bytes / GB)));
}

async function fetchJson(url: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) return undefined;
    return await response.json();
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function asFiniteNumber(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(number) ? number : undefined;
}
