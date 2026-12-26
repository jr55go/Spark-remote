---
name: browser-automation
description: Drive local headless Chromium or Playwright for JavaScript pages, screenshots, and form filling. Save screenshots under /tmp/opencode so Spark Remote can show them inline.
---

# Browser automation

Use this skill for JavaScript-heavy pages, screenshots, clicking, and filling forms. Prefer the `web-search` skill for ordinary reading.

## 1. See what is already installed

```bash
which chromium chromium-browser google-chrome google-chrome-stable 2>/dev/null
python3 -c "import playwright; print('playwright', playwright.__file__)"
```

If Chromium or Playwright is already present, use it. Do not reinstall.

## 2. Install Playwright + Chromium if missing

Ask before a large install if the user did not already request browser automation. Then run:

```bash
python3 -m pip install --user playwright
python3 -m playwright install chromium
```

Ubuntu 24.04 on DGX Spark may refuse `pip install --user` with an "externally managed environment" error. If that happens:

```bash
python3 -m pip install --user --break-system-packages playwright
python3 -m playwright install chromium
```

On Ubuntu ARM64 / DGX Spark you can also install the distro browser:

```bash
sudo apt-get update && sudo apt-get install -y chromium-browser
```

Ask before `sudo`. If `chromium-browser` is only a snap wrapper, prefer Playwright's Chromium on ARM64.

## 3. Screenshots

Always write images under `/tmp/opencode/` so the PWA can render them inline through `GET /api/media?path=...`:

```bash
mkdir -p /tmp/opencode
```

Playwright example:

```bash
python3 - <<'PY'
from pathlib import Path
from playwright.sync_api import sync_playwright

out = Path("/tmp/opencode/page.png")
out.parent.mkdir(parents=True, exist_ok=True)
with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1280, "height": 800})
    page.goto("https://example.com", wait_until="networkidle")
    page.screenshot(path=str(out), full_page=True)
    browser.close()
print(out)
PY
```

Headless Chromium example:

```bash
chromium --headless --disable-gpu --screenshot=/tmp/opencode/page.png --window-size=1280,800 https://example.com
```

If `chromium` is missing, try `chromium-browser` or `google-chrome`.

After saving, tell the user the absolute path, for example `Saved screenshot to /tmp/opencode/page.png`.

## 4. Fill out a form

```bash
python3 - <<'PY'
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page()
    page.goto("https://example.com/form", wait_until="networkidle")
    page.fill("input[name=email]", "owner@example.com")
    page.click("button[type=submit]")
    page.wait_for_load_state("networkidle")
    page.screenshot(path="/tmp/opencode/form-result.png", full_page=True)
    print(page.title())
    browser.close()
PY
```

Ask before submitting a form that changes remote state, sends a message, or spends money.

## 5. Read a JS-rendered page

If this fetch returns an empty shell, open the URL in Playwright, then print `page.inner_text("body")`:

```bash
python3 ~/.config/opencode/skills/web-search/search.py --fetch "https://example.com"
```
