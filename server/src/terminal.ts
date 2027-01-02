import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BridgeConfig } from "./config.js";
import { isInsideOrEqualRoot, realRoot } from "./media-files.js";

export const TERMINAL_COMMAND_MAX = 8000;
export const TERMINAL_OUTPUT_MAX = 512 * 1024;
export const TERMINAL_TIMEOUT_MS = 10 * 60 * 1000;

export interface TerminalChunk {
  type: "started" | "stdout" | "stderr" | "exit" | "error";
  id?: string;
  cwd?: string;
  data?: string;
  code?: number | null;
  signal?: string | null;
  message?: string;
  truncated?: boolean;
}

interface TerminalSession {
  cwd: string;
  child?: ChildProcess;
  runId?: string;
}

export class TerminalManager {
  private sessions = new Map<string, TerminalSession>();

  constructor(private readonly config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">) {}

  defaultCwd(directory?: string): string {
    return resolveTerminalCwd(this.config, directory) ?? realRoot(this.config.workspaceRoot);
  }

  getState(terminalId: string, directory?: string): { terminalId: string; cwd: string; running: boolean; runId?: string } {
    const session = this.ensure(terminalId, directory);
    return {
      terminalId,
      cwd: session.cwd,
      running: Boolean(session.child),
      runId: session.runId,
    };
  }

  setCwd(terminalId: string, requested: string, directory?: string): { terminalId: string; cwd: string } {
    const session = this.ensure(terminalId, directory);
    const next = resolveTerminalCwd(this.config, requested);
    if (!next) {
      throw Object.assign(new Error("Working directory is outside the allowed folders."), { status: 403 });
    }
    session.cwd = next;
    return { terminalId, cwd: session.cwd };
  }

  cancel(terminalId: string, runId?: string): { ok: true; cancelled: boolean } {
    const session = this.sessions.get(sanitizeTerminalId(terminalId));
    if (!session?.child) return { ok: true, cancelled: false };
    if (runId && session.runId && session.runId !== runId) return { ok: true, cancelled: false };
    killChild(session.child);
    return { ok: true, cancelled: true };
  }

  async run(
    input: { terminalId: string; command: string; cwd?: string; directory?: string },
    onChunk: (chunk: TerminalChunk) => void,
    signal?: AbortSignal,
  ): Promise<void> {
    const command = input.command.trim();
    if (!command) {
      throw Object.assign(new Error("command is required"), { status: 400 });
    }
    if (command.length > TERMINAL_COMMAND_MAX) {
      throw Object.assign(new Error(`Commands must be at most ${TERMINAL_COMMAND_MAX} characters.`), { status: 400 });
    }

    const terminalId = sanitizeTerminalId(input.terminalId);
    const session = this.ensure(terminalId, input.directory);
    if (session.child) {
      throw Object.assign(new Error("A command is already running in this terminal."), { status: 409 });
    }
    if (input.cwd) {
      const next = resolveTerminalCwd(this.config, input.cwd);
      if (!next) {
        throw Object.assign(new Error("Working directory is outside the allowed folders."), { status: 403 });
      }
      session.cwd = next;
    }

    const runId = `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    const cwdFile = path.join(os.tmpdir(), `spark-remote-cwd-${runId}`);
    const child = spawn(
      "bash",
      [
        "-lc",
        [
          "set +e",
          'cd -- "$SPARK_REMOTE_CWD" || exit 1',
          'eval "$SPARK_REMOTE_COMMAND"',
          "status=$?",
          'pwd > "$SPARK_REMOTE_CWD_FILE"',
          "exit $status",
        ].join("\n"),
      ],
      {
        cwd: session.cwd,
        env: {
          ...process.env,
          SPARK_REMOTE_CWD: session.cwd,
          SPARK_REMOTE_COMMAND: command,
          SPARK_REMOTE_CWD_FILE: cwdFile,
          TERM: process.env.TERM || "dumb",
        },
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    session.child = child;
    session.runId = runId;
    onChunk({ type: "started", id: runId, cwd: session.cwd });

    let stdoutBytes = 0;
    let stderrBytes = 0;
    let truncated = false;

    const push = (type: "stdout" | "stderr", chunk: Buffer) => {
      const used = type === "stdout" ? stdoutBytes : stderrBytes;
      if (used >= TERMINAL_OUTPUT_MAX) {
        truncated = true;
        return;
      }
      const slice = chunk.subarray(0, TERMINAL_OUTPUT_MAX - used);
      if (type === "stdout") stdoutBytes += slice.length;
      else stderrBytes += slice.length;
      if (slice.length < chunk.length) truncated = true;
      if (slice.length) onChunk({ type, data: slice.toString("utf8") });
    };

    child.stdout?.on("data", (chunk: Buffer) => push("stdout", chunk));
    child.stderr?.on("data", (chunk: Buffer) => push("stderr", chunk));

    const timeout = setTimeout(() => killChild(child), TERMINAL_TIMEOUT_MS);
    const onAbort = () => killChild(child);
    signal?.addEventListener("abort", onAbort);

    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.on("error", (error) => {
        onChunk({ type: "error", message: error.message });
        resolve({ code: 1, signal: null });
      });
      child.on("close", (code, signalName) => resolve({ code, signal: signalName }));
    });

    clearTimeout(timeout);
    signal?.removeEventListener("abort", onAbort);

    let nextCwd = session.cwd;
    try {
      const reported = fs.readFileSync(cwdFile, "utf8").trim();
      const resolved = resolveTerminalCwd(this.config, reported);
      if (resolved) nextCwd = resolved;
      else if (reported) {
        onChunk({
          type: "stderr",
          data: `Working directory stayed at ${session.cwd} because ${reported} is outside the allowed folders.\n`,
        });
      }
    } catch {
      // Command may have been killed before pwd was written.
    } finally {
      fs.rmSync(cwdFile, { force: true });
    }

    session.cwd = nextCwd;
    session.child = undefined;
    session.runId = undefined;
    onChunk({
      type: "exit",
      id: runId,
      cwd: session.cwd,
      code: result.code,
      signal: result.signal,
      truncated,
    });
  }

  private ensure(terminalId: string, directory?: string): TerminalSession {
    const id = sanitizeTerminalId(terminalId);
    const existing = this.sessions.get(id);
    if (existing) return existing;
    const created = { cwd: this.defaultCwd(directory) };
    this.sessions.set(id, created);
    return created;
  }
}

export function sanitizeTerminalId(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80);
  if (!cleaned) {
    throw Object.assign(new Error("terminalId is required"), { status: 400 });
  }
  return cleaned;
}

export function resolveTerminalCwd(
  config: Pick<BridgeConfig, "workspaceRoot" | "homeDir">,
  requested?: string,
): string | undefined {
  const roots = [config.workspaceRoot, "/tmp/opencode"].map(realRoot);
  const fallback = roots[0];
  const raw = requested?.trim() ? requested.trim() : fallback;
  if (!raw || raw.includes("\0")) return undefined;
  const resolved = path.resolve(raw.startsWith("~/") ? path.join(config.homeDir, raw.slice(2)) : raw === "~" ? config.homeDir : raw);
  let real = resolved;
  try {
    real = fs.realpathSync(resolved);
  } catch {
    return undefined;
  }
  try {
    if (!fs.statSync(real).isDirectory()) return undefined;
  } catch {
    return undefined;
  }
  return roots.some((root) => isInsideOrEqualRoot(real, root)) ? real : undefined;
}

function killChild(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Already exited.
    }
  }
  setTimeout(() => {
    if (!child.pid || child.exitCode !== null || child.signalCode) return;
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      try {
        child.kill("SIGKILL");
      } catch {
        // Already exited.
      }
    }
  }, 1500).unref();
}
