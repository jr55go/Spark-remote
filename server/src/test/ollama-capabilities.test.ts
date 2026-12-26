import { afterEach, describe, expect, it, vi } from "vitest";
import {
  annotateModelsWithToolSupport,
  clearOllamaCapabilityCache,
  inspectOllamaModel,
  modelSupportsTools,
  parseOllamaShow,
} from "../ollama-capabilities.js";

afterEach(() => {
  clearOllamaCapabilityCache();
  vi.unstubAllGlobals();
});

describe("ollama capabilities", () => {
  it("reads tools from /api/show capabilities", () => {
    expect(parseOllamaShow("qwen3:latest", { capabilities: ["completion", "tools"] })).toMatchObject({
      supportsTools: true,
    });
    expect(parseOllamaShow("deepseek-r1:32b", { capabilities: ["completion", "thinking"] })).toMatchObject({
      supportsTools: false,
    });
    expect(parseOllamaShow("gemma4:31b", { capabilities: ["completion", "vision"] })).toMatchObject({
      supportsVision: true,
    });
  });

  it("treats unknown deepseek-r1 as unable to call tools", () => {
    expect(modelSupportsTools({ id: "deepseek-r1:32b", name: "DeepSeek R1" })).toBe(false);
    expect(modelSupportsTools({ id: "qwen3:latest", name: "Qwen3" })).toBe(true);
    expect(modelSupportsTools({ id: "deepseek-r1:32b", supportsTools: true })).toBe(true);
  });

  it("caches /api/show results and annotates models", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ capabilities: ["completion", "tools"] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = await inspectOllamaModel("http://127.0.0.1:11434", "qwen3:latest");
    const second = await inspectOllamaModel("http://127.0.0.1:11434", "qwen3:latest");
    expect(first.supportsTools).toBe(true);
    expect(second.supportsTools).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const annotated = await annotateModelsWithToolSupport(
      [{ id: "qwen3:latest", modelID: "qwen3:latest", providerID: "ollama", name: "Qwen3" }],
      "http://127.0.0.1:11434",
    );
    expect(annotated[0]?.supportsTools).toBe(true);
  });
});
