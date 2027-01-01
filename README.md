# Spark Remote

Self-hosted, mobile-first PWA for chatting with local LLMs through **OpenCode** on an NVIDIA DGX Spark (Ubuntu ARM64, GB10, 128 GB unified memory). Use a phone or desktop browser as a remote control for coding sessions on the Spark.

The repo has two runtime pieces:

1. **PWA** (`web/`) — installable chat UI with sessions, voice input, streaming tool calls, a unified Agent workflow, approval cards, a direct Terminal tab, plus Skills and Automations tabs.
2. **Bridge** (`server/`) — Node.js server that serves the PWA and proxies to `opencode serve` on loopback.

When OpenCode is not running, the UI falls back to **Demo Mode** so you can try streaming, tool calls, approvals, sample skills, and sample automations immediately.

## Prerequisites on DGX Spark

- Ubuntu 24.04 ARM64 on the Spark
- Node.js 20 or newer
- OpenCode 2 (`opencode --version` should report 2.x)
- A local model runtime: **vLLM** on `127.0.0.1:8000` and/or **Ollama** on `127.0.0.1:11434`
- Optional: Tailscale on the Spark and on your phone

Install OpenCode 2:

```bash
curl -fsSL https://opencode.ai/v2/install | bash
export PATH="$HOME/.opencode/bin:$PATH"
```

## Point OpenCode at local models

OpenCode 2 discovers local runtimes automatically:

- Ollama: `http://127.0.0.1:11434`
- vLLM: `http://127.0.0.1:8000/v1`

You can also pin them in `~/.config/opencode/opencode.json`. An example is in [`deploy/opencode.json.example`](deploy/opencode.json.example).

```bash
ollama pull qwen3-coder
# or start vLLM with an OpenAI-compatible server on port 8000
```

vLLM models discovered by OpenCode start with tools disabled unless you declare tool support in config. Prefer a coder model that can call tools.

Spark Remote can keep `~/.config/opencode/opencode.json` aligned with the models currently installed in Ollama:

```bash
curl -s -X POST http://127.0.0.1:8787/api/models/sync
```

The Settings drawer also has a **Sync models** button. After `ollama pull`, this writes any new tags into OpenCode, marks tool support from Ollama, and restarts `opencode.service` when that user service is active.

## Start OpenCode and the bridge

```bash
git clone <this-repo> spark-remote
cd spark-remote
cp .env.example .env
# set OPENCODE_PASSWORD to a long random value
npm install
npm run build

# terminal 1
export OPENCODE_PASSWORD=...   # same value the bridge will use
opencode serve --hostname 127.0.0.1 --port 4096

# terminal 2
set -a && source .env && set +a
npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). The bridge binds to `127.0.0.1` by default and talks to OpenCode on loopback. OpenCode 2 requires HTTP Basic auth (`opencode` / `$OPENCODE_PASSWORD`).

Optional bridge token:

```bash
BRIDGE_TOKEN=another-long-random-value
```

When `BRIDGE_TOKEN` is set, every `/api` request needs `Authorization: Bearer …` (or `?token=` for the event stream). Enter the same token in the PWA Settings drawer.

Health check:

```bash
curl -s http://127.0.0.1:8787/api/health
```

The payload reports bridge status, OpenCode reachability/version, vLLM/Ollama reachability, unified memory from `/proc/meminfo`, and Ollama models currently loaded in memory (`/api/ps`).

If OpenCode is down, API routes return HTTP 503 with a hint to start `opencode serve`.

## One-shot DGX Spark setup

```bash
chmod +x scripts/setup-dgx-spark.sh
./scripts/setup-dgx-spark.sh
```

The script is idempotent. It installs Node and OpenCode if needed, builds the app, copies the starter OpenCode skills into `~/.config/opencode/skills/`, writes `~/.config/spark-remote/env`, and enables systemd user services:

- `opencode.service`
- `spark-remote.service`

Useful commands:

```bash
systemctl --user status opencode spark-remote
journalctl --user -u opencode -u spark-remote -f
```

## Private HTTPS with Tailscale

Keep both OpenCode and the bridge on loopback. Publish only the bridge through Tailscale Serve:

```bash
tailscale serve --bg --https=443 http://127.0.0.1:8787
tailscale serve status
```

Or let the setup script do it:

```bash
./scripts/setup-dgx-spark.sh --tailscale
```

This gives your phone a private `https://<spark>.<tailnet>.ts.net` URL with no public ports. Do not bind `opencode serve` or the bridge to `0.0.0.0` on a reachable network.

## Install the PWA

**iPhone (Safari)**  
Open the Tailscale HTTPS URL → Share → **Add to Home Screen**.

**Android (Chrome)**  
Open the URL → menu → **Install app** or **Add to Home screen**.

The installed app uses the dark, one-handed layout: sessions, a unified Agent chat, tap-to-talk, streaming markdown, collapsible tool cards, and Approve/Deny.

## Using the UI

- **Sessions**: create a session against a folder on the Spark, then switch, search, rename, or delete sessions.
- **Attachments**: tap **+** to add a photo, take a picture, or pick a PDF, CSV, Office, or code file. On desktop you can also drag files in or paste a screenshot. Images show inline; PDFs are text-extracted on the Spark, with local OCR when a scan has no text layer. **Auto** prefers an installed vision model such as `gemma4:31b` when you attach an image.
- **Copy / Retry / Edit**: copy a full reply or a fenced code block, retry an assistant turn, or edit a user message and send it again.
- **Files**: open the Files sheet to preview or download PDFs, CSVs, images, and other artifacts the agent created, plus files in the session workspace. Tap a file to preview text, images, or PDFs in the app. **Download** saves the file on desktop and uses the iPhone share sheet in the Home Screen PWA so you can pick Save to Files.
- **Terminal**: run shell commands directly on the Spark without calling the AI agent. The working directory persists across commands, output streams back with the exit code, and **Stop** cancels a running command. Files created here show a **File created** card and can be previewed or downloaded.
- **Manual**: paste a command or whole script, tap **Run**, and watch stdout, stderr, exit code, and elapsed time. Manual shares the Terminal working directory and the same host runner.
- **Agent**: the default unified workflow. Simple questions are answered directly. Research, inspect, build, and fix requests get a short plan, then tool use, verification, and a plain-English summary.
- **Steer**: while a session is Running, send another message to guide the active OpenCode turn. The run stays active, Thinking and the chosen model stay visible, and Auto routing keeps the already-loaded session model. **Stop** still aborts the run.
- **Read-only**: optional toggle that maps to OpenCode plan mode when you want zero edits or shell writes.
- **Approvals**: when OpenCode asks to run a shell command or edit a sensitive file, Approve, Always, or Deny.
- **Models**: **Auto (Best for task)** is the default. Spark Remote classifies each message and picks a local tool-capable model that fits the task and the Spark's free unified memory. Models that cannot call tools are tagged `(no tools)` in the picker. Use **Sync models** in Settings after pulling a new Ollama model.
- **Demo Mode**: automatic when the bridge or OpenCode is unreachable. Force it from Settings.
- **Skills**: lists global, project, and remote-catalog Agent Skills. Insert `@skill-id` into the chat box, and add or remove catalog URLs in `~/.config/opencode/opencode.json`. On bridge startup, Spark Remote installs a starter pack into `~/.config/opencode/skills/` and upgrades unmodified starter files, without overwriting skills you already customized. Use **Install / refresh starter skills** in the Skills tab to add missing skills or refresh the pack.
- **Automations**: create, pause, resume, and delete OpenCode cron, interval, and one-off jobs. The bridge uses `/api/experimental/automation` when available and falls back to a session `/automation` command.
- **Notifications**: optional browser notifications when a session completes or waits for approval.

## Development

```bash
npm install
npm run dev:server   # bridge on :8787
npm run dev:web      # Vite on :5173, proxies /api
npm test
npm run typecheck
```

`npm run build && npm start` serves the production PWA from the bridge.

## Architecture notes

The bridge speaks **OpenCode 2** (`/api/info`, `/api/session`, `/api/session/:id/prompt`, `/api/event`, `/api/model`, `/api/skill`, `/api/experimental/automation`, permission replies). Uploaded files are stored under `~/.local/share/spark-remote/uploads/<session>/` and forwarded to OpenCode as native `files` attachments plus local paths. Direct Terminal commands use `/api/terminal/exec` on the bridge host and stay inside the workspace root or `/tmp/opencode`. Created files are listed by `/api/workspace/files` and downloaded through `/api/files` with path checks and `Content-Disposition: attachment`. Optional host tools for PDF/OCR: `pdftotext`, `pdftoppm` (`poppler-utils`), and `tesseract`. It does not use the OpenCode 1 SDK. Events from `GET /api/event` are normalized and rebroadcast to the PWA over `/api/events`. Skill discovery also scans `~/.config/opencode/skills`, `~/.claude/skills`, `~/.agents/skills`, and the active project's `.opencode/skills`, `.claude/skills`, and `.agents/skills`.

Default ports:

| Service | Address |
| --- | --- |
| OpenCode | `127.0.0.1:4096` |
| Spark Remote bridge | `127.0.0.1:8787` |
| vLLM | `127.0.0.1:8000` |
| Ollama | `127.0.0.1:11434` |
