import { mimeFromName } from "./preview";

export type DownloadOutcome = "shared" | "downloaded" | "opened" | "cancelled";

export interface DownloadResult {
  outcome: DownloadOutcome;
  message: string;
}

export function filenameFromPath(filePath: string): string {
  return filePath.split("/").filter(Boolean).at(-1) || "download";
}

export async function downloadFromUrl(
  url: string,
  filename: string,
  token?: string,
): Promise<DownloadResult> {
  const headers: Record<string, string> = { accept: "*/*" };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, credentials: "include" });
  if (!response.ok) {
    let message = `Download failed (${response.status})`;
    try {
      const payload = (await response.json()) as { message?: string };
      if (payload.message) message = payload.message;
    } catch {
      // Keep the status message.
    }
    throw new Error(message);
  }
  const raw = await response.blob();
  const type = usableMime(raw.type) || mimeFromName(filename);
  const blob = raw.type === type ? raw : new Blob([raw], { type });
  return downloadBlob(blob, filename, url);
}

export async function downloadBlob(blob: Blob, filename: string, fallbackUrl?: string): Promise<DownloadResult> {
  const type = usableMime(blob.type) || mimeFromName(filename);
  const file = new File([blob], filename, { type });

  if (shouldUseShareSheet() && typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return {
        outcome: "shared",
        message: `Choose Save to Files to keep ${filename} on this device.`,
      };
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return { outcome: "cancelled", message: `Save cancelled for ${filename}.` };
      }
    }
  }

  try {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = filename;
    link.rel = "noopener";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
    return { outcome: "downloaded", message: `Download started for ${filename}.` };
  } catch {
    if (fallbackUrl) {
      window.open(fallbackUrl, "_blank", "noopener,noreferrer");
      return {
        outcome: "opened",
        message: `Opened ${filename}. Use Share or Save if it does not download automatically.`,
      };
    }
    throw new Error(`Could not save ${filename} on this device.`);
  }
}

export function isIos(): boolean {
  if (typeof navigator === "undefined") return false;
  return /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
}

export function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const media = window.matchMedia?.("(display-mode: standalone)")?.matches;
  const iosStandalone = Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return Boolean(media || iosStandalone);
}

function shouldUseShareSheet(): boolean {
  return isIos() || isStandalonePwa();
}

function usableMime(value?: string): string | undefined {
  if (!value || value === "application/octet-stream") return undefined;
  return value;
}
