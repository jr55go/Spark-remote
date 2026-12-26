import { afterEach, describe, expect, it } from "vitest";
import { chooseAutoModel, classifyTask } from "../router.js";
import { startBridge, startMockOpenCode } from "./helpers.js";

const GB = 1024 ** 3;

const MODELS = [
  { providerID: "ollama", id: "qwen3-coder-next:latest", name: "Qwen3 Coder Next" },
  { providerID: "ollama", id: "qwen2.5-coder:32b", name: "Qwen2.5 Coder 32B" },
  { providerID: "ollama", id: "qwen3-coder:32b", name: "Qwen3 Coder 32B" },
  { providerID: "ollama", id: "gemma4:31b", name: "Gemma 4 31B" },
  { providerID: "ollama", id: "qwen3:latest", name: "Qwen3 Latest" },
  { providerID: "ollama", id: "deepseek-r1:32b", name: "DeepSeek R1 32B", supportsTools: false },
  { providerID: "ollama", id: "llama3.2:latest", name: "Llama 3.2" },
  { providerID: "ollama", id: "llama3.2:1b", name: "Llama 3.2 1B" },
  { providerID: "vllm", id: "nemotron-3.5-super", name: "Nemotron 3.5 Super" },
  { providerID: "vllm", id: "nemotron:70b", name: "Nemotron 70B" },
];

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("classifyTask", () => {
  it("classifies the four routing categories", () => {
    expect(classifyTask("hi", "build")).toBe("quick");
    expect(classifyTask("thanks", "plan")).toBe("quick");
    expect(classifyTask("what time is it", "build")).toBe("quick");
    expect(classifyTask("Fix the TypeScript login bug", "build")).toBe("coding");
    expect(classifyTask("Add a health endpoint", "build")).toBe("coding");
    expect(classifyTask("Compare two database designs", "plan")).toBe("reasoning");
    expect(classifyTask("Why is the deploy stuck?", "build")).toBe("reasoning");
    expect(classifyTask("Write a friendly birthday note", "plan")).toBe("chat");
    expect(classifyTask("create an image of a dog", "build")).toBe("media");
    expect(classifyTask("make a video of waves", "build")).toBe("media");
  });
});

describe("chooseAutoModel", () => {
  it("prefers qwen3-coder-next for coding when RAM is plentiful", () => {
    const choice = chooseAutoModel({
      text: "Debug the failing API test in server/src/app.ts",
      mode: "build",
      models: MODELS,
      availableBytes: 100 * GB,
    });
    expect(choice.category).toBe("coding");
    expect(choice.model).toEqual({ providerID: "ollama", id: "qwen3-coder-next:latest" });
    expect(choice.reason).toMatch(/Best local coding model/);
    expect(choice.label).toBe("qwen3-coder-next:latest");
  });

  it("falls back to a lighter coder when RAM is tight", () => {
    const choice = chooseAutoModel({
      text: "Fix the Python script",
      mode: "build",
      models: MODELS,
      availableBytes: 32 * GB,
    });
    expect(choice.category).toBe("coding");
    expect(choice.model.id).toBe("qwen2.5-coder:32b");
    expect(choice.reason).toBe("Using lighter coder model because RAM is tight");
  });

  it("prefers an already-loaded coder when the top model is not loaded", () => {
    const choice = chooseAutoModel({
      text: "Refactor the bash deploy script",
      mode: "build",
      models: MODELS,
      availableBytes: 40 * GB,
      loaded: [{ name: "qwen2.5-coder:32b", sizeBytes: 22 * GB }],
    });
    expect(choice.model.id).toBe("qwen2.5-coder:32b");
    expect(choice.reason).toMatch(/already-loaded|RAM is tight/);
  });

  it("can still pick a massive coder when it is already loaded", () => {
    const choice = chooseAutoModel({
      text: "Create a small HTML tool",
      mode: "build",
      models: MODELS,
      availableBytes: 12 * GB,
      loaded: [{ name: "qwen3-coder-next:latest", sizeBytes: 56 * GB }],
    });
    expect(choice.model.id).toBe("qwen3-coder-next:latest");
  });

  it("skips non-tool reasoning models and uses nemotron only for heavy requests with lots of RAM", () => {
    const ordinary = chooseAutoModel({
      text: "Analyze the architecture tradeoffs",
      mode: "plan",
      models: MODELS,
      availableBytes: 100 * GB,
    });
    expect(ordinary.category).toBe("reasoning");
    expect(ordinary.model.id).toBe("gemma4:31b");

    const toolCapableReasoner = chooseAutoModel({
      text: "Analyze the architecture tradeoffs",
      mode: "plan",
      models: MODELS.map((model) =>
        model.id === "deepseek-r1:32b" ? { ...model, supportsTools: true } : model,
      ),
      availableBytes: 100 * GB,
    });
    expect(toolCapableReasoner.model.id).toBe("deepseek-r1:32b");

    const heavyTight = chooseAutoModel({
      text: "Give me the deepest possible reasoning on this proof",
      mode: "plan",
      models: MODELS,
      availableBytes: 90 * GB,
    });
    expect(heavyTight.model.id).toBe("gemma4:31b");

    const heavyFree = chooseAutoModel({
      text: "Give me the deepest possible reasoning on this proof",
      mode: "plan",
      models: MODELS,
      availableBytes: 110 * GB,
    });
    expect(heavyFree.model.id).toBe("nemotron-3.5-super");
  });

  it("never auto-routes to a model that cannot call tools", () => {
    const choice = chooseAutoModel({
      text: "Fix the TypeScript login bug",
      mode: "build",
      models: [
        { providerID: "ollama", id: "deepseek-r1:32b", name: "DeepSeek R1 32B", supportsTools: false },
        { providerID: "ollama", id: "qwen3-coder-next:latest", name: "Qwen3 Coder Next", supportsTools: true },
      ],
      availableBytes: 100 * GB,
    });
    expect(choice.model.id).toBe("qwen3-coder-next:latest");
  });

  it("picks a fast small model for quick messages", () => {
    const choice = chooseAutoModel({
      text: "hi",
      mode: "build",
      models: MODELS,
      availableBytes: 80 * GB,
    });
    expect(choice.category).toBe("quick");
    expect(choice.model.id).toBe("qwen3:latest");
  });

  it("prefers an already-loaded small model for quick messages", () => {
    const choice = chooseAutoModel({
      text: "thanks",
      mode: "build",
      models: MODELS,
      availableBytes: 20 * GB,
      loaded: [{ name: "llama3.2:latest", sizeBytes: 4 * GB }],
    });
    expect(choice.category).toBe("quick");
    expect(choice.model.id).toBe("llama3.2:latest");
  });

  it("routes image generation to a tool-capable coder", () => {
    const choice = chooseAutoModel({
      text: "create an image of a dog",
      mode: "build",
      models: MODELS,
      availableBytes: 100 * GB,
    });
    expect(choice.category).toBe("media");
    expect(choice.model.id).toBe("qwen3-coder-next:latest");
    expect(choice.reason).toMatch(/media generation/);
  });

  it("prefers gemma4 for everyday chat", () => {
    const choice = chooseAutoModel({
      text: "What do you think about remote work these days?",
      mode: "build",
      models: MODELS,
      availableBytes: 80 * GB,
    });
    expect(choice.category).toBe("chat");
    expect(choice.model.id).toBe("gemma4:31b");
  });

  it("never selects a huge model that cannot fit in available RAM", () => {
    const choice = chooseAutoModel({
      text: "Give me the maximum heavyweight reasoning on this strategy",
      mode: "plan",
      models: MODELS,
      availableBytes: 40 * GB,
    });
    expect(choice.model.id).not.toMatch(/nemotron/);
    expect(choice.model.id).toBe("gemma4:31b");
  });
});

describe("auto model API", () => {
  it("resolves Auto on prompt and returns the routed model", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", {}, {
      autoRouteContext: async () => ({
        models: MODELS,
        availableBytes: 100 * GB,
        loaded: [],
        tags: [],
      }),
    });
    closers.push(opencode.close, bridge.close);

    await fetch(`${bridge.url}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ directory: "/tmp/demo", title: "Demo", mode: "build" }),
    });

    const prompt = await fetch(`${bridge.url}/api/sessions/ses_test/prompt`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Fix the TypeScript compile error",
        mode: "build",
        model: { providerID: "auto", id: "auto" },
      }),
    }).then((res) => res.json());

    expect(prompt.ok).toBe(true);
    expect(prompt.routed).toMatchObject({
      providerID: "ollama",
      id: "qwen3-coder-next:latest",
      category: "coding",
    });
    expect(prompt.routed.reason).toMatch(/coding model|RAM/i);
    expect(opencode.modelUpdates.at(-1)).toMatchObject({
      model: { providerID: "ollama", id: "qwen3-coder-next:latest" },
    });
  });

  it("resolves Auto when creating a session", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", {}, {
      autoRouteContext: async () => ({
        models: MODELS,
        availableBytes: 100 * GB,
        loaded: [],
        tags: [],
      }),
    });
    closers.push(opencode.close, bridge.close);

    const created = await fetch(`${bridge.url}/api/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        directory: "/tmp/demo",
        title: "Demo",
        mode: "build",
        autoModel: true,
      }),
    }).then((res) => res.json());

    expect(created.session.model).toEqual({ providerID: "ollama", id: "qwen3-coder-next:latest" });
    expect(created.routed.category).toBe("coding");
  });
});
