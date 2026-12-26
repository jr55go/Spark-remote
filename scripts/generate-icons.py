#!/usr/bin/env python3
"""Generate PWA icons for Spark Remote."""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "web" / "public"
ICONS = OUT / "icons"
ICONS.mkdir(parents=True, exist_ok=True)

BG = (11, 16, 20, 255)
MINT = (62, 224, 160, 255)
INK = (8, 12, 14, 255)
GLOW = (28, 74, 58, 255)


def rounded_rect(draw: ImageDraw.ImageDraw, box, radius, fill):
    draw.rounded_rectangle(box, radius=radius, fill=fill)


def paint(size: int, maskable: bool = False) -> Image.Image:
    img = Image.new("RGBA", (size, size), BG if not maskable else (11, 16, 20, 255))
    draw = ImageDraw.Draw(img)
    pad = int(size * (0.18 if maskable else 0.08))
    rounded_rect(draw, (pad, pad, size - pad, size - pad), int(size * 0.18), GLOW)

    # Terminal window
    left = int(size * 0.22)
    top = int(size * 0.26)
    right = int(size * 0.78)
    bottom = int(size * 0.74)
    rounded_rect(draw, (left, top, right, bottom), int(size * 0.06), INK)
    draw.rounded_rectangle(
        (left, top, right, bottom),
        radius=int(size * 0.06),
        outline=MINT,
        width=max(2, size // 64),
    )

    # Prompt chevron and cursor
    cx = int(size * 0.34)
    cy = int(size * 0.50)
    arm = int(size * 0.07)
    width = max(3, size // 42)
    draw.line((cx, cy - arm, cx + arm, cy), fill=MINT, width=width)
    draw.line((cx + arm, cy, cx, cy + arm), fill=MINT, width=width)
    cursor_x = int(size * 0.50)
    draw.rectangle(
        (cursor_x, cy - arm, cursor_x + max(3, size // 28), cy + arm),
        fill=MINT,
    )
    return img


def save(img: Image.Image, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG")


def main():
    save(paint(192), ICONS / "icon-192.png")
    save(paint(512), ICONS / "icon-512.png")
    save(paint(512, maskable=True), ICONS / "icon-512-maskable.png")
    save(paint(180), OUT / "apple-touch-icon.png")
    save(paint(32), OUT / "favicon-32.png")
    # Simple ICO via PNG rename is not valid; write a 32px PNG favicon and a generated ico.
    ico = paint(48)
    ico.save(OUT / "favicon.ico", format="ICO", sizes=[(32, 32), (48, 48)])
    print(f"Wrote icons under {OUT}")


if __name__ == "__main__":
    main()
