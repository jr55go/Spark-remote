import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
const temps: string[] = [];
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
  "hex",
);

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

describe("/api/media", () => {
  it("serves an allowed png and rejects unsafe paths", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-media-home-"));
    temps.push(homeDir);
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "spark-media-work-"));
    temps.push(workspace);
    fs.mkdirSync("/tmp/opencode", { recursive: true });
    const allowed = "/tmp/opencode/dog_image.png";
    fs.writeFileSync(allowed, PNG);
    const pictures = path.join(homeDir, "Pictures");
    fs.mkdirSync(pictures);
    const picture = path.join(pictures, "cat.png");
    fs.writeFileSync(picture, PNG);
    const secret = path.join(homeDir, "secret.png");
    fs.writeFileSync(secret, PNG);
    const textFile = "/tmp/opencode/notes.txt";
    fs.writeFileSync(textFile, "nope");
    const outside = path.join(os.tmpdir(), `spark-outside-${Date.now()}.png`);
    fs.writeFileSync(outside, PNG);
    temps.push(outside);
    const escapeLink = "/tmp/opencode/escape.png";
    try {
      fs.unlinkSync(escapeLink);
    } catch {
      // ignore
    }
    fs.symlinkSync(outside, escapeLink);

    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { homeDir, workspaceRoot: workspace });
    closers.push(opencode.close, bridge.close);

    const ok = await fetch(`${bridge.url}/api/media?path=${encodeURIComponent(allowed)}`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await ok.arrayBuffer()).equals(PNG)).toBe(true);

    const pictured = await fetch(`${bridge.url}/api/media?path=${encodeURIComponent(picture)}`);
    expect(pictured.status).toBe(200);

    const traversal = await fetch(
      `${bridge.url}/api/media?path=${encodeURIComponent("/tmp/opencode/../../etc/passwd")}`,
    );
    expect(traversal.status).toBeGreaterThanOrEqual(400);

    const nonImage = await fetch(`${bridge.url}/api/media?path=${encodeURIComponent(textFile)}`);
    expect(nonImage.status).toBe(415);

    const denied = await fetch(`${bridge.url}/api/media?path=${encodeURIComponent(secret)}`);
    expect(denied.status).toBe(403);

    const symlink = await fetch(`${bridge.url}/api/media?path=${encodeURIComponent(escapeLink)}`);
    expect(symlink.status).toBe(403);

    fs.unlinkSync(allowed);
    fs.unlinkSync(textFile);
    fs.unlinkSync(escapeLink);
  });
});
