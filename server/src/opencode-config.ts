import fs from "node:fs/promises";
import path from "node:path";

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
