import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseFrontmatter } from "../frontmatter.js";
import { STARTER_SKILL_IDS } from "../skills-bootstrap.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const packDir = path.join(repoRoot, "deploy", "skills");
const fixturesDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures");

const BRIDGE_ROUTES = [
  { method: "GET", path: "/api/health" },
  { method: "GET", path: "/api/models" },
  { method: "POST", path: "/api/models/sync" },
  { method: "GET", path: "/api/media" },
];

function skillDir(skillId: string): string {
  return path.join(packDir, skillId);
}

function readSkill(skillId: string): string {
  return fs.readFileSync(path.join(skillDir(skillId), "SKILL.md"), "utf8");
}

function walkFiles(root: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) files.push(...walkFiles(full));
    else if (entry.isFile()) files.push(full);
  }
  return files;
}

describe("starter skill pack", () => {
  it("ships all starter skills with valid frontmatter", () => {
    const folders = fs
      .readdirSync(packDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(folders).toEqual([...STARTER_SKILL_IDS].sort());

    for (const skillId of STARTER_SKILL_IDS) {
      const source = readSkill(skillId);
      const parsed = parseFrontmatter(source);
      expect(parsed.name, `${skillId} is missing name`).toBe(skillId);
      expect(parsed.description, `${skillId} is missing description`).toBeTruthy();
      expect(parsed.description?.length ?? 0).toBeGreaterThan(20);
      expect(parsed.body.trim().length).toBeGreaterThan(40);
    }
  });

  it("references only helper scripts that exist in the pack", () => {
    const scriptRef = /(?:~\/\.config\/opencode\/skills\/|deploy\/skills\/)([A-Za-z0-9._-]+\/[A-Za-z0-9._/-]+\.(?:py|sh))/g;
    for (const skillId of STARTER_SKILL_IDS) {
      const source = readSkill(skillId);
      for (const match of source.matchAll(scriptRef)) {
        const relative = match[1];
        expect(fs.existsSync(path.join(packDir, relative)), `${skillId} references missing ${relative}`).toBe(true);
      }
    }
    expect(fs.existsSync(path.join(packDir, "web-search", "search.py"))).toBe(true);
    expect(fs.existsSync(path.join(packDir, "dgx-system-ops", "diagnose.sh"))).toBe(true);
    expect(fs.existsSync(path.join(packDir, "pdf-image-ocr", "ocr.py"))).toBe(true);
    expect(fs.existsSync(path.join(repoRoot, "scripts", "setup-searxng.sh"))).toBe(true);
  });

  it("keeps helper scripts executable and syntactically valid", () => {
    for (const filePath of walkFiles(packDir)) {
      const ext = path.extname(filePath).toLowerCase();
      if (ext !== ".py" && ext !== ".sh") continue;
      expect(fs.statSync(filePath).mode & 0o111, `${filePath} should be executable`).toBeTruthy();
      if (ext === ".py") {
        const compiled = spawnSync("python3", ["-m", "py_compile", filePath], { encoding: "utf8" });
        expect(compiled.status, compiled.stderr).toBe(0);
      } else {
        const checked = spawnSync("bash", ["-n", filePath], { encoding: "utf8" });
        expect(checked.status, checked.stderr).toBe(0);
      }
    }
    const searxngSetup = path.join(repoRoot, "scripts", "setup-searxng.sh");
    expect(fs.statSync(searxngSetup).mode & 0o111, `${searxngSetup} should be executable`).toBeTruthy();
    const checked = spawnSync("bash", ["-n", searxngSetup], { encoding: "utf8" });
    expect(checked.status, checked.stderr).toBe(0);
  });

  it("documents search.py flags and Spark Remote endpoints that the bridge actually serves", () => {
    const help = spawnSync("python3", [path.join(packDir, "web-search", "search.py"), "--help"], { encoding: "utf8" });
    expect(help.status).toBe(0);
    for (const flag of ["--fetch", "--json", "--limit", "--hf", "--github", "--ollama", "--hn", "--wiki", "--searxng"]) {
      expect(help.stdout).toContain(flag);
    }

    const documented = STARTER_SKILL_IDS.map((skillId) => readSkill(skillId)).join("\n");
    expect(documented).toContain("python3 ~/.config/opencode/skills/web-search/search.py --hf");
    expect(documented).toContain("python3 ~/.config/opencode/skills/web-search/search.py --github");
    expect(documented).toContain("python3 ~/.config/opencode/skills/web-search/search.py --ollama");
    expect(documented).toContain("python3 ~/.config/opencode/skills/web-search/search.py --hn");
    expect(documented).toContain("python3 ~/.config/opencode/skills/web-search/search.py --wiki");
    expect(documented).toContain("scripts/setup-searxng.sh");
    expect(documented).toContain("POST http://127.0.0.1:8787/api/models/sync");
    expect(documented).toContain("http://127.0.0.1:8787/api/health");
    expect(documented).toContain("http://127.0.0.1:8787/api/models");
    expect(documented).toContain("/api/media");
    expect(documented).toContain("/tmp/opencode");
    expect(documented).toContain("128 GB unified LPDDR5X");
    expect(documented).toContain("aarch64");
    expect(documented).toContain("FLUX.1-schnell");
    expect(documented).toContain("Wan2.2");
    const agents = fs.readFileSync(path.join(repoRoot, "deploy", "AGENTS.md.example"), "utf8");
    expect(agents).toContain("GB10 Grace Blackwell Superchip");
    expect(agents).toContain("128 GB unified LPDDR5X");
    const searchSource = fs.readFileSync(path.join(packDir, "web-search", "search.py"), "utf8");
    expect(searchSource).toContain("SEARXNG_URL");
    expect(searchSource).toContain("hn.algolia.com");
    expect(searchSource).toContain("en.wikipedia.org");
    expect(searchSource).not.toContain("bing.com");
    expect(searchSource).not.toContain("duckduckgo.com");

    const appSource = fs.readFileSync(path.join(repoRoot, "server", "src", "app.ts"), "utf8");
    expect(appSource).toContain('api.get("/health"');
    expect(appSource).toContain('api.get("/models"');
    expect(appSource).toContain('api.post("/models/sync"');
    expect(appSource).toContain('api.get("/media"');
    expect(appSource).toContain("/uploads");
    expect(documented).toContain("pdf-image-ocr/ocr.py");
    for (const route of BRIDGE_ROUTES) {
      expect(route.path.startsWith("/api/")).toBe(true);
    }
  });

  it("parses SearXNG, Hacker News, Wikipedia, Hugging Face, and GitHub fixtures into real results", () => {
    const script = path.join(packDir, "web-search", "search.py");
    const cases: Array<{ args: string[]; min: number; url: string }> = [
      { args: ["--parse-searxng", path.join(fixturesDir, "searxng-results.json")], min: 3, url: "https://www.nvidia.com/en-us/products/workstations/dgx-spark/" },
      { args: ["--parse-hn", path.join(fixturesDir, "hn-algolia.json")], min: 2, url: "https://www.genmo.ai/" },
      { args: ["--parse-wiki", path.join(fixturesDir, "wikipedia-search.json")], min: 2, url: "https://en.wikipedia.org/wiki/Nvidia_DGX" },
      { args: ["--parse-hf", path.join(fixturesDir, "hf-models.json")], min: 2, url: "https://huggingface.co/black-forest-labs/FLUX.1-schnell" },
      { args: ["--parse-hf", path.join(fixturesDir, "hf-video-models.json")], min: 2, url: "https://huggingface.co/QuantStack/Wan2.2-TI2V-5B-GGUF" },
      { args: ["--parse-github", path.join(fixturesDir, "github-repos.json")], min: 2, url: "https://github.com/ollama/ollama" },
    ];
    for (const fixture of cases) {
      const parsed = spawnSync("python3", [script, ...fixture.args, "--json"], { encoding: "utf8" });
      expect(parsed.status, parsed.stderr).toBe(0);
      const results = JSON.parse(parsed.stdout) as Array<{ url: string }>;
      expect(results.length).toBeGreaterThanOrEqual(fixture.min);
      expect(results.some((item) => item.url === fixture.url)).toBe(true);
    }
  });
});
