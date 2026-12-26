import { describe, expect, it } from "vitest";
import { chooseDemoAutoModel } from "../auto-route";
import { DemoEngine } from "../demo";
import { renderMarkdown } from "../markdown";
import type { BridgeEvent } from "../types";

describe("demo engine", () => {
  it("streams text, tools, and an approval card in build mode", async () => {
    const engine = new DemoEngine();
    const events: BridgeEvent[] = [];
    const turn = engine.runTurn("demo_spark", "Add a health check", "build", (event) => events.push(event));

    const started = Date.now();
    while (!events.some((event) => event.type === "permission.asked") && Date.now() - started < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const asked = events.find((event) => event.type === "permission.asked");
    expect(asked).toBeTruthy();
    if (asked && asked.type === "permission.asked") {
      engine.reply(asked.permission.id, "once");
    }
    await turn;

    expect(events.some((event) => event.type === "reasoning.delta")).toBe(true);
    expect(events.some((event) => event.type === "text.delta")).toBe(true);
    expect(events.some((event) => event.type === "tool")).toBe(true);
    expect(events.some((event) => event.type === "session.status" && event.status === "completed")).toBe(true);
    expect(engine.getMessages("demo_spark").some((message) => message.role === "user")).toBe(true);
    expect(engine.getMessages("demo_spark").some((message) => message.routed?.category === "coding")).toBe(true);
  });

  it("course-corrects a running demo turn without losing the new user message", async () => {
    const engine = new DemoEngine();
    const events: BridgeEvent[] = [];
    const first = engine.runTurn("demo_spark", "Add a health check", "build", (event) => events.push(event));
    const started = Date.now();
    while (!events.some((event) => event.type === "session.status" && event.status === "running") && Date.now() - started < 4000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const second = engine.runTurn(
      "demo_spark",
      "Stop editing and just explain the plan",
      "plan",
      (event) => events.push(event),
      undefined,
      { interrupt: true },
    );
    await first;
    await second;
    const texts = engine.getMessages("demo_spark").map((message) => message.text);
    expect(texts).toContain("Stop editing and just explain the plan");
    expect(engine.listSessions()[0]?.status).toBe("completed");
    const routed = events.filter((event): event is Extract<BridgeEvent, { type: "model.routed" }> => event.type === "model.routed");
    expect(routed.length).toBeGreaterThan(1);
    expect(routed.at(-1)?.id).toBe(routed[0]?.id);
  });

  it("accepts a second demo steer while the course-corrected turn is still running", async () => {
    const engine = new DemoEngine();
    const events: BridgeEvent[] = [];
    const first = engine.runTurn("demo_spark", "Add a health check", "build", (event) => events.push(event));
    const started = Date.now();
    while (!events.some((event) => event.type === "session.status" && event.status === "running") && Date.now() - started < 4000) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    const second = engine.runTurn(
      "demo_spark",
      "write tests first",
      "build",
      (event) => events.push(event),
      undefined,
      { interrupt: true },
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    const third = engine.runTurn(
      "demo_spark",
      "and keep the public API stable",
      "build",
      (event) => events.push(event),
      undefined,
      { interrupt: true },
    );
    const approvalStarted = Date.now();
    while (!events.some((event) => event.type === "permission.asked") && Date.now() - approvalStarted < 8000) {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    const asked = [...events].reverse().find((event) => event.type === "permission.asked");
    expect(asked).toBeTruthy();
    if (asked && asked.type === "permission.asked") {
      engine.reply(asked.permission.id, "once");
    }
    await first;
    await second;
    await third;
    const texts = engine.getMessages("demo_spark").map((message) => message.text);
    expect(texts).toContain("write tests first");
    expect(texts).toContain("and keep the public API stable");
    expect(engine.listSessions()[0]?.status).toBe("completed");
  }, 12000);

  it("skips write tools in plan mode", async () => {
    const engine = new DemoEngine();
    const events: BridgeEvent[] = [];
    await engine.runTurn("demo_spark", "Plan a health check", "plan", (event) => events.push(event));
    expect(events.some((event) => event.type === "permission.asked")).toBe(false);
    expect(engine.getMessages("demo_spark").at(-1)?.text).toMatch(/Plan mode/);
  });
});

describe("demo auto routing", () => {
  it("picks a small model for hi and a coder for a coding request", () => {
    const engine = new DemoEngine();
    const quick = chooseDemoAutoModel("hi", "build", engine.models, engine.health());
    expect(quick.category).toBe("quick");
    expect(quick.id).toBe("qwen3:latest");
    const coding = chooseDemoAutoModel("Fix the TypeScript login bug", "build", engine.models, engine.health());
    expect(coding.category).toBe("coding");
    expect(coding.id).not.toBe("qwen3-coder-next:latest");
    expect(coding.id).toMatch(/coder/);
    const reasoning = chooseDemoAutoModel("Analyze the architecture tradeoffs", "plan", engine.models, engine.health());
    expect(reasoning.id).not.toMatch(/deepseek-r1/);
  });
});

describe("demo health", () => {
  it("includes sample unified memory and loaded Ollama models", () => {
    const engine = new DemoEngine();
    const health = engine.health();
    expect(health.memory.totalBytes).toBe(128 * 1024 ** 3);
    expect(health.memory.usedPercent).toBeGreaterThan(0);
    expect(health.ollama.loaded?.some((model) => model.name.includes("llama3.1:70b"))).toBe(true);
  });

  it("syncs demo models once and then reports they are up to date", () => {
    const engine = new DemoEngine();
    const first = engine.syncModels();
    expect(first.changed).toBe(true);
    expect(first.added).toEqual(["llama3.1:70b", "mistral:latest"]);
    expect(engine.models.some((model) => model.id === "mistral:latest")).toBe(true);
    expect(engine.syncModels()).toMatchObject({ changed: false, added: [] });
  });
});

describe("demo library", () => {
  it("installs the starter skill pack in demo mode", () => {
    const engine = new DemoEngine();
    const first = engine.installStarterPack(false);
    expect(first.installed).toEqual(
      expect.arrayContaining(["web-search", "browser-automation", "skill-builder", "dgx-system-ops"]),
    );
    expect(engine.listSkills().some((skill) => skill.id === "web-search")).toBe(true);
    const second = engine.installStarterPack(false);
    expect(second.skipped).toContain("web-search");
  });

  it("adds catalogs and manages automations", () => {
    const engine = new DemoEngine();
    expect(engine.listSkills().some((skill) => skill.source === "catalog")).toBe(true);
    engine.addCatalog("https://example.test/catalog/");
    expect(engine.catalogs).toContain("https://example.test/catalog/");
    const created = engine.createAutomation({
      name: "Once",
      scheduleType: "once",
      schedule: "in 10 minutes",
      actionType: "prompt",
      action: "Ping",
    });
    engine.setAutomationStatus(created.id, "paused");
    expect(engine.listAutomations().find((item) => item.id === created.id)?.status).toBe("paused");
    engine.deleteAutomation(created.id);
    expect(engine.listAutomations().some((item) => item.id === created.id)).toBe(false);
  });
});

describe("media paths", () => {
  it("extracts local image paths and rewrites them for the media endpoint", async () => {
    const { extractLocalImagePaths, rewriteMarkdownMedia } = await import("../media");
    expect(extractLocalImagePaths("Saved /tmp/opencode/dog_image.png")).toEqual(["/tmp/opencode/dog_image.png"]);
    expect(rewriteMarkdownMedia("![dog](/tmp/opencode/dog_image.png)", (abs) => `/api/media?path=${abs}`)).toContain(
      "/api/media?path=/tmp/opencode/dog_image.png",
    );
  });
});

describe("markdown", () => {
  it("renders fenced code and strips script tags", () => {
    const html = renderMarkdown("Hello **spark**\n\n```ts\nconst x = 1\n```\n<script>alert(1)</script>");
    expect(html).toContain("<strong>spark</strong>");
    expect(html).toContain("<code");
    expect(html).not.toContain("<script>");
  });
});
