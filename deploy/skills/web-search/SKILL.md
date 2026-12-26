---
name: web-search
description: Search the live web and fetch webpage text with a local keyless Python helper. Use this instead of OpenCode's built-in websearch tool.
---

# Local web search

Use this skill whenever you need current information, documentation, model names, package install steps, or the text of a webpage.

## Do not use OpenCode websearch

OpenCode's built-in `websearch` tool cancels in local-only setups. Always search with `bash` and this helper instead.

## Search

```bash
python3 ~/.config/opencode/skills/web-search/search.py "dgx spark unified memory"
```

JSON output:

```bash
python3 ~/.config/opencode/skills/web-search/search.py --json "ollama flux schnell"
```

The helper queries DuckDuckGo HTML/Lite with a normal browser User-Agent. It needs network access, but it does **not** need an API key or pip packages.

## Fetch a page as clean text

```bash
python3 ~/.config/opencode/skills/web-search/search.py --fetch "https://example.com/docs"
```

Use `--fetch` after search when a snippet is not enough. Quote the URL.

## Workflow

1. Search with a specific query.
2. Open the best 1–3 URLs with `--fetch`.
3. Answer from those pages. Cite the URLs you actually read.
4. If search fails, retry with a shorter query or the Lite fallback is automatic.

## Offline parse check

```bash
python3 ~/.config/opencode/skills/web-search/search.py --parse-html /tmp/ddg.html
```
