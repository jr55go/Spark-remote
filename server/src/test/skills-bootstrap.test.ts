import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  STARTER_MANIFEST_NAME,
  STARTER_SKILL_IDS,
  installStarterSkillPack,
  resolveStarterSkillsSourceDir,
  sha256File,
} from "../skills-bootstrap.js";
import { startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packDir = path.join(repoRoot, "deploy", "skills");
const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixtureHtml = path.join(fixturesDir, "ddg-results.html");
const fixtureRss = path.join(fixturesDir, "bing-results.rss");
const fixtureChallenge = path.join(fixturesDir, "ddg-challenge.html");
const fixtureHf = path.join(fixturesDir, "hf-models.json");
const fixtureGithub = path.join(fixturesDir, "github-repos.json");
const fixtureOllama = path.join(fixturesDir, "ollama-search.html");
const legacySearch = path.join(fixturesDir, "legacy-search-v1.py");

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

function searchScript(): string {
  return path.join(resolveStarterSkillsSourceDir(packDir), "web-search", "search.py");
}

function parseJson(scriptArgs: string[]): Array<Record<string, unknown>> {
  const parsed = spawnSync("python3", [searchScript(), ...scriptArgs, "--json"], { encoding: "utf8" });
  expect(parsed.status).toBe(0);
  return JSON.parse(parsed.stdout) as Array<Record<string, unknown>>;
}

describe("installStarterSkillPack", () => {
  it("installs all 7 starter skills and marks search.py executable", () => {
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-pack-"));
    const result = installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    expect(result.missingSource).toBe(false);
    expect(result.installed.sort()).toEqual([...STARTER_SKILL_IDS].sort());
    for (const skillId of STARTER_SKILL_IDS) {
      expect(fs.existsSync(path.join(targetDir, skillId, "SKILL.md"))).toBe(true);
    }
    const searchPy = path.join(targetDir, "web-search", "search.py");
    expect(fs.existsSync(searchPy)).toBe(true);
    expect(fs.statSync(searchPy).mode & 0o111).toBeTruthy();
    expect(fs.existsSync(path.join(targetDir, STARTER_MANIFEST_NAME))).toBe(true);
  });

  it("preserves a user-edited skill when overwrite is false and updates helpers", () => {
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-keep-"));
    installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    const skillFile = path.join(targetDir, "web-search", "SKILL.md");
    const helper = path.join(targetDir, "web-search", "search.py");
    fs.writeFileSync(skillFile, "---\nname: custom-search\ndescription: User edit\n---\nKeep me.\n");
    fs.chmodSync(helper, 0o644);

    const result = installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    expect(result.skipped).toContain("web-search");
    expect(fs.readFileSync(skillFile, "utf8")).toContain("Keep me.");
    expect(fs.statSync(helper).mode & 0o111).toBeTruthy();
  });

  it("updates starter skills when overwrite is true", () => {
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-overwrite-"));
    installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    const skillFile = path.join(targetDir, "web-search", "SKILL.md");
    fs.writeFileSync(skillFile, "---\nname: custom-search\ndescription: User edit\n---\nKeep me.\n");

    const result = installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: true });
    expect(result.updated).toContain("web-search");
    expect(fs.readFileSync(skillFile, "utf8")).toContain("python3 ~/.config/opencode/skills/web-search/search.py");
  });

  it("auto-upgrades an unmodified starter file on startup", () => {
    const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-src-"));
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-upgrade-"));
    const skillDir = path.join(sourceDir, "web-search");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: web-search\ndescription: v1\n---\nSearch v1.\n");
    fs.writeFileSync(path.join(skillDir, "search.py"), "print('v1')\n");

    installStarterSkillPack({ sourceDir, targetDir, overwrite: false });
    fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: web-search\ndescription: v2\n---\nSearch v2 with Bing RSS.\n");
    fs.writeFileSync(path.join(skillDir, "search.py"), "print('v2 format=rss')\n");

    const result = installStarterSkillPack({ sourceDir, targetDir, overwrite: false });
    expect(result.updated).toContain("web-search");
    expect(fs.readFileSync(path.join(targetDir, "web-search", "SKILL.md"), "utf8")).toContain("Search v2");
    expect(fs.readFileSync(path.join(targetDir, "web-search", "search.py"), "utf8")).toContain("format=rss");
    const manifest = JSON.parse(fs.readFileSync(path.join(targetDir, STARTER_MANIFEST_NAME), "utf8")) as Record<string, string>;
    expect(manifest["web-search/search.py"]).toBe(sha256File(path.join(skillDir, "search.py")));
  });

  it("auto-upgrades a legacy v1 search.py on the first restart", () => {
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-legacy-"));
    const skillDir = path.join(targetDir, "web-search");
    fs.mkdirSync(skillDir, { recursive: true });
    fs.copyFileSync(path.join(packDir, "web-search", "SKILL.md"), path.join(skillDir, "SKILL.md"));
    fs.copyFileSync(legacySearch, path.join(skillDir, "search.py"));
    const legacy = fs.readFileSync(path.join(skillDir, "search.py"), "utf8");
    expect(legacy).toContain("SparkRemote/1.0");
    expect(legacy).toContain("DDG_HTML");
    expect(legacy).not.toContain("format=rss");

    const result = installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    expect(result.updated).toContain("web-search");
    const upgraded = fs.readFileSync(path.join(skillDir, "search.py"), "utf8");
    expect(upgraded).toContain("format=rss");
    expect(upgraded).toContain("BING_RSS");
  });

  it("preserves a user-customized skill file when overwrite is false", () => {
    const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-custom-"));
    installStarterSkillPack({ sourceDir: packDir, targetDir, overwrite: false });
    const helper = path.join(targetDir, "web-search", "search.py");
    fs.writeFileSync(helper, "#!/usr/bin/env python3\nprint('my custom search helper')\n");

    const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-src-custom-"));
    fs.cpSync(packDir, sourceDir, { recursive: true });
    fs.writeFileSync(path.join(sourceDir, "web-search", "search.py"), "#!/usr/bin/env python3\nprint('stock v3 format=rss')\n");

    const result = installStarterSkillPack({ sourceDir, targetDir, overwrite: false });
    expect(result.skipped).toContain("web-search");
    expect(fs.readFileSync(helper, "utf8")).toContain("my custom search helper");
  });
});

describe("POST /api/skills/install-pack", () => {
  it("installs the starter pack into the bridge skills directory", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-api-"));
    const configDir = path.join(homeDir, ".config", "opencode");
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(
      opencode.url,
      "",
      { homeDir, opencodeConfigDir: configDir },
      { starterSkillsDir: packDir },
    );
    closers.push(opencode.close, bridge.close);

    const installed = await fetch(`${bridge.url}/api/skills/install-pack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ overwrite: false }),
    }).then((res) => res.json());
    expect(installed.installed).toEqual(expect.arrayContaining([...STARTER_SKILL_IDS]));

    const listed = await fetch(`${bridge.url}/api/skills`).then((res) => res.json());
    const ids = listed.skills.map((skill: { id: string }) => skill.id);
    expect(ids).toEqual(expect.arrayContaining([...STARTER_SKILL_IDS]));

    const skillFile = path.join(configDir, "skills", "model-manager", "SKILL.md");
    fs.writeFileSync(skillFile, "---\nname: custom\ndescription: mine\n---\ncustom\n");
    const skipped = await fetch(`${bridge.url}/api/skills/install-pack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }).then((res) => res.json());
    expect(skipped.skipped).toContain("model-manager");
    expect(fs.readFileSync(skillFile, "utf8")).toContain("custom");
  });
});

describe("web-search helper", () => {
  it("parses DuckDuckGo fixture HTML without network access", () => {
    const results = parseJson(["--parse-html", fixtureHtml]);
    expect(results[0]).toMatchObject({
      title: "DGX Spark overview",
      url: "https://example.com/spark",
    });
    expect(results.some((item) => item.url === "https://ollama.com/library")).toBe(true);
    expect(results.some((item) => item.title === "Lite result title")).toBe(true);
  });

  it("parses Bing RSS fixture XML and strips HTML from descriptions", () => {
    const results = parseJson(["--parse-rss", fixtureRss]);
    expect(results[0]).toMatchObject({
      title: "NVIDIA DGX Spark",
      url: "https://www.nvidia.com/en-us/products/workstations/dgx-spark/",
    });
    expect(String(results[0]?.snippet)).toContain("128 GB");
    expect(String(results[0]?.snippet)).not.toContain("<b>");
    expect(results.some((item) => item.url === "https://ollama.com/library")).toBe(true);
  });

  it("treats a DuckDuckGo challenge page as having no parsed results", () => {
    const parsed = spawnSync("python3", [searchScript(), "--parse-html", fixtureChallenge], { encoding: "utf8" });
    expect(parsed.status).toBe(0);
    expect(parsed.stdout).toContain("No search results.");
    const blocked = spawnSync(
      "python3",
      [
        "-c",
        "import importlib.util, pathlib, sys; p=pathlib.Path(sys.argv[1]); spec=importlib.util.spec_from_file_location('search', p); m=importlib.util.module_from_spec(spec); spec.loader.exec_module(m); doc=pathlib.Path(sys.argv[2]).read_text(); print(m.is_blocked_search_page(202, doc)); print(m.is_blocked_search_page(200, doc))",
        searchScript(),
        fixtureChallenge,
      ],
      { encoding: "utf8" },
    );
    expect(blocked.status).toBe(0);
    expect(blocked.stdout.trim().split("\n")).toEqual(["True", "True"]);
  });

  it("parses Hugging Face, GitHub, and Ollama fixtures without network access", () => {
    const hf = parseJson(["--parse-hf", fixtureHf]);
    expect(hf[0]).toMatchObject({
      id: "black-forest-labs/FLUX.1-schnell",
      url: "https://huggingface.co/black-forest-labs/FLUX.1-schnell",
      pipeline_tag: "text-to-image",
    });

    const github = parseJson(["--parse-github", fixtureGithub]);
    expect(github[0]).toMatchObject({
      full_name: "ollama/ollama",
      url: "https://github.com/ollama/ollama",
    });
    expect(Number(github[0]?.stars)).toBeGreaterThan(0);

    const ollama = parseJson(["--parse-ollama", fixtureOllama]);
    expect(ollama[0]).toMatchObject({
      slug: "qwen3-coder",
      url: "https://ollama.com/library/qwen3-coder",
    });
    expect(String(ollama[1]?.snippet)).toContain("Alibaba's general-purpose");
  });
});
