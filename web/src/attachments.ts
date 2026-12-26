import type { ChatAttachment } from "./types";

export const ATTACH_ACCEPT =
  "image/*,.pdf,.txt,.md,.markdown,.csv,.tsv,.json,.yml,.yaml,.xml,.html,.css,.js,.ts,.tsx,.py,.sh,.docx,.xlsx,.doc,.xls,.zip";

export const MAX_CLIENT_UPLOAD_BYTES = 25 * 1024 * 1024;

export interface PendingAttachment {
  localId: string;
  file: File;
  name: string;
  size: number;
  mime: string;
  kind: ChatAttachment["kind"];
  previewUrl?: string;
}

export function kindForFile(file: File): ChatAttachment["kind"] {
  const name = file.name.toLowerCase();
  if (file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/.test(name)) return "image";
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (/\.(docx|xlsx|doc|xls|rtf)$/.test(name)) return "office";
  if (name.endsWith(".zip")) return "archive";
  if (file.type.startsWith("text/") || /\.(txt|md|csv|json|py|ts|js|html|css|yml|yaml)$/.test(name)) return "text";
  return "other";
}

export function formatBytes(size?: number): string {
  if (!size || size < 0) return "";
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

export function pendingFromFiles(files: File[]): PendingAttachment[] {
  return files.map((file) => {
    const kind = kindForFile(file);
    return {
      localId: `local_${Math.random().toString(36).slice(2, 10)}`,
      file,
      name: file.name || "attachment",
      size: file.size,
      mime: file.type || "application/octet-stream",
      kind,
      previewUrl: kind === "image" ? URL.createObjectURL(file) : undefined,
    };
  });
}

export function revokePending(items: PendingAttachment[]) {
  for (const item of items) {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
}

const ARTIFACT_PATH =
  /(?:^|[\s`"'(<])((?:\/tmp\/opencode|\/home\/[^\s"'<>]+|\/[^\s"'<>]+)\.(?:pdf|csv|txt|md|html|htm|json|png|jpe?g|webp|gif|zip|py|sh|ts|js))/gi;

export function extractArtifactPaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(ARTIFACT_PATH)) {
    const value = (match[1] ?? "").replace(/[),.;]+$/, "");
    if (value.startsWith("/") && !value.includes("..")) found.add(value);
  }
  return [...found];
}

export function isImageAttachment(item: Pick<ChatAttachment, "kind" | "mime" | "name">): boolean {
  return item.kind === "image" || Boolean(item.mime?.startsWith("image/")) || /\.(png|jpe?g|webp|gif)$/i.test(item.name);
}
