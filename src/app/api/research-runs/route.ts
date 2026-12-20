import type { NextRequest } from "next/server";
import { z } from "zod";
import { researchAdmissionSchema, researchRequestSchema } from "@/lib/contracts";
import { admitResearchRun, AdmissionLimitError, IdempotencyConflictError, listRuns } from "@/server/db/repository";
import { handleRequest, HttpError, privateJson, requestJson, requireSameOrigin, validate } from "@/server/http";
import { requireTenant } from "@/server/session";

const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9._~-]{8,128}$/, {
  message: "Send an Idempotency-Key with 8 to 128 URL-safe characters.",
});

export function GET(request: NextRequest) {
  return handleRequest(async () => {
    const tenantId = await requireTenant(request);
    const runs = z.array(researchAdmissionSchema).parse(await listRuns(tenantId));
    return privateJson({ runs });
  });
}

export function POST(request: NextRequest) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const tenantId = await requireTenant(request);
    const idempotencyKey = validate(idempotencyKeySchema, request.headers.get("idempotency-key") ?? "");
    const input = validate(researchRequestSchema, await requestJson(request));
    try {
      const run = await admitResearchRun(tenantId, input, idempotencyKey);
      return privateJson(researchAdmissionSchema.parse(run), 202);
    } catch (error) {
      if (error instanceof IdempotencyConflictError) {
        throw new HttpError(409, "idempotency_conflict", "This idempotency key has already been used for a different request.");
      }
      if (error instanceof AdmissionLimitError) {
        throw new HttpError(429, "admission_limit", "Too many research runs are active. Try again shortly.", true, {
          "Retry-After": String(error.retryAfter),
        });
      }
      throw error;
    }
  });
}
