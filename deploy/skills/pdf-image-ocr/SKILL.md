---
name: pdf-image-ocr
description: Extract text from PDFs and images with local pdftotext, pdftoppm, and tesseract, including scanned multi-page documents. Use when the user attaches a PDF, photo, or screenshot.
---

# PDF and image OCR

Use this skill when the user attaches a PDF, photo, screenshot, or scan, or asks what a document or picture contains.

Spark Remote already extracts text and may inject it into the prompt. Use this helper when you need to inspect extra pages, re-run OCR, or read a file the user mentioned by path.

## Commands

Extract text, with OCR fallback for scanned PDFs:

```bash
python3 ~/.config/opencode/skills/pdf-image-ocr/ocr.py "/path/to/file.pdf"
```

JSON output:

```bash
python3 ~/.config/opencode/skills/pdf-image-ocr/ocr.py --json "/path/to/photo.jpg"
```

Limit PDF pages:

```bash
python3 ~/.config/opencode/skills/pdf-image-ocr/ocr.py --pages 12 "/path/to/scan.pdf"
```

## What it uses

All tools stay local on this DGX Spark:

- `pdftotext` for PDFs that already contain text
- `pdftoppm` to render PDF pages as PNG images
- `tesseract` for OCR on images and scanned pages
- Python 3 standard library only

If `tesseract` or `pdftoppm` is missing, say so plainly and offer to install them with apt. Do not upload the file to a cloud OCR service.

## After reading

- Answer from the extracted text and any page images you inspected.
- If the document is long, summarize first and quote the relevant section.
- Keep the original file path in your notes so follow-up questions can reopen it.
