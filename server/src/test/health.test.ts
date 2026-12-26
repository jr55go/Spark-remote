import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { parseMeminfo, parseOllamaPs, readMemoryStats } from "../health.js";
import { listen, startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("memory and ollama parsers", () => {
  it("parses /proc/meminfo into used and available bytes", () => {
    const stats = parseMeminfo(`MemTotal:       131072000 kB
MemFree:         10485760 kB
MemAvailable:    32768000 kB
Buffers:           44348 kB
`);
    expect(stats).toEqual({
      totalBytes: 131072000 * 1024,
      availableBytes: 32768000 * 1024,
      usedBytes: (131072000 - 32768000) * 1024,
      usedPercent: 75,
    });
  });

  it("falls back to Node memory APIs when meminfo is missing", async () => {
    const stats = await readMemoryStats(async () => {
      throw new Error("ENOENT");
    });
    expect(stats.totalBytes).toBeGreaterThan(0);
    expect(stats.usedBytes).toBeGreaterThanOrEqual(0);
    expect(stats.availableBytes).toBeGreaterThanOrEqual(0);
    expect(stats.usedPercent).toBeGreaterThanOrEqual(0);
  });

  it("parses Ollama /api/ps loaded models", () => {
    expect(
      parseOllamaPs({
        models: [
          {
            name: "qwen3-coder:32b",
            size: 24051816857,
            size_vram: 24051816857,
            expires_at: "2026-12-26T04:30:00Z",
          },
          { model: "llama3.1:70b", size: 52177043456 },
        ],
      }),
    ).toEqual([
      {
        name: "qwen3-coder:32b",
        sizeBytes: 24051816857,
        sizeVramBytes: 24051816857,
        expiresAt: "2026-12-26T04:30:00Z",
      },
      { name: "llama3.1:70b", sizeBytes: 52177043456 },
    ]);
    expect(parseOllamaPs(undefined)).toEqual([]);
    expect(parseOllamaPs({ models: [] })).toEqual([]);
  });
});

describe("health endpoint memory", () => {
  it("includes live memory stats and loaded Ollama models", async () => {
    const opencode = await startMockOpenCode();
    const ollama = await startMockOllama();
    const bridge = await startBridge(opencode.url, "", { ollamaUrl: ollama.url });
    closers.push(opencode.close, ollama.close, bridge.close);

    const health = await fetch(`${bridge.url}/api/health`).then((res) => res.json());
    expect(health.memory.totalBytes).toBeGreaterThan(0);
    expect(health.memory.usedBytes).toBeGreaterThanOrEqual(0);
    expect(health.memory.availableBytes).toBeGreaterThanOrEqual(0);
    expect(health.memory.usedPercent).toBeGreaterThanOrEqual(0);
    expect(health.ollama.reachable).toBe(true);
    expect(health.ollama.loaded).toEqual([
      {
        name: "llama3.1:70b",
        sizeBytes: 52177043456,
        sizeVramBytes: 0,
        expiresAt: "2026-12-26T05:00:00Z",
      },
    ]);
  });

  it("returns an empty loaded list when Ollama is unreachable", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);

    const health = await fetch(`${bridge.url}/api/health`).then((res) => res.json());
    expect(health.ollama.reachable).toBe(false);
    expect(health.ollama.loaded).toEqual([]);
    expect(health.memory.totalBytes).toBeGreaterThan(0);
  });
});

async function startMockOllama() {
  const server = http.createServer((req, res) => {
    if (req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [{ name: "llama3.1:70b" }, { name: "qwen3-coder" }] }));
      return;
    }
    if (req.url === "/api/ps") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            {
              name: "llama3.1:70b",
              size: 52177043456,
              size_vram: 0,
              expires_at: "2026-12-26T05:00:00Z",
            },
          ],
        }),
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const url = await listen(server);
  return {
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
