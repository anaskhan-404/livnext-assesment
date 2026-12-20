import type { NextRequest } from "next/server";
import { agentProfilePatchSchema } from "@/lib/contracts";
import { ProfileVersionConflictError, updateAgentProfile } from "@/server/db/repository";
import { handleRequest, HttpError, notFound, privateJson, requestJson, requireSameOrigin, validate, validateId } from "@/server/http";
import { requireTenant } from "@/server/session";

export function PATCH(request: NextRequest, context: { params: Promise<{ businessId: string }> }) {
  return handleRequest(async () => {
    requireSameOrigin(request);
    const tenantId = await requireTenant(request);
    const businessId = validateId((await context.params).businessId);
    const { expectedVersion, ...patch } = validate(agentProfilePatchSchema, await requestJson(request));
    try {
      const profile = await updateAgentProfile(tenantId, businessId, patch, expectedVersion);
      if (!profile) throw notFound();
      return privateJson(profile);
    } catch (error) {
      if (error instanceof ProfileVersionConflictError) {
        throw new HttpError(409, "profile_version_conflict", "This profile changed. Reload it before saving again.", true);
      }
      throw error;
    }
  });
}
