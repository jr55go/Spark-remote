import { afterEach, describe, expect, it } from "vitest";
import { startBridge, startMockOpenCode } from "./helpers.js";
import { normalizeOpenCodeEvent, parseSseChunk, normalizeMessages } from "../normalize.js";
import { pickAgent } from "../app.js";
import { resolveSafePath } from "../folders.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("normalize", () => {
  it("maps OpenCode text and permission events", () => {
    expect(
      normalizeOpenCodeEvent({
        type: "session.text.delta",
        data: { sessionID: "ses_1", delta: "Hi" },
      }),
    ).toEqual([{ type: "text.delta", sessionID: "ses_1", messageID: undefined, delta: "Hi" }]);

    expect(
      normalizeOpenCodeEvent({
        type: "session.reasoning.delta",
        data: { sessionID: "ses_1", assistantMessageID: "msg_2", delta: "plan" },
      }),
    ).toEqual([{ type: "reasoning.delta", sessionID: "ses_1", messageID: "msg_2", delta: "plan" }]);

    expect(
      normalizeOpenCodeEvent({
        type: "session.status",
        data: { sessionID: "ses_1", status: { type: "idle" } },
      }),
    ).toEqual([{ type: "session.status", sessionID: "ses_1", status: "idle" }]);

    expect(
      normalizeOpenCodeEvent({
        type: "session.execution.failed",
        data: { sessionID: "ses_1", error: { message: "model load failed" } },
      }),
    ).toEqual([
      { type: "execution", sessionID: "ses_1", state: "failed", error: "model load failed" },
      { type: "session.status", sessionID: "ses_1", status: "failed" },
      { type: "error", sessionID: "ses_1", message: "model load failed" },
    ]);

    expect(
      normalizeOpenCodeEvent({
        type: "session.step.failed",
        data: { sessionID: "ses_1", error: { type: "aborted", message: "Step interrupted" } },
      }),
    ).toEqual([]);

    expect(
      normalizeOpenCodeEvent({
        type: "session.execution.interrupted",
        data: { sessionID: "ses_1" },
      }),
    ).toEqual([
      { type: "execution", sessionID: "ses_1", state: "interrupted" },
      { type: "session.status", sessionID: "ses_1", status: "idle" },
    ]);

    const asked = normalizeOpenCodeEvent({
      type: "permission.asked",
      data: { id: "per_1", sessionID: "ses_1", action: "shell", resources: ["npm test"] },
    });
    expect(asked[0]).toMatchObject({ type: "permission.asked", sessionID: "ses_1" });
  });

  it("parses SSE frames and assistant tool messages", () => {
    const parsed = parseSseChunk('data: {"type":"server.connected","data":{}}\n\ndata: {"type":"session.idle"');
    expect(parsed.events).toHaveLength(1);
    expect(parsed.rest).toContain("session.idle");

    const messages = normalizeMessages([
      {
        id: "msg_2",
        type: "assistant",
        time: { created: 2 },
        content: [
          { type: "text", text: "Done" },
          {
            type: "tool",
            id: "call_1",
            name: "bash",
            state: { status: "completed", input: { command: "ls" }, content: [{ type: "text", text: "README.md" }] },
          },
        ],
      },
    ]);
    expect(messages[0]?.parts?.[1]?.tool?.kind).toBe("shell");
  });

  it("picks plan and build agents", () => {
    const agents = [
      { id: "plan", name: "Plan" },
      { id: "build", name: "Build" },
    ];
    expect(pickAgent(agents, "plan")).toBe("plan");
    expect(pickAgent(agents, "build")).toBe("build");
  });

  it("rejects folder traversal", () => {
    expect(() => resolveSafePath("/tmp/workspace", "/etc")).toThrow(/outside/);
  });
});

describe("bridge server", () => {
  it("reports health and proxies sessions", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);

    const health = await fetch(`${bridge.url}/api/health`).then((res) => res.json());
    expect(health.bridge.ok).toBe(true);
    expect(health.opencode.reachable).toBe(true);
    expect(health.opencode.version).toBe("2.6.7");
    expect(health.vllm.reachable).toBe(false);
    expect(health.ollama.reachable).toBe(false);
    expect(health.memory.totalBytes).toBeGreaterThan(0);
    expect(health.ollama.loaded).toEqual([]);

    const created = await fetch(`${bridge.url}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ directory: "/tmp/demo", title: "Demo", mode: "build" }),
    }).then((res) => res.json());
    expect(created.session.id).toBe("ses_test");

    const listed = await fetch(`${bridge.url}/api/sessions`).then((res) => res.json());
    expect(listed.sessions).toHaveLength(1);

    const messages = await fetch(`${bridge.url}/api/sessions/ses_test/messages`).then((res) => res.json());
    expect(messages.messages[1].text).toContain("Hi from OpenCode");

    const models = await fetch(`${bridge.url}/api/models`).then((res) => res.json());
    expect(models.models[0].providerID).toBe("ollama");
  });

  it("enforces the optional bearer token", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "phone-token");
    closers.push(opencode.close, bridge.close);

    const denied = await fetch(`${bridge.url}/api/health`);
    expect(denied.status).toBe(401);

    const allowed = await fetch(`${bridge.url}/api/health`, {
      headers: { authorization: "Bearer phone-token" },
    });
    expect(allowed.status).toBe(200);
  });

  it("explains when OpenCode is down", async () => {
    const bridge = await startBridge("http://127.0.0.1:9");
    closers.push(bridge.close);
    const health = await fetch(`${bridge.url}/api/health`).then((res) => res.json());
    expect(health.opencode.reachable).toBe(false);
    expect(health.opencode.hint).toMatch(/opencode serve/);

    const sessions = await fetch(`${bridge.url}/api/sessions`);
    expect(sessions.status).toBe(503);
    const body = await sessions.json();
    expect(body.hint).toMatch(/OpenCode is not reachable/);
  });

  it("streams normalized events", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);

    const response = await fetch(`${bridge.url}/api/events`);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body?.getReader();
    const decoder = new TextDecoder();
    let text = "";
    const deadline = Date.now() + 2000;
    while (reader && Date.now() < deadline && !text.includes("text.delta")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    await reader?.cancel();
    expect(text).toContain("connected");
    expect(text).toContain("text.delta");
    expect(text).toContain("Hello");
  });
});
