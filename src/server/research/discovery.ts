import { z } from "zod";
import { checkProviderResponse, readBody, ResearchError } from "./responses";

const resultSchema = z.object({
  web: z.object({
    results: z.array(z.object({ url: z.string().max(4096) })).max(20),
  }).optional(),
});

const wikipediaLinksSchema = z.object({
  query: z.object({ pages: z.array(z.object({
    extlinks: z.array(z.object({ url: z.string().max(4096) })).max(15).optional(),
  })).max(3).optional() }).optional(),
  error: z.unknown().optional(),
});

// Search discovers candidate URLs only. Evidence comes from URL Context.
export async function discoverPages(query: string, signal: AbortSignal) {
  const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
  if (!key) return [];
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.search = new URLSearchParams({ q: query, count: "10", safesearch: "strict" }).toString();
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
    redirect: "error", cache: "no-store",
    headers: { Accept: "application/json", "X-Subscription-Token": key },
  });
  await checkProviderResponse(response);
  const result = resultSchema.safeParse(await readBody(response));
  if (!result.success) throw new ResearchError("invalid_response");
  return result.data.web?.results.map(({ url }) => url) ?? [];
}

async function wikipediaLinks(website: string, signal: AbortSignal) {
  const url = new URL("https://en.wikipedia.org/w/api.php");
  url.search = new URLSearchParams({
    action: "query", format: "json", formatversion: "2",
    generator: "exturlusage", geuquery: website, geunamespace: "0", geulimit: "3",
    prop: "extlinks", ellimit: "15", elexpandurl: "1",
  }).toString();
  const response = await fetch(url, {
    signal, redirect: "error", cache: "no-store",
    headers: { "User-Agent": "LivnextResearch/1.0 (https://github.com/anaskhan-404/livnext-assesment)", Accept: "application/json" },
  });
  await checkProviderResponse(response);
  const parsed = wikipediaLinksSchema.safeParse(await readBody(response));
  if (!parsed.success || parsed.data.error) throw new ResearchError("invalid_response");
  return parsed.data.query?.pages?.flatMap((page) => page.extlinks?.map(({ url }) => url) ?? []) ?? [];
}

// Use only outbound URLs from articles that link to the business website.
export async function discoverWikipediaLinks(target: URL, parent: AbortSignal) {
  const host = target.hostname.replace(/^www\./, "");
  const shared = ["sites.google.com", "linktr.ee", "medium.com", "github.com"].includes(host);
  const sites = shared ? [host + target.pathname] : [host, `www.${host}`];
  const signal = AbortSignal.any([parent, AbortSignal.timeout(4000)]);
  const results = await Promise.allSettled(sites.map((site) => wikipediaLinks(site, signal)));
  parent.throwIfAborted();
  const searches = results.flatMap((result) => result.status === "fulfilled" ? [result.value] : []);
  if (!searches.length) {
    const first = results[0];
    if (first.status === "rejected") throw first.reason;
  }
  return [...new Set(searches.flat())];
}
