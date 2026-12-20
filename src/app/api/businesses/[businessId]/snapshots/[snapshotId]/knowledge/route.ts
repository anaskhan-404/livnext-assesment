import type { NextRequest } from "next/server";
import { getKnowledgeDocument } from "@/server/db/repository";
import { handleRequest, notFound, validateId } from "@/server/http";
import { requireTenant } from "@/server/session";

export function GET(request: NextRequest, context: { params: Promise<{ businessId: string; snapshotId: string }> }) {
  return handleRequest(async () => {
    const tenantId = await requireTenant(request);
    const params = await context.params;
    const snapshotId = validateId(params.snapshotId);
    const document = await getKnowledgeDocument(tenantId, validateId(params.businessId), snapshotId);
    if (!document) throw notFound();
    return new Response(document, {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "text/markdown; charset=utf-8",
        "Content-Disposition": `attachment; filename="livnext-knowledge-${snapshotId}.md"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
