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

describe("direct terminal", () => {
  it("runs commands on the host, keeps cwd, streams output, and stays inside allowed folders", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "spark-term-work-"));
    temps.push(workspace);
    const nested = path.join(workspace, "project");
    fs.mkdirSync(nested);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "secret-token", { workspaceRoot: workspace });
    closers.push(opencode.close, bridge.close);

    const denied = await fetch(`${bridge.url}/api/terminal?terminalId=phone`);
    expect(denied.status).toBe(401);

    const headers = { authorization: "Bearer secret-token", "content-type": "application/json" };
    const initial = await fetch(`${bridge.url}/api/terminal?terminalId=phone&directory=${encodeURIComponent(workspace)}`, {
      headers,
    });
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ cwd: fs.realpathSync(workspace), running: false });

    const first = await runCommand(bridge.url, headers, {
      terminalId: "phone",
      command: "pwd && echo spark-terminal",
      directory: workspace,
    });
    expect(first.stdout).toContain(fs.realpathSync(workspace));
    expect(first.stdout).toContain("spark-terminal");
    expect(first.exit?.code).toBe(0);

    const moved = await runCommand(bridge.url, headers, {
      terminalId: "phone",
      command: "cd project && pwd",
      directory: workspace,
    });
    expect(moved.stdout).toContain(fs.realpathSync(nested));
    expect(moved.exit?.cwd).toBe(fs.realpathSync(nested));

    const persisted = await fetch(`${bridge.url}/api/terminal?terminalId=phone`, { headers });
    expect(await persisted.json()).toMatchObject({ cwd: fs.realpathSync(nested) });

    const escaped = await runCommand(bridge.url, headers, {
      terminalId: "phone",
      command: "cd /etc && pwd",
    });
    expect(escaped.stderr).toMatch(/outside the allowed folders/);
    expect(escaped.exit?.cwd).toBe(fs.realpathSync(nested));

    const outside = await fetch(`${bridge.url}/api/terminal/cwd`, {
      method: "POST",
      headers,
      body: JSON.stringify({ terminalId: "phone", cwd: "/etc" }),
    });
    expect(outside.status).toBe(403);
  });

  it("cancels a running command", async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "spark-term-cancel-"));
    temps.push(workspace);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", { workspaceRoot: workspace });
    closers.push(opencode.close, bridge.close);

    const headers = { "content-type": "application/json" };
    const started = fetch(`${bridge.url}/api/terminal/exec`, {
      method: "POST",
      headers,
      body: JSON.stringify({ terminalId: "cancel", command: "sleep 20", directory: workspace }),
    });

    const began = Date.now();
    let running = false;
    while (Date.now() - began < 4000) {
      const state = await fetch(`${bridge.url}/api/terminal?terminalId=cancel`);
      const payload = (await state.json()) as { running: boolean; runId?: string };
      if (payload.running) {
        running = true;
        const cancelled = await fetch(`${bridge.url}/api/terminal/cancel`, {
          method: "POST",
          headers,
          body: JSON.stringify({ terminalId: "cancel", runId: payload.runId }),
        });
        expect(cancelled.status).toBe(200);
        expect(await cancelled.json()).toMatchObject({ cancelled: true });
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    expect(running).toBe(true);

    const response = await started;
    const body = await response.text();
    expect(body).toMatch(/"type":"exit"/);
    const after = await fetch(`${bridge.url}/api/terminal?terminalId=cancel`);
    expect(await after.json()).toMatchObject({ running: false });
  });
});

async function runCommand(
  base: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<{ stdout: string; stderr: string; exit?: { code: number | null; cwd?: string } }> {
  const response = await fetch(`${base}/api/terminal/exec`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  const text = await response.text();
  const chunks = text
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; data?: string; code?: number | null; cwd?: string });
  return {
    stdout: chunks.filter((chunk) => chunk.type === "stdout").map((chunk) => chunk.data ?? "").join(""),
    stderr: chunks.filter((chunk) => chunk.type === "stderr").map((chunk) => chunk.data ?? "").join(""),
    exit: chunks.find((chunk) => chunk.type === "exit") as { code: number | null; cwd?: string } | undefined,
  };
}
