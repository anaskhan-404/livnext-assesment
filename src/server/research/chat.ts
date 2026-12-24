import { chatRequestSchema, type ChatRequest, type ChatResult } from "../../lib/contracts";
import { getReport, retrieveChatContext } from "../db/repository";
import { findChatReports } from "../db/chat-search";
import type { WorkspaceChatRequest, WorkspaceChatResult } from "../../lib/contracts";
import { composeAnswer } from "./answer";
import { generateChatAnswer } from "./chat-generation";

const activeByTenant = new Map<string, number>();
let activeGenerations = 0;

export async function answerChat(
  tenantId: string, businessId: string, input: ChatRequest, signal?: AbortSignal, includePdf = true,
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
    return await generateChatAnswer(context, request, {
      signal,
      loadPdf: async () => {
        if (!includePdf) return undefined;
        const report = await getReport(tenantId, businessId, context.snapshotId);
        return report?.status === "ready" ? report.bytes : undefined;
      },
    }) ?? fallback;
  } finally {
    activeGenerations--;
    const remaining = (activeByTenant.get(tenantId) ?? 1) - 1;
    if (remaining) activeByTenant.set(tenantId, remaining);
    else activeByTenant.delete(tenantId);
  }
}

export async function answerWorkspaceChat(
  tenantId: string, request: WorkspaceChatRequest, signal?: AbortSignal,
): Promise<WorkspaceChatResult> {
  const matches = await findChatReports(tenantId, request.message, request.contextSnapshotId);
  if (matches.length === 0) {
    return { kind: "clarification", message: "I couldn’t match that question to a saved report. Include the business name or website from your research." };
  }
  if (matches.length > 1) {
    const names = [...new Set(matches.map(({ businessName, locationName }) =>
      locationName ? `${businessName} (${locationName})` : businessName,
    ))];
    return { kind: "clarification", message: `Several saved reports match: ${names.join(", ")}. Include the business website or branch in your question.` };
  }

  const { businessId, snapshotId, businessName, locationName, publishedAt, downloadAvailable } = matches[0];
  const result = await answerChat(tenantId, businessId, {
    message: request.message, previousQuestions: request.previousQuestions, snapshotId,
  }, signal, false);
  if (!result || result === "unavailable") {
    return { kind: "clarification", message: "That report is no longer available for chat. Try another saved business." };
  }
  return {
    kind: "result", result,
    report: { businessId, businessName, locationName, publishedAt: publishedAt.toISOString(), downloadAvailable },
  };
}
