import fs from "node:fs";
import path from "node:path";
import cors from "cors";
import express, { type NextFunction, type Request, type Response } from "express";
import { requireAuth } from "./auth.js";
import {
  AutomationFallbackStore,
  createAutomation,
  listAutomations,
  mutateAutomation,
  parseAutomationWrite,
} from "./automations.js";
import type { BridgeConfig } from "./config.js";
import { listDirectories } from "./folders.js";
import { buildHealth, readMemoryStats } from "./health.js";
import { EventHub } from "./hub.js";
import {
  buildHardwareContextNote,
  buildMediaContextNote,
  detectLocalGenerators,
  detectMediaRequest,
  detectModelDiscoveryRequest,
  stripMediaContext,
  wrapPromptWithMediaContext,
  type MediaProbe,
} from "./media-capabilities.js";
import { annotateModelsWithToolSupport, modelSupportsTools } from "./ollama-capabilities.js";
import { allowedMediaRoots, contentTypeFor, resolveSafeMediaPath } from "./media-files.js";
import {
  chooseAutoModel,
  isAutoModel,
  loadAutoRouteContext,
  readOllamaSnapshot,
  type AutoModelChoice,
  type AutoRouteContext,
} from "./router.js";
import {
  addSkillCatalog,
  fetchOllamaTags,
  readConfiguredOllamaModels,
  readSkillCatalogs,
  removeSkillCatalog,
  syncOllamaModelsToOpencodeConfig,
  type SyncOllamaModelsOptions,
  type SyncOllamaModelsResult,
} from "./opencode-config.js";
import { discoverSkills } from "./skills.js";
import {
  installStarterSkillPack,
  resolveSkillsTargetDir,
  resolveStarterSkillsSourceDir,
} from "./skills-bootstrap.js";
import {
  normalizeAgents,
  normalizeMessages,
  normalizeModels,
  normalizePermission,
  normalizeProjects,
  normalizeSession,
} from "./normalize.js";
import { OpenCodeClient, OpenCodeError, unwrapData } from "./opencode.js";
import type { AgentMode } from "./types.js";

export interface ModelSyncRuntime {
  autoSync?: boolean;
  autoSyncCooldownMs?: number;
  autoRestart?: boolean;
  restartOpencode?: () => Promise<boolean>;
  isOpencodeActive?: () => Promise<boolean>;
  sync?: (options: SyncOllamaModelsOptions) => Promise<SyncOllamaModelsResult>;
}

export interface AppDeps {
  config: BridgeConfig;
  client?: OpenCodeClient;
  hub?: EventHub;
  autoRouteContext?: () => Promise<AutoRouteContext>;
  mediaProbe?: MediaProbe | (() => Promise<MediaProbe> | MediaProbe);
  readMemory?: () => Promise<import("./types.js").MemoryStats>;
  modelSync?: ModelSyncRuntime;
  autoInstallSkills?: boolean;
  starterSkillsDir?: string;
}

export function createApp(deps: AppDeps) {
  const { config } = deps;
  const client = deps.client ?? new OpenCodeClient(config);
  const hub = deps.hub ?? new EventHub(client);
  const sessionPromptAborts = new Map<string, AbortController>();
  const automationFallback = new AutomationFallbackStore();
  const modelSync = deps.modelSync ?? {};
  const runModelSync = modelSync.sync ?? syncOllamaModelsToOpencodeConfig;
  const autoSyncEnabled = modelSync.autoSync !== false;
  const autoSyncCooldownMs = modelSync.autoSyncCooldownMs ?? 30_000;
  let autoSyncInFlight = false;
  let lastAutoSyncAt = 0;
  const app = express();
  const starterSkillsDir = resolveStarterSkillsSourceDir(deps.starterSkillsDir);
  const skillsTargetDir = resolveSkillsTargetDir({
    homeDir: config.homeDir,
    opencodeConfigDir: config.opencodeConfigDir,
  });

  if (deps.autoInstallSkills !== false) {
    setImmediate(() => {
      try {
        const result = installStarterSkillPack({
          sourceDir: starterSkillsDir,
          targetDir: skillsTargetDir,
          overwrite: false,
        });
        if (result.missingSource) {
          console.warn(`Starter skill pack not found at ${result.sourceDir}`);
        } else {
          if (result.installed.length) {
            console.log(`Installed starter skills: ${result.installed.join(", ")}`);
          }
          if (result.updated.length) {
            console.log(`Updated starter skills: ${result.updated.join(", ")}`);
          }
        }
      } catch (error) {
        console.warn(
          `Could not install starter skills: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    });
  }

  app.disable("x-powered-by");
  app.use(
    cors({
      origin: config.corsOrigins.length ? config.corsOrigins : true,
      credentials: false,
    }),
  );
  app.use(express.json({ limit: "1mb" }));

  const api = express.Router();
  api.use(requireAuth(config));

  api.get("/health", async (_req, res, next) => {
    try {
      const health = await buildHealth(config, client);
      maybeAutoSyncModels(health.ollama.models);
      res.json(health);
    } catch (error) {
      next(error);
    }
  });

  api.get("/models", async (req, res, next) => {
    try {
      const directory = queryString(req.query.directory);
      const payload = await client.request<unknown>("GET", "/api/model", {
        query: directory ? { "location[directory]": directory } : undefined,
      });
      const models = await annotateModelsWithToolSupport(normalizeModels(unwrapData(payload)), config.ollamaUrl);
      maybeAutoSyncModels();
      res.json({ models });
    } catch (error) {
      next(error);
    }
  });

  api.post("/models/sync", async (_req, res, next) => {
    try {
      const result = await runModelSync(syncOptions());
      res.json({
        changed: result.changed,
        added: result.added,
        removed: result.removed,
        restarted: result.restarted,
        models: result.models,
      });
    } catch (error) {
      next(error);
    }
  });

  api.get("/agents", async (req, res, next) => {
    try {
      const directory = queryString(req.query.directory);
      const payload = await client.request<unknown>("GET", "/api/agent", {
        query: directory ? { "location[directory]": directory } : undefined,
      });
      res.json({ agents: normalizeAgents(unwrapData(payload)) });
    } catch (error) {
      next(error);
    }
  });

  api.get("/projects", async (_req, res, next) => {
    try {
      const payload = await client.request<unknown>("GET", "/api/project");
      res.json({ projects: normalizeProjects(payload) });
    } catch (error) {
      next(error);
    }
  });

  api.get("/folders", async (req, res, next) => {
    try {
      res.json(await listDirectories(config.workspaceRoot, queryString(req.query.path)));
    } catch (error) {
      next(error);
    }
  });

  api.get("/media", (req, res, next) => {
    try {
      const requested = queryString(req.query.path);
      if (!requested) {
        res.status(400).json({ error: "invalid", message: "path is required" });
        return;
      }
      const filePath = resolveSafeMediaPath(requested, allowedMediaRoots(config));
      res.setHeader("Content-Type", contentTypeFor(filePath));
      res.setHeader("Cache-Control", "private, max-age=60");
      res.setHeader("X-Content-Type-Options", "nosniff");
      fs.createReadStream(filePath).pipe(res);
    } catch (error) {
      next(error);
    }
  });

  api.get("/sessions", async (req, res, next) => {
    try {
      const payload = await client.request<unknown>("GET", "/api/session", {
        query: {
          limit: queryString(req.query.limit) ?? "100",
          order: "desc",
          directory: queryString(req.query.directory),
          archived: "false",
        },
      });
      const activePayload = await client.request<unknown>("GET", "/api/session/active").catch(() => ({ data: {} }));
      const active = unwrapData<Record<string, unknown>>(activePayload) ?? {};
      const sessions = unwrapData<unknown[]>(payload).map((item) => {
        const session = normalizeSession(item, {
          active: Boolean(active[normalizeSession(item).id]),
        });
        return { ...session, status: hub.statusFor(session.id, session.status) };
      });
      res.json({ sessions });
    } catch (error) {
      next(error);
    }
  });

  api.post("/sessions", async (req, res, next) => {
    try {
      const directory = String(req.body?.directory ?? "").trim();
      const title = String(req.body?.title ?? "").trim();
      const mode = (req.body?.mode === "plan" ? "plan" : "build") as AgentMode;
      let model = req.body?.model;
      if (!directory) {
        res.status(400).json({ error: "invalid", message: "directory is required" });
        return;
      }
      let routed: AutoModelChoice | undefined;
      if (isAutoModel(model, req.body?.autoModel)) {
        routed = await resolveAutoModel(deps, config, client, {
          text: "",
          mode,
          directory,
        });
        model = routed.model;
      }
      const agents = await loadAgents(client, directory);
      const agent = pickAgent(agents, mode);
      const created = unwrapData(
        await client.request("POST", "/api/session", {
          body: {
            title: title || path.basename(directory) || "New session",
            location: { directory },
            agent,
            model: model ?? undefined,
          },
        }),
      );
      res.status(201).json({
        session: normalizeSession(created),
        ...(routed
          ? { routed: { providerID: routed.model.providerID, id: routed.model.id, category: routed.category, reason: routed.reason } }
          : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  api.get("/sessions/:id", async (req, res, next) => {
    try {
      const payload = await client.request("GET", `/api/session/${encodeURIComponent(req.params.id)}`);
      const session = normalizeSession(unwrapData(payload));
      res.json({ session: { ...session, status: hub.statusFor(session.id, session.status) } });
    } catch (error) {
      next(error);
    }
  });

  api.patch("/sessions/:id", async (req, res, next) => {
    try {
      const body: Record<string, unknown> = {};
      if (typeof req.body?.title === "string") body.title = req.body.title;
      if (typeof req.body?.archived === "boolean") body.archived = req.body.archived;
      await client.request("PATCH", `/api/session/${encodeURIComponent(req.params.id)}`, { body });
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  api.delete("/sessions/:id", async (req, res, next) => {
    try {
      await client.request("DELETE", `/api/session/${encodeURIComponent(req.params.id)}`);
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  api.get("/sessions/:id/messages", async (req, res, next) => {
    try {
      const payload = await client.request("GET", `/api/session/${encodeURIComponent(req.params.id)}/message`, {
        query: { order: "asc", limit: "200" },
      });
      const messages = normalizeMessages(unwrapData(payload)).map((message) =>
        message.role === "user" ? { ...message, text: stripMediaContext(message.text) } : message,
      );
      res.json({ messages });
    } catch (error) {
      next(error);
    }
  });

  api.post("/sessions/:id/prompt", async (req, res, next) => {
    try {
      const text = String(req.body?.text ?? "").trim();
      if (!text) {
        res.status(400).json({ error: "invalid", message: "text is required" });
        return;
      }
      const sessionID = encodeURIComponent(req.params.id);
      const interrupt = Boolean(req.body?.interrupt);
      const mode = req.body?.mode === "plan" || req.body?.mode === "build" ? (req.body.mode as AgentMode) : undefined;
      let routed: AutoModelChoice | undefined;
      let model = req.body?.model;
      const session = normalizeSession(unwrapData(await client.request("GET", `/api/session/${sessionID}`)));
      if (interrupt) {
        abortInFlightPrompt(sessionPromptAborts, req.params.id);
        await abortOpenCodeSession(client, sessionID);
        await waitForSessionSettled(client, req.params.id, 1500);
      }
      if (isAutoModel(model, req.body?.autoModel)) {
        const sticky = interrupt
          ? await reuseSessionModelForInterrupt(deps, config, client, session)
          : undefined;
        if (sticky) {
          routed = sticky;
          model = sticky.model;
        } else {
          routed = await resolveAutoModel(deps, config, client, {
            text,
            mode: mode ?? "build",
            directory: session.directory,
          });
          model = routed.model;
        }
      }
      if (model?.id && model?.providerID && !isAutoModel(model)) {
        await client.request("POST", `/api/session/${sessionID}/model`, {
          body: { model },
        });
      }
      if (routed) {
        hub.broadcast({
          type: "model.routed",
          sessionID: req.params.id,
          providerID: routed.model.providerID,
          id: routed.model.id,
          category: routed.category,
          reason: routed.reason,
          label: routed.label,
        });
      }
      if (mode) {
        const latest = normalizeSession(
          unwrapData(await client.request("GET", `/api/session/${sessionID}`)),
        );
        const agents = await loadAgents(client, latest.directory);
        const agent = pickAgent(agents, mode);
        if (agent) {
          await client.request("POST", `/api/session/${sessionID}/agent`, { body: { agent } });
        }
      }
      const forwarded = await maybeWrapRuntimePrompt(deps, config, text);
      const promptAbort = new AbortController();
      sessionPromptAborts.set(req.params.id, promptAbort);
      let payload: unknown;
      try {
        payload = await client.request("POST", `/api/session/${sessionID}/prompt`, {
          body: { text: forwarded },
          timeoutMs: 60000,
          signal: promptAbort.signal,
        });
      } catch (error) {
        if (promptAbort.signal.aborted) {
          res.json({ ok: true, aborted: true });
          return;
        }
        throw error;
      } finally {
        if (sessionPromptAborts.get(req.params.id) === promptAbort) {
          sessionPromptAborts.delete(req.params.id);
        }
      }
      hub.broadcast({ type: "session.status", sessionID: req.params.id, status: "running" });
      res.json({
        ok: true,
        inbox: unwrapData(payload),
        ...(routed
          ? {
              routed: {
                providerID: routed.model.providerID,
                id: routed.model.id,
                category: routed.category,
                reason: routed.reason,
              },
            }
          : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  const stopSession = async (req: Request, res: Response, next: NextFunction) => {
    try {
      const sessionID = encodeURIComponent(req.params.id);
      abortInFlightPrompt(sessionPromptAborts, req.params.id);
      await abortOpenCodeSession(client, sessionID, { allowIdle: true });
      hub.broadcast({ type: "execution", sessionID: req.params.id, state: "interrupted" });
      hub.broadcast({ type: "session.status", sessionID: req.params.id, status: "idle" });
      res.json({ ok: true, aborted: true });
    } catch (error) {
      next(error);
    }
  };

  api.post("/sessions/:id/abort", stopSession);
  api.post("/sessions/:id/interrupt", stopSession);

  api.post("/sessions/:id/mode", async (req, res, next) => {
    try {
      const mode = req.body?.mode === "plan" ? "plan" : "build";
      const sessionID = encodeURIComponent(req.params.id);
      const session = normalizeSession(unwrapData(await client.request("GET", `/api/session/${sessionID}`)));
      const agents = await loadAgents(client, session.directory);
      const agent = pickAgent(agents, mode);
      if (!agent) {
        res.status(409).json({
          error: "agent_missing",
          message: `No ${mode} agent is registered on this OpenCode server.`,
        });
        return;
      }
      await client.request("POST", `/api/session/${sessionID}/agent`, { body: { agent } });
      res.json({ ok: true, agent, mode });
    } catch (error) {
      next(error);
    }
  });

  api.post("/sessions/:id/model", async (req, res, next) => {
    try {
      const model = req.body?.model;
      if (!model?.id || !model?.providerID) {
        res.status(400).json({ error: "invalid", message: "model.id and model.providerID are required" });
        return;
      }
      if (isAutoModel(model, req.body?.autoModel)) {
        res.json({ ok: true, auto: true });
        return;
      }
      await client.request("POST", `/api/session/${encodeURIComponent(req.params.id)}/model`, {
        body: { model },
      });
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  api.get("/sessions/:id/permissions", async (req, res, next) => {
    try {
      const payload = await client.request(
        "GET",
        `/api/session/${encodeURIComponent(req.params.id)}/permission`,
      );
      const list = unwrapData<unknown[]>(payload) ?? [];
      res.json({ permissions: list.map(normalizePermission).filter(Boolean) });
    } catch (error) {
      next(error);
    }
  });

  api.post("/sessions/:id/permissions/:requestId", async (req, res, next) => {
    try {
      const decision = req.body?.decision;
      if (decision !== "once" && decision !== "always" && decision !== "reject") {
        res.status(400).json({ error: "invalid", message: "decision must be once, always, or reject" });
        return;
      }
      await client.request(
        "POST",
        `/api/session/${encodeURIComponent(req.params.id)}/permission/${encodeURIComponent(req.params.requestId)}/reply`,
        { body: { decision, message: req.body?.message ?? null } },
      );
      hub.broadcast({
        type: "permission.replied",
        sessionID: req.params.id,
        requestID: req.params.requestId,
        decision,
      });
      res.json({ ok: true });
    } catch (error) {
      next(error);
    }
  });

  api.get("/skills", async (req, res, next) => {
    try {
      const directory = queryString(req.query.directory);
      res.json(await discoverSkills(config, client, directory));
    } catch (error) {
      next(error);
    }
  });

  api.post("/skills/install-pack", async (req, res, next) => {
    try {
      const overwrite = Boolean(req.body?.overwrite);
      const result = installStarterSkillPack({
        sourceDir: starterSkillsDir,
        targetDir: skillsTargetDir,
        overwrite,
      });
      if (result.missingSource) {
        res.status(500).json({
          error: "missing_pack",
          message: `Starter skill pack was not found at ${result.sourceDir}`,
        });
        return;
      }
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  api.get("/skills/catalogs", async (_req, res, next) => {
    try {
      const state = await readSkillCatalogs(config.opencodeConfigDir);
      res.json({ catalogs: state.catalogs, path: state.path });
    } catch (error) {
      next(error);
    }
  });

  api.post("/skills/catalogs", async (req, res, next) => {
    try {
      const url = String(req.body?.url ?? "").trim();
      if (!url) {
        res.status(400).json({ error: "invalid", message: "url is required" });
        return;
      }
      const state = await addSkillCatalog(config.opencodeConfigDir, url);
      res.json({ catalogs: state.catalogs, path: state.path });
    } catch (error) {
      next(error);
    }
  });

  api.delete("/skills/catalogs", async (req, res, next) => {
    try {
      const url = String(req.body?.url ?? req.query.url ?? "").trim();
      if (!url) {
        res.status(400).json({ error: "invalid", message: "url is required" });
        return;
      }
      const state = await removeSkillCatalog(config.opencodeConfigDir, url);
      res.json({ catalogs: state.catalogs, path: state.path });
    } catch (error) {
      next(error);
    }
  });

  api.get("/automations", async (req, res, next) => {
    try {
      const directory = queryString(req.query.directory);
      res.json(await listAutomations(client, automationFallback, directory));
    } catch (error) {
      next(error);
    }
  });

  api.post("/automations", async (req, res, next) => {
    try {
      const input = parseAutomationWrite(req.body);
      const sessionID = queryString(req.body?.sessionID);
      const directory = queryString(req.body?.directory);
      const created = await createAutomation(client, automationFallback, input, sessionID, directory);
      res.status(201).json(created);
    } catch (error) {
      next(error);
    }
  });

  api.post("/automations/:id/pause", async (req, res, next) => {
    try {
      res.json(
        await mutateAutomation(
          client,
          automationFallback,
          req.params.id,
          "pause",
          queryString(req.body?.sessionID),
          queryString(req.body?.directory),
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  api.post("/automations/:id/resume", async (req, res, next) => {
    try {
      res.json(
        await mutateAutomation(
          client,
          automationFallback,
          req.params.id,
          "resume",
          queryString(req.body?.sessionID),
          queryString(req.body?.directory),
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  api.delete("/automations/:id", async (req, res, next) => {
    try {
      res.json(
        await mutateAutomation(
          client,
          automationFallback,
          req.params.id,
          "delete",
          queryString(req.query.sessionID) ?? queryString(req.body?.sessionID),
          queryString(req.query.directory) ?? queryString(req.body?.directory),
        ),
      );
    } catch (error) {
      next(error);
    }
  });

  api.get("/events", (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    const id = hub.add(res);
    const heartbeat = setInterval(() => {
      res.write(`: ping\n\n`);
    }, 15000);
    req.on("close", () => {
      clearInterval(heartbeat);
      hub.remove(id);
    });
  });

  app.use("/api", api);

  if (fs.existsSync(config.staticDir)) {
    app.use(express.static(config.staticDir, { index: false, maxAge: "1h" }));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) {
        next();
        return;
      }
      res.sendFile(path.join(config.staticDir, "index.html"));
    });
  } else {
    app.get("/", (_req, res) => {
      res
        .status(503)
        .type("text/plain")
        .send("Spark Remote UI is not built yet. Run npm run build, then restart the bridge.");
    });
  }

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof OpenCodeError) {
      res.status(error.status >= 400 ? error.status : 502).json({
        error: "opencode",
        message: error.message,
        hint: error.hint,
      });
      return;
    }
    const status = typeof error === "object" && error && "status" in error ? Number((error as { status: number }).status) : 500;
    res.status(status || 500).json({
      error: "bridge",
      message: error instanceof Error ? error.message : "Unexpected bridge error",
    });
  });

  function syncOptions(): SyncOllamaModelsOptions {
    return {
      ollamaUrl: config.ollamaUrl,
      configPath: config.opencodeConfigPath,
      configDir: config.opencodeConfigDir,
      autoRestart: modelSync.autoRestart ?? config.autoRestartOpencode,
      restartOpencode: modelSync.restartOpencode,
      isOpencodeActive: modelSync.isOpencodeActive,
    };
  }

  function maybeAutoSyncModels(knownTags?: string[]) {
    if (!autoSyncEnabled || autoSyncInFlight) return;
    if (Date.now() - lastAutoSyncAt < autoSyncCooldownMs) return;
    autoSyncInFlight = true;
    void (async () => {
      try {
        const configured = await readConfiguredOllamaModels(config.opencodeConfigPath);
        if (!configured) return;
        const tags = knownTags ?? (await fetchOllamaTags(config.ollamaUrl).catch(() => []));
        const missing = tags.filter((name) => !configured.includes(name));
        if (!missing.length) return;
        lastAutoSyncAt = Date.now();
        await runModelSync(syncOptions());
      } catch {
        // Background sync must never break health or model listing.
      } finally {
        autoSyncInFlight = false;
      }
    })();
  }

  return { app, hub, client };
}

function queryString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function loadAgents(client: OpenCodeClient, directory?: string) {
  const payload = await client.request<unknown>("GET", "/api/agent", {
    query: directory ? { "location[directory]": directory } : undefined,
  });
  return normalizeAgents(unwrapData(payload));
}

async function resolveAutoModel(
  deps: AppDeps,
  config: BridgeConfig,
  client: OpenCodeClient,
  input: { text: string; mode: AgentMode; directory?: string },
): Promise<AutoModelChoice> {
  const context = deps.autoRouteContext
    ? await deps.autoRouteContext()
    : await loadLiveAutoRouteContext(config, client, input.directory);
  return chooseAutoModel({
    text: input.text,
    mode: input.mode,
    models: context.models,
    availableBytes: context.availableBytes,
    loaded: context.loaded,
    tags: context.tags,
  });
}

async function maybeWrapRuntimePrompt(deps: AppDeps, config: BridgeConfig, text: string): Promise<string> {
  const media = detectMediaRequest(text);
  const discovery = detectModelDiscoveryRequest(text);
  if (!media && !discovery) return text;
  const probe = await resolveMediaProbe(deps, config);
  const memory = probe.memory ?? (await (deps.readMemory ?? readMemoryStats)().catch(() => undefined));
  if (media) {
    const generators = await detectLocalGenerators(probe);
    return wrapPromptWithMediaContext(text, buildMediaContextNote(media.kind, generators, memory));
  }
  return wrapPromptWithMediaContext(text, buildHardwareContextNote(memory));
}

function abortInFlightPrompt(sessionPromptAborts: Map<string, AbortController>, sessionID: string): void {
  const pending = sessionPromptAborts.get(sessionID);
  if (!pending) return;
  pending.abort();
  sessionPromptAborts.delete(sessionID);
}

async function abortOpenCodeSession(
  client: OpenCodeClient,
  sessionID: string,
  options: { allowIdle?: boolean } = {},
): Promise<void> {
  try {
    await client.request("POST", `/api/session/${sessionID}/abort`, { body: {}, timeoutMs: 8000 });
  } catch (error) {
    if (error instanceof OpenCodeError && (error.status === 404 || error.status === 405 || error.status === 501)) {
      try {
        await client.request("POST", `/api/session/${sessionID}/interrupt`, { body: {}, timeoutMs: 8000 });
        return;
      } catch (interruptError) {
        if (options.allowIdle && isIdleAbortError(interruptError)) return;
        throw interruptError;
      }
    }
    if (options.allowIdle && isIdleAbortError(error)) return;
    throw error;
  }
}

function isIdleAbortError(error: unknown): boolean {
  if (!(error instanceof OpenCodeError)) return false;
  if (error.status === 404 || error.status === 409) return true;
  return /idle|not running|already (stopped|aborted|interrupted)|nothing was running/i.test(error.message);
}

async function waitForSessionSettled(client: OpenCodeClient, sessionID: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let delay = 50;
  while (Date.now() < deadline) {
    const settled = await sessionLooksSettled(client, sessionID);
    if (settled) return;
    await sleep(Math.min(delay, Math.max(0, deadline - Date.now())));
    delay = Math.min(delay * 2, 250);
  }
}

async function sessionLooksSettled(client: OpenCodeClient, sessionID: string): Promise<boolean> {
  try {
    const activePayload = await client.request<unknown>("GET", "/api/session/active");
    const active = unwrapData<Record<string, unknown>>(activePayload) ?? {};
    if (active && typeof active === "object" && sessionID in active && active[sessionID]) {
      return false;
    }
  } catch {
    // Fall through to the session document.
  }
  try {
    const session = normalizeSession(
      unwrapData(await client.request("GET", `/api/session/${encodeURIComponent(sessionID)}`)),
    );
    return session.status !== "running";
  } catch {
    return false;
  }
}

async function reuseSessionModelForInterrupt(
  deps: AppDeps,
  config: BridgeConfig,
  client: OpenCodeClient,
  session: { directory?: string; model?: { id: string; providerID: string } },
): Promise<AutoModelChoice | undefined> {
  const current = session.model;
  if (!current?.id || !current.providerID || isAutoModel(current)) return undefined;
  const context = deps.autoRouteContext
    ? await deps.autoRouteContext()
    : await loadLiveAutoRouteContext(config, client, session.directory);
  const match =
    context.models.find((item) => item.id === current.id && item.providerID === current.providerID) ??
    context.models.find((item) => item.id === current.id || item.modelID === current.id);
  if (!match || !modelSupportsTools(match)) return undefined;
  const loaded = context.loaded.some(
    (item) => item.name === match.id || item.name === match.modelID || item.name === current.id,
  );
  return {
    model: { providerID: match.providerID, id: match.id },
    category: "chat",
    reason: loaded
      ? `Keeping the already-loaded session model ${match.id} for course correction so unified RAM stays unchanged.`
      : `Keeping the active session model ${match.id} for course correction instead of loading a second model.`,
    label: match.id,
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function resolveMediaProbe(deps: AppDeps, config: BridgeConfig): Promise<MediaProbe> {
  const injected = typeof deps.mediaProbe === "function" ? await deps.mediaProbe() : deps.mediaProbe;
  if (injected) {
    return {
      homeDir: config.homeDir,
      skillsDir: path.join(config.opencodeConfigDir, "skills"),
      ...injected,
    };
  }
  const snapshot = await readOllamaSnapshot(config.ollamaUrl).catch(() => ({ tags: [], loaded: [] }));
  return {
    homeDir: config.homeDir,
    skillsDir: path.join(config.opencodeConfigDir, "skills"),
    ollamaModels: snapshot.tags.map((tag) => tag.name),
  };
}

async function loadLiveAutoRouteContext(
  config: BridgeConfig,
  client: OpenCodeClient,
  directory?: string,
): Promise<AutoRouteContext> {
  const payload = await client.request<unknown>("GET", "/api/model", {
    query: directory ? { "location[directory]": directory } : undefined,
  });
  return loadAutoRouteContext(config, normalizeModels(unwrapData(payload)));
}

export function pickAgent(agents: Array<{ id: string; name: string }>, mode: AgentMode): string | undefined {
  const needle = mode === "plan" ? "plan" : "build";
  const exact = agents.find((agent) => agent.id.toLowerCase() === needle || agent.name.toLowerCase() === needle);
  if (exact) return exact.id;
  const partial = agents.find(
    (agent) => agent.id.toLowerCase().includes(needle) || agent.name.toLowerCase().includes(needle),
  );
  if (partial) return partial.id;
  if (mode === "build") {
    return agents.find((agent) => agent.id.toLowerCase() === "default")?.id ?? agents[0]?.id;
  }
  return undefined;
}
