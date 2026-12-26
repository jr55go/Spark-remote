import crypto from "node:crypto";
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
  "pdf-image-ocr",
] as const;

export const STARTER_MANIFEST_NAME = ".spark-starter-manifest.json";

/** SHA-256 hashes of the starter files shipped in d591678 (v1 pack). */
export const KNOWN_STOCK_HASHES = new Set([
  "f4f89fe9839526e5b583e84d15925f0e2c73006a1b4775832273a96c899268ac", // browser-automation/SKILL.md
  "75be47437b383ab5a07a1f9ceaa95c70a41a2a3e1498b2c647d20cc3853fbfa0", // dgx-system-ops/SKILL.md
  "2d9ddfe0a9492514f654d04fb2556f01dd96455749d66d5690188cbbe54816ce", // dgx-system-ops/diagnose.sh
  "9b19edb7b18bc075e517fb3139cc15b3e3a33318f08d745456be722798901d76", // local-media-gen/SKILL.md
  "5521c68409efe806d85f0da24055b660ddd96b00b4afae7df33c7632977451ee", // model-manager/SKILL.md
  "11a16ceb654652826fed7ed6a3c88bc36752e944b250115881026e5990a3d9fb", // self-improve-and-revert/SKILL.md
  "98d596261187dd2a9eb19ffc2de2296fea06c4faa73149149a854d003b2edd5f", // skill-builder/SKILL.md
  "157df50a5b9205c4d10c0c9f3c41109276d2f512622e6f501f8fe3662880adad", // web-search/SKILL.md
  "70b28b778bfd964726fb07af783e679dc95ef5bd2d6fd83aa028c69a4f40be4c", // web-search/search.py
  "474cc13432ad16a219c6eac61f866a048202435ac2e0afe173f9236cde1a96f2", // web-search/SKILL.md (Bing RSS pack)
  "791ac2a45231d040541c42303db6a39ce562ff6e731bd73c6cf105fda20a0e3a", // web-search/search.py (Bing RSS pack)
  "c6631359f200c119cdffd9759ca2f27b43d35b348a6fb9a3b71e10d5db5850b0", // model-manager/SKILL.md (Bing RSS pack)
  "5a5b90aa264033697c44681af56edbeabbf400997305f648da0e492dff2cfeb8", // model-manager/SKILL.md (SearXNG pack)
  "5759a9466406916d053bbc227ab95cc73f2e11f4fb4bc3eccc59477795752b2a", // local-media-gen/SKILL.md (SearXNG pack)
]);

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

export function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function isLegacyV1SearchPy(relativePath: string, content: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return (
    normalized === "web-search/search.py" &&
    content.includes("SparkRemote/1.0") &&
    content.includes("DDG_HTML") &&
    !content.includes("format=rss")
  );
}

export function isStockBingRssSearchPy(relativePath: string, content: string): boolean {
  const normalized = relativePath.replace(/\\/g, "/");
  return (
    normalized === "web-search/search.py" &&
    content.includes("SparkRemote/1.1") &&
    content.includes("BING_RSS") &&
    content.includes("format=rss") &&
    content.includes("search_duckduckgo")
  );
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
  const manifest = readManifest(targetDir);

  for (const skillId of listSkillFolders(sourceDir)) {
    const from = path.join(sourceDir, skillId);
    const to = path.join(targetDir, skillId);
    const existed = fs.existsSync(to);
    fs.mkdirSync(to, { recursive: true });

    let wrote = false;
    for (const relative of listRelativeFiles(from)) {
      const sourcePath = path.join(from, relative);
      const targetPath = path.join(to, relative);
      const manifestKey = `${skillId}/${relative}`.replace(/\\/g, "/");
      const sourceHash = sha256File(sourcePath);

      if (!fs.existsSync(targetPath)) {
        copyFile(sourcePath, targetPath);
        manifest[manifestKey] = sourceHash;
        wrote = true;
        continue;
      }

      if (shouldReplaceStarterFile(targetPath, manifestKey, sourceHash, manifest, overwrite)) {
        if (sha256File(targetPath) !== sourceHash) {
          copyFile(sourcePath, targetPath);
          wrote = true;
        }
        manifest[manifestKey] = sourceHash;
        continue;
      }
    }

    markHelpersExecutable(to);
    if (!existed) installed.push(skillId);
    else if (wrote) updated.push(skillId);
    else skipped.push(skillId);
  }

  writeManifest(targetDir, manifest);
  return { sourceDir, targetDir, overwrite, installed, updated, skipped, missingSource: false };
}

function shouldReplaceStarterFile(
  targetPath: string,
  manifestKey: string,
  sourceHash: string,
  manifest: Record<string, string>,
  overwrite: boolean,
): boolean {
  if (overwrite) return true;
  const currentHash = sha256File(targetPath);
  if (currentHash === sourceHash) return true;
  if (manifest[manifestKey] && currentHash === manifest[manifestKey]) return true;
  if (KNOWN_STOCK_HASHES.has(currentHash)) return true;
  try {
    const content = fs.readFileSync(targetPath, "utf8");
    return isLegacyV1SearchPy(manifestKey, content) || isStockBingRssSearchPy(manifestKey, content);
  } catch {
    return false;
  }
}

function listSkillFolders(sourceDir: string): string[] {
  return fs
    .readdirSync(sourceDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(sourceDir, entry.name, "SKILL.md")))
    .map((entry) => entry.name)
    .sort();
}

function listRelativeFiles(root: string, prefix = ""): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      files.push(...listRelativeFiles(full, relative));
      continue;
    }
    if (entry.isFile()) files.push(relative);
  }
  return files.sort();
}

function copyFile(from: string, to: string): void {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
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

function readManifest(targetDir: string): Record<string, string> {
  const filePath = path.join(targetDir, STARTER_MANIFEST_NAME);
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const manifest: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === "string" && value) manifest[key] = value;
    }
    return manifest;
  } catch {
    return {};
  }
}

function writeManifest(targetDir: string, manifest: Record<string, string>): void {
  const filePath = path.join(targetDir, STARTER_MANIFEST_NAME);
  fs.writeFileSync(filePath, `${JSON.stringify(manifest, null, 2)}\n`);
}
