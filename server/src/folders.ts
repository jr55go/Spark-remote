import fs from "node:fs/promises";
import path from "node:path";

export interface FolderEntry {
  name: string;
  path: string;
  type: "directory";
}

export function resolveSafePath(root: string, requested?: string): string {
  const base = path.resolve(root);
  const target = path.resolve(requested && requested.trim() ? requested : base);
  const relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw Object.assign(new Error("Path is outside the allowed workspace root."), { status: 400 });
  }
  return target;
}

export async function listDirectories(root: string, requested?: string): Promise<{ path: string; parent: string | null; entries: FolderEntry[] }> {
  const current = resolveSafePath(root, requested);
  const stat = await fs.stat(current);
  if (!stat.isDirectory()) {
    throw Object.assign(new Error("Path is not a directory."), { status: 400 });
  }
  const dirents = await fs.readdir(current, { withFileTypes: true });
  const entries = dirents
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => ({
      name: entry.name,
      path: path.join(current, entry.name),
      type: "directory" as const,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const parentPath = path.dirname(current);
  const parent = current === path.resolve(root) ? null : parentPath;
  return { path: current, parent, entries };
}
