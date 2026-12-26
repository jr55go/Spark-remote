import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { extractPdf, extractPdfLiterals, extractTextFile } from "../extract.js";
import { chooseAutoModel } from "../router.js";
import { parseAttachmentContext, stripAttachmentContext, wrapPromptWithAttachments, buildAttachmentContext } from "../attachments.js";
import { saveUpload, sanitizeFilename } from "../uploads.js";
import { startBridge, startMockOpenCode } from "./helpers.js";

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

const TEXT_PDF = Buffer.from(`%PDF-1.1
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj
4 0 obj << /Length 68 >> stream
BT /F1 18 Tf 20 80 Td (Quarterly revenue was 42 million dollars) Tj ET
endstream endobj
5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
trailer << /Root 1 0 R >>
%%EOF
`);

const SCANNED_PDF = Buffer.from(`%PDF-1.1
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R >> endobj
4 0 obj << /Length 0 >> stream
endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`);

const closers: Array<() => Promise<void>> = [];
const temps: string[] = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
  while (temps.length) {
    const dir = temps.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("uploads and extraction", () => {
  it("sanitizes filenames and rejects traversal-looking names", () => {
    expect(sanitizeFilename("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFilename("Q3 report.pdf")).toBe("Q3 report.pdf");
  });

  it("extracts text files and PDF literal text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-extract-"));
    temps.push(dir);
    const notes = path.join(dir, "notes.md");
    fs.writeFileSync(notes, "# Hello\nfrom markdown");
    expect(extractTextFile(notes).text).toContain("from markdown");
    expect(extractPdfLiterals(TEXT_PDF)).toMatch(/Quarterly revenue was 42 million dollars/);
  });

  it("falls back to OCR when a PDF has no extractable text", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-ocr-"));
    temps.push(dir);
    const pdf = path.join(dir, "scan.pdf");
    fs.writeFileSync(pdf, SCANNED_PDF);
    const result = extractPdf(pdf, {
      which: (bin) => ["pdftoppm", "tesseract"].includes(bin),
      run: (bin, args) => {
        if (bin === "pdftoppm") {
          const prefix = args.at(-1) ?? "";
          fs.writeFileSync(`${prefix}-1.png`, PNG);
          return { status: 0, stdout: "", stderr: "" };
        }
        if (bin === "tesseract") {
          return { status: 0, stdout: "Invoice total 19.00", stderr: "" };
        }
        return { status: 1, stdout: "", stderr: "missing" };
      },
    });
    expect(result.method).toBe("pdf-ocr");
    expect(result.scanned).toBe(true);
    expect(result.text).toContain("Invoice total 19.00");
    expect(result.pageImages.length).toBeGreaterThan(0);
  });

  it("stores uploads, serves them, and injects extracted PDF text into the prompt", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-upload-home-"));
    temps.push(homeDir);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { homeDir, workspaceRoot: homeDir });
    closers.push(opencode.close, bridge.close);

    await fetch(`${bridge.url}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ directory: homeDir, title: "Docs", mode: "build" }),
    });

    const uploaded = await fetch(`${bridge.url}/api/sessions/ses_test/uploads?filename=${encodeURIComponent("notes.txt")}`, {
      method: "POST",
      headers: { "content-type": "text/plain", "x-filename": "notes.txt" },
      body: "Spark Remote can read this note.",
    });
    expect(uploaded.status).toBe(201);
    const payload = await uploaded.json();
    expect(payload.upload.name).toBe("notes.txt");
    expect(payload.upload.path.startsWith(path.join(homeDir, ".local", "share", "spark-remote", "uploads"))).toBe(true);

    const traversal = await fetch(
      `${bridge.url}/api/sessions/ses_test/uploads?filename=${encodeURIComponent("../../etc/passwd")}`,
      { method: "POST", headers: { "content-type": "text/plain" }, body: "nope" },
    );
    expect(traversal.status).toBe(415);

    const served = await fetch(`${bridge.url}/api/sessions/ses_test/uploads/${payload.upload.id}`);
    expect(served.status).toBe(200);
    expect(await served.text()).toContain("Spark Remote can read this note.");

    const pdfUpload = await fetch(`${bridge.url}/api/sessions/ses_test/uploads?filename=brief.pdf`, {
      method: "POST",
      headers: { "content-type": "application/pdf" },
      body: TEXT_PDF,
    });
    const pdf = await pdfUpload.json();

    const prompted = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Summarize the attachment",
        mode: "build",
        attachmentIds: [payload.upload.id, pdf.upload.id],
      }),
    });
    expect(prompted.ok).toBe(true);
    const prompt = opencode.prompts.at(-1) ?? "";
    expect(prompt).toContain("[Spark Remote attachments]");
    expect(prompt).toContain("Spark Remote can read this note.");
    expect(prompt).toContain(payload.upload.path);
    expect(prompt).toMatch(/Quarterly revenue|brief\.pdf/);
    expect(opencode.promptFiles.at(-1)).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: "notes.txt" })]),
    );
  });

  it("rejects oversized or disallowed uploads", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-upload-home-"));
    temps.push(homeDir);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { homeDir });
    closers.push(opencode.close, bridge.close);
    await fetch(`${bridge.url}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ directory: homeDir, title: "Docs", mode: "build" }),
    });

    const blocked = await fetch(`${bridge.url}/api/sessions/ses_test/uploads?filename=payload.exe`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: "MZ",
    });
    expect(blocked.status).toBe(415);
  });
});

describe("vision auto routing", () => {
  const models = [
    { providerID: "ollama", id: "qwen3-coder-next:latest", name: "Qwen3 Coder Next", supportsTools: true },
    { providerID: "ollama", id: "gemma4:31b", name: "Gemma 4 31B", supportsTools: true, supportsVision: true },
    { providerID: "ollama", id: "qwen3:latest", name: "Qwen3 Latest", supportsTools: true },
  ];

  it("prefers an installed vision model when an image is attached", () => {
    const choice = chooseAutoModel({
      text: "What is in this picture?",
      mode: "build",
      models,
      availableBytes: 100 * 1024 ** 3,
      needsVision: true,
    });
    expect(choice.category).toBe("vision");
    expect(choice.model.id).toBe("gemma4:31b");
    expect(choice.reason).toMatch(/vision-capable/);
  });

  it("explains when no vision model is installed", () => {
    const choice = chooseAutoModel({
      text: "What is in this picture?",
      mode: "build",
      models: models.filter((model) => model.id !== "gemma4:31b"),
      availableBytes: 100 * 1024 ** 3,
      needsVision: true,
    });
    expect(choice.category).toBe("vision");
    expect(choice.reason).toMatch(/No vision-capable model is installed/);
  });
});

describe("attachment context", () => {
  it("round-trips extracted attachment notes", () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-ctx-"));
    temps.push(homeDir);
    const saved = saveUpload({ homeDir }, "ses_test", { name: "todo.csv", bytes: Buffer.from("a,b\n1,2\n") });
    const note = buildAttachmentContext([
      {
        upload: saved,
        extract: { text: "a,b\n1,2", truncated: false, method: "text", scanned: false, pageImages: [] },
      },
    ]);
    const wrapped = wrapPromptWithAttachments("Sum column b", note);
    expect(stripAttachmentContext(wrapped)).toBe("Sum column b");
    expect(parseAttachmentContext(wrapped)[0]?.path).toBe(saved.path);
  });
});
