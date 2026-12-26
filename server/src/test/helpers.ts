import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { AddressInfo } from "node:net";
import { loadConfig, type BridgeConfig } from "../config.js";
import { createApp } from "../app.js";
import { OpenCodeClient } from "../opencode.js";

export async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  return `http://127.0.0.1:${address.port}`;
}

export function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export async function startMockOpenCode(options: { automations?: boolean; hangPrompt?: boolean } = {}) {
  const sessions = new Map<string, Record<string, unknown>>();
  const automations = new Map<string, Record<string, unknown>>();
  const commands: string[] = [];
  const prompts: string[] = [];
  const promptBodies: Array<Record<string, unknown>> = [];
  const promptFiles: unknown[] = [];
  const modelUpdates: Array<Record<string, unknown>> = [];
  const calls: Array<{ method: string; path: string }> = [];
  const interrupts: string[] = [];
  let running = false;
  const hangWaiters: Array<() => void> = [];
  const automationsEnabled = options.automations !== false;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    calls.push({ method: req.method ?? "GET", path: url.pathname });
    const auth = req.headers.authorization ?? "";
    if (auth !== `Basic ${Buffer.from("opencode:secret").toString("base64")}`) {
      json(res, 401, { message: "unauthorized" });
      return;
    }

    if (req.method === "GET" && url.pathname === "/api/info") {
      json(res, 200, { version: "2.6.7", pid: 1, urls: [], paths: { tmp: "/tmp" } });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/model") {
      json(res, 200, {
        location: { directory: "/tmp" },
        data: [
          {
            id: "qwen3-coder-next:latest",
            modelID: "qwen3-coder-next:latest",
            providerID: "ollama",
            name: "Qwen3 Coder Next",
            enabled: true,
          },
          {
            id: "qwen2.5-coder:32b",
            modelID: "qwen2.5-coder:32b",
            providerID: "ollama",
            name: "Qwen2.5 Coder 32B",
            enabled: true,
          },
          {
            id: "qwen3-coder",
            modelID: "qwen3-coder",
            providerID: "ollama",
            name: "Qwen3 Coder",
            enabled: true,
          },
          {
            id: "gemma4:31b",
            modelID: "gemma4:31b",
            providerID: "ollama",
            name: "Gemma 4 31B",
            enabled: true,
          },
          {
            id: "qwen3:latest",
            modelID: "qwen3:latest",
            providerID: "ollama",
            name: "Qwen3 Latest",
            enabled: true,
          },
          {
            id: "deepseek-r1:32b",
            modelID: "deepseek-r1:32b",
            providerID: "ollama",
            name: "DeepSeek R1 32B",
            enabled: true,
          },
          {
            id: "llama3.2:latest",
            modelID: "llama3.2:latest",
            providerID: "ollama",
            name: "Llama 3.2",
            enabled: true,
          },
        ],
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/agent") {
      json(res, 200, {
        location: { directory: "/tmp" },
        data: [
          { id: "plan", name: "plan", mode: "primary", hidden: false, permissions: [], request: {} },
          { id: "build", name: "build", mode: "primary", hidden: false, permissions: [], request: {} },
        ],
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/project") {
      json(res, 200, [{ id: "prj_1", canonical: "/tmp/demo", time: {}, sandboxes: [] }]);
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/session") {
      json(res, 200, { data: [...sessions.values()], cursor: {} });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/session/active") {
      json(res, 200, { data: running ? { ses_test: { type: "running" } } : {} });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session") {
      const body = await readBody(req);
      const id = "ses_test";
      const session = {
        id,
        projectID: "prj_1",
        title: body.title ?? "New session",
        agent: body.agent,
        model: body.model,
        cost: 0,
        tokens: {},
        time: { created: Date.now(), updated: Date.now() },
        location: body.location ?? { directory: "/tmp/demo" },
      };
      sessions.set(id, session);
      json(res, 200, { data: session });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/session/ses_test") {
      const session = sessions.get("ses_test") ?? {};
      json(res, 200, {
        data: {
          ...session,
          time: {
            ...((session.time as Record<string, unknown> | undefined) ?? {}),
            busy: running ? Date.now() : undefined,
            idle: running ? undefined : Date.now(),
          },
        },
      });
      return;
    }
    if (req.method === "PATCH" && url.pathname === "/api/session/ses_test") {
      const body = await readBody(req);
      const session = sessions.get("ses_test");
      if (session && typeof body.title === "string") session.title = body.title;
      json(res, 200, { data: session ?? {} });
      return;
    }
    if (req.method === "DELETE" && url.pathname === "/api/session/ses_test") {
      sessions.delete("ses_test");
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/session/ses_test/message") {
      json(res, 200, {
        data: [
          { id: "msg_1", type: "user", text: "hello", time: { created: 1 } },
          {
            id: "msg_2",
            type: "assistant",
            agent: "build",
            model: { id: "qwen3-coder", providerID: "ollama" },
            time: { created: 2 },
            content: [
              { type: "text", text: "Hi from OpenCode" },
              {
                type: "tool",
                id: "call_1",
                name: "read",
                state: { status: "completed", input: { path: "README.md" }, content: [{ type: "text", text: "# Demo" }] },
                time: { created: 2 },
              },
            ],
          },
        ],
        cursor: {},
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session/ses_test/prompt") {
      const body = await readBody(req);
      prompts.push(String(body.text ?? ""));
      promptBodies.push(body);
      promptFiles.push(body.files ?? []);
      running = true;
      if (options.hangPrompt && prompts.length === 1) {
        await new Promise<void>((resolve) => {
          const done = () => resolve();
          hangWaiters.push(done);
          req.on("close", done);
        });
        if (res.writableEnded || res.destroyed) return;
      }
      json(res, 200, { data: { id: "inb_1", text: body.text ?? "hello" } });
      return;
    }
    if (
      req.method === "POST" &&
      (url.pathname === "/api/session/ses_test/abort" || url.pathname === "/api/session/ses_test/interrupt")
    ) {
      interrupts.push(url.pathname.endsWith("/abort") ? "abort" : "interrupt");
      running = false;
      while (hangWaiters.length) hangWaiters.pop()?.();
      json(res, 200, url.pathname.endsWith("/abort") ? true : { interrupted: true });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session/ses_test/agent") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session/ses_test/model") {
      const body = await readBody(req);
      modelUpdates.push(body);
      const session = sessions.get("ses_test");
      if (session && body.model) session.model = body.model;
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/session/ses_test/permission/per_1/reply") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/skill") {
      json(res, 200, {
        location: { directory: url.searchParams.get("location[directory]") || "/tmp" },
        data: [
          {
            id: "api-review",
            name: "API Review",
            description: "Skill advertised by OpenCode.",
            path: "/tmp/demo/.opencode/skills/api-review/SKILL.md",
            content: "# API Review",
          },
        ],
      });
      return;
    }
    if (url.pathname === "/api/experimental/automation" || url.pathname.startsWith("/api/experimental/automation/")) {
      if (!automationsEnabled) {
        json(res, 404, { message: "automations unavailable" });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/experimental/automation") {
        json(res, 200, { data: [...automations.values()] });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/experimental/automation") {
        const body = await readBody(req);
        const id = `atm_${automations.size + 1}`;
        const item = {
          id,
          name: body.name,
          projectID: "prj_1",
          directory: body.directory ?? "/tmp/demo",
          sessionID: body.sessionID,
          trigger: body.trigger,
          tz: "UTC",
          action: body.action,
          status: "active",
          runCount: 0,
          time: { created: Date.now(), updated: Date.now() },
        };
        automations.set(id, item);
        json(res, 200, { data: item });
        return;
      }
      const pause = url.pathname.match(/^\/api\/experimental\/automation\/([^/]+)\/(pause|resume)$/);
      if (req.method === "POST" && pause) {
        const item = automations.get(pause[1]);
        if (!item) {
          json(res, 404, { message: "missing automation" });
          return;
        }
        item.status = pause[2] === "pause" ? "paused" : "active";
        json(res, 200, { data: item });
        return;
      }
      const remove = url.pathname.match(/^\/api\/experimental\/automation\/([^/]+)$/);
      if (req.method === "DELETE" && remove) {
        automations.delete(remove[1]);
        res.writeHead(204);
        res.end();
        return;
      }
    }
    if (req.method === "POST" && url.pathname === "/api/session/ses_test/command") {
      const body = await readBody(req);
      commands.push(String(body.text ?? ""));
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/event") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ type: "server.connected", data: {} })}\n\n`);
      res.write(
        `data: ${JSON.stringify({
          type: "session.text.delta",
          data: { sessionID: "ses_test", assistantMessageID: "msg_2", delta: "Hello" },
        })}\n\n`,
      );
      req.on("close", () => res.end());
      return;
    }
    json(res, 404, { message: `no mock for ${req.method} ${url.pathname}` });
  });

  const url = await listen(server);
  return {
    url,
    commands,
    prompts,
    promptBodies,
    promptFiles,
    modelUpdates,
    calls,
    interrupts,
    isRunning: () => running,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections?.();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

export async function startBridge(
  opencodeUrl: string,
  token = "",
  extra: Partial<BridgeConfig> = {},
  appDeps: {
    autoRouteContext?: () => Promise<import("../router.js").AutoRouteContext>;
    mediaProbe?: import("../media-capabilities.js").MediaProbe;
    modelSync?: import("../app.js").ModelSyncRuntime;
    autoInstallSkills?: boolean;
    starterSkillsDir?: string;
    extractRuntime?: import("../extract.js").ExtractRuntime;
  } = {},
) {
  const homeDir = extra.homeDir ?? fs.mkdtempSync(path.join(os.tmpdir(), "spark-home-"));
  const config = loadConfig({
    host: "127.0.0.1",
    port: 0,
    token,
    opencodeUrl,
    opencodePassword: "secret",
    staticDir: "/tmp/spark-remote-missing-ui",
    workspaceRoot: "/tmp",
    vllmUrl: "http://127.0.0.1:9",
    ollamaUrl: "http://127.0.0.1:9",
    ...extra,
    homeDir,
    opencodeConfigDir: extra.opencodeConfigDir ?? path.join(homeDir, ".config", "opencode"),
  });
  const { app } = createApp({
    config,
    client: new OpenCodeClient(config),
    ...appDeps,
    modelSync: {
      autoSync: false,
      autoRestart: false,
      restartOpencode: async () => false,
      isOpencodeActive: async () => false,
      ...appDeps.modelSync,
    },
    autoInstallSkills: appDeps.autoInstallSkills ?? false,
    starterSkillsDir: appDeps.starterSkillsDir,
  });
  const server = http.createServer(app);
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

async function readBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
}
