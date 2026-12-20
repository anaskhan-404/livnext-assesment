import type { PoolClient } from "pg";
import { agentProfileSchema } from "../../lib/contracts";

export async function readAgentProfile(client: PoolClient, tenantId: string, businessId: string) {
  const result = await client.query<{ profile: unknown; version: number }>(
    `SELECT profile, version FROM livnext.agent_profile_versions WHERE tenant_id = $1 AND business_id = $2
     ORDER BY version DESC LIMIT 1`,
    [tenantId, businessId],
  );
  const row = result.rows[0];
  return row ? { profile: agentProfileSchema.parse(row.profile), version: row.version } : null;
}
