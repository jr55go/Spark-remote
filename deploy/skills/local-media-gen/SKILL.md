---
name: local-media-gen
description: Check local image and video generators on the DGX Spark, compare free RAM and disk, ask before multi-GB downloads, and save outputs under /tmp/opencode for inline PWA previews.
---

# Local media generation

Use this skill when the user asks for an image, picture, illustration, video, or animation.

Never invent a `generate_image` tool. Use real local software through `bash`.

## Hardware profile (always apply)

This machine is an **NVIDIA DGX Spark** (GB10 Grace Blackwell Superchip) with **128 GB unified LPDDR5X GPU/CPU RAM**, **ARM64 / aarch64 Linux**, and **CUDA**. Apply this automatically when choosing image, video, or audio models.

- Unified memory is shared across the OS, Ollama, and any other swarms or containers. Always check live free memory with `free -h` and `ollama ps` before recommending or downloading a model.
- Favor models and quantizations (GGUF / FP8 / BF16 / Q4_K_M / Q8_0) that fit comfortably in currently available unified memory (for example up to ~70–90 GB when idle, or smaller models when other swarms are using RAM) and that work on ARM64 (`aarch64`) Linux + CUDA. Never recommend x86_64-only wheels or binaries.
- Target DGX Spark 128 GB class media models: **FLUX.1-dev / FLUX.1-schnell** for images, and **Wan2.2 / LTX-Video / HunyuanVideo** quantized or BF16 for video.

## 1. Check what is already on this Spark

```bash
python3 - <<'PY'
import importlib.util, shutil
print("diffusers", bool(importlib.util.find_spec("diffusers")))
print("torch", bool(importlib.util.find_spec("torch")))
print("comfyui", shutil.which("comfy") or "missing")
print("ollama", shutil.which("ollama") or "missing")
print("ffmpeg", shutil.which("ffmpeg") or "missing")
PY
python3 -c "import torch; print(torch.__version__, 'cuda', torch.cuda.is_available())" || true
ollama list || true
ls -d ~/ComfyUI /opt/ComfyUI ~/.cache/huggingface 2>/dev/null || true
free -h
df -h
nvidia-smi || true
```

DGX Spark is Ubuntu ARM64 with CUDA. Prefer a CUDA-enabled `torch` that is already installed. A generic `pip install torch` may install a CPU wheel or fail on ARM64.

## 2. Ask before multi-GB weights

If the needed model is not already downloaded, stop and ask:

`To do this well we need <model> (~X GB). Want me to download it for you?`

Never download multi-GB weights unless the user says yes.

On DGX Spark (128 GB unified LPDDR5X, ARM64 / aarch64, CUDA):

- Images: recommend **FLUX.1-schnell** or **FLUX.1-dev** through Python `diffusers`.
- Video: recommend **Wan2.2**, **LTX-Video**, or **HunyuanVideo** (quantized or BF16) if disk and memory allow.

Search candidates with:

```bash
python3 ~/.config/opencode/skills/web-search/search.py --hf "flux schnell"
python3 ~/.config/opencode/skills/web-search/search.py --hf "wan text-to-video"
```

## 3. Generate an image

After the user approves any download, save the result under `/tmp/opencode/` so Spark Remote shows it inline with `GET /api/media?path=/tmp/opencode/generated.png`:

```bash
mkdir -p /tmp/opencode
python3 - <<'PY'
from pathlib import Path
import torch
from diffusers import FluxPipeline

out = Path("/tmp/opencode/generated.png")
pipe = FluxPipeline.from_pretrained("black-forest-labs/FLUX.1-schnell", torch_dtype=torch.bfloat16)
pipe = pipe.to("cuda")
image = pipe("a friendly dog sitting on a porch, natural light", num_inference_steps=4, guidance_scale=0.0).images[0]
image.save(out)
print(out)
PY
```

If `diffusers` or `torch` is missing, ask before installing. Ubuntu 24.04 may block plain `pip install --user`:

```bash
python3 -m pip install --user diffusers transformers accelerate sentencepiece protobuf
```

If pip reports an externally managed environment:

```bash
python3 -m pip install --user --break-system-packages diffusers transformers accelerate sentencepiece protobuf
```

Do not replace a working CUDA `torch` with a CPU wheel.

## 4. Generate a video

Prefer an already-installed ComfyUI, Wan, or LTX-Video workflow. The PWA previews image files (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`) from `/tmp/opencode/` through `GET /api/media`. It does not inline `.mp4` files. If you extract a still with `ffmpeg`, write a `.png` under `/tmp/opencode/` and mention that path so the PWA can preview it:

```bash
ffmpeg -y -i /tmp/opencode/clip.mp4 -frames:v 1 /tmp/opencode/clip-preview.png
```

## 5. Reply

Tell the user:

- which local generator you used
- the absolute output path, for example `/tmp/opencode/generated.png`
- whether anything was downloaded
