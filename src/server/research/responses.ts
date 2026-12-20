import { z } from "zod";

export const annotationSchema = z.object({
  type: z.literal("url_citation"),
  url: z.string().max(4096),
  title: z.string().max(2048),
  start_index: z.int().nonnegative(),
  end_index: z.int().positive(),
});

const textSchema = z.object({
  type: z.literal("output_text"),
  text: z.string().max(48_000),
  annotations: z.array(annotationSchema).max(100).default([]),
});
export type ResponseText = z.infer<typeof textSchema>;

const envelopeSchema = z.object({
  status: z.string(),
  output: z.array(z.discriminatedUnion("type", [
    z.object({
      type: z.literal("message"),
      role: z.literal("assistant"),
      content: z.array(z.union([textSchema, z.object({ type: z.literal("refusal") })])),
    }),
    z.object({
      type: z.literal("web_search_call"),
      status: z.string(),
      action: z.object({ sources: z.array(z.unknown()).optional() }).optional(),
    }),
    z.object({ type: z.literal("reasoning") }),
  ])).max(32),
  usage: z.object({ input_tokens: z.int(), output_tokens: z.int() }).optional(),
});

export class ResearchError extends Error {
  constructor(readonly code: "provider_unconfigured" | "provider_unavailable" |
    "provider_auth_failed" | "provider_rate_limited" | "provider_refusal" | "invalid_response" | "incomplete_response" |
    "no_citations" | "usage_restricted" | "deadline_exceeded") {
    super(code);
  }
}

export async function checkProviderResponse(response: Response) {
  if (response.ok) return;
  await response.body?.cancel();
  if (response.status === 401 || response.status === 403) throw new ResearchError("provider_auth_failed");
  if (response.status === 429) throw new ResearchError("provider_rate_limited");
  throw new ResearchError("provider_unavailable");
}

// Bound the bytes read before JSON parsing, including chunked provider responses.
export async function readBody(response: Response) {
  if (!response.body) throw new ResearchError("invalid_response");
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  const reader = response.body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1_000_000) {
      await reader.cancel();
      throw new ResearchError("invalid_response");
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return JSON.parse(text + decoder.decode()) as unknown;
  } catch {
    throw new ResearchError("invalid_response");
  }
}

export async function requestResponse(
  body: Record<string, unknown>,
  signal: AbortSignal,
) {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new ResearchError("provider_unconfigured");
  signal.throwIfAborted();
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal,
    redirect: "error",
    cache: "no-store",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: process.env.OPENAI_RESEARCH_MODEL || "gpt-5.4-mini",
      store: false,
      reasoning: { effort: "low" },
      ...body,
    }),
  });
  await checkProviderResponse(response);
  const parsed = envelopeSchema.safeParse(await readBody(response));
  if (!parsed.success) throw new ResearchError("invalid_response");
  if (parsed.data.status !== "completed") throw new ResearchError("incomplete_response");
  const messages: ResponseText[] = [];
  let consulted = 0;
  let searches = 0;
  for (const item of parsed.data.output) {
    if (item.type === "web_search_call" && item.status === "completed") {
      searches++;
      consulted += item.action?.sources?.length ?? 0;
    }
    if (item.type !== "message") continue;
    for (const part of item.content) {
      if (part.type === "refusal") throw new ResearchError("provider_refusal");
      messages.push(part);
    }
  }
  if (!messages.length) throw new ResearchError("invalid_response");
  return { messages, consulted, searches, usage: parsed.data.usage };
}
