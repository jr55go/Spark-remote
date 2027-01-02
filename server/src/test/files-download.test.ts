import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startBridge, startMockOpenCode } from "./helpers.js";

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

describe("created file discovery and download", () => {
  it("lists workspace files and downloads them as attachments", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-files-home-"));
    temps.push(homeDir);
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "spark-files-work-"));
    temps.push(workspace);
    fs.mkdirSync("/tmp/opencode", { recursive: true });

    const report = path.join(workspace, "quarterly report.pdf");
    fs.writeFileSync(report, "%PDF-demo");
    const csv = path.join(workspace, "notes.csv");
    fs.writeFileSync(csv, "a,b\n1,2\n");
    const script = path.join(workspace, "build.sh");
    fs.writeFileSync(script, "#!/bin/sh\necho hi\n");
    const output = "/tmp/opencode/agent-output.md";
    fs.writeFileSync(output, "# created\n");
    const secret = path.join(homeDir, "secret.pdf");
    fs.writeFileSync(secret, "%PDF-secret");
    const blocked = path.join(workspace, "id_rsa");
    fs.writeFileSync(blocked, "nope");

    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { homeDir, workspaceRoot: workspace });
    closers.push(opencode.close, bridge.close);

    const listed = await fetch(
      `${bridge.url}/api/workspace/files?directory=${encodeURIComponent(workspace)}&sessionID=ses_test`,
    );
    expect(listed.status).toBe(200);
    const payload = (await listed.json()) as { files: Array<{ name: string; path: string }> };
    const names = payload.files.map((file) => file.name);
    expect(names).toEqual(expect.arrayContaining(["quarterly report.pdf", "notes.csv", "build.sh", "agent-output.md"]));
    expect(names).not.toContain("id_rsa");
    expect(payload.files.some((file) => file.path === secret)).toBe(false);

    const download = await fetch(
      `${bridge.url}/api/files?path=${encodeURIComponent(report)}&download=1&directory=${encodeURIComponent(workspace)}`,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-type")).toBe("application/pdf");
    expect(download.headers.get("content-disposition")).toMatch(/attachment;/);
    expect(download.headers.get("content-disposition")).toMatch(/quarterly report\.pdf/);
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await download.text()).toBe("%PDF-demo");

    const markdown = await fetch(`${bridge.url}/api/files?path=${encodeURIComponent(output)}&download=1`);
    expect(markdown.status).toBe(200);
    expect(await markdown.text()).toContain("# created");

    const preview = await fetch(
      `${bridge.url}/api/files/preview?path=${encodeURIComponent(csv)}&directory=${encodeURIComponent(workspace)}`,
    );
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({
      name: "notes.csv",
      kind: "text",
      text: "a,b\n1,2\n",
      truncated: false,
    });

    const traversal = await fetch(
      `${bridge.url}/api/files?path=${encodeURIComponent(`${workspace}/../../etc/passwd`)}&download=1`,
    );
    expect(traversal.status).toBeGreaterThanOrEqual(400);

    const denied = await fetch(`${bridge.url}/api/files?path=${encodeURIComponent(secret)}&download=1`);
    expect(denied.status).toBe(403);

    const unknown = await fetch(`${bridge.url}/api/files?path=${encodeURIComponent(blocked)}&download=1`);
    expect(unknown.status).toBe(415);

    fs.unlinkSync(output);
  });

  it("lets a terminal-created file be listed and downloaded", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "spark-files-term-"));
    temps.push(workspace);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { workspaceRoot: workspace });
    closers.push(opencode.close, bridge.close);

    const created = await fetch(`${bridge.url}/api/terminal/exec`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        terminalId: "files",
        directory: workspace,
        command: "printf 'hello spark\\n' > created-from-terminal.txt",
      }),
    });
    expect(created.status).toBe(200);
    await created.text();

    const listed = await fetch(`${bridge.url}/api/workspace/files?directory=${encodeURIComponent(workspace)}`);
    const payload = (await listed.json()) as { files: Array<{ name: string; path: string }> };
    const file = payload.files.find((item) => item.name === "created-from-terminal.txt");
    expect(file).toBeTruthy();

    const download = await fetch(
      `${bridge.url}/api/files?path=${encodeURIComponent(file!.path)}&download=1&directory=${encodeURIComponent(workspace)}`,
    );
    expect(download.status).toBe(200);
    expect(download.headers.get("content-disposition")).toMatch(/attachment;/);
    expect(await download.text()).toBe("hello spark\n");
  });
});
