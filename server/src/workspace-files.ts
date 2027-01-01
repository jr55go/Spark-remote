import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "./config.js";
import {
  allowedFileRoots,
  isDownloadableName,
  isInsideOrEqualRoot,
  realRoot,
} from "./media-files.js";
import { sessionUploadsDir } from "./uploads.js";

export interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  mtime: number;
  kind: "image" | "file";
}

const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".cache", "dist", "build"]);
const MAX_FILES = 120;
const MAX_DEPTH = 4;
const MAX_SCANNED = 4000;

export function listWorkspaceFiles(
  config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">,
  options: { directory?: string; sessionID?: string } = {},
): { directory: string; files: WorkspaceFile[] } {
  const roots = allowedFileRoots(config, [options.directory]);
  const scanRoots = uniqueExistingDirs([
    options.directory,
    "/tmp/opencode",
    options.sessionID ? sessionUploadsDir(config, options.sessionID) : undefined,
  ]).filter((dir) => roots.some((root) => isInsideOrEqualRoot(realRoot(dir), realRoot(root)) || realRoot(dir) === realRoot(root)));

  const files: WorkspaceFile[] = [];
  let scanned = 0;
  for (const root of scanRoots) {
    walk(root, 0, roots, files, () => {
      scanned += 1;
      return scanned <= MAX_SCANNED && files.length < MAX_FILES * 3;
    });
  }

  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  return {
    directory: options.directory ? path.resolve(options.directory) : path.resolve(config.workspaceRoot),
    files: dedupe(files).slice(0, MAX_FILES),
  };
}

function walk(
  current: string,
  depth: number,
  roots: string[],
  files: WorkspaceFile[],
  canContinue: () => boolean,
): void {
  if (depth > MAX_DEPTH || !canContinue()) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(current, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!canContinue()) return;
    if (entry.name.startsWith(".")) continue;
    const full = path.join(current, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, depth + 1, roots, files, canContinue);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!isDownloadableName(full, roots)) continue;
    try {
      const real = fs.realpathSync(full);
      if (!roots.some((root) => {
        const relative = path.relative(realRoot(root), real);
        return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
      })) {
        continue;
      }
      const stat = fs.statSync(real);
      files.push({
        name: entry.name,
        path: real,
        size: stat.size,
        mtime: stat.mtimeMs,
        kind: /\.(png|jpe?g|webp|gif|svg|bmp)$/i.test(entry.name) ? "image" : "file",
      });
    } catch {
      // Skip unreadable files.
    }
  }
}

function uniqueExistingDirs(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const dirs: string[] = [];
  for (const value of values) {
    if (!value?.trim()) continue;
    const resolved = path.resolve(value);
    if (seen.has(resolved)) continue;
    try {
      if (!fs.statSync(resolved).isDirectory()) continue;
    } catch {
      continue;
    }
    seen.add(resolved);
    dirs.push(resolved);
  }
  return dirs;
}

function dedupe(files: WorkspaceFile[]): WorkspaceFile[] {
  const seen = new Set<string>();
  const unique: WorkspaceFile[] = [];
  for (const file of files) {
    if (seen.has(file.path)) continue;
    seen.add(file.path);
    unique.push(file);
  }
  return unique;
}
