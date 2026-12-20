import type { NextRequest } from "next/server";
import { z } from "zod";
import { handleRequest, HttpError, readRequestText, requireSameOrigin, validate } from "@/server/http";
import { liveSearch } from "@/server/research/live-search";
import { requireTenant } from "@/server/session";

const questionSchema = z.string().trim().min(3).max(500);

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const tenantId = await requireTenant(request);
    if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
      throw new HttpError(415, "unsupported_content_type", "Submit the web search form from Livnext.");
    }
    const form = new URLSearchParams(await readRequestText(request));
    const question = validate(questionSchema, form.get("question"));
    return liveSearch(tenantId, question, request.signal);
  });
}
