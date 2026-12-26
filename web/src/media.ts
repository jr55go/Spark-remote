const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;
const LOCAL_IMAGE_PATH =
  /(?:^|[\s`"'(<])((?:\/tmp\/opencode|\/home\/[^\s"'<>]+\/Pictures|\/[^\s"'<>]+)\.(?:png|jpe?g|webp|gif))/gi;
const MARKDOWN_IMAGE = /!\[[^\]]*]\(([^)\s]+)\)/g;

export function isLocalImagePath(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//")) return false;
  if (trimmed.includes("..")) return false;
  return IMAGE_EXT.test(trimmed.split("?")[0] ?? "");
}

export function extractLocalImagePaths(text: string): string[] {
  const found = new Set<string>();
  for (const match of text.matchAll(MARKDOWN_IMAGE)) {
    const src = match[1] ?? "";
    const local = localPathFromSrc(src);
    if (local) found.add(local);
  }
  for (const match of text.matchAll(LOCAL_IMAGE_PATH)) {
    const local = (match[1] ?? "").replace(/[),.;]+$/, "");
    if (isLocalImagePath(local)) found.add(local);
  }
  return [...found];
}

export function localPathFromSrc(src: string): string | undefined {
  const trimmed = src.trim();
  if (isLocalImagePath(trimmed)) return trimmed.split("?")[0];
  try {
    const url = new URL(trimmed, "http://spark.local");
    if (url.pathname === "/api/media") {
      const mediaPath = url.searchParams.get("path") ?? "";
      if (isLocalImagePath(mediaPath)) return mediaPath;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function rewriteMarkdownMedia(source: string, toUrl: (absPath: string) => string): string {
  return source.replace(MARKDOWN_IMAGE, (full, src: string) => {
    const local = localPathFromSrc(src);
    return local ? full.replace(src, toUrl(local)) : full;
  });
}

export function rewriteRenderedMedia(html: string, toUrl: (absPath: string) => string): string {
  return html.replace(/<img\b([^>]*?)src=(["'])([^"']+)\2/gi, (full, attrs: string, quote: string, src: string) => {
    const local = localPathFromSrc(src);
    if (!local) return full;
    return `<img${attrs}src=${quote}${escapeAttr(toUrl(local))}${quote}`;
  });
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}
