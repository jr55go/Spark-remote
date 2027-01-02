import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App, { ThinkingBubble } from "../App";
import { FakeEventSource } from "./setup";

describe("Spark Remote UI", () => {
  beforeEach(() => {
    localStorage.clear();
    FakeEventSource.instances = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens in demo mode and shows sessions", async () => {
    render(<App />);
    expect(await screen.findByText(/Demo Mode is interactive/)).toBeInTheDocument();
    expect(screen.getAllByText("spark-remote").length).toBeGreaterThan(0);
  });

  it("defaults the model picker to Auto and shows a routing pill", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    const picker = screen.getByLabelText("Model") as HTMLSelectElement;
    expect(picker.value).toBe("auto/auto");
    expect(picker.options[0]?.textContent).toBe("Auto (Best for task)");
    expect(screen.getByText("Agent")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Read-only" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Plan" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Build" })).not.toBeInTheDocument();
    expect([...picker.options].some((option) => option.textContent?.includes("(no tools)"))).toBe(true);
    await user.type(screen.getByPlaceholderText("Message the agent"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Auto → qwen3:latest · quick/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Thinking… \d+s/)).not.toBeInTheDocument(), { timeout: 8000 });
  });

  it("opens settings with health status", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    expect(screen.getByLabelText("Open memory health")).toHaveTextContent(/RAM \d+\/128 GB/);
    await user.click(screen.getByLabelText("Open settings"));
    expect(screen.getByText("Bridge URL")).toBeInTheDocument();
    expect(screen.getAllByText("OpenCode").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Unified memory").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Loaded in memory (Ollama)").length).toBeGreaterThan(0);
    expect(screen.getAllByText("llama3.1:70b").length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Sync models" }).length).toBeGreaterThan(0);
  });

  it("syncs models from the settings drawer", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByLabelText("Open settings"));
    const buttons = screen.getAllByRole("button", { name: "Sync models" });
    await user.click(buttons[buttons.length - 1]!);
    expect((await screen.findAllByText("Synced 2 new models")).length).toBeGreaterThan(0);
    await user.click(screen.getAllByRole("button", { name: "Sync models" }).at(-1)!);
    expect((await screen.findAllByText("Models up to date")).length).toBeGreaterThan(0);
  });

  it("shows a thinking timer as soon as a prompt is sent", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    await user.type(screen.getByPlaceholderText("Message the agent"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Thinking… \d+s/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Thinking… \d+s/)).not.toBeInTheDocument(), { timeout: 8000 });
  });

  it("lists demo skills and inserts a mention into chat", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Skills" }));
    expect(await screen.findByText("DGX Health")).toBeInTheDocument();
    expect(screen.getAllByText("Remote catalog").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Insert @dgx-health" }));
    expect(screen.getByPlaceholderText("Message the agent")).toHaveValue("@dgx-health");
  });

  it("installs the starter skill pack from the Skills tab", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Skills" }));
    await user.click(await screen.findByRole("button", { name: "Install / refresh starter skills" }));
    expect(await screen.findByText("Starter skills installed.")).toBeInTheDocument();
    expect(screen.getByText("web-search")).toBeInTheDocument();
    expect(screen.getByText("skill-builder")).toBeInTheDocument();
    expect(screen.getByText("dgx-system-ops")).toBeInTheDocument();
  });

  it("creates, pauses, and deletes a demo automation", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Automations" }));
    expect(await screen.findByText("Nightly typecheck")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "New Automation" }));
    await user.type(screen.getByPlaceholderText("Nightly typecheck"), "Hourly health");
    await user.selectOptions(screen.getByLabelText("Schedule type"), "interval");
    await user.clear(screen.getByPlaceholderText("1 hour"));
    await user.type(screen.getByPlaceholderText("1 hour"), "1 hour");
    await user.type(screen.getByPlaceholderText("Summarize overnight session results"), "Check bridge health");
    await user.click(screen.getByRole("button", { name: "Create automation" }));
    expect(await screen.findByText("Hourly health")).toBeInTheDocument();
    const card = screen.getByText("Hourly health").closest("article");
    expect(card).toBeTruthy();
    await user.click(card!.querySelector("button.ghost") as HTMLButtonElement);
    expect(card).toHaveTextContent("paused");
    await user.click(card!.querySelector("button.danger") as HTMLButtonElement);
    expect(screen.queryByText("Hourly health")).not.toBeInTheDocument();
  });

  it("runs a demo turn through an approval card", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    await user.type(screen.getByPlaceholderText("Message the agent"), "Add a health endpoint");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Approve")).toBeInTheDocument(), { timeout: 8000 });
    expect(screen.getByText("npm test")).toBeInTheDocument();
    await user.click(screen.getByText("Approve"));
    await waitFor(() => expect(screen.getAllByText("Completed").length).toBeGreaterThan(0), { timeout: 8000 });
  });

  it("lets the model change before a session exists and auto-creates on send", async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        calls.push({ url, method, body });
        if (url.endsWith("/api/health")) {
          return jsonResponse({
            ok: true,
            bridge: { ok: true, version: "1.0.0", host: "127.0.0.1", port: 8787, authRequired: false },
            opencode: { reachable: true, url: "http://127.0.0.1:4096", version: "2.6.7" },
            memory: { totalBytes: 128 * 1024 ** 3, usedBytes: 118 * 1024 ** 3, availableBytes: 10 * 1024 ** 3, usedPercent: 92.2 },
            vllm: { reachable: false, url: "http://127.0.0.1:8000" },
            ollama: {
              reachable: true,
              url: "http://127.0.0.1:11434",
              models: ["qwen3-coder", "nemotron-70b"],
              loaded: [{ name: "llama3.1:70b", sizeBytes: 48 * 1024 ** 3 }],
            },
          });
        }
        if (url.endsWith("/api/sessions") && method === "GET") return jsonResponse({ sessions: [] });
        if (url.endsWith("/api/models")) {
          return jsonResponse({
            models: [
              { id: "qwen3-coder", modelID: "qwen3-coder", providerID: "ollama", name: "Qwen3 Coder" },
              { id: "nemotron-70b", modelID: "nemotron-70b", providerID: "vllm", name: "Nemotron 70B" },
            ],
          });
        }
        if (url.includes("/api/skills")) return jsonResponse({ skills: [], catalogs: [], sources: [] });
        if (url.includes("/api/automations")) return jsonResponse({ automations: [], via: "rest" });
        if (url.includes("/api/folders")) {
          return jsonResponse({ path: "/home/spark/src/spark-remote", parent: "/home/spark/src", entries: [] });
        }
        if (url.endsWith("/api/sessions") && method === "POST") {
          return jsonResponse(
            {
              session: {
                id: "ses_new",
                title: "spark-remote",
                directory: body.directory,
                status: "idle",
                createdAt: Date.now(),
                updatedAt: Date.now(),
                model: body.model,
              },
            },
            201,
          );
        }
        if (url.includes("/prompt") && method === "POST") return jsonResponse({ ok: true });
        if (url.includes("/messages")) return jsonResponse({ messages: [] });
        if (url.includes("/permissions")) return jsonResponse({ permissions: [] });
        throw new Error(`unexpected ${method} ${url}`);
      }),
    );

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    expect(screen.getByLabelText("Open memory health")).toHaveClass("danger");
    await user.selectOptions(screen.getByLabelText("Model"), "vllm/nemotron-70b");
    await user.type(screen.getByPlaceholderText("Message the agent"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Thinking… \d+s/)).toBeInTheDocument();
    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST" && call.url.endsWith("/api/sessions"))).toBe(true);
      expect(calls.some((call) => call.method === "POST" && call.url.includes("/api/sessions/ses_new/prompt"))).toBe(true);
    });
    const created = calls.find((call) => call.method === "POST" && call.url.endsWith("/api/sessions"));
    expect(created?.body).toMatchObject({
      directory: "/home/spark/src/spark-remote",
      model: { id: "nemotron-70b", providerID: "vllm" },
    });
    const prompt = calls.find((call) => call.url.includes("/prompt"));
    expect(prompt?.body).toMatchObject({ text: "hi", model: { id: "nemotron-70b", providerID: "vllm" } });
  });

  it("surfaces a prompt error in the banner and chat", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/api/health")) {
          return jsonResponse({
            ok: true,
            bridge: { ok: true, version: "1.0.0", host: "127.0.0.1", port: 8787, authRequired: false },
            opencode: { reachable: true, url: "http://127.0.0.1:4096", version: "2.6.7" },
            memory: { totalBytes: 128 * 1024 ** 3, usedBytes: 40 * 1024 ** 3, availableBytes: 88 * 1024 ** 3, usedPercent: 31.3 },
            vllm: { reachable: false, url: "http://127.0.0.1:8000" },
            ollama: { reachable: true, url: "http://127.0.0.1:11434", models: ["qwen3-coder"], loaded: [] },
          });
        }
        if (url.endsWith("/api/sessions") && method === "GET") {
          return jsonResponse({
            sessions: [
              {
                id: "ses_live",
                title: "spark-remote",
                directory: "/home/spark/src/spark-remote",
                status: "idle",
                createdAt: 1,
                updatedAt: 1,
                model: { id: "qwen3-coder", providerID: "ollama" },
              },
            ],
          });
        }
        if (url.endsWith("/api/models")) {
          return jsonResponse({
            models: [{ id: "qwen3-coder", modelID: "qwen3-coder", providerID: "ollama", name: "Qwen3 Coder" }],
          });
        }
        if (url.includes("/api/skills")) return jsonResponse({ skills: [], catalogs: [], sources: [] });
        if (url.includes("/api/automations")) return jsonResponse({ automations: [], via: "rest" });
        if (url.includes("/messages")) return jsonResponse({ messages: [] });
        if (url.includes("/permissions")) return jsonResponse({ permissions: [] });
        if (url.includes("/prompt")) {
          return jsonResponse({ error: "opencode", message: "OpenCode request timed out." }, 503);
        }
        throw new Error(`unexpected ${method} ${url}`);
      }),
    );

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Message the agent"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findAllByText(/OpenCode request timed out/)).toHaveLength(2);
    expect(screen.queryByText(/Thinking…/)).not.toBeInTheDocument();
  });

  it("clears the waiting banner on first token and on completion", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    stubLiveBridge({
      messages: [],
    });

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Message the agent"), "hello there friend");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText(/Thinking… \d+s/)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(25000);
    });
    expect(await screen.findByText(/Still waiting for the first token/)).toBeInTheDocument();

    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "text.delta",
        sessionID: "ses_live",
        messageID: "msg_live",
        delta: "Hello from the model",
      });
    });
    expect(screen.queryByText(/Still waiting for the first token/)).not.toBeInTheDocument();
    expect(screen.getByText("Hello from the model")).toBeInTheDocument();

    await user.type(screen.getByPlaceholderText("Message the agent"), "second turn please");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => {
      vi.advanceTimersByTime(25000);
    });
    expect(await screen.findByText(/Still waiting for the first token/)).toBeInTheDocument();
    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "session.status",
        sessionID: "ses_live",
        status: "completed",
      });
    });
    expect(screen.queryByText(/Still waiting for the first token/)).not.toBeInTheDocument();
    expect(screen.getAllByText("Completed").length).toBeGreaterThan(0);
  });

  it("reconnects the live event stream and clears the disconnect banner", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    stubLiveBridge({ messages: [] });
    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    const first = FakeEventSource.instances.at(-1);
    expect(first).toBeTruthy();

    await act(async () => {
      first?.fail();
    });
    expect(await screen.findByText(/Live event stream disconnected/)).toBeInTheDocument();

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    const second = FakeEventSource.instances.at(-1);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);

    await act(async () => {
      second?.onopen?.();
    });
    expect(screen.queryByText(/Live event stream disconnected/)).not.toBeInTheDocument();

    await act(async () => {
      second?.fail();
    });
    expect(await screen.findByText(/Live event stream disconnected/)).toBeInTheDocument();
    await act(async () => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const third = FakeEventSource.instances.at(-1);
    await act(async () => {
      third?.emit({ type: "session.status", sessionID: "ses_live", status: "idle" });
    });
    expect(screen.queryByText(/Live event stream disconnected/)).not.toBeInTheDocument();
  });

  it("keeps the composer enabled while Running and sends a steer interrupt", async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    stubLiveBridge({ messages: [], calls });

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Message the agent"), "start working");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST" && call.url.includes("/prompt"))).toBe(true);
    });

    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "session.status",
        sessionID: "ses_live",
        status: "running",
      });
    });

    const composer = screen.getByPlaceholderText("Course-correct or add instructions...");
    expect(composer).toBeEnabled();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    await user.type(composer, "actually write tests instead");
    expect(screen.getByRole("button", { name: "Steer" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Steer" }));
    await waitFor(() => {
      const steer = calls.filter((call) => call.method === "POST" && call.url.includes("/prompt")).at(-1);
      expect(steer?.body).toMatchObject({ text: "actually write tests instead", interrupt: true });
    });
    expect(screen.getByText("actually write tests instead")).toBeInTheDocument();
  });

  it("keeps thinking and the chosen model visible when Steer sees interrupt and idle events", async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    stubLiveBridge({ messages: [], calls });

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Message the agent"), "start working");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST" && call.url.includes("/prompt"))).toBe(true);
    });
    expect(await screen.findByText(/Thinking… \d+s/)).toBeInTheDocument();
    expect(screen.getByText(/Auto → qwen3-coder · coding/)).toBeInTheDocument();

    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "session.status",
        sessionID: "ses_live",
        status: "running",
      });
    });

    await user.type(screen.getByPlaceholderText("Course-correct or add instructions..."), "actually write tests instead");
    await user.click(screen.getByRole("button", { name: "Steer" }));
    await waitFor(() => {
      const steer = calls.filter((call) => call.method === "POST" && call.url.includes("/prompt")).at(-1);
      expect(steer?.body).toMatchObject({ text: "actually write tests instead", interrupt: true });
    });

    await act(async () => {
      const source = FakeEventSource.instances.at(-1);
      source?.emit({ type: "error", sessionID: "ses_live", message: "Step interrupted" });
      source?.emit({ type: "execution", sessionID: "ses_live", state: "interrupted" });
      source?.emit({ type: "session.status", sessionID: "ses_live", status: "idle" });
      source?.emit({ type: "execution", sessionID: "ses_live", state: "succeeded" });
      source?.emit({ type: "session.status", sessionID: "ses_live", status: "completed" });
    });

    expect(screen.getByText(/Thinking… \d+s/)).toBeInTheDocument();
    expect(screen.getAllByText(/Auto → qwen3-coder · coding/)).toHaveLength(1);
    expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
    expect(screen.queryByText("Step interrupted")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Steer" })).toBeInTheDocument();
    expect(calls.some((call) => call.method === "POST" && call.url.includes("/abort"))).toBe(false);

    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "text.delta",
        sessionID: "ses_live",
        messageID: "msg_steer",
        delta: "Writing the tests now.",
      });
    });
    expect(await screen.findByText("Writing the tests now.")).toBeInTheDocument();

    await act(async () => {
      const source = FakeEventSource.instances.at(-1);
      source?.emit({ type: "execution", sessionID: "ses_live", state: "succeeded" });
      source?.emit({ type: "session.status", sessionID: "ses_live", status: "completed" });
    });
    await waitFor(() => {
      expect(screen.queryByText(/Thinking…/)).not.toBeInTheDocument();
      expect(screen.getAllByText("Completed").length).toBeGreaterThan(0);
    });
    expect(screen.queryByRole("button", { name: "Stop" })).not.toBeInTheDocument();
  });

  it("clears Running state when Stop is clicked even if SSE stays quiet", async () => {
    const user = userEvent.setup();
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    stubLiveBridge({ messages: [], calls });

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    await user.type(screen.getByPlaceholderText("Message the agent"), "keep going");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "session.status",
        sessionID: "ses_live",
        status: "running",
      });
    });
    expect(screen.getAllByText("Running").length).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => {
      expect(calls.some((call) => call.method === "POST" && call.url.includes("/abort"))).toBe(true);
      expect(screen.queryByText("Running")).not.toBeInTheDocument();
    });
    expect(screen.queryByText(/Thinking…/)).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Message the agent")).toBeEnabled();
  });

  it("scrolls only the messages container and never calls scrollIntoView", async () => {
    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    const pane = document.querySelector(".messages") as HTMLDivElement;
    let top = 0;
    Object.defineProperty(pane, "scrollHeight", { configurable: true, get: () => 640 });
    Object.defineProperty(pane, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });

    await user.type(screen.getByPlaceholderText("Message the agent"), "hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(top).toBe(640));
    expect(scrollIntoView).not.toHaveBeenCalled();
    scrollIntoView.mockRestore();
  });

  it("does not auto-scroll the messages pane after the user has scrolled up", async () => {
    stubLiveBridge({
      messages: [
        {
          id: "msg_old",
          role: "assistant",
          text: "Earlier reply",
          createdAt: 2,
          parts: [{ type: "text", text: "Earlier reply" }],
        },
      ],
    });
    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    expect(await screen.findByText("Earlier reply")).toBeInTheDocument();
    const pane = document.querySelector(".messages") as HTMLDivElement;
    let top = 0;
    Object.defineProperty(pane, "scrollHeight", { configurable: true, get: () => 640 });
    Object.defineProperty(pane, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(pane, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
      },
    });
    pane.scrollTop = 0;
    pane.dispatchEvent(new Event("scroll"));

    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "text.delta",
        sessionID: "ses_live",
        messageID: "msg_old",
        delta: " more",
      });
    });
    expect(await screen.findByText("Earlier reply more")).toBeInTheDocument();
    expect(top).toBe(0);
  });

  it("keeps the composer textarea focusable and interactive when idle and while Running", async () => {
    const user = userEvent.setup();
    stubLiveBridge({ messages: [] });
    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();

    const idle = screen.getByPlaceholderText("Message the agent") as HTMLTextAreaElement;
    expect(idle).toBeEnabled();
    expect(idle).toHaveAttribute("inputmode", "text");
    expect(idle).toHaveAttribute("enterkeyhint", "send");
    expect(idle).toHaveAttribute("autocomplete", "off");
    await user.click(idle);
    expect(idle).toHaveFocus();
    await user.type(idle, "hello");
    expect(idle).toHaveValue("hello");

    await user.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => {
      FakeEventSource.instances.at(-1)?.emit({
        type: "session.status",
        sessionID: "ses_live",
        status: "running",
      });
    });

    const running = screen.getByPlaceholderText("Course-correct or add instructions...") as HTMLTextAreaElement;
    expect(running).toBeEnabled();
    expect(running).not.toHaveAttribute("readonly");
    await user.click(running);
    expect(running).toHaveFocus();
    await user.type(running, "keep typing");
    expect(running).toHaveValue("keep typing");
    expect(screen.getByRole("button", { name: "Steer" })).toBeEnabled();
  });

  it("lets a native tap focus the composer textarea without forcing focus from the form chrome", async () => {
    const user = userEvent.setup();
    render(<App />);
    const textarea = (await screen.findByPlaceholderText("Message the agent")) as HTMLTextAreaElement;
    const composer = document.querySelector(".composer") as HTMLFormElement;

    fireEvent.pointerDown(composer);
    fireEvent.click(composer);
    expect(textarea).not.toHaveFocus();

    await user.click(textarea);
    expect(textarea).toHaveFocus();
    expect(textarea).toBeEnabled();
    expect(textarea).not.toHaveAttribute("readonly");
    expect(textarea.readOnly).toBe(false);
  });

  it("keeps hidden file inputs from covering the composer textarea", async () => {
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    const composer = document.querySelector(".composer") as HTMLFormElement;
    const fileInputs = [...document.querySelectorAll("input.sr-file")] as HTMLInputElement[];
    expect(fileInputs.length).toBe(3);
    for (const input of fileInputs) {
      expect(input).toHaveAttribute("type", "file");
      expect(composer.contains(input)).toBe(false);
      expect(input).toHaveAttribute("aria-hidden", "true");
    }
  });

  it("updates ThinkingBubble elapsed time on its own", async () => {
    vi.useFakeTimers();
    const startedAt = Date.now();
    render(<ThinkingBubble startedAt={startedAt} />);
    expect(screen.getByText("Thinking… 0s")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByText("Thinking… 1s")).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(screen.getByText("Thinking… 3s")).toBeInTheDocument();
  });

  it("renders an inline preview for a local generated image path", async () => {
    stubLiveBridge({
      messages: [
        {
          id: "msg_img",
          role: "assistant",
          text: "Saved the dog image to /tmp/opencode/dog_image.png",
          createdAt: 2,
          parts: [{ type: "text", text: "Saved the dog image to /tmp/opencode/dog_image.png" }],
        },
      ],
    });

    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    const preview = await screen.findByRole("img", { name: "/tmp/opencode/dog_image.png" });
    expect(preview).toHaveAttribute("src", expect.stringContaining("/api/media?path="));
    expect(preview.getAttribute("src")).toContain(encodeURIComponent("/tmp/opencode/dog_image.png"));
  });

  it("shows starter chips, attachment controls, and session search", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    expect(screen.getByRole("button", { name: "Analyze a PDF or image" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Research the web" })).toBeInTheDocument();
    expect(screen.getByLabelText("Add attachment")).toBeInTheDocument();
    expect(screen.getByLabelText("Start voice input")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Analyze a PDF or image" }));
    expect(screen.getByPlaceholderText("Message the agent")).toHaveValue(
      "Analyze the attached PDF or image and summarize what it contains.",
    );
    expect(screen.getByRole("button", { name: "Photo library" })).toBeInTheDocument();
    expect(screen.getByLabelText("Search sessions")).toBeInTheDocument();
  });

  it("previews a chosen file and can send it without extra text", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByPlaceholderText("Message the agent");
    const file = new File(["hello from csv"], "notes.csv", { type: "text/csv" });
    const input = document.querySelector('input[accept*=".pdf"]') as HTMLInputElement;
    await user.upload(input, file);
    expect(await screen.findByText("notes.csv")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("notes.csv")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/Thinking… \d+s/)).not.toBeInTheDocument(), { timeout: 8000 });
    expect(screen.getAllByRole("button", { name: "Copy" }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole("button", { name: "Retry" }).length).toBeGreaterThan(0);
  });

  it("copies an assistant message and renders a downloadable artifact card", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    stubLiveBridge({
      messages: [
        {
          id: "msg_file",
          role: "assistant",
          text: "Saved the report to /tmp/opencode/report.pdf",
          createdAt: 2,
          parts: [{ type: "text", text: "Saved the report to /tmp/opencode/report.pdf\n\n```ts\nconst x = 1;\n```" }],
        },
      ],
    });
    const user = userEvent.setup();
    render(<App />);
    expect(await screen.findByText(/Live OpenCode/)).toBeInTheDocument();
    expect(await screen.findByText("report.pdf")).toBeInTheDocument();
    expect(screen.getByText("File created")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download" })).toBeInTheDocument();
    const copyButtons = screen.getAllByRole("button", { name: "Copy" });
    await user.click(copyButtons[copyButtons.length - 1]!);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
  });

  it("opens a Terminal tab that runs commands without sending a chat prompt", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Terminal" }));
    expect(await screen.findByLabelText("Terminal command")).toBeInTheDocument();
    expect(screen.getByText(/Demo Terminal is local/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Terminal command"), "pwd");
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText(/\[exit 0\]/)).toBeInTheDocument();
    expect(document.querySelector(".terminal-output")?.textContent).toMatch(/\/home\/spark\/src\/spark-remote/);
    expect(screen.queryByPlaceholderText("Message the agent")).not.toBeInTheDocument();
  });

  it("lists demo workspace files with a Download button", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByLabelText("Open files"));
    expect(await screen.findByText("demo-report.txt")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Download" }).length).toBeGreaterThan(0);
  });

  it("shows a File created card and text preview after a Terminal command", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Terminal" }));
    await user.type(screen.getByLabelText("Terminal command"), "echo hello spark > notes.txt");
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText("File created")).toBeInTheDocument();
    expect(screen.getAllByText("notes.txt").length).toBeGreaterThan(0);
    await user.click(screen.getAllByText("notes.txt")[0]!);
    expect(await screen.findByText("hello spark")).toBeInTheDocument();
  });

  it("runs a pasted Manual script and shows elapsed output", async () => {
    const user = userEvent.setup();
    render(<App />);
    await screen.findByText(/Demo Mode is interactive/);
    await user.click(screen.getByRole("button", { name: "Manual" }));
    const box = screen.getByLabelText("Manual command or script");
    await user.click(box);
    await user.paste("echo one\necho two > manual.txt");
    await user.click(screen.getByRole("button", { name: "Run" }));
    expect(await screen.findByText(/\[exit 0\]/)).toBeInTheDocument();
    expect(document.querySelector(".terminal-output")?.textContent).toMatch(/one/);
    expect(await screen.findByText("File created")).toBeInTheDocument();
    expect(screen.getAllByText("manual.txt").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "Copy output" })).toBeInTheDocument();
  });
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function stubLiveBridge(options: { messages: unknown[]; calls?: Array<{ url: string; method: string; body?: unknown }> }) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      options.calls?.push({ url, method, body });
      if (url.endsWith("/api/health")) {
        return jsonResponse({
          ok: true,
          bridge: { ok: true, version: "1.0.0", host: "127.0.0.1", port: 8787, authRequired: false },
          opencode: { reachable: true, url: "http://127.0.0.1:4096", version: "2.6.7" },
          memory: { totalBytes: 128 * 1024 ** 3, usedBytes: 40 * 1024 ** 3, availableBytes: 88 * 1024 ** 3, usedPercent: 31.3 },
          vllm: { reachable: false, url: "http://127.0.0.1:8000" },
          ollama: { reachable: true, url: "http://127.0.0.1:11434", models: ["qwen3-coder"], loaded: [] },
        });
      }
      if (url.endsWith("/api/sessions") && method === "GET") {
        return jsonResponse({
          sessions: [
            {
              id: "ses_live",
              title: "spark-remote",
              directory: "/home/spark/src/spark-remote",
              status: "idle",
              createdAt: 1,
              updatedAt: 1,
              model: { id: "qwen3-coder", providerID: "ollama" },
            },
          ],
        });
      }
      if (url.endsWith("/api/models")) {
        return jsonResponse({
          models: [{ id: "qwen3-coder", modelID: "qwen3-coder", providerID: "ollama", name: "Qwen3 Coder" }],
        });
      }
      if (url.includes("/api/skills")) return jsonResponse({ skills: [], catalogs: [], sources: [] });
      if (url.includes("/api/automations")) return jsonResponse({ automations: [], via: "rest" });
      if (url.includes("/api/workspace/files")) {
        return jsonResponse({
          directory: "/home/spark/src/spark-remote",
          files: [{ name: "report.pdf", path: "/tmp/opencode/report.pdf", size: 12, mtime: 1, kind: "file" }],
        });
      }
      if (url.includes("/api/terminal") && method === "GET") {
        return jsonResponse({ terminalId: "pwa", cwd: "/home/spark/src/spark-remote", running: false });
      }
      if (url.includes("/api/files/preview")) {
        return jsonResponse({
          name: "report.pdf",
          path: "/tmp/opencode/report.pdf",
          size: 12,
          mime: "application/pdf",
          kind: "pdf",
        });
      }
      if (url.includes("/api/files")) {
        return new Response("%PDF-demo", {
          status: 200,
          headers: { "content-type": "application/pdf", "content-disposition": "attachment; filename=\"report.pdf\"" },
        });
      }
      if (url.includes("/messages")) return jsonResponse({ messages: options.messages });
      if (url.includes("/permissions")) return jsonResponse({ permissions: [] });
      if (url.includes("/prompt") && method === "POST") {
        return jsonResponse({
          ok: true,
          routed: {
            providerID: "ollama",
            id: "qwen3-coder",
            category: "coding",
            reason: "Keeping the already-loaded session model qwen3-coder for course correction so unified RAM stays unchanged.",
          },
        });
      }
      if (url.includes("/uploads") && method === "POST") {
        return jsonResponse({ upload: { id: "upl_1", name: "notes.csv", path: "/tmp/notes.csv", kind: "text", size: 12 } }, 201);
      }
      if ((url.includes("/abort") || url.includes("/interrupt")) && method === "POST") {
        return jsonResponse({ ok: true, aborted: true });
      }
      if (method === "PATCH" || method === "DELETE") return jsonResponse({ ok: true });
      throw new Error(`unexpected ${method} ${url}`);
    }),
  );
}
