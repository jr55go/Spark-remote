import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inspectOllamaModel, looksLikeNonToolModel } from "./ollama-capabilities.js";

const execFileAsync = promisify(execFile);

export interface SkillCatalogState {
  path: string;
  catalogs: string[];
  entries: string[];
}

export function isCatalogUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeCatalogUrl(value: string): string {
  const trimmed = value.trim();
  if (!isCatalogUrl(trimmed)) {
    throw Object.assign(new Error("Catalog URL must start with http:// or https://."), { status: 400 });
  }
  const url = new URL(trimmed);
  if (url.username || url.password) {
    throw Object.assign(new Error("Catalog URLs cannot include credentials."), { status: 400 });
  }
  return url.toString();
}

export async function readSkillCatalogs(configDir: string): Promise<SkillCatalogState> {
  const file = await resolveConfigFile(configDir);
  const parsed = file.exists ? parseConfig(file.text) : {};
  const entries = Array.isArray(parsed.skills) ? parsed.skills.map(String) : [];
  return {
    path: file.path,
    entries,
    catalogs: entries.filter(isCatalogUrl),
  };
}

export async function addSkillCatalog(configDir: string, rawUrl: string): Promise<SkillCatalogState> {
  const url = normalizeCatalogUrl(rawUrl);
  const current = await readSkillCatalogs(configDir);
  if (current.catalogs.some((item) => sameUrl(item, url))) return current;
  const next = [...current.entries, url];
  await writeSkills(configDir, current.path, next);
  return readSkillCatalogs(configDir);
}

export async function removeSkillCatalog(configDir: string, rawUrl: string): Promise<SkillCatalogState> {
  const url = normalizeCatalogUrl(rawUrl);
  const current = await readSkillCatalogs(configDir);
  const next = current.entries.filter((item) => !(isCatalogUrl(item) && sameUrl(item, url)));
  await writeSkills(configDir, current.path, next);
  return readSkillCatalogs(configDir);
}

async function writeSkills(configDir: string, filePath: string, skills: string[]) {
  await fs.mkdir(configDir, { recursive: true });
  const existing = await readIfExists(filePath);
  const parsed = existing ? parseConfig(existing) : { $schema: "https://opencode.ai/config.json" };
  parsed.skills = skills;
  if (existing) {
    await fs.writeFile(`${filePath}.bak`, existing, "utf8");
  }
  const tmp = `${filePath}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  await fs.rename(tmp, filePath);
}

async function resolveConfigFile(configDir: string): Promise<{ path: string; text: string; exists: boolean }> {
  const jsonPath = path.join(configDir, "opencode.json");
  const jsoncPath = path.join(configDir, "opencode.jsonc");
  const json = await readIfExists(jsonPath);
  if (json !== null) return { path: jsonPath, text: json, exists: true };
  const jsonc = await readIfExists(jsoncPath);
  if (jsonc !== null) return { path: jsoncPath, text: jsonc, exists: true };
  return { path: jsonPath, text: "", exists: false };
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function parseConfig(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    try {
      return JSON.parse(stripped) as Record<string, unknown>;
    } catch {
      throw Object.assign(new Error("Could not parse OpenCode config as JSON or JSONC."), { status: 400 });
    }
  }
}

function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a).toString() === new URL(b).toString();
  } catch {
    return a === b;
  }
}

export interface SyncOllamaModelsResult {
  changed: boolean;
  added: string[];
  removed: string[];
  restarted: boolean;
  models: string[];
}

export interface SyncOllamaModelsOptions {
  ollamaUrl: string;
  configPath?: string;
  configDir?: string;
  autoRestart?: boolean;
  restartOpencode?: () => Promise<boolean>;
  isOpencodeActive?: () => Promise<boolean>;
  platform?: NodeJS.Platform;
}

interface OllamaModelEntry {
  name?: string;
  tools?: boolean;
  [key: string]: unknown;
}

export function defaultOpencodeConfigPath(configDir?: string): string {
  if (process.env.OPENCODE_CONFIG_PATH?.trim()) return process.env.OPENCODE_CONFIG_PATH.trim();
  return path.join(configDir || path.join(os.homedir(), ".config", "opencode"), "opencode.json");
}

export async function fetchOllamaTags(ollamaUrl: string): Promise<string[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`${ollamaUrl.replace(/\/$/, "")}/api/tags`, {
      headers: { accept: "application/json" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw Object.assign(new Error(`Ollama tags request failed (${response.status}).`), { status: 502 });
    }
    const payload = (await response.json()) as { models?: Array<{ name?: string; model?: string }> };
    const names: string[] = [];
    for (const item of payload.models ?? []) {
      const name = String(item.name ?? item.model ?? "").trim();
      if (name && !names.includes(name)) names.push(name);
    }
    return names;
  } catch (error) {
    if (error && typeof error === "object" && "status" in error) throw error;
    throw Object.assign(new Error(error instanceof Error ? error.message : "Ollama is unreachable."), { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

export async function readConfiguredOllamaModels(configPath: string): Promise<string[] | null> {
  const text = await readIfExists(configPath);
  if (text === null) {
    const jsoncPath = configPath.endsWith(".json") ? configPath.replace(/\.json$/, ".jsonc") : "";
    if (!jsoncPath) return null;
    const jsonc = await readIfExists(jsoncPath);
    if (jsonc === null) return null;
    return configuredOllamaModelNames(parseConfig(jsonc));
  }
  return configuredOllamaModelNames(parseConfig(text));
}

export async function isOpencodeServiceActive(): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync("systemctl", ["--user", "is-active", "opencode"], { timeout: 2500 });
    return stdout.trim() === "active";
  } catch {
    return false;
  }
}

export async function restartOpencodeService(): Promise<boolean> {
  try {
    await execFileAsync("systemctl", ["--user", "restart", "opencode"], { timeout: 20000 });
    return true;
  } catch {
    return false;
  }
}

export async function resolveAutoRestartOpencode(options: {
  autoRestart?: boolean;
  platform?: NodeJS.Platform;
  isOpencodeActive?: () => Promise<boolean>;
} = {}): Promise<boolean> {
  if (options.autoRestart === false) return false;
  if (options.autoRestart === true) return true;
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") return false;
  const isActive = options.isOpencodeActive ?? isOpencodeServiceActive;
  return isActive();
}

export async function syncOllamaModelsToOpencodeConfig(
  options: SyncOllamaModelsOptions,
): Promise<SyncOllamaModelsResult> {
  const configPath = options.configPath || defaultOpencodeConfigPath(options.configDir);
  const tags = await fetchOllamaTags(options.ollamaUrl);
  const inspections = await Promise.all(
    tags.map(async (name) => {
      const info = await inspectOllamaModel(options.ollamaUrl, name);
      const tools = info.supportsTools ?? !looksLikeNonToolModel({ id: name, name });
      return [name, tools] as const;
    }),
  );
  const toolsByName = new Map(inspections);

  await fs.mkdir(path.dirname(configPath), { recursive: true });
  const existing = await readConfigText(configPath);
  const parsed = existing.text ? parseConfig(existing.text) : { $schema: "https://opencode.ai/config.json" };
  const providerKey = parsed.provider ? "provider" : parsed.providers ? "providers" : "provider";
  const providers = asRecord(parsed[providerKey]);
  const ollama = asRecord(providers.ollama);
  const currentModels = asModelMap(ollama.models);
  const currentNames = Object.keys(currentModels);

  const added = tags.filter((name) => !currentNames.includes(name));
  const removed = currentNames.filter((name) => !tags.includes(name));
  const toolsChanged = tags.some((name) => {
    const current = currentModels[name];
    if (!current) return false;
    return current.tools !== toolsByName.get(name);
  });

  const nextModels: Record<string, OllamaModelEntry> = {};
  for (const name of tags) {
    const previous = currentModels[name] ?? {};
    nextModels[name] = {
      ...previous,
      name: typeof previous.name === "string" && previous.name ? previous.name : name,
      tools: Boolean(toolsByName.get(name)),
    };
  }

  const defaultModel = typeof parsed.model === "string" ? parsed.model : "";
  const defaultId = defaultModel.startsWith("ollama/") ? defaultModel.slice("ollama/".length) : "";
  const defaultMissing = Boolean(defaultId) && !tags.includes(defaultId);
  const changed = added.length > 0 || removed.length > 0 || toolsChanged || defaultMissing;

  if (!changed) {
    return { changed: false, added: [], removed: [], restarted: false, models: tags };
  }

  if (existing.text) {
    await fs.writeFile(`${existing.path}.bak`, existing.text, "utf8");
  }

  ollama.models = nextModels;
  if (!ollama.npm) ollama.npm = "@ai-sdk/openai-compatible";
  if (!ollama.name) ollama.name = "Ollama";
  providers.ollama = ollama;
  parsed[providerKey] = providers;

  if (defaultMissing || !defaultModel) {
    const preferred = tags.find((name) => toolsByName.get(name)) ?? tags[0];
    if (preferred) parsed.model = `ollama/${preferred}`;
  }

  const tmp = `${existing.path}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
  await fs.rename(tmp, existing.path);

  let restarted = false;
  const shouldRestart = await resolveAutoRestartOpencode({
    autoRestart: options.autoRestart,
    platform: options.platform,
    isOpencodeActive: options.isOpencodeActive,
  });
  if (shouldRestart) {
    const restart = options.restartOpencode ?? restartOpencodeService;
    restarted = await restart();
  }

  return { changed: true, added, removed, restarted, models: tags };
}

async function readConfigText(configPath: string): Promise<{ path: string; text: string }> {
  const direct = await readIfExists(configPath);
  if (direct !== null) return { path: configPath, text: direct };
  if (configPath.endsWith(".json")) {
    const jsoncPath = configPath.replace(/\.json$/, ".jsonc");
    const jsonc = await readIfExists(jsoncPath);
    if (jsonc !== null) return { path: jsoncPath, text: jsonc };
  }
  return { path: configPath, text: "" };
}

function configuredOllamaModelNames(parsed: Record<string, unknown>): string[] {
  const providers = asRecord(parsed.provider ?? parsed.providers);
  const ollama = asRecord(providers.ollama);
  return Object.keys(asModelMap(ollama.models));
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {};
}

function asModelMap(value: unknown): Record<string, OllamaModelEntry> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const result: Record<string, OllamaModelEntry> = {};
  for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      result[name] = { ...(entry as OllamaModelEntry) };
    } else {
      result[name] = { name };
    }
  }
  return result;
}
