import type { NextRequest } from "next/server";
import { workspaceChatRequestSchema, workspaceChatResultSchema } from "@/lib/contracts";
import { handleRequest, privateJson, requestJson, requireSameOrigin, validate } from "@/server/http";
import { answerWorkspaceChat } from "@/server/research/chat";
import { requireTenant } from "@/server/session";

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const tenantId = await requireTenant(request);
    const input = validate(workspaceChatRequestSchema, await requestJson(request));
    const answer = await answerWorkspaceChat(tenantId, input, request.signal);
    return privateJson(workspaceChatResultSchema.parse(answer));
  });
}
