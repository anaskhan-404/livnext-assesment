import type { NextRequest } from "next/server";
import { researchRunStatusSchema } from "@/lib/contracts";
import { getRunStatus } from "@/server/db/repository";
import { handleRequest, notFound, privateJson, validateId } from "@/server/http";
import { requireTenant } from "@/server/session";

export function GET(request: NextRequest, context: { params: Promise<{ runId: string }> }) {
  return handleRequest(async () => {
    const tenantId = await requireTenant(request);
    const runId = validateId((await context.params).runId);
    const run = await getRunStatus(tenantId, runId);
    if (!run) throw notFound();
    return privateJson(researchRunStatusSchema.parse(run));
  });
}
