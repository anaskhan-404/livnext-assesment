import { chatRequestSchema, type ChatRequest, type ChatResult } from "../../lib/contracts";
import { retrieveChatContext } from "../db/repository";
import { composeAnswer } from "./answer";
import { generateChatAnswer } from "./chat-generation";

const activeByTenant = new Map<string, number>();
let activeGenerations = 0;

export async function answerChat(
  tenantId: string, businessId: string, input: ChatRequest, signal?: AbortSignal,
): Promise<ChatResult | "unavailable" | null> {
  const request = chatRequestSchema.parse(input);
  const context = await retrieveChatContext(
    tenantId, businessId, request.message, request.snapshotId, request.locationId, request.previousQuestions,
  );
  if (!context || (context.chatAvailable && request.snapshotId && context.snapshotId !== request.snapshotId)) return null;
  if (!context.chatAvailable) return "unavailable";
  const fallback = composeAnswer(context, request);
  if (fallback.status === "needs_location" || signal?.aborted) return fallback;

  const tenantActive = activeByTenant.get(tenantId) ?? 0;
  if (activeGenerations >= 12 || tenantActive >= 2) return fallback;
  activeGenerations++;
  activeByTenant.set(tenantId, tenantActive + 1);
  try {
    return await generateChatAnswer(context, request, signal) ?? fallback;
  } finally {
    activeGenerations--;
    const remaining = (activeByTenant.get(tenantId) ?? 1) - 1;
    if (remaining) activeByTenant.set(tenantId, remaining);
    else activeByTenant.delete(tenantId);
  }
}
