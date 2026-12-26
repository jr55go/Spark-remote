import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clearOllamaCapabilityCache } from "../ollama-capabilities.js";
import { syncOllamaModelsToOpencodeConfig } from "../opencode-config.js";
import { listen, startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  clearOllamaCapabilityCache();
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("syncOllamaModelsToOpencodeConfig", () => {
  it("adds new Ollama models, writes a backup, and preserves other config keys", async () => {
    const fixture = await writeConfig({
      $schema: "https://opencode.ai/config.json",
      model: "ollama/qwen3:latest",
      skills: ["https://example.test/catalog/"],
      permission: { edit: "ask" },
      provider: {
        ollama: {
          npm: "@ai-sdk/openai-compatible",
          name: "Ollama",
          options: { baseURL: "http://127.0.0.1:11434/v1" },
          models: {
            "qwen3:latest": { name: "qwen3:latest", tools: true },
          },
        },
        vllm: {
          npm: "@ai-sdk/openai-compatible",
          name: "vLLM",
          models: { "nemotron-70b": { name: "Nemotron 70B", tools: true } },
        },
      },
    });
    const ollama = await startMockOllama([
      { name: "qwen3:latest", tools: true },
      { name: "qwen2.5-coder:32b", tools: true },
    ]);
    closers.push(ollama.close);

    let restarts = 0;
    const result = await syncOllamaModelsToOpencodeConfig({
      ollamaUrl: ollama.url,
      configPath: fixture.configPath,
      autoRestart: true,
      restartOpencode: async () => {
        restarts += 1;
        return true;
      },
    });

    expect(result).toMatchObject({
      changed: true,
      added: ["qwen2.5-coder:32b"],
      removed: [],
      restarted: true,
    });
    expect(restarts).toBe(1);
    expect(fs.existsSync(`${fixture.configPath}.bak`)).toBe(true);

    const saved = readJson(fixture.configPath);
    expect(saved.skills).toEqual(["https://example.test/catalog/"]);
    expect(saved.permission).toEqual({ edit: "ask" });
    expect(saved.provider.vllm.models["nemotron-70b"].name).toBe("Nemotron 70B");
    expect(saved.provider.ollama.options.baseURL).toBe("http://127.0.0.1:11434/v1");
    expect(saved.provider.ollama.models["qwen2.5-coder:32b"]).toMatchObject({
      name: "qwen2.5-coder:32b",
      tools: true,
    });
    expect(saved.model).toBe("ollama/qwen3:latest");
  });

  it("removes models that are no longer installed and repairs a missing default", async () => {
    const fixture = await writeConfig({
      model: "ollama/old-coder:latest",
      provider: {
        ollama: {
          models: {
            "old-coder:latest": { name: "old-coder:latest", tools: true },
            "qwen3:latest": { name: "qwen3:latest", tools: true },
          },
        },
      },
    });
    const ollama = await startMockOllama([{ name: "qwen3:latest", tools: true }]);
    closers.push(ollama.close);

    const result = await syncOllamaModelsToOpencodeConfig({
      ollamaUrl: ollama.url,
      configPath: fixture.configPath,
      autoRestart: false,
      restartOpencode: async () => {
        throw new Error("restart should not run when autoRestart is false");
      },
    });

    expect(result.changed).toBe(true);
    expect(result.removed).toEqual(["old-coder:latest"]);
    expect(result.restarted).toBe(false);
    const saved = readJson(fixture.configPath);
    expect(saved.provider.ollama.models["old-coder:latest"]).toBeUndefined();
    expect(saved.model).toBe("ollama/qwen3:latest");
  });

  it("is a no-op when models and tool flags already match", async () => {
    const fixture = await writeConfig({
      model: "ollama/qwen3:latest",
      provider: {
        ollama: {
          models: {
            "qwen3:latest": { name: "qwen3:latest", tools: true },
            "deepseek-r1:32b": { name: "deepseek-r1:32b", tools: false },
          },
        },
      },
    });
    const before = fs.readFileSync(fixture.configPath, "utf8");
    const ollama = await startMockOllama([
      { name: "qwen3:latest", tools: true },
      { name: "deepseek-r1:32b", tools: false },
    ]);
    closers.push(ollama.close);

    let restarts = 0;
    const result = await syncOllamaModelsToOpencodeConfig({
      ollamaUrl: ollama.url,
      configPath: fixture.configPath,
      autoRestart: true,
      restartOpencode: async () => {
        restarts += 1;
        return true;
      },
    });

    expect(result).toEqual({
      changed: false,
      added: [],
      removed: [],
      restarted: false,
      models: ["qwen3:latest", "deepseek-r1:32b"],
    });
    expect(restarts).toBe(0);
    expect(fs.readFileSync(fixture.configPath, "utf8")).toBe(before);
    expect(fs.existsSync(`${fixture.configPath}.bak`)).toBe(false);
  });

  it("updates a tools capability change and restarts only when the config changed", async () => {
    const fixture = await writeConfig({
      model: "ollama/qwen3:latest",
      provider: {
        ollama: {
          models: {
            "qwen3:latest": { name: "qwen3:latest", tools: false },
          },
        },
      },
    });
    const ollama = await startMockOllama([{ name: "qwen3:latest", tools: true }]);
    closers.push(ollama.close);

    let restarts = 0;
    const result = await syncOllamaModelsToOpencodeConfig({
      ollamaUrl: ollama.url,
      configPath: fixture.configPath,
      autoRestart: true,
      restartOpencode: async () => {
        restarts += 1;
        return true;
      },
    });

    expect(result.changed).toBe(true);
    expect(restarts).toBe(1);
    expect(readJson(fixture.configPath).provider.ollama.models["qwen3:latest"].tools).toBe(true);
  });
});

describe("POST /api/models/sync", () => {
  it("syncs live Ollama tags into opencode.json", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-sync-"));
    const configDir = path.join(homeDir, ".config", "opencode");
    fs.mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, "opencode.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          model: "ollama/qwen3:latest",
          skills: [],
          provider: {
            ollama: { models: { "qwen3:latest": { name: "qwen3:latest", tools: true } } },
            vllm: { models: {} },
          },
        },
        null,
        2,
      ),
    );

    const ollama = await startMockOllama([
      { name: "qwen3:latest", tools: true },
      { name: "gemma4:31b", tools: true },
    ]);
    const opencode = await startMockOpenCode();
    let restarts = 0;
    const bridge = await startBridge(
      opencode.url,
      "",
      { homeDir, opencodeConfigDir: configDir, ollamaUrl: ollama.url },
      {
        modelSync: {
          autoRestart: true,
          restartOpencode: async () => {
            restarts += 1;
            return true;
          },
        },
      },
    );
    closers.push(ollama.close, opencode.close, bridge.close);

    const synced = await fetch(`${bridge.url}/api/models/sync`, { method: "POST" }).then((res) => res.json());
    expect(synced.changed).toBe(true);
    expect(synced.added).toEqual(["gemma4:31b"]);
    expect(synced.removed).toEqual([]);
    expect(synced.restarted).toBe(true);
    expect(restarts).toBe(1);
    expect(readJson(configPath).provider.ollama.models["gemma4:31b"].tools).toBe(true);

    const again = await fetch(`${bridge.url}/api/models/sync`, { method: "POST" }).then((res) => res.json());
    expect(again.changed).toBe(false);
    expect(again.restarted).toBe(false);
    expect(restarts).toBe(1);
  });

  it("auto-syncs in the background when health sees a missing Ollama tag", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-autosync-"));
    const configDir = path.join(homeDir, ".config", "opencode");
    fs.mkdirSync(configDir, { recursive: true });
    const configPath = path.join(configDir, "opencode.json");
    fs.writeFileSync(
      configPath,
      JSON.stringify(
        {
          model: "ollama/qwen3:latest",
          provider: { ollama: { models: { "qwen3:latest": { name: "qwen3:latest", tools: true } } } },
        },
        null,
        2,
      ),
    );
    const ollama = await startMockOllama([
      { name: "qwen3:latest", tools: true },
      { name: "llama3.2:latest", tools: true },
    ]);
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(
      opencode.url,
      "",
      { homeDir, opencodeConfigDir: configDir, ollamaUrl: ollama.url },
      { modelSync: { autoSync: true, autoSyncCooldownMs: 0, autoRestart: false } },
    );
    closers.push(ollama.close, opencode.close, bridge.close);

    await fetch(`${bridge.url}/api/health`).then((res) => res.json());
    const started = Date.now();
    let saved = readJson(configPath);
    while (!saved.provider.ollama.models["llama3.2:latest"] && Date.now() - started < 3000) {
      await new Promise((resolve) => setTimeout(resolve, 40));
      saved = readJson(configPath);
    }
    expect(saved.provider.ollama.models["llama3.2:latest"]).toMatchObject({ tools: true });
  });
});

async function writeConfig(config: unknown) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-opencode-"));
  const configPath = path.join(dir, "opencode.json");
  fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
  return { dir, configPath };
}

function readJson(filePath: string) {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as {
    model: string;
    skills?: string[];
    permission?: unknown;
    provider: {
      ollama: { models: Record<string, { name: string; tools: boolean }>; options?: { baseURL?: string } };
      vllm: { models: Record<string, { name: string; tools: boolean }> };
    };
  };
}

async function startMockOllama(models: Array<{ name: string; tools: boolean }>) {
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/api/tags") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: models.map((model) => ({ name: model.name })) }));
      return;
    }
    if (req.method === "POST" && req.url === "/api/show") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as { name?: string };
      const match = models.find((model) => model.name === body.name);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          capabilities: match?.tools ? ["completion", "tools"] : ["completion", "thinking"],
        }),
      );
      return;
    }
    if (req.method === "GET" && req.url === "/api/ps") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ models: [] }));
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
