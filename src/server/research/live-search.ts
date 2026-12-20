import { publicWebsiteUrlSchema } from "../../lib/contracts";
import { requestGeminiSearch } from "./gemini";
import { ResearchError, type ResponseText } from "./responses";

const recent = new Map<string, number>();
let active = 0;

const contentSecurityPolicy = [
  "default-src 'none'", "style-src 'unsafe-inline'", "img-src data:", "base-uri 'none'",
  "form-action 'none'", "frame-ancestors 'none'",
  "sandbox allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation",
].join("; ");

function escapeHtml(text: string) {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function page(content: string, status: number, retryAfter?: number) {
  // The original Google widget is displayed in this inert top-level document.
  // Model text never contributes markup. CSP forbids scripts, frames and forms.
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Livnext | Live web search</title>
<style>
body{background:#f5f8f6;color:#162722;margin:0;font:16px/1.6 system-ui,sans-serif}
main{width:min(44rem,calc(100% - 2rem));margin:3rem auto}
h1{line-height:1.2} a{color:#075850} article{white-space:pre-wrap;margin:1.25rem 0}
sup{margin-inline-start:.15em} .sources{overflow-wrap:anywhere}
</style>
<main><h1>Live web search</h1>${content}</main></html>`, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": contentSecurityPolicy,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...(retryAfter && { "Retry-After": String(retryAfter) }),
    },
  });
}

export function renderLiveSearch(result: Awaited<ReturnType<typeof requestGeminiSearch>>) {
  const sources = new Map<string, { number: number; title: string }>();
  function answer({ text, annotations }: ResponseText) {
    const chars = Array.from(text);
    const markers = new Map<number, Set<number>>();
    for (const citation of annotations) {
      const parsed = publicWebsiteUrlSchema.safeParse(citation.url);
      if (!parsed.success || !parsed.data.startsWith("https://")) continue;
      // Keep the Google-provided destination URL, including its redirect token.
      const item = sources.get(citation.url) ?? { number: sources.size + 1, title: citation.title || new URL(citation.url).hostname };
      sources.set(citation.url, item);
      const numbers = markers.get(citation.end_index) ?? new Set<number>();
      numbers.add(item.number);
      markers.set(citation.end_index, numbers);
    }
    let offset = 0;
    let rendered = "";
    for (const end of [...markers.keys()].sort((a, b) => a - b)) {
      rendered += escapeHtml(chars.slice(offset, end).join(""));
      for (const number of markers.get(end) ?? []) rendered += `<sup><a href="#source-${number}">[${number}]</a></sup>`;
      offset = end;
    }
    return rendered + escapeHtml(chars.slice(offset).join(""));
  }
  const content = result.messages.map((message) => `<article>${answer(message)}</article>`).join("");
  if (!sources.size) return page("<p>Gemini could not provide a cited web result. Try a more specific question.</p>", 422);
  const links = [...sources].map(([url, item]) =>
    `<li id="source-${item.number}"><a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(item.title)}</a></li>`).join("");
  return page(`${content}${result.suggestions.join("")}<h2>Sources</h2><ol class="sources">${links}</ol>`, 200);
}

export async function liveSearch(tenantId: string, question: string, parent: AbortSignal) {
  const now = Date.now();
  for (const [id, until] of recent) if (until <= now) recent.delete(id);
  if (recent.has(tenantId) || recent.size >= 512 || active >= 4) {
    return page("<p>Live web search is busy. Wait a few seconds, then submit your question again.</p>", 429, 30);
  }
  recent.set(tenantId, now + 30_000);
  active++;
  try {
    const result = await requestGeminiSearch(question, AbortSignal.any([parent, AbortSignal.timeout(18_000)]));
    return renderLiveSearch(result);
  } catch (error) {
    const code = error instanceof ResearchError ? error.code : null;
    if (code === "provider_rate_limited") {
      return page("<p>Google Search grounding is unavailable because Gemini returned a quota limit. Check the Gemini project's search quota and billing in Google AI Studio.</p>", 429);
    }
    if (code === "no_citations") {
      return page("<p>Gemini could not provide a cited web result. Try a more specific question.</p>", 422);
    }
    return page("<p>Gemini web search is unavailable right now. Return to Livnext and try again.</p>", 503);
  } finally {
    active--;
  }
}
