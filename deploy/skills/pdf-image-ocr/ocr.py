#!/usr/bin/env python3
"""Local PDF/image text extraction with OCR fallback. Standard library only."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff", ".bmp"}
SPARSE_CHARS = 80


def which(name: str) -> str | None:
    return shutil.which(name)


def run(args: list[str], timeout: int = 30) -> subprocess.CompletedProcess[str]:
    return subprocess.run(args, capture_output=True, text=True, timeout=timeout, check=False)


def extract_pdf_text(path: Path) -> str:
    if which("pdftotext"):
        result = run(["pdftotext", "-layout", "-enc", "UTF-8", str(path), "-"])
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout
    for module in ("pypdf", "PyPDF2"):
        try:
            reader = __import__(module).PdfReader(str(path))
            text = "\n".join((page.extract_text() or "") for page in reader.pages)
            if text.strip():
                return text
        except Exception:
            continue
    return ""


def render_pdf_pages(path: Path, pages: int) -> list[Path]:
    if not which("pdftoppm"):
        return []
    tmp = Path(tempfile.mkdtemp(prefix="spark-ocr-"))
    prefix = tmp / "page"
    result = run(["pdftoppm", "-png", "-r", "140", "-f", "1", "-l", str(pages), str(path), str(prefix)], timeout=60)
    if result.returncode != 0:
        return []
    return sorted(tmp.glob("page*.png"))


def ocr_image(path: Path) -> str:
    if not which("tesseract"):
        return ""
    result = run(["tesseract", str(path), "stdout", "-l", "eng"], timeout=40)
    return result.stdout if result.returncode == 0 else ""


def extract(path: Path, pages: int) -> dict[str, object]:
    suffix = path.suffix.lower()
    page_images: list[str] = []
    method = "none"
    text = ""
    warning = ""

    if suffix in IMAGE_EXT:
        text = ocr_image(path)
        method = "image-ocr" if text.strip() else "none"
        if not text.strip():
            warning = "No OCR text. A vision-capable model can still inspect the image path."
        page_images = [str(path)]
    elif suffix == ".pdf":
        text = extract_pdf_text(path)
        method = "pdf-text" if text.strip() else "none"
        if len(text.strip()) < SPARSE_CHARS:
            rendered = render_pdf_pages(path, pages)
            page_images = [str(item) for item in rendered]
            ocr_pages = [ocr_image(item).strip() for item in rendered]
            ocr_text = "\n\n".join(part for part in ocr_pages if part)
            if ocr_text:
                text = ocr_text
                method = "pdf-ocr"
            elif not rendered:
                warning = "This PDF looks scanned. Install poppler-utils and tesseract for local OCR."
            elif not which("tesseract"):
                warning = "Rendered page images are available, but tesseract is not installed."
    else:
        try:
            text = path.read_text(encoding="utf-8", errors="replace")
            method = "text"
        except Exception as error:
            warning = str(error)

    return {
        "path": str(path),
        "method": method,
        "text": text.strip(),
        "pageImages": page_images,
        "warning": warning,
        "tools": {
            "pdftotext": bool(which("pdftotext")),
            "pdftoppm": bool(which("pdftoppm")),
            "tesseract": bool(which("tesseract")),
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Extract text from a local PDF or image, with OCR fallback.")
    parser.add_argument("path", help="Absolute or relative path to a PDF, image, or text file")
    parser.add_argument("--json", action="store_true", help="Print JSON instead of plain text")
    parser.add_argument("--pages", type=int, default=8, help="Maximum PDF pages to OCR (default 8)")
    args = parser.parse_args()

    target = Path(args.path).expanduser().resolve()
    if not target.is_file():
        print(f"File not found: {target}", file=sys.stderr)
        return 2

    result = extract(target, max(1, min(args.pages, 40)))
    if args.json:
        print(json.dumps(result, indent=2))
    else:
        if result["warning"]:
            print(f"Note: {result['warning']}")
        print(result["text"] or "(no text extracted)")
        if result["pageImages"]:
            print("\nPage images:")
            for image in result["pageImages"]:
                print(f"- {image}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
