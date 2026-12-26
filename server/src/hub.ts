import type { Response } from "express";
import type { BridgeEvent, SessionStatus } from "./types.js";
import { OpenCodeClient } from "./opencode.js";
import { normalizeOpenCodeEvent, parseSseChunk } from "./normalize.js";

interface Client {
  id: number;
  res: Response;
}

export class EventHub {
  private clients = new Map<number, Client>();
  private nextId = 1;
  private abort: AbortController | null = null;
  private connecting = false;
  readonly statuses = new Map<string, SessionStatus>();
  readonly waiting = new Set<string>();

  constructor(private readonly opencode: OpenCodeClient) {}

  add(res: Response): number {
    const id = this.nextId++;
    this.clients.set(id, { id, res });
    this.write(res, { type: "connected" });
    void this.ensureUpstream();
    return id;
  }

  remove(id: number) {
    this.clients.delete(id);
    if (this.clients.size === 0) {
      this.abort?.abort();
      this.abort = null;
    }
  }

  broadcast(event: BridgeEvent) {
    if (event.type === "session.status") this.statuses.set(event.sessionID, event.status);
    if (event.type === "permission.asked") {
      this.waiting.add(event.sessionID);
      this.statuses.set(event.sessionID, "waiting");
    }
    if (event.type === "permission.replied") {
      this.waiting.delete(event.sessionID);
    }
    if (event.type === "execution" && event.state === "started") {
      this.statuses.set(event.sessionID, "running");
    }
    for (const client of this.clients.values()) {
      this.write(client.res, event);
    }
  }

  statusFor(sessionID: string, fallback: SessionStatus): SessionStatus {
    if (this.waiting.has(sessionID)) return "waiting";
    return this.statuses.get(sessionID) ?? fallback;
  }

  private write(res: Response, event: BridgeEvent) {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  }

  private async ensureUpstream() {
    if (this.connecting || this.abort) return;
    this.connecting = true;
    const controller = new AbortController();
    this.abort = controller;
    try {
      await this.pump(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        this.broadcast({
          type: "error",
          message: error instanceof Error ? error.message : "OpenCode event stream disconnected.",
        });
      }
    } finally {
      this.connecting = false;
      this.abort = null;
      if (this.clients.size > 0) {
        setTimeout(() => void this.ensureUpstream(), 1500);
      }
    }
  }

  private async pump(signal: AbortSignal) {
    const response = await this.opencode.streamEvents(signal);
    const reader = response.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = "";
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSseChunk(buffer);
      buffer = parsed.rest;
      for (const raw of parsed.events) {
        for (const event of normalizeOpenCodeEvent(raw)) {
          this.broadcast(event);
        }
      }
    }
  }
}
