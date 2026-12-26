import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const STARTER_SKILL_IDS = [
  "web-search",
  "browser-automation",
  "local-media-gen",
  "model-manager",
  "skill-builder",
  "self-improve-and-revert",
  "dgx-system-ops",
] as const;

export interface InstallStarterSkillPackOptions {
  sourceDir: string;
  targetDir: string;
  overwrite?: boolean;
}

export interface InstallStarterSkillPackResult {
  sourceDir: string;
  targetDir: string;
  overwrite: boolean;
  installed: string[];
  updated: string[];
  skipped: string[];
  missingSource: boolean;
}

const EXECUTABLE_EXTENSIONS = new Set([".py", ".sh"]);

export function resolveStarterSkillsSourceDir(explicit?: string): string {
  if (explicit) return path.resolve(explicit);
  if (process.env.SPARK_REMOTE_SKILLS_PACK) return path.resolve(process.env.SPARK_REMOTE_SKILLS_PACK);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, "../../deploy/skills"),
    path.resolve(here, "../../../deploy/skills"),
    path.resolve(process.cwd(), "deploy/skills"),
    path.resolve(process.cwd(), "../deploy/skills"),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

export function resolveSkillsTargetDir(options: { targetDir?: string; homeDir?: string; opencodeConfigDir?: string } = {}): string {
  if (options.targetDir) return path.resolve(options.targetDir);
  if (process.env.OPENCODE_SKILLS_DIR) return path.resolve(process.env.OPENCODE_SKILLS_DIR);
  if (options.opencodeConfigDir) return path.join(options.opencodeConfigDir, "skills");
  const home = options.homeDir || process.env.HOME || os.homedir();
  return path.join(home, ".config", "opencode", "skills");
}

export function installStarterSkillPack(options: InstallStarterSkillPackOptions): InstallStarterSkillPackResult {
  const sourceDir = path.resolve(options.sourceDir);
  const targetDir = path.resolve(options.targetDir);
  const overwrite = Boolean(options.overwrite);
  const installed: string[] = [];
  const updated: string[] = [];
  const skipped: string[] = [];

  if (!fs.existsSync(sourceDir)) {
    return { sourceDir, targetDir, overwrite, installed, updated, skipped, missingSource: true };
  }

  fs.mkdirSync(targetDir, { recursive: true });

  for (const skillId of listSkillFolders(sourceDir)) {
    const from = path.join(sourceDir, skillId);
    const to = path.join(targetDir, skillId);
    const exists = fs.existsSync(to);

    if (!exists) {
      copySkillFolder(from, to);
      markHelpersExecutable(to);
      installed.push(skillId);
      continue;
    }

    if (overwrite) {
      copySkillFolder(from, to);
      markHelpersExecutable(to);
      updated.push(skillId);
      continue;
    }

    markHelpersExecutable(to);
    skipped.push(skillId);
  }

  return { sourceDir, targetDir, overwrite, installed, updated, skipped, missingSource: false };
}

function listSkillFolders(sourceDir: string): string[] {
  return fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(sourceDir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function copySkillFolder(from: string, to: string): void {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const sourcePath = path.join(from, entry.name);
    const targetPath = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copySkillFolder(sourcePath, targetPath);
      continue;
    }
    if (entry.isFile()) {
      fs.copyFileSync(sourcePath, targetPath);
    }
  }
}

function markHelpersExecutable(skillDir: string): void {
  if (!fs.existsSync(skillDir)) return;
  walkFiles(skillDir, (filePath) => {
    if (!EXECUTABLE_EXTENSIONS.has(path.extname(filePath).toLowerCase())) return;
    try {
      const stat = fs.statSync(filePath);
      fs.chmodSync(filePath, stat.mode | 0o111);
    } catch {
      // Ignore permission updates on files we cannot chmod.
    }
  });
}

function walkFiles(root: string, visit: (filePath: string) => void): void {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, visit);
      continue;
    }
    if (entry.isFile()) visit(full);
  }
}
