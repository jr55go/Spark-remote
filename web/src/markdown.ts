import DOMPurify from "dompurify";
import { marked } from "marked";

marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(source: string): string {
  const html = marked.parse(source || "", { async: false }) as string;
  const clean = DOMPurify.sanitize(html, { USE_PROFILES: { html: true } });
  return clean.replace(/<pre>/g, '<div class="code-wrap"><button type="button" class="code-copy">Copy</button><pre>').replace(
    /<\/pre>/g,
    "</pre></div>",
  );
}
