---
name: dgx-system-ops
description: Run fast DGX Spark diagnostics for unified memory, GPU, Ollama models, Docker, systemd user services, and disk usage.
---

# DGX Spark system ops

Use this skill when the user asks whether the Spark is healthy, why a model is slow, what is using memory, or whether OpenCode / Spark Remote is running.

## One-shot diagnostics

```bash
bash ~/.config/opencode/skills/dgx-system-ops/diagnose.sh
```

## Individual checks

Unified memory:

```bash
free -h
```

GPU:

```bash
nvidia-smi
```

Loaded and installed Ollama models:

```bash
ollama ps
ollama list
```

Docker containers:

```bash
docker ps
```

Spark Remote services:

```bash
systemctl --user status opencode spark-remote
journalctl --user -u opencode -u spark-remote -n 80 --no-pager
```

Disk:

```bash
df -h
```

Bridge health:

```bash
curl -s http://127.0.0.1:8787/api/health
```

If `BRIDGE_TOKEN` is set, add `-H "Authorization: Bearer $BRIDGE_TOKEN"`.

## How to report

Summarize in plain English:

- free vs used unified memory
- whether the GPU is busy
- which Ollama models are loaded
- whether `opencode` and `spark-remote` are active
- any disk that is nearly full

If memory is tight, say which loaded model is using it before suggesting a new download.
