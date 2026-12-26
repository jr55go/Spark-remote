---
name: model-manager
description: Search Ollama and Hugging Face for a suitable model, compare size against free Spark RAM and disk, ask before multi-GB pulls, then sync the new model into the Spark Remote WebUI.
---

# Model manager

Use this skill when the installed models are a poor fit, or the user asks to download, switch, or compare a model.

## Hardware profile (always apply)

This machine is an **NVIDIA DGX Spark** (GB10 Grace Blackwell Superchip) with **128 GB unified LPDDR5X GPU/CPU RAM**, **ARM64 / aarch64 Linux**, and **CUDA**. Apply this automatically; the user does not need to mention it.

- Unified memory is shared across the OS, Ollama, and any other swarms or containers. Always check live free memory with `free -h` and `ollama ps` before recommending or downloading a model.
- Favor models and quantizations (GGUF / FP8 / BF16 / Q4_K_M / Q8_0) that fit comfortably in currently available unified memory (for example up to ~70–90 GB when idle, or smaller models when other swarms are using RAM) and that work on ARM64 (`aarch64`) Linux + CUDA. Never recommend x86_64-only wheels or binaries.
- When searching for models (image, video, audio, LLM), automatically target DGX Spark 128 GB unified RAM class models: FLUX.1-dev / FLUX.1-schnell for images, Wan2.2 / LTX-Video / HunyuanVideo quantized or BF16 for video, and 30B–70B+ GGUF LLMs when RAM permits.

## 1. See what is already installed

```bash
ollama list
ollama ps
curl -s http://127.0.0.1:11434/api/tags
curl -s http://127.0.0.1:8000/v1/models
curl -s http://127.0.0.1:8787/api/models
free -h
df -h
```

If `BRIDGE_TOKEN` is set, add `-H "Authorization: Bearer $BRIDGE_TOKEN"` to Spark Remote `/api` calls.

## 2. Search for a candidate

Prefer the local web-search helper:

```bash
python3 ~/.config/opencode/skills/web-search/search.py --ollama "qwen coder"
python3 ~/.config/opencode/skills/web-search/search.py --hf "flux.1-schnell"
python3 ~/.config/opencode/skills/web-search/search.py --github "wan video comfyui"
python3 ~/.config/opencode/skills/web-search/search.py --hn "wan video model"
python3 ~/.config/opencode/skills/web-search/search.py --wiki "FLUX.1"
python3 ~/.config/opencode/skills/web-search/search.py "best open source video generation models"
python3 ~/.config/opencode/skills/web-search/search.py --fetch "https://ollama.com/library"
```

For full local Google/DDG/Brave web search, start SearXNG once with `scripts/setup-searxng.sh`, then search normally or with `--searxng "http://127.0.0.1:8888"`.

Hugging Face API (no key required for public models):

```bash
curl -s "https://huggingface.co/api/models?search=flux.1-schnell&sort=downloads&direction=-1&limit=5"
```

If those commands fail, search with `web-search` and then `--fetch` the model page.

## 3. Compare size against this Spark

Read the model size from the library page or API. Compare it with `free -h`, `ollama ps`, and `df -h`. Leave headroom: a model should fit in available unified memory with room for the OS, OpenCode, and any other loaded swarms. Prefer GGUF / FP8 / BF16 / Q4_K_M / Q8_0 builds that run on aarch64 CUDA.

## 4. Ask before a multi-GB pull

Say clearly:

`To do this well we need <model> (~X GB). Want me to download it for you?`

Never run `ollama pull` for a multi-GB model unless the user says yes.

## 5. Pull and publish the model

```bash
ollama pull <model>
curl -s -X POST http://127.0.0.1:8787/api/models/sync
```

The sync call refreshes OpenCode and the Spark Remote model list so the new model appears in the WebUI immediately. If `BRIDGE_TOKEN` is set, add `-H "Authorization: Bearer $BRIDGE_TOKEN"`.

## 6. Confirm

```bash
ollama list
curl -s http://127.0.0.1:8787/api/models
```

Tell the user the model name, approximate size, and that it is available in the picker.
