import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface BridgeConfig {
  host: string;
  port: number;
  token: string;
  corsOrigins: string[];
  opencodeUrl: string;
  opencodeUsername: string;
  opencodePassword: string;
  vllmUrl: string;
  ollamaUrl: string;
  workspaceRoot: string;
  staticDir: string;
  homeDir: string;
  opencodeConfigDir: string;
  opencodeConfigPath: string;
  autoRestartOpencode?: boolean;
  version: string;
}

function env(name: string, fallback = ""): string {
  return (process.env[name] ?? fallback).trim();
}

export function loadConfig(overrides: Partial<BridgeConfig> = {}): BridgeConfig {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const defaultStatic = path.resolve(here, "../../web/dist");
  const cors = env("BRIDGE_CORS_ORIGINS")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  const homeDir = env("SPARK_REMOTE_HOME") || os.homedir();
  const opencodeConfigDir = env("OPENCODE_CONFIG_DIR") || path.join(homeDir, ".config", "opencode");
  const loaded: BridgeConfig = {
    host: env("BRIDGE_HOST", "127.0.0.1"),
    port: Number(env("BRIDGE_PORT", "8787")) || 8787,
    token: env("BRIDGE_TOKEN"),
    corsOrigins: cors,
    opencodeUrl: env("OPENCODE_URL", "http://127.0.0.1:4096").replace(/\/$/, ""),
    opencodeUsername: env("OPENCODE_USERNAME", "opencode"),
    opencodePassword: env("OPENCODE_PASSWORD") || env("OPENCODE_SERVER_PASSWORD"),
    vllmUrl: env("VLLM_URL", "http://127.0.0.1:8000").replace(/\/$/, ""),
    ollamaUrl: env("OLLAMA_URL", "http://127.0.0.1:11434").replace(/\/$/, ""),
    workspaceRoot: env("SPARK_REMOTE_ROOT") || os.homedir(),
    staticDir: env("STATIC_DIR") || defaultStatic,
    homeDir,
    opencodeConfigDir,
    opencodeConfigPath: env("OPENCODE_CONFIG_PATH") || path.join(opencodeConfigDir, "opencode.json"),
    autoRestartOpencode: parseOptionalBoolean(env("AUTO_RESTART_OPENCODE")),
    version: "1.0.0",
    ...overrides,
  };
  if (!overrides.opencodeConfigPath && !env("OPENCODE_CONFIG_PATH")) {
    loaded.opencodeConfigPath = path.join(loaded.opencodeConfigDir, "opencode.json");
  }
  return loaded;
}

function parseOptionalBoolean(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();
  if (!normalized) return undefined;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return undefined;
}
