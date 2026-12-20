import { z } from "zod";
import { checkProviderResponse, readBody, ResearchError } from "./responses";

const resultSchema = z.object({
  web: z.object({
    results: z.array(z.object({ url: z.string().max(4096) })).max(20),
  }).optional(),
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
