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

const ARTIFACT_EXT =
  "pdf|csv|tsv|txt|md|markdown|html|htm|json|jsonl|png|jpe?g|webp|gif|svg|zip|tar|gz|tgz|7z|py|sh|bash|ts|tsx|js|jsx|yml|yaml|xml|toml|sql|log|docx|xlsx|pptx|doc|xls|ppt|odt|ods|rtf|wav|mp3|mp4|webm|ipynb|go|rs|java";

const ABSOLUTE_ARTIFACT_PATH = new RegExp(
  String.raw`(?:^|[\s\`"'(<\[])((?:\/tmp\/opencode|\/home\/[^\s"'<>]+|\/[^\s"'<>]+)\.(?:${ARTIFACT_EXT}))`,
  "gi",
);

const RELATIVE_ARTIFACT_PATH = new RegExp(
  String.raw`(?:^|[\s\`"'(<\[])((?:\.{1,2}\/)?(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.(?:${ARTIFACT_EXT}))`,
  "gi",
);

export function extractArtifactPaths(text: string, directory?: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(ABSOLUTE_ARTIFACT_PATH)) {
    const value = cleanArtifactPath(match[1] ?? "");
    if (value.startsWith("/") && !value.includes("..")) found.add(value);
  }
  if (directory) {
    for (const match of text.matchAll(RELATIVE_ARTIFACT_PATH)) {
      const value = cleanArtifactPath(match[1] ?? "");
      if (!value || value.startsWith("/") || value.includes("://") || value.includes("..")) continue;
      if (value.split("/").some((part) => part.startsWith("."))) continue;
      found.add(joinPath(directory, value));
    }
  }
  return [...found];
}

export function collectMessageArtifacts(
  message: { text: string; parts?: Array<{ text?: string; tool?: { summary?: string; detail?: string } }> },
  directory?: string,
): string[] {
  const chunks = [
    message.text,
    ...(message.parts ?? []).flatMap((part) => [part.text ?? "", part.tool?.summary ?? "", part.tool?.detail ?? ""]),
  ];
  return extractArtifactPaths(chunks.join("\n"), directory);
}

function cleanArtifactPath(value: string): string {
  return value.replace(/[),.;:]+$/, "").replace(/^['"]|['"]$/g, "");
}

function joinPath(directory: string, relative: string): string {
  return `${directory.replace(/\/$/, "")}/${relative.replace(/^\.\//, "")}`;
}

export function isImageAttachment(item: Pick<ChatAttachment, "kind" | "mime" | "name">): boolean {
  return item.kind === "image" || Boolean(item.mime?.startsWith("image/")) || /\.(png|jpe?g|webp|gif)$/i.test(item.name);
}
