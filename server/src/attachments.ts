import { pathToFileURL } from "node:url";
import { extractAttachment, type ExtractResult, type ExtractRuntime } from "./extract.js";
import { publicUpload, readUpload, type StoredUpload } from "./uploads.js";
import type { BridgeConfig } from "./config.js";

export const ATTACHMENT_CONTEXT_START = "[Spark Remote attachments]";
export const ATTACHMENT_CONTEXT_END = "[End Spark Remote attachments]";

export interface PreparedAttachment {
  upload: StoredUpload;
  extract: ExtractResult;
}

export interface OpenCodeFileAttachment {
  uri: string;
  name: string;
  description?: string;
}

export function prepareAttachments(
  config: Pick<BridgeConfig, "homeDir">,
  sessionID: string,
  attachmentIds: string[],
  runtime: ExtractRuntime = {},
): PreparedAttachment[] {
  return attachmentIds.map((id) => {
    const upload = readUpload(config, sessionID, id);
    return { upload, extract: extractAttachment(upload, runtime) };
  });
}

export function attachmentsNeedVision(prepared: PreparedAttachment[]): boolean {
  return prepared.some(
    (item) => item.upload.kind === "image" || (item.upload.kind === "pdf" && (item.extract.scanned || item.extract.pageImages.length > 0)),
  );
}

export function buildAttachmentContext(
  prepared: PreparedAttachment[],
  options: { visionModel?: string; missingVision?: boolean } = {},
): string {
  if (!prepared.length) return "";
  const lines = [ATTACHMENT_CONTEXT_START];
  lines.push(
    "The user attached local files. Read them from the paths below. Prefer the extracted text when it is present.",
  );
  if (options.visionModel) {
    lines.push(`A vision-capable local model is available: ${options.visionModel}. Use it to inspect images and scanned PDF pages.`);
  }
  if (options.missingVision) {
    lines.push(
      "No vision-capable Ollama model is installed. If the user wants you to see an image or scanned PDF, offer to pull gemma4:31b (or another local vision model) and wait for a yes before downloading.",
    );
  }
  for (const item of prepared) {
    const { upload, extract } = item;
    lines.push("");
    lines.push(`File: ${upload.name}`);
    lines.push(`Kind: ${upload.kind}`);
    lines.push(`MIME: ${upload.mime}`);
    lines.push(`Size: ${upload.size} bytes`);
    lines.push(`Path: ${upload.path}`);
    if (extract.method !== "none") lines.push(`Extraction: ${extract.method}${extract.truncated ? " (truncated)" : ""}`);
    if (extract.warning) lines.push(`Note: ${extract.warning}`);
    if (extract.pageImages.length) {
      lines.push("Page images:");
      for (const image of extract.pageImages) lines.push(`- ${image}`);
    }
    if (extract.text) {
      lines.push("Extracted text:");
      lines.push(extract.text);
    } else if (upload.kind !== "image") {
      lines.push("Extracted text: (none)");
    }
  }
  lines.push(ATTACHMENT_CONTEXT_END);
  return lines.join("\n");
}

export function wrapPromptWithAttachments(userText: string, note: string): string {
  if (!note) return userText;
  const request = userText.trim() || "Please look at the attached file(s).";
  return `${note}\n\nUser request:\n${request}`;
}

export function stripAttachmentContext(text: string): string {
  if (!text.includes(ATTACHMENT_CONTEXT_START)) return text;
  const end = text.indexOf(ATTACHMENT_CONTEXT_END);
  if (end < 0) return text;
  const rest = text.slice(end + ATTACHMENT_CONTEXT_END.length).replace(/^\s*User request:\s*/i, "").trim();
  return rest || text;
}

export function parseAttachmentContext(text: string): Array<{
  name: string;
  path: string;
  mime?: string;
  kind?: string;
  size?: number;
}> {
  if (!text.includes(ATTACHMENT_CONTEXT_START)) return [];
  const end = text.indexOf(ATTACHMENT_CONTEXT_END);
  const block = end >= 0 ? text.slice(0, end) : text;
  const files: Array<{ name: string; path: string; mime?: string; kind?: string; size?: number }> = [];
  const chunks = block.split(/\nFile: /).slice(1);
  for (const chunk of chunks) {
    const lines = chunk.split("\n");
    const name = (lines[0] ?? "").trim();
    const pathLine = lines.find((line) => line.startsWith("Path: "));
    const mimeLine = lines.find((line) => line.startsWith("MIME: "));
    const kindLine = lines.find((line) => line.startsWith("Kind: "));
    const sizeLine = lines.find((line) => line.startsWith("Size: "));
    const filePath = pathLine?.slice(6).trim();
    if (!name || !filePath) continue;
    files.push({
      name,
      path: filePath,
      mime: mimeLine?.slice(6).trim(),
      kind: kindLine?.slice(6).trim(),
      size: sizeLine ? Number(sizeLine.replace(/[^\d]/g, "")) : undefined,
    });
  }
  return files;
}

export function toOpenCodeFiles(prepared: PreparedAttachment[]): OpenCodeFileAttachment[] {
  const files: OpenCodeFileAttachment[] = [];
  for (const item of prepared) {
    files.push({
      uri: pathToFileURL(item.upload.path).href,
      name: item.upload.name,
      description: `${item.upload.kind} attachment stored at ${item.upload.path}`,
    });
    for (const image of item.extract.pageImages) {
      files.push({
        uri: pathToFileURL(image).href,
        name: `${item.upload.name} page`,
        description: `Rendered page from ${item.upload.path}`,
      });
    }
  }
  return files;
}

export function attachmentsForClient(prepared: PreparedAttachment[]) {
  return prepared.map((item) => ({
    ...publicUpload(item.upload),
    extractMethod: item.extract.method,
    scanned: item.extract.scanned,
    previewText: item.extract.text.slice(0, 280),
  }));
}
