---
name: local-media-gen
description: Check local image and video generators on the DGX Spark, compare free RAM and disk, ask before multi-GB downloads, and save outputs under /tmp/opencode for inline PWA previews.
---

# Local media generation

Use this skill when the user asks for an image, picture, illustration, video, or animation.

Never invent a `generate_image` tool. Use real local software through `bash`.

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
ollama list || true
ls -d ~/ComfyUI /opt/ComfyUI ~/.cache/huggingface 2>/dev/null || true
free -h
df -h
nvidia-smi || true
```

## 2. Ask before multi-GB weights

If the needed model is not already downloaded, stop and ask:

`To do this well we need <model> (~X GB). Want me to download it for you?`

Never download multi-GB weights unless the user says yes.

On DGX Spark (128 GB unified memory, ARM64, CUDA):

- Images: recommend **FLUX.1-schnell** through Python `diffusers`.
- Video: recommend **Wan** or **LTX-Video** if disk and memory allow.

## 3. Generate an image

After the user approves any download, save the result under `/tmp/opencode/` so Spark Remote shows it inline:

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

If `diffusers` or `torch` is missing, ask before installing:

```bash
python3 -m pip install --user torch diffusers transformers accelerate sentencepiece protobuf
```

## 4. Generate a video

Prefer an already-installed ComfyUI, Wan, or LTX-Video workflow. Save a preview frame or the video next to `/tmp/opencode/`. If you extract a still with `ffmpeg`, write a `.png` under `/tmp/opencode/` and mention that path so the PWA can preview it.

## 5. Reply

Tell the user:

- which local generator you used
- the absolute output path, for example `/tmp/opencode/generated.png`
- whether anything was downloaded
