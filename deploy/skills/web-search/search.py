#!/usr/bin/env python3
"""Keyless local web search and webpage text fetcher for Spark Remote / OpenCode.

Uses only the Python standard library. No API keys and no pip packages.
"""

from __future__ import annotations

import argparse
import html
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from typing import Iterable

USER_AGENT = (
    "Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36 SparkRemote/1.0"
)
DDG_HTML = "https://html.duckduckgo.com/html/"
DDG_LITE = "https://lite.duckduckgo.com/lite/"
TIMEOUT_SEC = 20
MAX_RESULTS = 8
MAX_FETCH_CHARS = 12000


class SearchResult:
    def __init__(self, title: str, url: str, snippet: str = "") -> None:
        self.title = title.strip()
        self.url = url.strip()
        self.snippet = snippet.strip()

    def as_dict(self) -> dict[str, str]:
        return {"title": self.title, "url": self.url, "snippet": self.snippet}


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
        self._capture_lite_snippet = False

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


def parse_search_html(document: str) -> list[SearchResult]:
    parser = DuckDuckGoParser()
    parser.feed(document)
    parser.close()
    return parser.results


def html_to_text(document: str) -> tuple[str, str]:
    parser = ReadableTextParser()
    parser.feed(document)
    parser.close()
    return collapse_ws(parser.title), parser.text()


def request(url: str, data: bytes | None = None) -> str:
    headers = {
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.8",
    }
    req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
    with urllib.request.urlopen(req, timeout=TIMEOUT_SEC) as response:
        charset = response.headers.get_content_charset() or "utf-8"
        return response.read().decode(charset, errors="replace")


def search_web(query: str, limit: int = MAX_RESULTS) -> list[SearchResult]:
    encoded = urllib.parse.urlencode({"q": query})
    errors: list[str] = []
    for endpoint, payload in (
        (DDG_HTML, encoded.encode("utf-8")),
        (f"{DDG_LITE}?{encoded}", None),
        (f"{DDG_HTML}?{encoded}", None),
    ):
        try:
            document = request(endpoint, payload)
            results = parse_search_html(document)
            if results:
                return results[:limit]
        except (urllib.error.URLError, TimeoutError, ValueError) as error:
            errors.append(f"{endpoint}: {error}")
    if errors:
        raise RuntimeError("Web search failed:\n" + "\n".join(errors))
    return []


def fetch_page(url: str) -> tuple[str, str, str]:
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Only http and https URLs can be fetched.")
    document = request(url)
    title, text = html_to_text(document)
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


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Search the web with DuckDuckGo or fetch a page as clean text. No API key required.",
    )
    parser.add_argument("query", nargs="*", help="Search query")
    parser.add_argument("--fetch", metavar="URL", help="Fetch a URL and print readable text")
    parser.add_argument("--parse-html", metavar="FILE", help="Parse a saved DuckDuckGo HTML file (offline)")
    parser.add_argument("--json", action="store_true", help="Print JSON instead of plain text")
    parser.add_argument("--limit", type=int, default=MAX_RESULTS, help="Maximum search results")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.parse_html:
            with open(args.parse_html, encoding="utf-8") as handle:
                document = handle.read()
            results = parse_search_html(document)[: max(1, args.limit)]
            print_results(results, args.json)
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
        query = collapse_ws(" ".join(args.query))
        if not query:
            build_parser().print_help()
            return 2
        print_results(search_web(query, limit=max(1, args.limit)), args.json)
        return 0
    except Exception as error:  # noqa: BLE001 - CLI should always print a readable error
        print(f"error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
