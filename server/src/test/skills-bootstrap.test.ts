import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  STARTER_SKILL_IDS,
  installStarterSkillPack,
  resolveStarterSkillsSourceDir,
} from "../skills-bootstrap.js";
import { startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packDir = path.join(repoRoot, "deploy", "skills");
const fixtureHtml = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "ddg-results.html");

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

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
    const script = path.join(resolveStarterSkillsSourceDir(packDir), "web-search", "search.py");
    const parsed = spawnSync("python3", [script, "--parse-html", fixtureHtml, "--json"], { encoding: "utf8" });
    expect(parsed.status).toBe(0);
    const results = JSON.parse(parsed.stdout) as Array<{ title: string; url: string; snippet: string }>;
    expect(results[0]).toMatchObject({
      title: "DGX Spark overview",
      url: "https://example.com/spark",
    });
    expect(results.some((item) => item.url === "https://ollama.com/library")).toBe(true);
    expect(results.some((item) => item.title === "Lite result title")).toBe(true);
  });
});
