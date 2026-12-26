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

The helper uses only the Python standard library. It tries optional `TAVILY_API_KEY` or `BRAVE_API_KEY` if those variables are set, then Bing RSS, then DuckDuckGo HTML/Lite. DuckDuckGo HTTP 202 bot-challenge pages are treated as blocked and skipped. No pip packages are required.

## Search models and repositories

```bash
python3 ~/.config/opencode/skills/web-search/search.py --hf "flux schnell"
python3 ~/.config/opencode/skills/web-search/search.py --github "comfyui wan video"
python3 ~/.config/opencode/skills/web-search/search.py --ollama "qwen coder"
```

- `--hf` prints Hugging Face model ID, downloads, likes, pipeline tag, and URL.
- `--github` prints repository `full_name`, stars, description, and URL.
- `--ollama` prints matching Ollama library slugs, summaries, and URLs.

These three commands need network access and no API key.

## Fetch a page as clean text

```bash
python3 ~/.config/opencode/skills/web-search/search.py --fetch "https://example.com/docs"
```

Use `--fetch` after search when a snippet is not enough. Quote the URL.

## Workflow

1. Search with a specific query.
2. Open the best 1–3 URLs with `--fetch`.
3. Answer from those pages. Cite the URLs you actually read.
4. If general web search fails, retry with a shorter query. Bing RSS is the primary keyless backend; DuckDuckGo is the fallback.

## Offline parse check

```bash
python3 ~/.config/opencode/skills/web-search/search.py --parse-html /tmp/ddg.html
python3 ~/.config/opencode/skills/web-search/search.py --parse-rss /tmp/bing.rss
```
