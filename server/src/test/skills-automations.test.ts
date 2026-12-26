import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseFrontmatter, skillIdFromRelative } from "../frontmatter.js";
import { listen, startBridge, startMockOpenCode } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (closers.length) {
    const close = closers.pop();
    if (close) await close();
  }
});

describe("skill discovery helpers", () => {
  it("reads frontmatter and skill ids from paths", () => {
    const parsed = parseFrontmatter("---\nname: Git Release\ndescription: Tag a release\n---\nDo the work.\n");
    expect(parsed.name).toBe("Git Release");
    expect(parsed.description).toBe("Tag a release");
    expect(skillIdFromRelative("git-release/SKILL.md")).toBe("git-release");
    expect(skillIdFromRelative("review.md")).toBe("review");
  });
});

describe("skills and automations bridge", () => {
  it("lists scanned, API, and catalog skills and edits catalog URLs", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-skills-"));
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-project-"));
    const configDir = path.join(homeDir, ".config", "opencode");
    fs.mkdirSync(path.join(configDir, "skills", "dgx-health"), { recursive: true });
    fs.writeFileSync(
      path.join(configDir, "skills", "dgx-health", "SKILL.md"),
      "---\nname: DGX Health\ndescription: Check local runtimes\n---\nInspect GPUs.\n",
    );
    fs.mkdirSync(path.join(projectDir, ".opencode", "skills"), { recursive: true });
    fs.writeFileSync(
      path.join(projectDir, ".opencode", "skills", "review.md"),
      "---\nname: Review\ndescription: Review the diff\n---\nLook carefully.\n",
    );
    fs.writeFileSync(
      path.join(configDir, "opencode.json"),
      JSON.stringify({ model: "ollama/qwen3-coder", skills: [] }, null, 2),
    );

    const catalog = await startCatalogServer();
    closers.push(catalog.close);

    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url, "", {
      homeDir,
      opencodeConfigDir: configDir,
      workspaceRoot: projectDir,
    });
    closers.push(opencode.close, bridge.close);

    const added = await fetch(`${bridge.url}/api/skills/catalogs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: catalog.url }),
    }).then((res) => res.json());
    expect(added.catalogs).toContain(catalog.url);

    const listed = await fetch(`${bridge.url}/api/skills?directory=${encodeURIComponent(projectDir)}`).then((res) =>
      res.json(),
    );
    const ids = listed.skills.map((skill: { id: string }) => skill.id);
    expect(ids).toEqual(expect.arrayContaining(["dgx-health", "review", "api-review", "git-release"]));
    expect(listed.skills.find((skill: { id: string }) => skill.id === "dgx-health").source).toBe("global");
    expect(listed.skills.find((skill: { id: string }) => skill.id === "review").source).toBe("project");
    expect(listed.skills.find((skill: { id: string }) => skill.id === "git-release").source).toBe("catalog");

    const saved = JSON.parse(fs.readFileSync(path.join(configDir, "opencode.json"), "utf8")) as {
      model: string;
      skills: string[];
    };
    expect(saved.model).toBe("ollama/qwen3-coder");
    expect(saved.skills).toContain(catalog.url);

    const removed = await fetch(`${bridge.url}/api/skills/catalogs`, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: catalog.url }),
    }).then((res) => res.json());
    expect(removed.catalogs).not.toContain(catalog.url);
  });

  it("still lists local skills when OpenCode is offline", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "spark-offline-"));
    fs.mkdirSync(path.join(homeDir, ".agents", "skills"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".agents", "skills", "notes.md"),
      "---\nname: Notes\ndescription: Capture notes\n---\nWrite notes.\n",
    );
    const bridge = await startBridge("http://127.0.0.1:9", "", { homeDir, workspaceRoot: homeDir });
    closers.push(bridge.close);

    const listed = await fetch(`${bridge.url}/api/skills`).then((res) => res.json());
    expect(listed.skills.some((skill: { id: string }) => skill.id === "notes")).toBe(true);
  });

  it("creates, pauses, resumes, and deletes automations over REST", async () => {
    const opencode = await startMockOpenCode();
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);

    const created = await fetch(`${bridge.url}/api/automations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Nightly typecheck",
        scheduleType: "cron",
        schedule: "0 2 * * *",
        actionType: "shell",
        action: "npm run typecheck",
        directory: "/tmp/demo",
      }),
    }).then((res) => res.json());
    expect(created.via).toBe("rest");
    expect(created.automation.name).toBe("Nightly typecheck");
    expect(created.automation.trigger.cron).toBe("0 2 * * *");

    const paused = await fetch(`${bridge.url}/api/automations/${created.automation.id}/pause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((res) => res.json());
    expect(paused.automation.status).toBe("paused");

    const resumed = await fetch(`${bridge.url}/api/automations/${created.automation.id}/resume`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then((res) => res.json());
    expect(resumed.automation.status).toBe("active");

    const listed = await fetch(`${bridge.url}/api/automations`).then((res) => res.json());
    expect(listed.automations).toHaveLength(1);

    const deleted = await fetch(`${bridge.url}/api/automations/${created.automation.id}`, { method: "DELETE" });
    expect(deleted.status).toBe(200);
    const empty = await fetch(`${bridge.url}/api/automations`).then((res) => res.json());
    expect(empty.automations).toHaveLength(0);
  });

  it("falls back to /automation session commands when REST is missing", async () => {
    const opencode = await startMockOpenCode({ automations: false });
    const bridge = await startBridge(opencode.url);
    closers.push(opencode.close, bridge.close);

    const created = await fetch(`${bridge.url}/api/automations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Warm cache",
        scheduleType: "once",
        schedule: "in 20 minutes",
        actionType: "prompt",
        action: "Load the coder model",
        sessionID: "ses_test",
      }),
    }).then((res) => res.json());
    expect(created.via).toBe("fallback");
    expect(created.automation.name).toBe("Warm cache");
    expect(opencode.commands.some((text) => text.includes("Warm cache"))).toBe(true);

    const listed = await fetch(`${bridge.url}/api/automations`).then((res) => res.json());
    expect(listed.via).toBe("fallback");
    expect(listed.automations).toHaveLength(1);

    await fetch(`${bridge.url}/api/automations/${created.automation.id}/pause`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionID: "ses_test" }),
    });
    const paused = await fetch(`${bridge.url}/api/automations`).then((res) => res.json());
    expect(paused.automations[0].status).toBe("paused");
  });
});

async function startCatalogServer() {
  const server = http.createServer((req, res) => {
    if (req.url === "/index.json" || req.url === "/") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ skills: [{ name: "git-release", description: "Tag a release", files: ["SKILL.md"] }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const url = `${await listen(server)}/`;
  return {
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
