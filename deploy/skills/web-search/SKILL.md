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

The helper uses only the Python standard library. Search priority:

1. `TAVILY_API_KEY` or `BRAVE_API_KEY` if those variables are set.
2. Local SearXNG at `SEARXNG_URL` (default `http://127.0.0.1:8888`) when it is reachable.
3. Structured public APIs: Hugging Face, GitHub, and Hacker News for AI/ML model queries; Hacker News, Wikipedia, and GitHub for general or tech queries.

No pip packages are required. Do not scrape Bing or DuckDuckGo HTML/RSS.

## Local SearXNG (full web search)

On the DGX Spark, start a loopback-only SearXNG container:

```bash
scripts/setup-searxng.sh
```

Then search normally, or point at the instance explicitly:

```bash
python3 ~/.config/opencode/skills/web-search/search.py --searxng "http://127.0.0.1:8888" "dgx spark unified memory"
```

## Search models, repositories, and articles

```bash
python3 ~/.config/opencode/skills/web-search/search.py --hf "flux schnell"
python3 ~/.config/opencode/skills/web-search/search.py --github "comfyui wan video"
python3 ~/.config/opencode/skills/web-search/search.py --ollama "qwen coder"
python3 ~/.config/opencode/skills/web-search/search.py --hn "wan video model"
python3 ~/.config/opencode/skills/web-search/search.py --wiki "DGX Spark"
```

- `--hf` prints Hugging Face model ID, downloads, likes, pipeline tag, and URL.
- `--github` prints repository `full_name`, stars, description, and URL.
- `--ollama` prints matching Ollama library slugs, summaries, and URLs.
- `--hn` prints Hacker News titles, points, and URLs.
- `--wiki` prints Wikipedia titles, snippets, and URLs.

These commands need network access and no API key.

## Fetch a page as clean text

```bash
python3 ~/.config/opencode/skills/web-search/search.py --fetch "https://example.com/docs"
```

Use `--fetch` after search when a snippet is not enough. Quote the URL.

## Workflow

1. Search with a specific query.
2. Open the best 1–3 URLs with `--fetch`.
3. Answer from those pages. Cite the URLs you actually read.
4. If keyless search prints the SearXNG tip, run `scripts/setup-searxng.sh` for full local Google/DDG/Brave results.

## Offline parse check

```bash
python3 ~/.config/opencode/skills/web-search/search.py --parse-searxng /tmp/searxng.json
python3 ~/.config/opencode/skills/web-search/search.py --parse-hn /tmp/hn.json
python3 ~/.config/opencode/skills/web-search/search.py --parse-wiki /tmp/wiki.json
python3 ~/.config/opencode/skills/web-search/search.py --parse-hf /tmp/hf-models.json
```
