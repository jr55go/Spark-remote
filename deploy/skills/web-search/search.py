#!/usr/bin/env python3
"""Keyless local web search and webpage text fetcher for Spark Remote / OpenCode.

Uses only the Python standard library. No pip packages.
Optional TAVILY_API_KEY or BRAVE_API_KEY environment variables are used when set.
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
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from typing import Iterable

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 SparkRemote/1.1"
)
BING_RSS = "https://www.bing.com/search"
BING_NEWS_RSS = "https://www.bing.com/news/search"
DDG_HTML = "https://html.duckduckgo.com/html/"
DDG_LITE = "https://lite.duckduckgo.com/lite/"
HF_MODELS = "https://huggingface.co/api/models"
GITHUB_REPOS = "https://api.github.com/search/repositories"
OLLAMA_SEARCH = "https://ollama.com/search"
TAVILY_SEARCH = "https://api.tavily.com/search"
BRAVE_SEARCH = "https://api.search.brave.com/res/v1/web/search"
TIMEOUT_SEC = 20
MAX_RESULTS = 8
MAX_FETCH_CHARS = 12000
BLOCK_MARKERS = (
    "anomaly-modal",
    "challenge-form",
    "Unfortunately, bots use DuckDuckGo too",
    "Please complete the following challenge",
    "captcha",
)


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


class DuckDuckGoParser(HTMLParser):
    """Parse DuckDuckGo HTML and Lite result pages."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.results: list[SearchResult] = []
        self._in_title_link = False
        self._in_snippet = False
        self._in_lite_link = False
        self._current_href = ""
        self._title_parts: list[str] = []
        self._snippet_parts: list[str] = []
        self._pending: SearchResult | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr = {key: (value or "") for key, value in attrs}
        classes = set(attr.get("class", "").split())
        href = attr.get("href", "")

        if tag == "a" and ("result__a" in classes or "result-link" in classes):
            self._flush_pending()
            self._current_href = unwrap_ddg_url(href)
            self._title_parts = []
            self._snippet_parts = []
            if "result__a" in classes:
                self._in_title_link = True
            else:
                self._in_lite_link = True
            return

        if tag in {"a", "div", "td", "span"} and (
            "result__snippet" in classes or "result-snippet" in classes
        ):
            self._in_snippet = True
            self._snippet_parts = []

    def handle_endtag(self, tag: str) -> None:
        if tag == "a" and (self._in_title_link or self._in_lite_link):
            title = collapse_ws("".join(self._title_parts))
            if title and self._current_href:
                self._pending = SearchResult(title, self._current_href)
            self._in_title_link = False
            self._in_lite_link = False
            return
        if tag in {"a", "div", "td", "span"} and self._in_snippet:
            snippet = collapse_ws("".join(self._snippet_parts))
            if self._pending:
                self._pending.snippet = snippet
                self._flush_pending()
            self._in_snippet = False

    def handle_data(self, data: str) -> None:
        if self._in_title_link or self._in_lite_link:
            self._title_parts.append(data)
        elif self._in_snippet:
            self._snippet_parts.append(data)

    def close(self) -> None:
        super().close()
        self._flush_pending()

    def _flush_pending(self) -> None:
        if self._pending and self._pending.url and not is_noise_url(self._pending.url):
            if not any(item.url == self._pending.url for item in self.results):
                self.results.append(self._pending)
        self._pending = None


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
                    extra={"slug": slug},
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


def unwrap_bing_url(href: str) -> str:
    if not href:
        return ""
    parsed = urllib.parse.urlparse(href)
    query = urllib.parse.parse_qs(parsed.query)
    if "url" in query and query["url"]:
        return urllib.parse.unquote(query["url"][0])
    return href


def unwrap_ddg_url(href: str) -> str:
    if not href:
        return ""
    parsed = urllib.parse.urlparse(href)
    query = urllib.parse.parse_qs(parsed.query)
    if "uddg" in query and query["uddg"]:
        return urllib.parse.unquote(query["uddg"][0])
    if href.startswith("//"):
        return "https:" + href
    return href


def is_noise_url(url: str) -> bool:
    lowered = url.lower()
    return any(
        token in lowered
        for token in (
            "duckduckgo.com/y.js",
            "duckduckgo.com/l/?kh=",
            "javascript:",
        )
    )


def is_blocked_search_page(status: int, document: str) -> bool:
    if status == 202:
        return True
    lowered = (document or "").lower()
    return any(marker.lower() in lowered for marker in BLOCK_MARKERS)


def parse_search_html(document: str) -> list[SearchResult]:
    parser = DuckDuckGoParser()
    parser.feed(document)
    parser.close()
    return parser.results


def parse_rss(document: str) -> list[SearchResult]:
    root = ET.fromstring(document)
    results: list[SearchResult] = []
    seen: set[str] = set()
    for item in root.iter():
        if not str(item.tag).endswith("item"):
            continue
        fields = {str(child.tag).split("}")[-1]: (child.text or "") for child in list(item)}
        title = strip_html(fields.get("title", ""))
        url = unwrap_bing_url(collapse_ws(html.unescape(fields.get("link", ""))))
        snippet = strip_html(fields.get("description", ""))
        if not title or not url or url in seen or is_noise_url(url):
            continue
        seen.add(url)
        results.append(SearchResult(title, url, snippet))
    return results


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
                },
            )
        )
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
        with urllib.request.urlopen(req, timeout=TIMEOUT_SEC) as response:
            charset = response.headers.get_content_charset() or "utf-8"
            body = response.read().decode(charset, errors="replace")
            status = getattr(response, "status", 200) or 200
            return FetchResponse(int(status), body, url)
    except urllib.error.HTTPError as error:
        charset = error.headers.get_content_charset() if error.headers else None
        raw = error.read() if hasattr(error, "read") else b""
        body = raw.decode(charset or "utf-8", errors="replace")
        return FetchResponse(int(error.code), body, url)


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
            results.append(SearchResult(title, url, snippet))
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
            results.append(SearchResult(title, url, snippet))
    return results[:limit]


def search_bing_rss(query: str, limit: int, news: bool = False) -> list[SearchResult]:
    # Keep the literal format=rss marker so starter-skill upgrades can recognize this helper.
    encoded = urllib.parse.urlencode({"q": query})
    endpoint = BING_NEWS_RSS if news else BING_RSS
    response = request(
        f"{endpoint}?{encoded}&format=rss",
        headers={"Accept": "application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.8"},
    )
    if response.status >= 400 or is_blocked_search_page(response.status, response.body):
        raise RuntimeError(f"Bing RSS search blocked or failed with HTTP {response.status}")
    return parse_rss(response.body)[:limit]


def search_bing_news_rss(query: str, limit: int) -> list[SearchResult]:
    return search_bing_rss(query, limit, news=True)


def results_look_relevant(query: str, results: list[SearchResult]) -> bool:
    stop = {
        "open",
        "model",
        "models",
        "search",
        "with",
        "from",
        "that",
        "this",
        "what",
        "best",
        "free",
        "online",
    }
    raw = re.findall(r"[a-z0-9]+", query.lower())
    tokens = [token for token in raw if len(token) >= 4 and token not in stop]
    if not tokens:
        tokens = [token for token in raw if len(token) >= 3]
    if not results:
        return False
    if not tokens:
        return True
    blob = " ".join(f"{item.title} {item.url} {item.snippet}" for item in results).lower()
    return any(re.search(rf"\b{re.escape(token)}\b", blob) for token in tokens)


def search_duckduckgo(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query})
    errors: list[str] = []
    blocked = False
    for endpoint, payload in (
        (DDG_HTML, encoded.encode("utf-8")),
        (f"{DDG_LITE}?{encoded}", None),
        (f"{DDG_HTML}?{encoded}", None),
    ):
        try:
            response = request(endpoint, payload)
            if is_blocked_search_page(response.status, response.body):
                blocked = True
                errors.append(f"{endpoint}: bot challenge (HTTP {response.status})")
                continue
            if response.status >= 400:
                errors.append(f"{endpoint}: HTTP {response.status}")
                continue
            results = parse_search_html(response.body)
            if results:
                return results[:limit]
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            errors.append(f"{endpoint}: {error}")
    if blocked and not errors:
        return []
    if errors and blocked:
        return []
    if errors:
        raise RuntimeError("DuckDuckGo search failed:\n" + "\n".join(errors))
    return []


def search_web(query: str, limit: int = MAX_RESULTS) -> list[SearchResult]:
    errors: list[str] = []
    backends = []
    if os.environ.get("TAVILY_API_KEY", "").strip():
        backends.append(("tavily", search_tavily))
    if os.environ.get("BRAVE_API_KEY", "").strip():
        backends.append(("brave", search_brave))
    backends.extend(
        (
            ("bing-rss", search_bing_rss),
            ("bing-news-rss", search_bing_news_rss),
            ("duckduckgo", search_duckduckgo),
        )
    )

    fallback: list[SearchResult] = []
    for name, backend in backends:
        try:
            results = backend(query, limit)
            if results and results_look_relevant(query, results):
                return results[:limit]
            if results and not fallback:
                fallback = results[:limit]
        except (RuntimeError, urllib.error.URLError, TimeoutError, ValueError, json.JSONDecodeError, ET.ParseError) as error:
            errors.append(f"{name}: {error}")
    if fallback:
        return fallback
    if errors:
        raise RuntimeError("Web search failed:\n" + "\n".join(errors))
    return []


def search_hf(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode(
        {"search": query, "sort": "downloads", "direction": "-1", "limit": str(limit)}
    )
    response = request(f"{HF_MODELS}?{encoded}", headers={"Accept": "application/json"})
    if response.status >= 400:
        raise RuntimeError(f"Hugging Face search failed with HTTP {response.status}")
    return parse_hf_models(response.body)[:limit]


def search_github(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query, "sort": "stars", "per_page": str(limit)})
    response = request(
        f"{GITHUB_REPOS}?{encoded}",
        headers={
            "Accept": "application/vnd.github+json",
            "User-Agent": "SparkRemote/1.1",
        },
    )
    if response.status >= 400:
        raise RuntimeError(f"GitHub search failed with HTTP {response.status}")
    return parse_github_repos(response.body)[:limit]


def search_ollama(query: str, limit: int) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query})
    response = request(f"{OLLAMA_SEARCH}?{encoded}")
    if response.status >= 400:
        raise RuntimeError(f"Ollama search failed with HTTP {response.status}")
    return parse_ollama_html(response.body)[:limit]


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


def print_results(results: Iterable[SearchResult], as_json: bool) -> None:
    items = list(results)
    if as_json:
        json.dump([item.as_dict() for item in items], sys.stdout, indent=2)
        sys.stdout.write("\n")
        return
    if not items:
        print("No search results.")
        return
    for index, item in enumerate(items, start=1):
        print(f"{index}. {item.title}")
        print(f"   {item.url}")
        if item.snippet:
            print(f"   {item.snippet}")
        print()


def read_file(path: str) -> str:
    with open(path, encoding="utf-8") as handle:
        return handle.read()


def joined_query(value: str | None, fallback: list[str]) -> str:
    if value and value.strip():
        return collapse_ws(value)
    return collapse_ws(" ".join(fallback))


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Search the web, Hugging Face, GitHub, or Ollama, or fetch a page as clean text.",
    )
    parser.add_argument("query", nargs="*", help="Search query")
    parser.add_argument("--fetch", metavar="URL", help="Fetch a URL and print readable text")
    parser.add_argument("--parse-html", metavar="FILE", help="Parse a saved DuckDuckGo HTML file (offline)")
    parser.add_argument("--parse-rss", metavar="FILE", help="Parse a saved Bing RSS file (offline)")
    parser.add_argument("--parse-hf", metavar="FILE", help="Parse a saved Hugging Face models JSON file (offline)")
    parser.add_argument("--parse-github", metavar="FILE", help="Parse a saved GitHub search JSON file (offline)")
    parser.add_argument("--parse-ollama", metavar="FILE", help="Parse a saved Ollama search HTML file (offline)")
    parser.add_argument("--hf", metavar="QUERY", help="Search Hugging Face models")
    parser.add_argument("--github", metavar="QUERY", help="Search GitHub repositories")
    parser.add_argument("--ollama", metavar="QUERY", help="Search the Ollama library")
    parser.add_argument("--json", action="store_true", help="Print JSON instead of plain text")
    parser.add_argument("--limit", type=int, default=MAX_RESULTS, help="Maximum search results")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    limit = max(1, args.limit)
    try:
        if args.parse_html:
            print_results(parse_search_html(read_file(args.parse_html))[:limit], args.json)
            return 0
        if args.parse_rss:
            print_results(parse_rss(read_file(args.parse_rss))[:limit], args.json)
            return 0
        if args.parse_hf:
            print_results(parse_hf_models(read_file(args.parse_hf))[:limit], args.json)
            return 0
        if args.parse_github:
            print_results(parse_github_repos(read_file(args.parse_github))[:limit], args.json)
            return 0
        if args.parse_ollama:
            print_results(parse_ollama_html(read_file(args.parse_ollama))[:limit], args.json)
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
            print_results(search_hf(joined_query(args.hf, args.query), limit), args.json)
            return 0
        if args.github:
            print_results(search_github(joined_query(args.github, args.query), limit), args.json)
            return 0
        if args.ollama:
            print_results(search_ollama(joined_query(args.ollama, args.query), limit), args.json)
            return 0
        query = collapse_ws(" ".join(args.query))
        if not query:
            build_parser().print_help()
            return 2
        print_results(search_web(query, limit=limit), args.json)
        return 0
    except Exception as error:  # noqa: BLE001 - CLI should always print a readable error
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
