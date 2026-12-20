import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { getReport } from "@/server/db/repository";
import { handleRequest, notFound, privateJson, validateId } from "@/server/http";
import { requireTenant } from "@/server/session";

export function GET(request: NextRequest, context: { params: Promise<{ businessId: string; snapshotId: string }> }) {
  return handleRequest(async () => {
    const tenantId = await requireTenant(request);
    const params = await context.params;
    const report = await getReport(tenantId, validateId(params.businessId), validateId(params.snapshotId));
    if (!report) throw notFound();
    if (report.status !== "ready") {
      return privateJson({
        reportStatus: report.status,
        error: { code: "report_unavailable", message: "The PDF is not available for this revision yet.", requestId: randomUUID(), retryable: true },
      }, 409);
    }
    return new Response(new Uint8Array(report.bytes), {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="livnext-knowledge-${params.snapshotId}.pdf"`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
