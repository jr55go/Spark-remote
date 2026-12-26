import type { AgentMode, HealthReport, ModelInfo, ModelRef, RoutedModel, TaskCategory } from "./types";

export const AUTO_MODEL: ModelRef = { id: "auto", providerID: "auto" };

export const AUTO_MODEL_INFO: ModelInfo = {
  id: "auto",
  modelID: "auto",
  providerID: "auto",
  name: "Auto (Best for task)",
};

const GB = 1024 ** 3;
const HEADROOM = 6 * GB;

export function isAutoModel(model?: ModelRef | null): boolean {
  return Boolean(model && (model.providerID === "auto" || model.id === "auto"));
}

export function withAutoModel(models: ModelInfo[]): ModelInfo[] {
  const rest = models.filter((model) => !isAutoModel(model));
  return [AUTO_MODEL_INFO, ...rest];
}

export function chooseDemoAutoModel(
  text: string,
  mode: AgentMode,
  models: ModelInfo[],
  health: HealthReport,
  needsVision = false,
): RoutedModel {
  const available = models.filter((model) => !isAutoModel(model) && model.supportsTools !== false && !isDemoNonToolModel(model));
  const category = classifyDemoTask(text, mode, needsVision);
  const loaded = health.ollama.loaded ?? [];
  const ranked = rankDemoModels(category, available, text);
  const usable = ranked.filter((model) => canUseDemoModel(model, health.memory.availableBytes, loaded));
  const preferred = usable[0] ?? available[0];
  const loadedClose = usable.find((model) => isDemoLoaded(model, loaded) && isCloseDemoLoaded(category, model));
  const picked =
    loadedClose && preferred && !isDemoLoaded(preferred, loaded) && category !== "chat" ? loadedClose : preferred;
  const ram = `${Math.round(health.memory.availableBytes / GB)} GB RAM free`;
  const fallback = ranked[0] && picked && ranked[0].id !== picked.id;
  return {
    providerID: picked.providerID,
    id: picked.id,
    category,
    label: picked.id,
    reason: fallback
      ? category === "coding" || category === "media"
        ? "Using lighter coder model because RAM is tight"
        : `Using a lighter model because RAM is tight (${ram})`
      : category === "coding"
        ? `Best local coding model (${ram})`
        : category === "media"
          ? `Best local tool-capable model for media generation (${ram})`
        : category === "vision"
          ? `Best local vision-capable model (${ram})`
        : category === "reasoning"
          ? `Best local reasoning model (${ram})`
          : category === "quick"
            ? `Fast small model for a short message (${ram})`
            : `Best local chat model (${ram})`,
  };
}

function classifyDemoTask(text: string, mode: AgentMode, needsVision = false): TaskCategory {
  if (needsVision) return "vision";
  const trimmed = text.trim();
  const words = trimmed.split(/\s+/).filter(Boolean);
  const code = /\b(code|coding|build|fix|debug|script|repo|file|files|terminal|deploy|api|html|css|python|bash)\b/i.test(trimmed);
  const action = /\b(add|make|create|write|change|update|implement|run|install|edit|generate)\b/i.test(trimmed);
  const reasoning = /\b(plan|architecture|design|compare|analyze|strategy|why)\b/i.test(trimmed);
  const media =
    /\b(create|generate|make|draw|render|paint)\b/i.test(trimmed) &&
    /\b(image|picture|photo|video|clip|animation)\b/i.test(trimmed) &&
    !/\b(function|script|code|component|implement)\b/i.test(trimmed);
  if (media) return "media";
  if (!code && !action && (words.length <= 5 || /^(hi|hello|thanks|thank you)\b/i.test(trimmed))) return "quick";
  if (/^why\b/i.test(trimmed)) return "reasoning";
  if (code || (mode === "build" && action)) return "coding";
  if (reasoning || (mode === "plan" && words.length > 5)) return "reasoning";
  return "chat";
}

function rankDemoModels(category: TaskCategory, models: ModelInfo[], text: string): ModelInfo[] {
  const hay = (model: ModelInfo) => `${model.id} ${model.name}`.toLowerCase();
  const match = (needles: string[]) => models.filter((model) => needles.some((needle) => hay(model).includes(needle)));
  if (category === "vision") {
    return unique([...match(["gemma4", "llava", "vision", "qwen2.5-vl"]), ...models]);
  }
  if (category === "coding" || category === "media") {
    return unique([
      ...match(["qwen3-coder-next"]),
      ...match(["qwen2.5-coder"]),
      ...models.filter((model) => /coder|codestral|starcoder/.test(hay(model))),
      ...match(["gemma4"]),
      ...models.filter((model) => hay(model).includes("qwen3") && !/coder/.test(hay(model))),
      ...models,
    ]);
  }
  if (category === "reasoning") {
    const heavy = /\b(maximum|deepest|heavyweight)\b/i.test(text);
    return unique([
      ...(heavy ? match(["nemotron-3.5-super", "nemotron-70b", "nemotron:70b"]) : []),
      ...match(["deepseek-r1"]),
      ...match(["gemma4"]),
      ...models.filter((model) => hay(model).includes("qwen3") && !/coder/.test(hay(model))),
      ...models,
    ]);
  }
  if (category === "quick") {
    return unique([
      ...match(["qwen3:latest"]),
      ...models.filter((model) => hay(model).includes("qwen3") && !/coder|codestral|starcoder/.test(hay(model))),
      ...match(["llama3.2"]),
      ...match(["mistral"]),
      ...models,
    ]);
  }
  return unique([...match(["gemma4"]), ...match(["qwen3"]), ...match(["nemotron"]), ...models]);
}

function canUseDemoModel(
  model: ModelInfo,
  availableBytes: number,
  loaded: Array<{ name: string; sizeBytes: number }>,
): boolean {
  if (isDemoLoaded(model, loaded)) return true;
  const size = demoSize(model);
  if (/nemotron-70b|nemotron:70b|nemotron-3.5-super/.test(`${model.id} ${model.name}`.toLowerCase()) && availableBytes <= 95 * GB) {
    return false;
  }
  return availableBytes >= size + HEADROOM;
}

function isCloseDemoLoaded(category: TaskCategory, model: ModelInfo): boolean {
  const hay = `${model.id} ${model.name}`.toLowerCase();
  if (category === "coding" || category === "media") return /coder|codestral|starcoder/.test(hay);
  if (category === "quick") return demoSize(model) <= 8 * GB;
  if (category === "reasoning") return !/coder/.test(hay) && /deepseek-r1|gemma4|qwen3|nemotron/.test(hay);
  return false;
}

function isDemoLoaded(model: ModelInfo, loaded: Array<{ name: string }>): boolean {
  return loaded.some((item) => namesMatch(item.name, model.id) || namesMatch(item.name, model.name));
}

function namesMatch(left: string, right: string): boolean {
  const a = left.toLowerCase().replace(/:latest$/, "").trim();
  const b = right.toLowerCase().replace(/:latest$/, "").trim();
  if (!a || !b) return false;
  return a === b || a.startsWith(`${b}:`) || b.startsWith(`${a}:`);
}

function demoSize(model: ModelInfo): number {
  const hay = `${model.id} ${model.name}`.toLowerCase();
  if (hay.includes("qwen3-coder-next")) return 56 * GB;
  if (hay.includes("nemotron")) return 90 * GB;
  if (hay.includes("coder") || hay.includes("gemma4") || hay.includes("deepseek")) return 24 * GB;
  if ((hay.includes("qwen3") && !hay.includes("coder")) || hay.includes("llama3.2") || hay.includes("mistral")) return 5 * GB;
  return 8 * GB;
}

function isDemoNonToolModel(model: ModelInfo): boolean {
  if (model.supportsTools === true) return false;
  return /deepseek-r1/.test(`${model.id} ${model.name}`.toLowerCase());
}

function unique(models: ModelInfo[]): ModelInfo[] {
  const seen = new Set<string>();
  return models.filter((model) => {
    const key = `${model.providerID}/${model.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
