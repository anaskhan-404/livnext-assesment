import { z } from "zod";
import { annotationSchema, checkProviderResponse, readBody, ResearchError } from "./responses";

const textBlock = z.object({ type: z.literal("text"), text: z.string().max(48_000),
  annotations: z.array(z.unknown()).max(100).default([]) });
const geminiCitation = annotationSchema.extend({ title: annotationSchema.shape.title.default("") });
const outputStep = z.object({ content: z.array(z.unknown()).max(32) });
const urlResult = z.object({ result: z.array(z.object({ url: z.string().max(4096), status: z.string() })).max(20) });
const interactionSchema = z.object({
  status: z.string(),
  steps: z.array(z.object({ type: z.string() }).passthrough()).max(48).default([]),
  usage: z.object({ total_input_tokens: z.int(), total_output_tokens: z.int() }).optional(),
});

async function runGeminiInteraction(body: Record<string, unknown>, signal: AbortSignal, model?: string) {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new ResearchError("provider_unconfigured");
  signal.throwIfAborted();
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST", signal, redirect: "error", cache: "no-store",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json", "Api-Revision": "2026-05-20" },
    body: JSON.stringify({
      model: model || process.env.GEMINI_RESEARCH_MODEL?.trim() || "gemini-3.1-flash-lite",
      store: false,
      ...body,
    }),
  }).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof TypeError) throw new ResearchError("provider_unavailable");
    throw error;
  });
  await checkProviderResponse(response);
  const parsed = interactionSchema.safeParse(await readBody(response));
  if (!parsed.success) throw new ResearchError("invalid_response");
  if (parsed.data.status !== "completed") throw new ResearchError("incomplete_response");
  return parsed.data;
}

function outputMessages(steps: z.infer<typeof interactionSchema>["steps"]) {
  const messages = [];
  for (const step of steps) {
    if (step.type === "model_output") {
      const checked = outputStep.safeParse(step);
      if (!checked.success) throw new ResearchError("invalid_response");
      for (const item of checked.data.content) {
        const block = textBlock.safeParse(item);
        if (!block.success) continue;
        const { text, annotations } = block.data;
        const bytes = Buffer.from(text);
        const citations = annotations.flatMap((annotation) => {
          const citation = geminiCitation.safeParse(annotation);
          if (!citation.success) return [];
          const { start_index: start, end_index: end } = citation.data;
          if (start >= end || end > bytes.length || (bytes[start] & 0xc0) === 0x80 ||
              (end < bytes.length && (bytes[end] & 0xc0) === 0x80)) return [];
          // Gemini uses byte ranges while the evidence collector uses code points.
          const offset = (index: number) => Array.from(bytes.subarray(0, index).toString("utf8")).length;
          return [{ ...citation.data, start_index: offset(start), end_index: offset(end) }];
        });
        messages.push({ type: "output_text" as const, text, annotations: citations });
      }
    }
  }
  if (!messages.length) throw new ResearchError("invalid_response");
  return messages;
}

export async function requestGemini({ instructions, input, schema, pdf }: {
  instructions: string;
  input: string;
  schema?: Record<string, unknown>;
  pdf?: Buffer;
}, signal: AbortSignal) {
  const interaction = await runGeminiInteraction({
    system_instruction: instructions,
    input: pdf ? [
      { type: "document", data: pdf.toString("base64"), mime_type: "application/pdf" },
      { type: "text", text: input },
    ] : input,
    generation_config: { max_output_tokens: schema ? 2600 : 1800, thinking_level: "minimal" },
    ...(schema ? { response_format: { type: "text", mime_type: "application/json", schema } }
      : { tools: [{ type: "url_context" }] }),
  }, signal);
  const retrieved = new Set<string>();
  for (const step of interaction.steps) {
    if (step.type !== "url_context_result") continue;
    const checked = urlResult.safeParse(step);
    if (!checked.success) throw new ResearchError("invalid_response");
    for (const item of checked.data.result) {
      if (item.status === "success") retrieved.add(item.url);
    }
  }
  const messages = outputMessages(interaction.steps);
  const usage = interaction.usage;
  return { messages, retrieved, usage: usage && { input_tokens: usage.total_input_tokens, output_tokens: usage.total_output_tokens } };
}

const searchResult = z.object({
  result: z.array(z.object({ search_suggestions: z.string().max(100_000).optional() })).max(10),
});

export async function requestGeminiSearch(question: string, signal: AbortSignal) {
  const interaction = await runGeminiInteraction({
    system_instruction: [
      "Use Google Search to answer this user-submitted question about public business information.",
      "Prefer independent trade publications, authoritative directories and public filings when relevant.",
      "Check that sources refer to the same business. Distinguish independent reporting from company statements.",
      "Provide a short, plain-text answer with citations. Avoid personal or sensitive information.",
    ].join(" "),
    input: question,
    tools: [{ type: "google_search" }],
    generation_config: { max_output_tokens: 1500, thinking_level: "minimal" },
  }, signal, process.env.GEMINI_WEB_SEARCH_MODEL?.trim());
  const suggestions = interaction.steps.flatMap((step) =>
    step.type === "google_search_result" ? searchResult.parse(step).result
      .map((item) => item.search_suggestions).filter((html): html is string => Boolean(html?.trim())) : [],
  );
  const messages = outputMessages(interaction.steps);
  if (!suggestions.length || !messages.some((message) => message.annotations.length)) {
    throw new ResearchError("no_citations");
  }
  return { messages, suggestions };
}
