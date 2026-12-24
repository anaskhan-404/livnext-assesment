import type { NextRequest } from "next/server";
import { chatRequestSchema, chatResultSchema } from "@/lib/contracts";
import { handleRequest, HttpError, notFound, privateJson, requestJson, requireSameOrigin, validate, validateId } from "@/server/http";
import { answerChat } from "@/server/research/chat";
import { requireTenant } from "@/server/session";

export function POST(request: NextRequest, context: { params: Promise<{ businessId: string }> }) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const tenantId = await requireTenant(request);
    const businessId = validateId((await context.params).businessId);
    const input = validate(chatRequestSchema, await requestJson(request));
    const result = await answerChat(tenantId, businessId, input, request.signal);
    if (!result) throw notFound();
    if (result === "unavailable") {
      throw new HttpError(409, "chat_unavailable", "Chat is not yet available for this research revision.", true);
    }
    return privateJson(chatResultSchema.parse(result));
  });
}
