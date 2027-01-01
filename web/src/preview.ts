export const PREVIEW_MAX_BYTES = 256 * 1024;

const TEXT_EXT =
  /\.(txt|md|markdown|csv|tsv|json|jsonl|log|ya?ml|xml|toml|ini|html|htm|css|js|jsx|ts|tsx|py|sh|bash|sql|go|rs|java|c|cpp|h|rb|php|svg)$/i;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|svg|bmp)$/i;
const PDF_EXT = /\.pdf$/i;

export type PreviewKind = "text" | "image" | "pdf" | "binary";

export function previewKindFor(nameOrPath: string, mime?: string): PreviewKind {
  const name = nameOrPath.split("?")[0] ?? nameOrPath;
  if (mime?.startsWith("image/") || IMAGE_EXT.test(name)) return "image";
  if (mime === "application/pdf" || PDF_EXT.test(name)) return "pdf";
  if (mime?.startsWith("text/") || mime === "application/json" || mime === "application/xml" || TEXT_EXT.test(name)) {
    return "text";
  }
  return "binary";
}

export function formatElapsed(ms: number): string {
  if (!ms) return "0.0s";
  if (ms < 100) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function mimeFromName(name: string): string {
  const ext = name.split(".").at(-1)?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    txt: "text/plain",
    md: "text/markdown",
    csv: "text/csv",
    json: "application/json",
    pdf: "application/pdf",
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    zip: "application/zip",
    html: "text/html",
    css: "text/css",
    js: "text/javascript",
    ts: "text/plain",
    py: "text/x-python",
    sh: "text/x-shellscript",
    yml: "text/yaml",
    yaml: "text/yaml",
    log: "text/plain",
  };
  return map[ext] ?? "application/octet-stream";
}

export function truncatePreviewText(text: string, maxBytes = PREVIEW_MAX_BYTES): { text: string; truncated: boolean } {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  return { text: new TextDecoder().decode(bytes.slice(0, maxBytes)), truncated: true };
}
