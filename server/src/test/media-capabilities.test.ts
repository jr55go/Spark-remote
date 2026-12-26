import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildMediaContextNote,
  detectLocalGenerators,
  detectMediaRequest,
  detectModelDiscoveryRequest,
  stripMediaContext,
  wrapPromptWithMediaContext,
} from "../media-capabilities.js";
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

describe("detectMediaRequest", () => {
  it("detects image and video generation asks", () => {
    expect(detectMediaRequest("create an image of a dog")).toEqual({ kind: "image" });
    expect(detectMediaRequest("Generate a picture of the Spark at sunset")).toEqual({ kind: "image" });
    expect(detectMediaRequest("draw a cat")).toEqual({ kind: "image" });
    expect(detectMediaRequest("make a video of waves crashing")).toEqual({ kind: "video" });
  });

  it("ignores incidental mentions and coding asks", () => {
    expect(detectMediaRequest("write a python function that generates an image")).toBeNull();
    expect(detectMediaRequest("how does image generation work")).toBeNull();
    expect(detectMediaRequest("Fix the TypeScript login bug")).toBeNull();
    expect(detectMediaRequest("Create a React component that shows an image")).toBeNull();
    expect(detectMediaRequest("hi")).toBeNull();
  });

  it("detects model discovery asks", () => {
    expect(detectModelDiscoveryRequest("download a video model that fits this machine")).toBe(true);
    expect(detectModelDiscoveryRequest("which LLM should I pull for coding?")).toBe(true);
    expect(detectModelDiscoveryRequest("hi")).toBe(false);
    expect(detectModelDiscoveryRequest("Fix the TypeScript login bug")).toBe(false);
  });
});

describe("local generator detection", () => {
  it("finds injected tools, models, and skills", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "spark-media-"));
    temps.push(home);
    const skillDir = path.join(home, "skills", "flux-image");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "Generate images with FLUX on this Spark.");
    fs.mkdirSync(path.join(home, "ComfyUI"));

    const found = await detectLocalGenerators({
      homeDir: home,
      skillsDir: path.join(home, "skills"),
      ollamaModels: ["flux:latest", "qwen3:latest"],
      exists: (target) => fs.existsSync(target),
      readDir: (target) => (fs.existsSync(target) ? fs.readdirSync(target) : []),
      readFile: (target) => (fs.existsSync(target) ? fs.readFileSync(target, "utf8") : undefined),
      which: (bin) => bin === "mflux",
      pythonImport: (name) => name === "diffusers",
    });

    expect(found.some((item) => item.name === "flux:latest")).toBe(true);
    expect(found.some((item) => item.name === "ComfyUI")).toBe(true);
    expect(found.some((item) => item.name === "mflux")).toBe(true);
    expect(found.some((item) => item.name === "diffusers")).toBe(true);
    expect(found.some((item) => item.kind === "skill" && item.name === "flux-image")).toBe(true);
  });
});

describe("media context notes", () => {
  it("tells the agent not to invent tools when nothing is installed", () => {
    const note = buildMediaContextNote("image", []);
    expect(note).toMatch(/NO built-in generate_image or generate_video tool/);
    expect(note).toMatch(/No local image generator was found/);
    expect(note).toMatch(/free -h/);
    expect(note).toMatch(/FLUX\.1-schnell/);
    expect(note).toMatch(/128 GB unified LPDDR5X/);
    expect(note).toMatch(/aarch64/);
    expect(note).toMatch(/Want me to download and set up/);
    const wrapped = wrapPromptWithMediaContext("create an image of a dog", note);
    expect(stripMediaContext(wrapped)).toBe("create an image of a dog");
  });

  it("names a detected generator and asks for a saved output path", () => {
    const note = buildMediaContextNote("image", [
      { kind: "directory", name: "ComfyUI", media: "both", detail: "/home/spark/ComfyUI" },
    ]);
    expect(note).toMatch(/ComfyUI/);
    expect(note).toMatch(/\/tmp\/opencode\//);
  });

  it("includes live unified RAM when meminfo stats are available", () => {
    const note = buildMediaContextNote("video", [], {
      totalBytes: 128 * 1024 ** 3,
      usedBytes: 48 * 1024 ** 3,
      availableBytes: 80 * 1024 ** 3,
      usedPercent: 37.5,
    });
    expect(note).toMatch(/80\.0 GB free of 128\.0 GB/);
    expect(note).toMatch(/Wan2\.2/);
  });
});

describe("media prompt injection", () => {
  it("prepends missing-generator context while Auto routes to a coder", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(
      opencode.url,
      "",
      {},
      {
        autoRouteContext: async () => ({
          models: [
            { providerID: "ollama", id: "qwen3-coder-next:latest", name: "Qwen3 Coder Next" },
            { providerID: "ollama", id: "qwen3:latest", name: "Qwen3 Latest" },
          ],
          availableBytes: 100 * 1024 ** 3,
          loaded: [],
          tags: [],
        }),
        mediaProbe: {
          ollamaModels: [],
          exists: () => false,
          readDir: () => [],
          which: () => false,
          pythonImport: () => false,
        },
      },
    );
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
        text: "create an image of a dog",
        mode: "build",
        model: { providerID: "auto", id: "auto" },
      }),
    }).then((res) => res.json());

    expect(prompt.routed).toMatchObject({
      id: "qwen3-coder-next:latest",
      category: "media",
    });
    expect(opencode.prompts.at(-1)).toMatch(/NO built-in generate_image/);
    expect(opencode.prompts.at(-1)).toMatch(/create an image of a dog/);
    expect(opencode.prompts.at(-1)).toMatch(/No local image generator was found/);
  });
});
