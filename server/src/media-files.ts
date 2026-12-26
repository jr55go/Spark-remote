import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "./config.js";

export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export function allowedMediaRoots(config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">): string[] {
  return ["/tmp/opencode", config.workspaceRoot, path.join(config.homeDir, "Pictures")];
}

export function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

export function resolveSafeMediaPath(requested: string, roots: string[]): string {
  const raw = requested.trim();
  if (!raw) {
    throw Object.assign(new Error("path is required"), { status: 400 });
  }
  if (raw.includes("\0")) {
    throw Object.assign(new Error("Invalid media path."), { status: 400 });
  }

  const resolved = path.resolve(raw);
  const ext = path.extname(resolved).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(ext)) {
    throw Object.assign(new Error("Only image files can be served."), { status: 415 });
  }

  let realFile: string;
  try {
    realFile = fs.realpathSync(resolved);
  } catch {
    throw Object.assign(new Error("Media file was not found."), { status: 404 });
  }

  const realExt = path.extname(realFile).toLowerCase();
  if (!IMAGE_EXTENSIONS.has(realExt)) {
    throw Object.assign(new Error("Only image files can be served."), { status: 415 });
  }

  const allowed = roots.some((root) => isInsideRoot(realFile, realRoot(root)));
  if (!allowed) {
    throw Object.assign(new Error("Media path is outside the allowed folders."), { status: 403 });
  }
  return realFile;
}

function realRoot(root: string): string {
  const resolved = path.resolve(root);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isInsideRoot(filePath: string, root: string): boolean {
  const relative = path.relative(root, filePath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}
