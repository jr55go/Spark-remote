import type { BridgeConfig } from "./config.js";

export class OpenCodeError extends Error {
  status: number;
  hint?: string;

  constructor(message: string, status = 502, hint?: string) {
    super(message);
    this.status = status;
    this.hint = hint;
  }
}

export function opencodeHint(config: BridgeConfig): string {
  return [
    `OpenCode is not reachable at ${config.opencodeUrl}.`,
    "Start it on the DGX Spark with:",
    "  export OPENCODE_PASSWORD=...   # same value as the bridge env",
    "  opencode serve --hostname 127.0.0.1 --port 4096",
    "Then confirm GET /api/info succeeds with Basic auth (user opencode).",
  ].join("\n");
}

function basicAuth(config: BridgeConfig): string | undefined {
  if (!config.opencodePassword) return undefined;
  const raw = `${config.opencodeUsername}:${config.opencodePassword}`;
  return `Basic ${Buffer.from(raw).toString("base64")}`;
}

export function unwrapData<T>(payload: unknown): T {
  if (payload && typeof payload === "object" && "data" in payload) {
    return (payload as { data: T }).data;
  }
  return payload as T;
}

export class OpenCodeClient {
  constructor(
    private readonly config: BridgeConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
      ...extra,
    };
    const auth = basicAuth(this.config);
    if (auth) headers.authorization = auth;
    return headers;
  }

  async request<T>(
    method: string,
    pathname: string,
    options: {
      query?: Record<string, string | undefined>;
      body?: unknown;
      timeoutMs?: number;
      signal?: AbortSignal;
    } = {},
  ): Promise<T> {
    const url = new URL(pathname, `${this.config.opencodeUrl}/`);
    if (options.query) {
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined && value !== "") url.searchParams.set(key, value);
      }
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15000);
    const onExternalAbort = () => controller.abort();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
    try {
      const response = await this.fetchImpl(url, {
        method,
        headers: this.headers(
          options.body === undefined ? {} : { "content-type": "application/json" },
        ),
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      });
      if (response.status === 204) return undefined as T;
      const text = await response.text();
      const json = text ? safeJson(text) : undefined;
      if (!response.ok) {
        const message =
          (json && typeof json === "object" && "message" in json && String((json as { message: unknown }).message)) ||
          text ||
          `OpenCode ${method} ${pathname} failed`;
        throw new OpenCodeError(String(message), response.status);
      }
      return json as T;
    } catch (error) {
      if (error instanceof OpenCodeError) throw error;
      const aborted = error instanceof Error && error.name === "AbortError";
      if (aborted && options.signal?.aborted) {
        throw new OpenCodeError("OpenCode request aborted.", 499);
      }
      throw new OpenCodeError(
        aborted ? "OpenCode request timed out." : `Cannot reach OpenCode at ${this.config.opencodeUrl}.`,
        503,
        opencodeHint(this.config),
      );
    } finally {
      clearTimeout(timeout);
      options.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  async streamEvents(signal: AbortSignal): Promise<Response> {
    const url = new URL("/api/event", `${this.config.opencodeUrl}/`);
    const response = await this.fetchImpl(url, {
      method: "GET",
      headers: this.headers({ accept: "text/event-stream" }),
      signal,
    });
    if (!response.ok || !response.body) {
      throw new OpenCodeError(
        `OpenCode event stream failed (${response.status}).`,
        response.status,
        opencodeHint(this.config),
      );
    }
    return response;
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { message: text };
  }
}
