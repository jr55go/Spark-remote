import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "./config.js";
import { uploadsRoot } from "./uploads.js";

export const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp", ".ico"]);
export const FILE_EXTENSIONS = new Set([
  ...IMAGE_EXTENSIONS,
  ".pdf",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".sh",
  ".bash",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".docx",
  ".xlsx",
  ".pptx",
  ".doc",
  ".xls",
  ".ppt",
  ".odt",
  ".ods",
  ".rtf",
  ".yml",
  ".yaml",
  ".xml",
  ".toml",
  ".ini",
  ".log",
  ".sql",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".rb",
  ".php",
  ".ipynb",
  ".svg",
  ".wav",
  ".mp3",
  ".mp4",
  ".webm",
  ".mov",
  ".parquet",
  ".wasm",
]);

const CONTENT_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".markdown": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".tsv": "text/tab-separated-values; charset=utf-8",
  ".json": "application/json",
  ".jsonl": "application/jsonl",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".tsx": "text/plain; charset=utf-8",
  ".py": "text/x-python; charset=utf-8",
  ".sh": "text/x-shellscript; charset=utf-8",
  ".bash": "text/x-shellscript; charset=utf-8",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".7z": "application/x-7z-compressed",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".ppt": "application/vnd.ms-powerpoint",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".rtf": "application/rtf",
  ".yml": "text/yaml; charset=utf-8",
  ".yaml": "text/yaml; charset=utf-8",
  ".xml": "application/xml",
  ".toml": "text/plain; charset=utf-8",
  ".ini": "text/plain; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
  ".sql": "text/plain; charset=utf-8",
  ".go": "text/plain; charset=utf-8",
  ".rs": "text/plain; charset=utf-8",
  ".java": "text/plain; charset=utf-8",
  ".c": "text/plain; charset=utf-8",
  ".cpp": "text/plain; charset=utf-8",
  ".h": "text/plain; charset=utf-8",
  ".rb": "text/plain; charset=utf-8",
  ".php": "text/plain; charset=utf-8",
  ".ipynb": "application/json",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".parquet": "application/octet-stream",
  ".wasm": "application/wasm",
};

const LOOSE_OUTPUT_ROOTS = ["/tmp/opencode"];

export function allowedMediaRoots(config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">): string[] {
  return uniqueRoots(["/tmp/opencode", config.workspaceRoot, path.join(config.homeDir, "Pictures"), uploadsRoot(config)]);
}

export function allowedFileRoots(
  config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">,
  extraDirectories: Array<string | undefined> = [],
): string[] {
  const roots = allowedMediaRoots(config);
  for (const directory of extraDirectories) {
    const safe = safeExtraDirectory(config.workspaceRoot, directory);
    if (safe) roots.push(safe);
  }
  return uniqueRoots(roots);
}

export const PREVIEW_MAX_BYTES = 256 * 1024;

const TEXT_PREVIEW_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".log",
  ".yml",
  ".yaml",
  ".xml",
  ".toml",
  ".ini",
  ".html",
  ".htm",
  ".css",
  ".js",
  ".jsx",
  ".ts",
  ".tsx",
  ".py",
  ".sh",
  ".bash",
  ".sql",
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".rb",
  ".php",
  ".svg",
]);

export function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

export function previewKindFor(filePath: string): "text" | "image" | "pdf" | "binary" {
  const ext = path.extname(filePath).toLowerCase();
  if (IMAGE_EXTENSIONS.has(ext)) return "image";
  if (ext === ".pdf") return "pdf";
  if (TEXT_PREVIEW_EXTENSIONS.has(ext)) return "text";
  return "binary";
}

export function buildFilePreview(filePath: string): {
  name: string;
  path: string;
  size: number;
  mime: string;
  kind: "text" | "image" | "pdf" | "binary";
  text?: string;
  truncated?: boolean;
} {
  const stat = fs.statSync(filePath);
  const kind = previewKindFor(filePath);
  const payload = {
    name: path.basename(filePath),
    path: filePath,
    size: stat.size,
    mime: contentTypeFor(filePath),
    kind,
  };
  if (kind !== "text") return payload;
  const length = Math.min(stat.size, PREVIEW_MAX_BYTES);
  const buffer = Buffer.alloc(length);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, buffer, 0, length, 0);
  } finally {
    fs.closeSync(fd);
  }
  return {
    ...payload,
    text: buffer.toString("utf8"),
    truncated: stat.size > PREVIEW_MAX_BYTES,
  };
}

export function contentDisposition(filename: string, download: boolean): string {
  const base = path.basename(filename).replace(/[\r\n]/g, "") || "download";
  const ascii = base.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_") || "download";
  const encoded = encodeURIComponent(base).replace(/['()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${download ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export function isDownloadableName(filePath: string, roots: string[]): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (FILE_EXTENSIONS.has(ext)) return true;
  if (ext) return false;
  return LOOSE_OUTPUT_ROOTS.some((root) => isInsideRoot(path.resolve(filePath), realRoot(root)))
    || roots.some((root) => isLooseOutputRoot(root) && isInsideRoot(path.resolve(filePath), realRoot(root)));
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

export function resolveSafeFilePath(requested: string, roots: string[]): string {
  const raw = requested.trim();
  if (!raw) {
    throw Object.assign(new Error("path is required"), { status: 400 });
  }
  if (raw.includes("\0")) {
    throw Object.assign(new Error("Invalid file path."), { status: 400 });
  }

  const resolved = path.resolve(raw);
  if (!isDownloadableName(resolved, roots)) {
    throw Object.assign(new Error("This file type cannot be downloaded."), { status: 415 });
  }

  let realFile: string;
  try {
    realFile = fs.realpathSync(resolved);
  } catch {
    throw Object.assign(new Error("File was not found."), { status: 404 });
  }

  if (!fs.statSync(realFile).isFile()) {
    throw Object.assign(new Error("Path is not a file."), { status: 400 });
  }

  if (!isDownloadableName(realFile, roots)) {
    throw Object.assign(new Error("This file type cannot be downloaded."), { status: 415 });
  }

  const allowed = roots.some((root) => isInsideRoot(realFile, realRoot(root)));
  if (!allowed) {
    throw Object.assign(new Error("File path is outside the allowed folders."), { status: 403 });
  }
  return realFile;
}

export function realRoot(root: string): string {
  const resolved = path.resolve(root);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

export function isInsideRoot(filePath: string, root: string): boolean {
  const relative = path.relative(root, filePath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export function isInsideOrEqualRoot(filePath: string, root: string): boolean {
  const relative = path.relative(root, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function safeExtraDirectory(workspaceRoot: string, directory?: string): string | undefined {
  if (!directory?.trim()) return undefined;
  const resolved = path.resolve(directory);
  const root = realRoot(workspaceRoot);
  const real = realRoot(resolved);
  if (!isInsideOrEqualRoot(real, root) && !isInsideOrEqualRoot(real, realRoot("/tmp/opencode"))) {
    return undefined;
  }
  return real;
}

function isLooseOutputRoot(root: string): boolean {
  const real = realRoot(root);
  return LOOSE_OUTPUT_ROOTS.some((item) => realRoot(item) === real) || real.includes(`${path.sep}spark-remote${path.sep}uploads`);
}

function uniqueRoots(roots: string[]): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const root of roots) {
    const key = path.resolve(root);
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(root);
  }
  return unique;
}
