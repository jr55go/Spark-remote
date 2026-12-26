import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "./config.js";

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_PROMPT = 8;

export const IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"]);
export const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);

const ALLOWED_EXT = new Set([
  ...IMAGE_EXT,
  ".pdf",
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".jsonl",
  ".yml",
  ".yaml",
  ".xml",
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
  ".go",
  ".rs",
  ".java",
  ".c",
  ".cpp",
  ".h",
  ".sql",
  ".toml",
  ".ini",
  ".log",
  ".docx",
  ".xlsx",
  ".doc",
  ".xls",
  ".rtf",
  ".zip",
]);

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".jsonl": "application/jsonl",
  ".yml": "text/yaml",
  ".yaml": "text/yaml",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".py": "text/x-python",
  ".sh": "text/x-shellscript",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".doc": "application/msword",
  ".xls": "application/vnd.ms-excel",
  ".zip": "application/zip",
};

export interface StoredUpload {
  id: string;
  sessionID: string;
  name: string;
  mime: string;
  size: number;
  path: string;
  kind: "image" | "pdf" | "text" | "office" | "archive" | "other";
  createdAt: number;
}

export function uploadsRoot(config: Pick<BridgeConfig, "homeDir">): string {
  return path.join(config.homeDir, ".local", "share", "spark-remote", "uploads");
}

export function sessionUploadsDir(config: Pick<BridgeConfig, "homeDir">, sessionID: string): string {
  return path.join(uploadsRoot(config), sanitizeSessionId(sessionID));
}

export function sanitizeSessionId(sessionID: string): string {
  const cleaned = sessionID.replace(/[^A-Za-z0-9._-]/g, "");
  if (!cleaned || cleaned === "." || cleaned === "..") {
    throw Object.assign(new Error("Invalid session id."), { status: 400 });
  }
  return cleaned;
}

export function sanitizeFilename(name: string): string {
  const base = path.basename(name.replace(/\\/g, "/")).replace(/[\u0000-\u001f]/g, "").trim();
  const cleaned = base.replace(/[^A-Za-z0-9._ ()+-]/g, "_").replace(/^\.+/, "");
  if (!cleaned) return "upload.bin";
  return cleaned.slice(0, 180);
}

export function extensionOf(name: string): string {
  return path.extname(name).toLowerCase();
}

export function mimeFor(name: string, declared?: string): string {
  const ext = extensionOf(name);
  if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext];
  const mime = (declared ?? "").split(";")[0]?.trim().toLowerCase();
  return mime || "application/octet-stream";
}

export function kindFor(name: string, mime: string): StoredUpload["kind"] {
  const ext = extensionOf(name);
  if (IMAGE_EXT.has(ext) || IMAGE_MIME.has(mime)) return "image";
  if (ext === ".pdf" || mime === "application/pdf") return "pdf";
  if ([".docx", ".xlsx", ".doc", ".xls", ".rtf"].includes(ext)) return "office";
  if (ext === ".zip" || mime === "application/zip") return "archive";
  if (
    mime.startsWith("text/") ||
    mime.includes("json") ||
    mime.includes("xml") ||
    mime.includes("yaml") ||
    [".txt", ".md", ".csv", ".json", ".py", ".ts", ".js", ".html", ".css", ".yml", ".yaml"].includes(ext)
  ) {
    return "text";
  }
  return "other";
}

export function assertAllowedUpload(name: string, size: number): void {
  if (!Number.isFinite(size) || size <= 0) {
    throw Object.assign(new Error("Upload is empty."), { status: 400 });
  }
  if (size > MAX_UPLOAD_BYTES) {
    throw Object.assign(new Error(`File is larger than ${Math.round(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`), {
      status: 413,
    });
  }
  const ext = extensionOf(name);
  if (!ALLOWED_EXT.has(ext)) {
    throw Object.assign(new Error(`File type ${ext || "(none)"} is not allowed.`), { status: 415 });
  }
}

export function saveUpload(
  config: Pick<BridgeConfig, "homeDir">,
  sessionID: string,
  input: { name: string; mime?: string; bytes: Buffer },
): StoredUpload {
  const name = sanitizeFilename(input.name);
  assertAllowedUpload(name, input.bytes.length);
  const dir = sessionUploadsDir(config, sessionID);
  fs.mkdirSync(dir, { recursive: true });
  const id = `upl_${crypto.randomBytes(8).toString("hex")}`;
  const storedName = `${id}-${name}`;
  const filePath = path.join(dir, storedName);
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(filePath);
  if (!isInside(resolvedFile, resolvedDir)) {
    throw Object.assign(new Error("Upload path escaped the session folder."), { status: 400 });
  }
  fs.writeFileSync(resolvedFile, input.bytes);
  const mime = mimeFor(name, input.mime);
  const record: StoredUpload = {
    id,
    sessionID: sanitizeSessionId(sessionID),
    name,
    mime,
    size: input.bytes.length,
    path: resolvedFile,
    kind: kindFor(name, mime),
    createdAt: Date.now(),
  };
  fs.writeFileSync(path.join(dir, `${id}.json`), `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

export function readUpload(
  config: Pick<BridgeConfig, "homeDir">,
  sessionID: string,
  uploadId: string,
): StoredUpload {
  const id = sanitizeUploadId(uploadId);
  const metaPath = path.join(sessionUploadsDir(config, sessionID), `${id}.json`);
  if (!fs.existsSync(metaPath)) {
    throw Object.assign(new Error("Upload was not found."), { status: 404 });
  }
  const record = JSON.parse(fs.readFileSync(metaPath, "utf8")) as StoredUpload;
  const real = resolveExistingUploadPath(config, sessionID, record.path);
  return { ...record, path: real };
}

export function listUploads(config: Pick<BridgeConfig, "homeDir">, sessionID: string): StoredUpload[] {
  const dir = sessionUploadsDir(config, sessionID);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        return readUpload(config, sessionID, name.replace(/\.json$/, ""));
      } catch {
        return undefined;
      }
    })
    .filter((item): item is StoredUpload => Boolean(item))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function resolveExistingUploadPath(
  config: Pick<BridgeConfig, "homeDir">,
  sessionID: string,
  requested: string,
): string {
  const dir = sessionUploadsDir(config, sessionID);
  const resolved = path.resolve(requested);
  let realFile: string;
  try {
    realFile = fs.realpathSync(resolved);
  } catch {
    throw Object.assign(new Error("Upload file was not found."), { status: 404 });
  }
  const realDir = realRoot(dir);
  if (!isInside(realFile, realDir)) {
    throw Object.assign(new Error("Upload path is outside the session folder."), { status: 403 });
  }
  return realFile;
}

export function sanitizeUploadId(uploadId: string): string {
  const cleaned = uploadId.replace(/[^A-Za-z0-9._-]/g, "");
  if (!cleaned.startsWith("upl_")) {
    throw Object.assign(new Error("Invalid upload id."), { status: 400 });
  }
  return cleaned;
}

export function publicUpload(record: StoredUpload) {
  return {
    id: record.id,
    sessionID: record.sessionID,
    name: record.name,
    mime: record.mime,
    size: record.size,
    path: record.path,
    kind: record.kind,
    createdAt: record.createdAt,
  };
}

function realRoot(root: string): string {
  const resolved = path.resolve(root);
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

function isInside(filePath: string, root: string): boolean {
  const relative = path.relative(root, filePath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}
