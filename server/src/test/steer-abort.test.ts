import { afterEach, describe, expect, it } from "vitest";
import { startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
const GB = 1024 ** 3;

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

async function createSession(bridgeUrl: string, model?: { id: string; providerID: string }) {
  await fetch(`${bridgeUrl}/api/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ directory: "/tmp/demo", title: "Demo", mode: "build", model }),
  });
}

describe("prompt interrupt and abort", () => {
  it("hands a mid-run steer to the active OpenCode session without aborting", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    const first = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "start a long job", mode: "build" }),
    }).then((res) => res.json());
    expect(first.ok).toBe(true);
    expect(opencode.isRunning()).toBe(true);

    const steered = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "stop that and write tests instead", mode: "build", interrupt: true }),
    }).then((res) => res.json());
    expect(steered.ok).toBe(true);
    expect(steered.aborted).toBeUndefined();
    expect(opencode.prompts.at(-1)).toContain("stop that and write tests instead");
    expect(opencode.promptBodies.at(-1)).toMatchObject({
      text: "stop that and write tests instead",
      delivery: "steer",
    });
    expect(opencode.interrupts).toEqual([]);
    expect(opencode.isRunning()).toBe(true);

    const abortAt = opencode.calls.findIndex(
      (call) =>
        call.method === "POST" &&
        (call.path === "/api/session/ses_test/abort" || call.path === "/api/session/ses_test/interrupt"),
    );
    expect(abortAt).toBe(-1);
  });

  it("accepts repeated steers on the same active session without aborting", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "start a long job", mode: "build" }),
    });

    for (const text of ["write tests first", "and keep the public API stable"]) {
      const steered = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text, mode: "build", interrupt: true }),
      }).then((res) => res.json());
      expect(steered.ok).toBe(true);
      expect(opencode.promptBodies.at(-1)).toMatchObject({ text, delivery: "steer" });
      expect(opencode.isRunning()).toBe(true);
    }

    expect(opencode.prompts).toEqual([
      "start a long job",
      "write tests first",
      "and keep the public API stable",
    ]);
    expect(opencode.interrupts).toEqual([]);
  });

  it("keeps Auto routing sticky to the session model on interrupt", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(
      opencode.url,
      "",
      {},
      {
        autoRouteContext: async () => ({
          models: [
            { providerID: "ollama", id: "qwen3-coder-next:latest", name: "Qwen3 Coder Next", supportsTools: true },
            { providerID: "ollama", id: "qwen3:latest", name: "Qwen3 Latest", supportsTools: true },
          ],
          availableBytes: 90 * GB,
          loaded: [{ name: "qwen3:latest", sizeBytes: 8 * GB }],
          tags: [
            { name: "qwen3-coder-next:latest" },
            { name: "qwen3:latest" },
          ],
        }),
      },
    );
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url, { id: "qwen3:latest", providerID: "ollama" });

    const switched = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Fix the TypeScript login bug",
        mode: "build",
        model: { providerID: "auto", id: "auto" },
      }),
    }).then((res) => res.json());
    expect(switched.routed?.id).toBe("qwen3-coder-next:latest");

    await fetch(`${bridge.url}/api/sessions/ses_test/model`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: { id: "qwen3:latest", providerID: "ollama" } }),
    });

    const sticky = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Fix the TypeScript login bug and add unit tests",
        mode: "build",
        interrupt: true,
        model: { providerID: "auto", id: "auto" },
      }),
    }).then((res) => res.json());
    expect(sticky.routed?.id).toBe("qwen3:latest");
    expect(sticky.routed?.reason).toMatch(/already-loaded|active session model|course correction/i);
    expect(opencode.modelUpdates.at(-1)).toMatchObject({
      model: { id: "qwen3:latest", providerID: "ollama" },
    });
  });

  it("injects DGX Spark 128 GB hardware context for model-discovery asks", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(
      opencode.url,
      "",
      {},
      {
        mediaProbe: {
          ollamaModels: [],
          exists: () => false,
          readDir: () => [],
          which: () => false,
          pythonImport: () => false,
          memory: {
            totalBytes: 128 * GB,
            usedBytes: 40 * GB,
            availableBytes: 88 * GB,
            usedPercent: 31.3,
          },
        },
      },
    );
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "download a video model that fits this machine", mode: "build" }),
    });
    const forwarded = opencode.prompts.at(-1) ?? "";
    expect(forwarded).toMatch(/NVIDIA DGX Spark/);
    expect(forwarded).toMatch(/128 GB unified LPDDR5X/);
    expect(forwarded).toMatch(/aarch64/);
    expect(forwarded).toMatch(/88\.0 GB free of 128\.0 GB/);
    expect(forwarded).toMatch(/FLUX\.1-schnell/);
    expect(forwarded).toMatch(/Wan2\.2/);
    expect(forwarded).toContain("download a video model that fits this machine");
  });

  it("keeps a hung first prompt alive while steer is delivered, then Stop still aborts", async () => {
    const opencode = await startMockOpenCode({ hangPrompt: true });
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    const firstPromise = fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hang until stopped", mode: "build" }),
    }).then((res) => res.json());

    const started = Date.now();
    while (!opencode.prompts.length && Date.now() - started < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(opencode.prompts).toHaveLength(1);

    const steered = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "focus on the failing test", mode: "build", interrupt: true }),
    }).then((res) => res.json());
    expect(steered.ok).toBe(true);
    expect(opencode.promptBodies.at(-1)).toMatchObject({ delivery: "steer" });
    expect(opencode.interrupts).toEqual([]);
    expect(opencode.isRunning()).toBe(true);

    const stopped = await fetch(`${bridge.url}/api/sessions/ses_test/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((res) => res.json());
    expect(stopped).toEqual({ ok: true, aborted: true });
    expect(opencode.interrupts).toContain("abort");
    expect(opencode.isRunning()).toBe(false);

    const firstResult = await firstPromise;
    expect(firstResult.ok).toBe(true);
  });

  it("returns aborted when Stop cancels an in-flight prompt fetch", async () => {
    const opencode = await startMockOpenCode({ hangPrompt: true });
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    const promptPromise = fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hang until stopped", mode: "build" }),
    }).then((res) => res.json());

    const started = Date.now();
    while (!opencode.prompts.length && Date.now() - started < 2000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(opencode.prompts).toHaveLength(1);

    const stopped = await fetch(`${bridge.url}/api/sessions/ses_test/abort`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((res) => res.json());
    expect(stopped).toEqual({ ok: true, aborted: true });
    expect(opencode.interrupts).toContain("abort");

    const promptResult = await promptPromise;
    expect(promptResult).toMatchObject({ ok: true, aborted: true });
  });

  it("returns aborted cleanly when the session is already idle", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);
    await createSession(bridge.url);

    const stopped = await fetch(`${bridge.url}/api/sessions/ses_test/interrupt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((res) => res.json());
    expect(stopped).toEqual({ ok: true, aborted: true });
  });
});
