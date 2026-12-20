import { chatRequestSchema, type ChatRequest, type ChatResult } from "../../lib/contracts";
import { retrieveChatContext } from "../db/repository";
import { composeAnswer } from "./answer";

export async function answerChat(
  tenantId: string, businessId: string, input: ChatRequest,
): Promise<ChatResult | "unavailable" | null> {
  const request = chatRequestSchema.parse(input);
  const context = await retrieveChatContext(tenantId, businessId, request.message, request.snapshotId, request.locationId);
  if (!context || (context.chatAvailable && request.snapshotId && context.snapshotId !== request.snapshotId)) return null;
  if (!context.chatAvailable) return "unavailable";
  return composeAnswer(context, request);
}
