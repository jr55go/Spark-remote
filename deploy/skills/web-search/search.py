#!/usr/bin/env python3
"""Keyless local web search and webpage text fetcher for Spark Remote / OpenCode.

Uses only the Python standard library. No pip packages.
Optional TAVILY_API_KEY or BRAVE_API_KEY environment variables are used when set.
Local SearXNG is used when SEARXNG_URL (default http://127.0.0.1:8888) is reachable.
Otherwise the helper queries structured public APIs instead of scraping search pages.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from typing import Iterable

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 SparkRemote/1.2"
)
WIKI_USER_AGENT = "SparkRemote/1.0 (https://github.com/jr55go/Spark-remote)"
HF_MODELS = "https://huggingface.co/api/models"
GITHUB_REPOS = "https://api.github.com/search/repositories"
OLLAMA_SEARCH = "https://ollama.com/search"
HN_SEARCH = "https://hn.algolia.com/api/v1/search"
WIKI_SEARCH = "https://en.wikipedia.org/w/api.php"
TAVILY_SEARCH = "https://api.tavily.com/search"
BRAVE_SEARCH = "https://api.search.brave.com/res/v1/web/search"
DEFAULT_SEARXNG_URL = "http://127.0.0.1:8888"
TIMEOUT_SEC = 20
SEARXNG_TIMEOUT_SEC = 3
MAX_RESULTS = 8
MAX_FETCH_CHARS = 12000
SEARXNG_HINT = (
    "(Tip: run scripts/setup-searxng.sh on the DGX Spark for full local "
    "Google/DDG/Brave web search via SearXNG.)"
)
AI_ML_KEYWORDS = (
    "model",
    "models",
    "llm",
    "video",
    "image",
    "flux",
    "diffusion",
    "ollama",
    "gguf",
    "weights",
    "comfyui",
    "audio",
)
TECH_KEYWORDS = (
    "github",
    "python",
    "javascript",
    "typescript",
    "rust",
    "golang",
    "npm",
    "pip",
    "docker",
    "kubernetes",
    "linux",
    "ubuntu",
    "api",
    "code",
    "repo",
    "repository",
    "library",
    "package",
    "compiler",
    "git",
    "bash",
    "shell",
    "cuda",
    "nvidia",
    "spark",
    "ollama",
    "comfyui",
    "huggingface",
)
GITHUB_FILLER = {
    "best",
    "top",
    "free",
    "open",
    "source",
    "latest",
    "good",
    "the",
    "a",
    "an",
    "for",
    "of",
    "and",
    "to",
}


class SearchResult:
    def __init__(self, title: str, url: str, snippet: str = "", extra: dict | None = None) -> None:
        self.title = title.strip()
        self.url = url.strip()
        self.snippet = snippet.strip()
        self.extra = extra or {}

    def as_dict(self) -> dict:
        payload = {"title": self.title, "url": self.url, "snippet": self.snippet}
        payload.update(self.extra)
        return payload


class FetchResponse:
    def __init__(self, status: int, body: str, url: str) -> None:
        self.status = status
        self.body = body
        self.url = url


class WebSearchOutcome:
    def __init__(self, results: list[SearchResult], hint: str = "") -> None:
        self.results = results
        self.hint = hint


class OllamaSearchParser(HTMLParser):
    """Parse Ollama library search cards."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.results: list[SearchResult] = []
        self._in_card = False
        self._in_title = False
        self._in_summary = False
        self._slug = ""
        self._title_parts: list[str] = []
        self._summary_parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = {key: (value or "") for key, value in attrs}
        href = attr.get("href", "")
        if tag == "a" and href.startswith("/library/"):
            self._flush_card()
            self._in_card = True
            self._slug = href.split("/library/", 1)[1].strip("/")
            self._title_parts = []
            self._summary_parts = []
            return
        if not self._in_card:
            return
        if tag == "h2":
            self._in_title = True
        if tag == "p":
            self._in_summary = True
            self._summary_parts = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "h2":
            self._in_title = False
        if tag == "p" and self._in_summary:
            self._in_summary = False
        if tag == "a" and self._in_card:
            self._flush_card()

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self._title_parts.append(data)
        elif self._in_summary:
            self._summary_parts.append(data)

    def close(self) -> None:
        super().close()
        self._flush_card()

    def _flush_card(self) -> None:
        slug = self._slug.strip()
        if slug and not any(item.extra.get("slug") == slug for item in self.results):
            title = collapse_ws("".join(self._title_parts)) or slug
            summary = collapse_ws(html.unescape("".join(self._summary_parts)))
            self.results.append(
                SearchResult(
                    title,
                    f"https://ollama.com/library/{slug}",
                    summary,
                    extra={"slug": slug, "source": "ollama"},
                )
            )
        self._in_card = False
        self._slug = ""
        self._title_parts = []
        self._summary_parts = []
        self._in_title = False
        self._in_summary = False


class ReadableTextParser(HTMLParser):
    SKIP_TAGS = {"script", "style", "noscript", "svg", "iframe", "head", "nav", "footer"}
    BLOCK_TAGS = {
        "p",
        "div",
        "br",
        "li",
        "tr",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "section",
        "article",
        "header",
        "blockquote",
        "pre",
        "table",
    }

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []
        self.title = ""
        self._in_title = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in self.SKIP_TAGS:
            self._skip_depth += 1
            return
        if tag == "title":
            self._in_title = True
        if tag in self.BLOCK_TAGS:
            self._parts.append("\n")
        if tag == "li":
            self._parts.append("- ")

    def handle_endtag(self, tag: str) -> None:
        if tag in self.SKIP_TAGS and self._skip_depth:
            self._skip_depth -= 1
            return
        if tag == "title":
            self._in_title = False
        if tag in self.BLOCK_TAGS:
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth:
            return
        if self._in_title:
            self.title += data
            return
        self._parts.append(data)

    def text(self) -> str:
        raw = html.unescape("".join(self._parts))
        lines = [collapse_ws(line) for line in raw.splitlines()]
        cleaned: list[str] = []
        blank = False
        for line in lines:
            if not line:
                if not blank and cleaned:
                    cleaned.append("")
                blank = True
                continue
            cleaned.append(line)
            blank = False
        return "\n".join(cleaned).strip()


def collapse_ws(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()


def strip_html(value: str) -> str:
    text = re.sub(r"<[^>]+>", " ", value or "")
    return collapse_ws(html.unescape(text))


def query_tokens(query: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", (query or "").lower())


def is_ai_ml_query(query: str) -> bool:
    tokens = set(query_tokens(query))
    return any(keyword in tokens for keyword in AI_ML_KEYWORDS)


def is_tech_query(query: str) -> bool:
    tokens = set(query_tokens(query))
    return any(keyword in tokens for keyword in TECH_KEYWORDS) or is_ai_ml_query(query)


def hf_pipeline_for_query(query: str) -> str:
    tokens = set(query_tokens(query))
    if "video" in tokens:
        return "text-to-video"
    if "image" in tokens or "flux" in tokens:
        return "text-to-image"
    if "audio" in tokens:
        return "text-to-audio"
    return ""


def github_query_for(query: str) -> str:
    tokens = [token for token in query_tokens(query) if token not in GITHUB_FILLER]
    return " ".join(tokens) or query


def parse_hf_models(document: str) -> list[SearchResult]:
    payload = json.loads(document)
    if not isinstance(payload, list):
        raise ValueError("Hugging Face API did not return a model list.")
    results: list[SearchResult] = []
    for item in payload:
        if not isinstance(item, dict):
            continue
        model_id = str(item.get("id") or item.get("modelId") or "").strip()
        if not model_id:
            continue
        downloads = item.get("downloads", 0)
        likes = item.get("likes", 0)
        pipeline = str(item.get("pipeline_tag") or "").strip()
        snippet = f"downloads: {downloads}  likes: {likes}"
        if pipeline:
            snippet += f"  pipeline: {pipeline}"
        results.append(
            SearchResult(
                model_id,
                f"https://huggingface.co/{model_id}",
                snippet,
                extra={
                    "id": model_id,
                    "downloads": downloads,
                    "likes": likes,
                    "pipeline_tag": pipeline,
                    "source": "huggingface",
                },
            )
        )
    return results


def parse_github_repos(document: str) -> list[SearchResult]:
    payload = json.loads(document)
    items = payload.get("items") if isinstance(payload, dict) else payload
    if not isinstance(items, list):
        raise ValueError("GitHub API did not return a repository list.")
    results: list[SearchResult] = []
    for item in items:
        if not isinstance(item, dict):
            continue
        full_name = str(item.get("full_name") or "").strip()
        if not full_name:
            continue
        stars = item.get("stargazers_count", 0)
        description = collapse_ws(str(item.get("description") or ""))
        url = str(item.get("html_url") or f"https://github.com/{full_name}").strip()
        snippet = f"stars: {stars}"
        if description:
            snippet += f"  {description}"
        results.append(
            SearchResult(
                full_name,
                url,
                snippet,
                extra={
                    "full_name": full_name,
                    "stars": stars,
                    "description": description,
                    "source": "github",
                },
            )
        )
    return results


def parse_hn_algolia(document: str) -> list[SearchResult]:
    payload = json.loads(document)
    hits = payload.get("hits") if isinstance(payload, dict) else payload
    if not isinstance(hits, list):
        raise ValueError("Hacker News Algolia API did not return a hit list.")
    results: list[SearchResult] = []
    for item in hits:
        if not isinstance(item, dict):
            continue
        title = collapse_ws(str(item.get("title") or item.get("story_title") or ""))
        object_id = str(item.get("objectID") or item.get("story_id") or "").strip()
        url = collapse_ws(str(item.get("url") or item.get("story_url") or ""))
        if not url and object_id:
            url = f"https://news.ycombinator.com/item?id={object_id}"
        if not title or not url:
            continue
        points = item.get("points", 0)
        comments = item.get("num_comments", 0)
        snippet = f"points: {points}  comments: {comments}"
        results.append(
            SearchResult(
                title,
                url,
                snippet,
                extra={"objectID": object_id, "points": points, "source": "hackernews"},
            )
        )
    return results


def parse_wikipedia_search(document: str) -> list[SearchResult]:
    payload = json.loads(document)
    query = payload.get("query") if isinstance(payload, dict) else None
    hits = query.get("search") if isinstance(query, dict) else None
    if not isinstance(hits, list):
        raise ValueError("Wikipedia API did not return a search list.")
    results: list[SearchResult] = []
    for item in hits:
        if not isinstance(item, dict):
            continue
        title = collapse_ws(str(item.get("title") or ""))
        if not title:
            continue
        slug = urllib.parse.quote(title.replace(" ", "_"), safe=":_()")
        snippet = strip_html(str(item.get("snippet") or ""))
        results.append(
            SearchResult(
                title,
                f"https://en.wikipedia.org/wiki/{slug}",
                snippet,
                extra={"pageid": item.get("pageid"), "source": "wikipedia"},
            )
        )
    return results


def parse_searxng_json(document: str) -> list[SearchResult]:
    payload = json.loads(document)
    items = payload.get("results") if isinstance(payload, dict) else payload
    if not isinstance(items, list):
        raise ValueError("SearXNG did not return a JSON result list.")
    results: list[SearchResult] = []
    seen: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        title = collapse_ws(str(item.get("title") or ""))
        url = collapse_ws(str(item.get("url") or ""))
        snippet = strip_html(str(item.get("content") or item.get("snippet") or ""))
        if not title or not url or url in seen:
            continue
        seen.add(url)
        results.append(SearchResult(title, url, snippet, extra={"source": "searxng"}))
    return results


def parse_ollama_html(document: str) -> list[SearchResult]:
    parser = OllamaSearchParser()
    parser.feed(document)
    parser.close()
    return parser.results


def html_to_text(document: str) -> tuple[str, str]:
    parser = ReadableTextParser()
    parser.feed(document)
    parser.close()
    return collapse_ws(parser.title), parser.text()


def request(
    url: str,
    data: bytes | None = None,
    headers: dict[str, str] | None = None,
    method: str | None = None,
    timeout: float = TIMEOUT_SEC,
) -> FetchResponse:
    merged = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.8",
    }
    if headers:
        merged.update(headers)
    req = urllib.request.Request(
        url,
        data=data,
        headers=merged,
        method=method or ("POST" if data else "GET"),
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as response:
            charset = response.headers.get_content_charset() or "utf-8"
            body = response.read().decode(charset, errors="replace")
            status = getattr(response, "status", 200) or 200
            return FetchResponse(int(status), body, url)
    except urllib.error.HTTPError as error:
        charset = error.headers.get_content_charset() if error.headers else None
        raw = error.read() if hasattr(error, "read") else b""
        body = raw.decode(charset or "utf-8", errors="replace")
        return FetchResponse(int(error.code), body, url)


def merge_results(groups: Iterable[list[SearchResult]], limit: int) -> list[SearchResult]:
    buckets = [list(group) for group in groups]
    indexes = [0] * len(buckets)
    merged: list[SearchResult] = []
    seen: set[str] = set()
    while len(merged) < limit:
        progressed = False
        for index, group in enumerate(buckets):
            while indexes[index] < len(group):
                item = group[indexes[index]]
                indexes[index] += 1
                key = item.url.rstrip("/").lower()
                if not item.url or key in seen:
                    continue
                seen.add(key)
                merged.append(item)
                progressed = True
                break
            if len(merged) >= limit:
                break
        if not progressed:
            break
    return merged


def searxng_base_url(explicit: str | None = None) -> str:
    return (explicit or os.environ.get("SEARXNG_URL") or DEFAULT_SEARXNG_URL).rstrip("/")


def search_tavily(query: str, limit: int) -> list[SearchResult]:
    api_key = os.environ.get("TAVILY_API_KEY", "").strip()
    if not api_key:
        return []
    payload = json.dumps(
        {"query": query, "max_results": limit, "search_depth": "basic"}
    ).encode("utf-8")
    response = request(
        TAVILY_SEARCH,
        data=payload,
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    if response.status >= 400:
        raise RuntimeError(f"Tavily search failed with HTTP {response.status}")
    data = json.loads(response.body)
    results: list[SearchResult] = []
    for item in data.get("results") or []:
        title = collapse_ws(str(item.get("title") or ""))
        url = collapse_ws(str(item.get("url") or ""))
        snippet = collapse_ws(str(item.get("content") or item.get("snippet") or ""))
        if title and url:
            results.append(SearchResult(title, url, snippet, extra={"source": "tavily"}))
    return results[:limit]


def search_brave(query: str, limit: int) -> list[SearchResult]:
    api_key = os.environ.get("BRAVE_API_KEY", "").strip()
    if not api_key:
        return []
    encoded = urllib.parse.urlencode({"q": query, "count": min(limit, 20)})
    response = request(
        f"{BRAVE_SEARCH}?{encoded}",
        headers={
            "Accept": "application/json",
            "X-Subscription-Token": api_key,
        },
    )
    if response.status >= 400:
        raise RuntimeError(f"Brave search failed with HTTP {response.status}")
    data = json.loads(response.body)
    web = data.get("web") if isinstance(data, dict) else {}
    results: list[SearchResult] = []
    for item in (web or {}).get("results") or []:
        title = collapse_ws(str(item.get("title") or ""))
        url = collapse_ws(str(item.get("url") or ""))
        snippet = strip_html(str(item.get("description") or ""))
        if title and url:
            results.append(SearchResult(title, url, snippet, extra={"source": "brave"}))
    return results[:limit]


def search_searxng(
    query: str,
    limit: int,
    base_url: str | None = None,
    timeout: float = SEARXNG_TIMEOUT_SEC,
) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query, "format": "json"})
    response = request(
        f"{searxng_base_url(base_url)}/search?{encoded}",
        headers={"Accept": "application/json"},
        timeout=timeout,
    )
    if response.status >= 400:
        raise RuntimeError(f"SearXNG search failed with HTTP {response.status}")
    return parse_searxng_json(response.body)[:limit]


def search_hf(query: str, limit: int, pipeline_tag: str = "") -> list[SearchResult]:
    params: dict[str, str] = {
        "sort": "downloads",
        "direction": "-1",
        "limit": str(limit),
    }
    if query:
        params["search"] = query
    if pipeline_tag:
        params["pipeline_tag"] = pipeline_tag
    encoded = urllib.parse.urlencode(params)
    response = request(f"{HF_MODELS}?{encoded}", headers={"Accept": "application/json"})
    if response.status >= 400:
        raise RuntimeError(f"Hugging Face search failed with HTTP {response.status}")
    return parse_hf_models(response.body)[:limit]


def search_hf_query(query: str, limit: int) -> list[SearchResult]:
    results = search_hf(query, limit)
    if results:
        return results
    pipeline = hf_pipeline_for_query(query)
    if not pipeline:
        return results
    cleaned = " ".join(
        token
        for token in query_tokens(query)
        if token not in {"text", "to", "video", "image", "audio", "model", "models"}
    )
    if cleaned:
        results = search_hf(cleaned, limit, pipeline_tag=pipeline)
        if results:
            return results
    return search_hf("", limit, pipeline_tag=pipeline)


def search_github(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query, "sort": "stars", "per_page": str(limit)})
    response = request(
        f"{GITHUB_REPOS}?{encoded}",
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "SparkRemote/1.2",
        },
    )
    if response.status >= 400:
        raise RuntimeError(f"GitHub search failed with HTTP {response.status}")
    return parse_github_repos(response.body)[:limit]


def search_hn(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"query": query, "hitsPerPage": str(limit)})
    response = request(f"{HN_SEARCH}?{encoded}", headers={"Accept": "application/json"})
    if response.status >= 400:
        raise RuntimeError(f"Hacker News search failed with HTTP {response.status}")
    return parse_hn_algolia(response.body)[:limit]


def search_wiki(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode(
        {
            "action": "query",
            "list": "search",
            "srsearch": query,
            "srlimit": str(limit),
            "format": "json",
        }
    )
    response = request(
        f"{WIKI_SEARCH}?{encoded}",
        headers={
            "Accept": "application/json",
            "User-Agent": WIKI_USER_AGENT,
        },
    )
    if response.status >= 400:
        raise RuntimeError(f"Wikipedia search failed with HTTP {response.status}")
    return parse_wikipedia_search(response.body)[:limit]


def search_ollama(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query})
    response = request(f"{OLLAMA_SEARCH}?{encoded}")
    if response.status >= 400:
        raise RuntimeError(f"Ollama search failed with HTTP {response.status}")
    return parse_ollama_html(response.body)[:limit]


def collect_backend(name: str, backend, query: str, limit: int, errors: list[str]) -> list[SearchResult]:
    try:
        return backend(query, limit)
    except (RuntimeError, urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError, OSError) as error:
        errors.append(f"{name}: {error}")
        return []


def search_structured(query: str, limit: int) -> WebSearchOutcome:
    errors: list[str] = []
    per_source = max(limit, 5)
    groups: list[list[SearchResult]] = []
    if is_ai_ml_query(query):
        pipeline = hf_pipeline_for_query(query)
        groups.append(
            collect_backend(
                "huggingface",
                lambda q, n: search_hf(q, n, pipeline_tag=pipeline),
                query,
                per_source,
                errors,
            )
        )
        groups.append(
            collect_backend(
                "github",
                lambda q, n: search_github(github_query_for(q), n),
                query,
                per_source,
                errors,
            )
        )
        groups.append(collect_backend("hackernews", search_hn, query, per_source, errors))
    else:
        groups.append(collect_backend("hackernews", search_hn, query, per_source, errors))
        groups.append(collect_backend("wikipedia", search_wiki, query, per_source, errors))
        if is_tech_query(query):
            groups.append(
                collect_backend(
                    "github",
                    lambda q, n: search_github(github_query_for(q), n),
                    query,
                    per_source,
                    errors,
                )
            )
    results = merge_results(groups, limit)
    if results:
        return WebSearchOutcome(results, SEARXNG_HINT)
    if errors:
        raise RuntimeError("Structured search failed:\n" + "\n".join(errors))
    return WebSearchOutcome([], SEARXNG_HINT)


def search_web(query: str, limit: int = MAX_RESULTS) -> WebSearchOutcome:
    errors: list[str] = []
    if os.environ.get("TAVILY_API_KEY", "").strip():
        results = collect_backend("tavily", search_tavily, query, limit, errors)
        if results:
            return WebSearchOutcome(results[:limit])
    if os.environ.get("BRAVE_API_KEY", "").strip():
        results = collect_backend("brave", search_brave, query, limit, errors)
        if results:
            return WebSearchOutcome(results[:limit])
    try:
        results = search_searxng(query, limit)
        if results:
            return WebSearchOutcome(results[:limit])
    except (RuntimeError, urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError, OSError):
        pass
    try:
        return search_structured(query, limit)
    except RuntimeError as error:
        errors.append(str(error))
        if errors:
            raise RuntimeError("Web search failed:\n" + "\n".join(errors)) from error
        raise


def fetch_page(url: str) -> tuple[str, str, str]:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Only http and https URLs can be fetched.")
    response = request(url)
    if response.status >= 400:
        raise RuntimeError(f"Fetch failed with HTTP {response.status}")
    title, text = html_to_text(response.body)
    if len(text) > MAX_FETCH_CHARS:
        text = text[:MAX_FETCH_CHARS].rstrip() + "\n\n[truncated]"
    return url, title, text


def print_results(results: Iterable[SearchResult], as_json: bool, hint: str = "") -> None:
    items = list(results)
    if as_json:
        json.dump([item.as_dict() for item in items], sys.stdout, indent=2)
        sys.stdout.write("\n")
        if hint:
            print(hint, file=sys.stderr)
        return
    if not items:
        print("No search results.")
        if hint:
            print(hint)
        return
    for index, item in enumerate(items, start=1):
        print(f"{index}. {item.title}")
        print(f"   {item.url}")
        if item.snippet:
            print(f"   {item.snippet}")
        print()
    if hint:
        print(hint)


def read_file(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def joined_query(value: str | None, fallback: list[str]) -> str:
    if value and value.strip():
        return collapse_ws(value)
    return collapse_ws(" ".join(fallback))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Search the web, Hugging Face, GitHub, Ollama, Hacker News, Wikipedia, or fetch a page as clean text.",
    )
    parser.add_argument("query", nargs="*", help="Search query")
    parser.add_argument("--fetch", metavar="URL", help="Fetch a URL and print readable text")
    parser.add_argument("--parse-hf", metavar="FILE", help="Parse a saved Hugging Face models JSON file (offline)")
    parser.add_argument("--parse-github", metavar="FILE", help="Parse a saved GitHub search JSON file (offline)")
    parser.add_argument("--parse-ollama", metavar="FILE", help="Parse a saved Ollama search HTML file (offline)")
    parser.add_argument("--parse-hn", metavar="FILE", help="Parse a saved Hacker News Algolia JSON file (offline)")
    parser.add_argument("--parse-wiki", metavar="FILE", help="Parse a saved Wikipedia search JSON file (offline)")
    parser.add_argument("--parse-searxng", metavar="FILE", help="Parse a saved SearXNG JSON file (offline)")
    parser.add_argument("--hf", metavar="QUERY", help="Search Hugging Face models")
    parser.add_argument("--github", metavar="QUERY", help="Search GitHub repositories")
    parser.add_argument("--ollama", metavar="QUERY", help="Search the Ollama library")
    parser.add_argument("--hn", metavar="QUERY", help="Search Hacker News")
    parser.add_argument("--wiki", metavar="QUERY", help="Search Wikipedia")
    parser.add_argument("--searxng", metavar="URL", help="Search a local SearXNG instance")
    parser.add_argument("--json", action="store_true", help="Print JSON instead of plain text")
    parser.add_argument("--limit", type=int, default=MAX_RESULTS, help="Maximum search results")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    limit = max(1, args.limit)
    try:
        if args.parse_hf:
            print_results(parse_hf_models(read_file(args.parse_hf))[:limit], args.json)
            return 0
        if args.parse_github:
            print_results(parse_github_repos(read_file(args.parse_github))[:limit], args.json)
            return 0
        if args.parse_ollama:
            print_results(parse_ollama_html(read_file(args.parse_ollama))[:limit], args.json)
            return 0
        if args.parse_hn:
            print_results(parse_hn_algolia(read_file(args.parse_hn))[:limit], args.json)
            return 0
        if args.parse_wiki:
            print_results(parse_wikipedia_search(read_file(args.parse_wiki))[:limit], args.json)
            return 0
        if args.parse_searxng:
            print_results(parse_searxng_json(read_file(args.parse_searxng))[:limit], args.json)
            return 0
        if args.fetch:
            url, title, text = fetch_page(args.fetch)
            if args.json:
                json.dump({"url": url, "title": title, "text": text}, sys.stdout, indent=2)
                sys.stdout.write("\n")
            else:
                if title:
                    print(title)
                    print(url)
                    print()
                print(text or "(no readable text)")
            return 0
        if args.hf:
            print_results(search_hf_query(joined_query(args.hf, args.query), limit), args.json)
            return 0
        if args.github:
            print_results(search_github(joined_query(args.github, args.query), limit), args.json)
            return 0
        if args.ollama:
            print_results(search_ollama(joined_query(args.ollama, args.query), limit), args.json)
            return 0
        if args.hn:
            print_results(search_hn(joined_query(args.hn, args.query), limit), args.json)
            return 0
        if args.wiki:
            print_results(search_wiki(joined_query(args.wiki, args.query), limit), args.json)
            return 0
        if args.searxng:
            query = collapse_ws(" ".join(args.query))
            if not query:
                print("error: --searxng requires a search query", file=sys.stderr)
                return 2
            print_results(search_searxng(query, limit, base_url=args.searxng, timeout=TIMEOUT_SEC), args.json)
            return 0
        query = collapse_ws(" ".join(args.query))
        if not query:
            build_parser().print_help()
            return 2
        outcome = search_web(query, limit=limit)
        print_results(outcome.results, args.json, hint=outcome.hint)
        return 0
    except Exception as error:  # noqa: BLE001 - CLI should always print a readable error
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
