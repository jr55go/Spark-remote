import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { IMAGE_EXT, type StoredUpload } from "./uploads.js";

export const EXTRACT_CHAR_CAP = 24_000;
export const SPARSE_PDF_CHARS = 80;
export const MAX_OCR_PAGES = 8;

export interface ExtractResult {
  text: string;
  truncated: boolean;
  method: "text" | "pdf-text" | "pdf-ocr" | "office" | "none";
  scanned: boolean;
  pageImages: string[];
  warning?: string;
}

export interface ExtractRuntime {
  which?: (bin: string) => boolean;
  run?: (bin: string, args: string[], options?: { timeoutMs?: number }) => { status: number; stdout: string; stderr: string };
  readFile?: (filePath: string) => Buffer;
}

export function extractAttachment(upload: StoredUpload, runtime: ExtractRuntime = {}): ExtractResult {
  if (upload.kind === "image") {
    return { text: "", truncated: false, method: "none", scanned: false, pageImages: [upload.path] };
  }
  if (upload.kind === "pdf") return extractPdf(upload.path, runtime);
  if (upload.kind === "office") return extractOffice(upload.path, runtime);
  if (upload.kind === "text" || looksLikeText(upload)) return extractTextFile(upload.path, runtime);
  return {
    text: "",
    truncated: false,
    method: "none",
    scanned: false,
    pageImages: [],
    warning: "No text preview is available for this file type. The agent can still open the local path.",
  };
}

export function extractTextFile(filePath: string, runtime: ExtractRuntime = {}): ExtractResult {
  const bytes = (runtime.readFile ?? fs.readFileSync)(filePath);
  const text = bytes.toString("utf8").replace(/\u0000/g, "");
  return capResult(text, "text", false, []);
}

export function extractPdf(filePath: string, runtime: ExtractRuntime = {}): ExtractResult {
  const which = runtime.which ?? defaultWhich;
  const run = runtime.run ?? defaultRun;
  let text = "";
  if (which("pdftotext")) {
    const result = run("pdftotext", ["-layout", "-enc", "UTF-8", filePath, "-"], { timeoutMs: 15000 });
    if (result.status === 0) text = result.stdout;
  }
  if (text.trim().length < SPARSE_PDF_CHARS) {
    const pythonText = extractPdfWithPython(filePath, run, which);
    if (pythonText.trim().length > text.trim().length) text = pythonText;
  }
  if (text.trim().length < SPARSE_PDF_CHARS) {
    const naive = extractPdfLiterals((runtime.readFile ?? fs.readFileSync)(filePath));
    if (naive.trim().length > text.trim().length) text = naive;
  }

  const scanned = text.trim().length < SPARSE_PDF_CHARS;
  const pageImages: string[] = [];
  if (scanned) {
    const rendered = renderPdfPages(filePath, runtime);
    pageImages.push(...rendered);
    const ocr = ocrImages(rendered, runtime);
    if (ocr.trim()) {
      return capResult(ocr, "pdf-ocr", true, pageImages);
    }
    return {
      ...capResult(text, text.trim() ? "pdf-text" : "none", true, pageImages),
      warning: pageImages.length
        ? "This PDF looks scanned. Page images were rendered so a vision model can read them."
        : "This PDF looks scanned and local OCR tools (pdftoppm/tesseract) were not available.",
    };
  }
  return capResult(text, "pdf-text", false, pageImages);
}

export function extractPdfLiterals(bytes: Buffer): string {
  const raw = bytes.toString("latin1");
  const chunks: string[] = [];
  for (const match of raw.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj/g)) {
    const inner = match[0].replace(/\)\s*Tj$/, "").slice(1);
    chunks.push(unescapePdf(inner));
  }
  for (const match of raw.matchAll(/\[(.*?)\]\s*TJ/gs)) {
    for (const part of match[1]?.matchAll(/\((?:\\.|[^\\)])*\)/g) ?? []) {
      chunks.push(unescapePdf(part[0].slice(1, -1)));
    }
  }
  return chunks.join(" ").replace(/\s+/g, " ").trim();
}

function extractOffice(filePath: string, runtime: ExtractRuntime): ExtractResult {
  const which = runtime.which ?? defaultWhich;
  const run = runtime.run ?? defaultRun;
  if (!which("python3")) {
    return {
      text: "",
      truncated: false,
      method: "none",
      scanned: false,
      pageImages: [],
      warning: "Office files are passed by path. Install python3 to preview Word/Excel text.",
    };
  }
  const script = `
import sys, zipfile, re, xml.etree.ElementTree as ET
path = sys.argv[1]
try:
    z = zipfile.ZipFile(path)
except Exception:
    sys.exit(2)
names = z.namelist()
chunks = []
if "word/document.xml" in names:
    xml = z.read("word/document.xml")
    root = ET.fromstring(xml)
    ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
    for node in root.iter("{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t"):
        if node.text:
            chunks.append(node.text)
        if node.tail:
            chunks.append(node.tail)
elif "xl/sharedStrings.xml" in names:
    xml = z.read("xl/sharedStrings.xml")
    root = ET.fromstring(xml)
    for node in root.iter("{http://schemas.openxmlformats.org/spreadsheetml/2006/main}t"):
        if node.text:
            chunks.append(node.text)
print(" ".join(chunks))
`;
  const result = run("python3", ["-c", script, filePath], { timeoutMs: 10000 });
  if (result.status !== 0) {
    return {
      text: "",
      truncated: false,
      method: "none",
      scanned: false,
      pageImages: [],
      warning: "Could not preview this Office file. The agent can still open the local path.",
    };
  }
  return capResult(result.stdout, "office", false, []);
}

function extractPdfWithPython(
  filePath: string,
  run: NonNullable<ExtractRuntime["run"]>,
  which: NonNullable<ExtractRuntime["which"]>,
): string {
  if (!which("python3")) return "";
  const script = `
import sys
path = sys.argv[1]
text = ""
for mod in ("pypdf", "PyPDF2"):
    try:
        reader = __import__(mod).PdfReader(path)
        text = "\\n".join((page.extract_text() or "") for page in reader.pages)
        break
    except Exception:
        continue
print(text)
`;
  const result = run("python3", ["-c", script, filePath], { timeoutMs: 15000 });
  return result.status === 0 ? result.stdout : "";
}

function renderPdfPages(filePath: string, runtime: ExtractRuntime): string[] {
  const which = runtime.which ?? defaultWhich;
  const run = runtime.run ?? defaultRun;
  if (!which("pdftoppm")) return [];
  const dir = fs.mkdtempSync(path.join(path.dirname(filePath), "ocr-"));
  const prefix = path.join(dir, "page");
  const result = run("pdftoppm", ["-png", "-r", "140", "-f", "1", "-l", String(MAX_OCR_PAGES), filePath, prefix], {
    timeoutMs: 30000,
  });
  if (result.status !== 0) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".png"))
    .sort()
    .map((name) => path.join(dir, name));
}

function ocrImages(images: string[], runtime: ExtractRuntime): string {
  const which = runtime.which ?? defaultWhich;
  const run = runtime.run ?? defaultRun;
  if (!images.length || !which("tesseract")) return "";
  const pages: string[] = [];
  for (const image of images.slice(0, MAX_OCR_PAGES)) {
    const result = run("tesseract", [image, "stdout", "-l", "eng"], { timeoutMs: 20000 });
    if (result.status === 0 && result.stdout.trim()) {
      pages.push(result.stdout.trim());
    }
  }
  return pages.join("\n\n");
}

function capResult(
  text: string,
  method: ExtractResult["method"],
  scanned: boolean,
  pageImages: string[],
): ExtractResult {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  const truncated = normalized.length > EXTRACT_CHAR_CAP;
  return {
    text: truncated ? `${normalized.slice(0, EXTRACT_CHAR_CAP)}\n\n[Extract truncated]` : normalized,
    truncated,
    method,
    scanned,
    pageImages,
  };
}

function looksLikeText(upload: StoredUpload): boolean {
  return IMAGE_EXT.has(path.extname(upload.name).toLowerCase()) ? false : upload.mime.startsWith("text/");
}

function unescapePdf(value: string): string {
  return value
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function defaultWhich(bin: string): boolean {
  const result = spawnSync("which", [bin], { encoding: "utf8" });
  return result.status === 0 && Boolean(result.stdout.trim());
}

function defaultRun(bin: string, args: string[], options: { timeoutMs?: number } = {}) {
  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 15000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, LANG: process.env.LANG || "C.UTF-8" },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

export function commandExists(bin: string): boolean {
  return defaultWhich(bin);
}

export function tmpDirHint(): string {
  return os.tmpdir();
}
