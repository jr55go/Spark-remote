import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { MemoryStats } from "./types.js";

export type MediaKind = "image" | "video";

export const MEDIA_CONTEXT_START = "[Spark Remote media context]";
export const MEDIA_CONTEXT_END = "[End Spark Remote media context]";
export const HARDWARE_CONTEXT_START = "[Spark Remote hardware context]";
export const HARDWARE_CONTEXT_END = "[End Spark Remote hardware context]";

export const DGX_SPARK_HARDWARE_PROFILE = [
  "Machine: NVIDIA DGX Spark (GB10 Grace Blackwell Superchip, 128 GB unified LPDDR5X GPU/CPU RAM, ARM64 / aarch64 Linux, CUDA).",
  "Unified memory is shared across the OS, Ollama, and any other swarms or containers running on the Spark. Always check live free memory with `free -h` and `ollama ps` before recommending or downloading a model.",
  "Favor models and quantizations (GGUF / FP8 / BF16 / Q4_K_M / Q8_0) that fit comfortably in currently available unified memory (for example up to ~70–90 GB when idle, or smaller models when other swarms are using RAM) and that work on ARM64 (aarch64) Linux + CUDA. Never recommend x86_64-only wheels or binaries.",
  "When searching for models (image, video, audio, LLM), automatically target DGX Spark 128 GB unified RAM class models: FLUX.1-dev / FLUX.1-schnell for images, Wan2.2 / LTX-Video / HunyuanVideo quantized or BF16 for video, and 30B–70B+ GGUF LLMs when RAM permits.",
].join("\n");

export interface MediaRequest {
  kind: MediaKind;
}

export interface LocalGenerator {
  kind: "ollama" | "tool" | "directory" | "python" | "skill";
  name: string;
  detail?: string;
  media: MediaKind | "both";
}

export interface MediaProbe {
  exists?: (target: string) => boolean;
  readDir?: (target: string) => string[];
  readFile?: (target: string) => string | undefined;
  which?: (bin: string) => boolean;
  pythonImport?: (moduleName: string) => boolean;
  ollamaModels?: string[];
  homeDir?: string;
  skillsDir?: string;
  extraRoots?: string[];
  memory?: MemoryStats;
}

const GENERATE_VERB =
  /\b(create|generate|make|draw|render|produce|paint|sketch|illustrate|animate|design)\b/i;
const IMAGE_NOUN = /\b(image|picture|photo|photograph|illustration|artwork|drawing|portrait|wallpaper)\b/i;
const VIDEO_NOUN = /\b(video|clip|animation|movie|film)\b/i;
const IMAGE_OF = /\b(image|picture|photo|photograph|illustration|drawing)\s+of\b/i;
const VIDEO_OF = /\b(video|clip|animation|movie)\s+of\b/i;
const DRAW_REQUEST = /\b(draw|paint|sketch)\b(?:\s+me)?\b/i;
const INFO_ASK =
  /^(how|what|why|when|where|who|explain|describe|compare|tell me about)\b/i;
const CODING_ASK =
  /\b(function|script|program|code|class|component|endpoint|api|typescript|javascript|python|html|css|regex|unit test|implement|refactor|compile|module|library|package)\b/i;
const FILE_EXT = /\.(ts|tsx|js|jsx|py|sh|css|html|json|go|rs|java|md)\b/i;

const IMAGE_OLLAMA =
  /\b(flux|stable-?diffusion|sdxl|sd3|playground-v|kandinsky|pixart|auraflow|hidream|kolors)\b/i;
const VIDEO_OLLAMA = /\b(wan|ltx-?video|hunyuan-?video|cogvideo|mochi|animatediff)\b/i;
const SKILL_MEDIA = /\b(image generat|video generat|text-to-image|txt2img|text-to-video|flux|comfyui|diffusers|stable diffusion)\b/i;

const MODEL_DISCOVERY =
  /\b(download|pull|install|recommend|search|find|compare|switch|which|what)\b[\s\S]{0,80}\b(model|models|llm|gguf|ollama|weights|checkpoint|quantization)\b/i;
const MODEL_LIBRARY = /\b(ollama pull|hugging ?face|huggingface|ollama library)\b/i;
const MODEL_FIT = /\b(models? (for|that fit)|fit(s|ting)? (in|on) (this )?(spark|ram|memory)|128 ?gb)\b/i;

export function detectModelDiscoveryRequest(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (isCodingAsk(trimmed) && !MODEL_LIBRARY.test(trimmed) && !/\bollama pull\b/i.test(trimmed)) {
    return false;
  }
  return MODEL_DISCOVERY.test(trimmed) || MODEL_LIBRARY.test(trimmed) || MODEL_FIT.test(trimmed);
}

export function detectMediaRequest(text: string): MediaRequest | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (INFO_ASK.test(trimmed) && !GENERATE_VERB.test(trimmed) && !IMAGE_OF.test(trimmed) && !VIDEO_OF.test(trimmed)) {
    return null;
  }
  if (isCodingAsk(trimmed)) return null;

  const wantsVideo = (GENERATE_VERB.test(trimmed) && VIDEO_NOUN.test(trimmed)) || VIDEO_OF.test(trimmed);
  const wantsImage =
    (GENERATE_VERB.test(trimmed) && IMAGE_NOUN.test(trimmed)) ||
    IMAGE_OF.test(trimmed) ||
    (DRAW_REQUEST.test(trimmed) && !VIDEO_NOUN.test(trimmed));

  if (wantsVideo) return { kind: "video" };
  if (wantsImage) return { kind: "image" };
  return null;
}

export function isCodingAsk(text: string): boolean {
  if (FILE_EXT.test(text)) return true;
  if (!CODING_ASK.test(text)) return false;
  const generateMedia =
    ((GENERATE_VERB.test(text) && (IMAGE_NOUN.test(text) || VIDEO_NOUN.test(text))) ||
      IMAGE_OF.test(text) ||
      VIDEO_OF.test(text)) &&
    !/\b(function|script|program|code|class|component|implement|write)\b/i.test(text);
  return !generateMedia;
}

export async function detectLocalGenerators(probe: MediaProbe = {}): Promise<LocalGenerator[]> {
  const exists = probe.exists ?? defaultExists;
  const readDir = probe.readDir ?? defaultReadDir;
  const readFile = probe.readFile ?? defaultReadFile;
  const which = probe.which ?? defaultWhich;
  const pythonImport = probe.pythonImport ?? defaultPythonImport;
  const homeDir = probe.homeDir ?? os.homedir();
  const skillsDir = probe.skillsDir ?? path.join(homeDir, ".config", "opencode", "skills");
  const found: LocalGenerator[] = [];

  for (const model of probe.ollamaModels ?? []) {
    if (IMAGE_OLLAMA.test(model)) {
      found.push({ kind: "ollama", name: model, media: "image", detail: `Ollama model ${model}` });
    } else if (VIDEO_OLLAMA.test(model)) {
      found.push({ kind: "ollama", name: model, media: "video", detail: `Ollama model ${model}` });
    }
  }

  const directories = unique([
    path.join(homeDir, "ComfyUI"),
    path.join(homeDir, "comfyui"),
    path.join(homeDir, "src", "ComfyUI"),
    path.join(homeDir, "src", "comfyui"),
    "/opt/ComfyUI",
    "/opt/comfyui",
    path.join(homeDir, "mflux"),
    path.join(homeDir, "flux"),
    ...(probe.extraRoots ?? []),
  ]);
  for (const dir of directories) {
    if (!exists(dir)) continue;
    const base = path.basename(dir).toLowerCase();
    if (base.includes("comfy")) {
      found.push({ kind: "directory", name: "ComfyUI", media: "both", detail: dir });
    } else if (base.includes("mflux") || base === "flux") {
      found.push({ kind: "directory", name: path.basename(dir), media: "image", detail: dir });
    }
  }

  for (const bin of ["comfyui", "comfy", "mflux", "mflux-generate"]) {
    if (which(bin)) {
      found.push({
        kind: "tool",
        name: bin,
        media: bin.startsWith("mflux") ? "image" : "both",
        detail: `${bin} is on PATH`,
      });
    }
  }

  if (pythonImport("diffusers")) {
    found.push({ kind: "python", name: "diffusers", media: "both", detail: "Python package diffusers" });
  }
  if (pythonImport("mflux")) {
    found.push({ kind: "python", name: "mflux", media: "image", detail: "Python package mflux" });
  }

  if (exists(skillsDir)) {
    for (const skill of listSkillFiles(skillsDir, readDir, exists)) {
      const content = readFile(skill) ?? "";
      if (!SKILL_MEDIA.test(`${skill}\n${content}`)) continue;
      const media: MediaKind | "both" = /video/i.test(`${skill}\n${content}`) && /image/i.test(`${skill}\n${content}`)
        ? "both"
        : /video/i.test(`${skill}\n${content}`)
          ? "video"
          : "image";
      found.push({
        kind: "skill",
        name: path.basename(path.dirname(skill)),
        media,
        detail: skill,
      });
    }
  }

  return uniqueGenerators(found);
}

export function generatorsFor(kind: MediaKind, generators: LocalGenerator[]): LocalGenerator[] {
  return generators.filter((item) => item.media === "both" || item.media === kind);
}

export function formatLiveUnifiedRam(memory?: MemoryStats): string | undefined {
  if (!memory || !Number.isFinite(memory.totalBytes) || memory.totalBytes <= 0) return undefined;
  const totalGb = memory.totalBytes / 1024 ** 3;
  const freeGb = Math.max(0, memory.availableBytes) / 1024 ** 3;
  return `Live unified RAM from /proc/meminfo: ${freeGb.toFixed(1)} GB free of ${totalGb.toFixed(1)} GB total (${memory.usedPercent}% used).`;
}

export function buildHardwareContextNote(memory?: MemoryStats): string {
  const lines = [HARDWARE_CONTEXT_START, DGX_SPARK_HARDWARE_PROFILE];
  const live = formatLiveUnifiedRam(memory);
  if (live) lines.push(live);
  lines.push(
    "Use this hardware profile automatically when looking at models to download. Do not ask the user what machine this is.",
    HARDWARE_CONTEXT_END,
  );
  return lines.join("\n");
}

export function buildMediaContextNote(
  kind: MediaKind,
  generators: LocalGenerator[],
  memory?: MemoryStats,
): string {
  const matching = generatorsFor(kind, generators);
  const noun = kind === "video" ? "video" : "image";
  const lines = [
    MEDIA_CONTEXT_START,
    `OpenCode has NO built-in generate_image or generate_video tool. Do not invent tool names or output raw JSON tool calls such as {"name": "generate_image"}. Only use real OpenCode tools: bash, read, write, edit, glob, grep, webfetch.`,
    DGX_SPARK_HARDWARE_PROFILE,
  ];
  const live = formatLiveUnifiedRam(memory);
  if (live) lines.push(live);

  if (!matching.length) {
    const recommendation =
      kind === "video"
        ? "Wan2.2, LTX-Video, or HunyuanVideo (quantized or BF16) via ComfyUI or a local Python pipeline"
        : "FLUX.1-schnell or FLUX.1-dev via Python diffusers or ComfyUI";
    const sizeHint = kind === "video" ? "~10-30 GB" : "~12-24 GB";
    lines.push(
      `No local ${noun} generator was found on this DGX Spark yet.`,
      "Do this:",
      "1. Check free RAM and disk with `free -h`, `ollama ps`, and `df -h`.",
      `2. Recommend the best current local open-weight setup for this NVIDIA DGX Spark (128 GB unified LPDDR5X, ARM64 / aarch64, CUDA): ${recommendation}.`,
      `3. Ask the user plainly: "You don't have a local image/video generator installed yet. Want me to download and set up <recommended model> (${sizeHint}) for you?"`,
      "Never download a multi-GB model unless the user says yes.",
    );
  } else {
    const listed = matching.map((item) => item.detail || item.name).join("; ");
    lines.push(
      `A local ${noun} generator was detected: ${listed}.`,
      `Use that local tool or skill via the bash tool. Save the output ${noun} under /tmp/opencode/ (or the workspace) so Spark Remote can render it inline.`,
    );
  }

  lines.push(MEDIA_CONTEXT_END);
  return lines.join("\n");
}

export function wrapPromptWithMediaContext(userText: string, note: string): string {
  return `${note}\n\nUser request:\n${userText}`;
}

export function stripMediaContext(text: string): string {
  let next = text;
  if (next.includes(HARDWARE_CONTEXT_START)) {
    const end = next.indexOf(HARDWARE_CONTEXT_END);
    if (end >= 0) {
      next = next.slice(end + HARDWARE_CONTEXT_END.length).replace(/^\s*User request:\s*/i, "").trim() || next;
    }
  }
  if (!next.includes(MEDIA_CONTEXT_START)) return next;
  const end = next.indexOf(MEDIA_CONTEXT_END);
  if (end < 0) return next;
  const rest = next.slice(end + MEDIA_CONTEXT_END.length).replace(/^\s*User request:\s*/i, "").trim();
  return rest || next;
}

function listSkillFiles(
  root: string,
  readDir: (target: string) => string[],
  exists: (target: string) => boolean,
  depth = 0,
): string[] {
  if (depth > 4) return [];
  const files: string[] = [];
  for (const name of readDir(root)) {
    const full = path.join(root, name);
    if (name === "SKILL.md" || name.toLowerCase().endsWith(".md")) {
      files.push(full);
      continue;
    }
    if (exists(full) && !name.startsWith(".")) {
      files.push(...listSkillFiles(full, readDir, exists, depth + 1));
    }
  }
  return files;
}

function uniqueGenerators(items: LocalGenerator[]): LocalGenerator[] {
  const seen = new Set<string>();
  const uniqueItems: LocalGenerator[] = [];
  for (const item of items) {
    const key = `${item.kind}:${item.name}:${item.detail ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    uniqueItems.push(item);
  }
  return uniqueItems;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function defaultExists(target: string): boolean {
  try {
    fs.accessSync(target);
    return true;
  } catch {
    return false;
  }
}

function defaultReadDir(target: string): string[] {
  try {
    return fs.readdirSync(target);
  } catch {
    return [];
  }
}

function defaultReadFile(target: string): string | undefined {
  try {
    return fs.readFileSync(target, "utf8");
  } catch {
    return undefined;
  }
}

function defaultWhich(bin: string): boolean {
  const result = spawnSync("which", [bin], { encoding: "utf8", timeout: 1500 });
  return result.status === 0 && Boolean(result.stdout.trim());
}

function defaultPythonImport(moduleName: string): boolean {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(moduleName)) return false;
  const result = spawnSync("python3", ["-c", `import ${moduleName}`], { encoding: "utf8", timeout: 4000 });
  return result.status === 0;
}
