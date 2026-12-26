import fs from "node:fs/promises";
import path from "node:path";
import type { BridgeConfig } from "./config.js";
import { parseFrontmatter, skillIdFromRelative } from "./frontmatter.js";
import { isCatalogUrl, readSkillCatalogs } from "./opencode-config.js";
import { OpenCodeClient, unwrapData } from "./opencode.js";
import type { SkillInfo, SkillSource } from "./types.js";

const MAX_DEPTH = 6;

export async function discoverSkills(
  config: BridgeConfig,
  client: OpenCodeClient,
  directory?: string,
): Promise<{ skills: SkillInfo[]; catalogs: string[]; sources: string[] }> {
  const projectDir = directory || config.workspaceRoot;
  const catalogs = await readSkillCatalogs(config.opencodeConfigDir);
  const extraPaths = catalogs.entries.filter((entry) => !isCatalogUrl(entry));
  const scanned = await scanSkillSources(config, projectDir, extraPaths);
  const remote = await loadCatalogSkills(catalogs.catalogs);
  const fromApi = await loadOpenCodeSkills(client, projectDir);

  const merged = new Map<string, SkillInfo>();
  for (const skill of [...remote, ...scanned, ...fromApi]) {
    const previous = merged.get(skill.id);
    if (!previous) {
      merged.set(skill.id, skill);
      continue;
    }
    merged.set(skill.id, {
      ...previous,
      ...skill,
      description: skill.description || previous.description,
      source: skill.source === "catalog" ? previous.source : skill.source,
      location: skill.location || previous.location,
    });
  }

  return {
    skills: [...merged.values()].sort((a, b) => a.name.localeCompare(b.name)),
    catalogs: catalogs.catalogs,
    sources: unique([
      ...scanned.map((skill) => skill.location || "").filter(Boolean),
      ...catalogs.entries.filter((entry) => !isCatalogUrl(entry)),
    ]),
  };
}

async function loadOpenCodeSkills(client: OpenCodeClient, directory: string): Promise<SkillInfo[]> {
  try {
    const payload = await client.request<unknown>("GET", "/api/skill", {
      query: { "location[directory]": directory },
      timeoutMs: 4000,
    });
    const list = unwrapData<unknown[]>(payload) ?? [];
    return list.map((item) => normalizeApiSkill(item, directory)).filter((skill) => skill.id);
  } catch {
    return [];
  }
}

function normalizeApiSkill(raw: unknown, directory: string): SkillInfo {
  const skill = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const skillPath = skill.path ? String(skill.path) : undefined;
  return {
    id: String(skill.id ?? ""),
    name: String(skill.name ?? skill.id ?? "skill"),
    description: skill.description ? String(skill.description) : "",
    source: classifySource(skillPath, directory),
    location: skillPath,
  };
}

async function scanSkillSources(
  config: BridgeConfig,
  projectDir: string,
  extraPaths: string[] = [],
): Promise<SkillInfo[]> {
  const roots: Array<{ dir: string; source: SkillSource }> = [
    { dir: path.join(config.homeDir, ".claude", "skills"), source: "global" },
    { dir: path.join(config.homeDir, ".agents", "skills"), source: "global" },
    { dir: path.join(config.opencodeConfigDir, "skills"), source: "global" },
  ];

  for (const extra of extraPaths) {
    const resolved = extra.startsWith("~/") ? path.join(config.homeDir, extra.slice(2)) : extra;
    roots.push({ dir: path.resolve(resolved), source: "global" });
  }

  for (const ancestor of ancestors(projectDir)) {
    roots.push({ dir: path.join(ancestor, ".claude", "skills"), source: "project" });
    roots.push({ dir: path.join(ancestor, ".agents", "skills"), source: "project" });
    roots.push({ dir: path.join(ancestor, ".opencode", "skills"), source: "project" });
  }

  const skills: SkillInfo[] = [];
  for (const root of roots) {
    skills.push(...(await scanSkillDir(root.dir, root.source)));
  }
  return skills;
}

async function scanSkillDir(root: string, source: SkillSource): Promise<SkillInfo[]> {
  const found: SkillInfo[] = [];
  await walk(root, root, 0, found, source);
  return found;
}

async function walk(
  root: string,
  current: string,
  depth: number,
  found: SkillInfo[],
  source: SkillSource,
): Promise<void> {
  if (depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch {
    return;
  }

  const skillFile = entries.find((entry) => entry.isFile() && entry.name === "SKILL.md");
  if (skillFile && current !== root) {
    const full = path.join(current, "SKILL.md");
    found.push(await readSkillFile(full, path.relative(root, full), source));
    return;
  }

  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      await walk(root, full, depth + 1, found, source);
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md") && current === root) {
      found.push(await readSkillFile(full, entry.name, source));
    }
  }
}

async function readSkillFile(filePath: string, relative: string, source: SkillSource): Promise<SkillInfo> {
  const text = await fs.readFile(filePath, "utf8").catch(() => "");
  const parsed = parseFrontmatter(text);
  const id = skillIdFromRelative(relative);
  return {
    id,
    name: parsed.name || id,
    description: parsed.description || "",
    source,
    location: filePath,
  };
}

async function loadCatalogSkills(catalogs: string[]): Promise<SkillInfo[]> {
  const groups = await Promise.all(catalogs.map((catalog) => fetchCatalog(catalog)));
  return groups.flat();
}

async function fetchCatalog(catalog: string): Promise<SkillInfo[]> {
  const base = catalog.endsWith("/") ? catalog : `${catalog}/`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const response = await fetch(new URL("index.json", base), { signal: controller.signal });
    if (!response.ok) return [];
    const payload = (await response.json()) as { skills?: Array<{ name?: string; description?: string }> };
    return (payload.skills ?? [])
      .filter((item) => item.name)
      .map((item) => ({
        id: String(item.name),
        name: String(item.name),
        description: item.description ? String(item.description) : `Published in ${catalog}`,
        source: "catalog" as const,
        location: catalog,
      }));
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

function classifySource(skillPath: string | undefined, projectDir: string): SkillSource {
  if (!skillPath) return "global";
  if (skillPath.startsWith("http://") || skillPath.startsWith("https://")) return "catalog";
  const resolved = path.resolve(skillPath);
  if (resolved.startsWith(path.resolve(projectDir))) return "project";
  return "global";
}

function ancestors(start: string): string[] {
  const result: string[] = [];
  let current = path.resolve(start);
  while (true) {
    result.unshift(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return result;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
