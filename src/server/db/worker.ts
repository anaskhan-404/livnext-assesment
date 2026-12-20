import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { connectorOutcomeSchema, type ConnectorOutcome } from "../../lib/contracts";
import { getPool, tenantTransaction } from "./connection";
import { claimedJobSchema, coverageSchema, type ClaimedJob, type Coverage } from "./types";

const leaseInterval = "15 seconds";

export async function listQueuedTenants(): Promise<string[]> {
  const result = await getPool("worker").query<{ tenant_id: string }>(
    "SELECT tenant_id FROM livnext.queued_tenants()",
  );
  return result.rows.map((row) => row.tenant_id);
}

export async function claimJob(tenantId: string, runId?: string): Promise<ClaimedJob | null> {
  return tenantTransaction(tenantId, async (client) => {
    const pending = await client.query<{
      run_id: string;
      business_id: string;
      accepted_at: Date;
      deadline_at: Date;
      website_url: string;
      business_name_hint: string | null;
      location_hint: string | null;
    }>(
      `SELECT j.run_id, j.business_id, r.accepted_at, r.deadline_at,
              r.website_url, r.business_name_hint, r.location_hint
       FROM livnext.jobs AS j
       JOIN livnext.research_runs AS r
         ON (r.tenant_id, r.business_id, r.id) = (j.tenant_id, j.business_id, j.run_id)
       JOIN livnext.businesses AS b ON (b.tenant_id, b.id) = (j.tenant_id, j.business_id)
       WHERE j.tenant_id = $1 AND ($2::uuid IS NULL OR j.run_id = $2)
         AND j.finished_at IS NULL AND r.status IN ('queued', 'running')
         AND b.current_run_id = j.run_id AND r.deadline_at > clock_timestamp()
         AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= clock_timestamp())
       ORDER BY j.enqueued_at, j.run_id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`,
      [tenantId, runId ?? null],
    );
    const job = pending.rows[0];
    if (!job) return null;
    const updatedRun = await client.query<{ generation: number }>(
      `UPDATE livnext.research_runs SET generation = generation + 1, status = 'running',
         official = '{"status":"running","evidenceCount":0}', external = '{"status":"running","evidenceCount":0}'
       WHERE tenant_id = $1 AND business_id = $2 AND id = $3 AND deadline_at > clock_timestamp()
       RETURNING generation`,
      [tenantId, job.business_id, job.run_id],
    );
    if (!updatedRun.rows[0]) return null;
    const leaseToken = randomUUID();
    const lease = await client.query<{ lease_expires_at: Date }>(
      `UPDATE livnext.jobs SET lease_token = $4,
         lease_expires_at = least(deadline_at, clock_timestamp() + $5::interval)
       WHERE tenant_id = $1 AND business_id = $2 AND run_id = $3 RETURNING lease_expires_at`,
      [tenantId, job.business_id, job.run_id, leaseToken, leaseInterval],
    );
    return claimedJobSchema.parse({
      tenantId,
      runId: job.run_id,
      businessId: job.business_id,
      leaseToken,
      generation: updatedRun.rows[0].generation,
      leaseExpiresAt: lease.rows[0].lease_expires_at.toISOString(),
      acceptedAt: job.accepted_at.toISOString(),
      deadlineAt: job.deadline_at.toISOString(),
      websiteUrl: job.website_url,
      businessNameHint: job.business_name_hint ?? undefined,
      locationHint: job.location_hint ?? undefined,
    });
  }, "worker");
}

export function jobScope(job: ClaimedJob) {
  return [job.tenantId, job.businessId, job.runId, job.leaseToken, job.generation];
}

const fenceSql = `j.tenant_id = $1 AND j.business_id = $2 AND j.run_id = $3 AND j.lease_token = $4
  AND j.finished_at IS NULL AND j.lease_expires_at > clock_timestamp()
  AND (r.tenant_id, r.business_id, r.id) = (j.tenant_id, j.business_id, j.run_id)
  AND r.generation = $5 AND r.status = 'running' AND r.deadline_at > clock_timestamp()
  AND (b.tenant_id, b.id, b.current_run_id) = (r.tenant_id, r.business_id, r.id)`;

export async function lockActiveJob(client: PoolClient, job: ClaimedJob) {
  const locked = await client.query(
    `SELECT j.run_id FROM livnext.jobs AS j, livnext.research_runs AS r, livnext.businesses AS b
     WHERE ${fenceSql} FOR UPDATE OF j`,
    jobScope(job),
  );
  return Boolean(locked.rowCount);
}

export async function renewLease(job: ClaimedJob): Promise<boolean> {
  return tenantTransaction(job.tenantId, async (client) => {
    const renewed = await client.query(
      `UPDATE livnext.jobs AS j SET lease_expires_at = least(j.deadline_at, clock_timestamp() + $6::interval)
       FROM livnext.research_runs AS r, livnext.businesses AS b WHERE ${fenceSql}`,
      [...jobScope(job), leaseInterval],
    );
    return Boolean(renewed.rowCount);
  }, "worker");
}

export async function updateConnector(
  job: ClaimedJob, connector: "official" | "external", outcome: ConnectorOutcome,
): Promise<boolean> {
  const parsed = connectorOutcomeSchema.parse(outcome);
  const column = connector === "official" ? "official" : "external";
  return tenantTransaction(job.tenantId, async (client) => {
    if (!await lockActiveJob(client, job)) return false;
    const updated = await client.query(
      `UPDATE livnext.research_runs AS r SET ${column} = $6
       FROM livnext.jobs AS j, livnext.businesses AS b WHERE ${fenceSql}`,
      [...jobScope(job), parsed],
    );
    return Boolean(updated.rowCount);
  }, "worker");
}

export async function settleJob(
  client: PoolClient, job: ClaimedJob, status: "ready" | "partial" | "needs_input" | "failed", coverage: Coverage,
) {
  const publicationCutoff = status === "ready" || status === "partial"
    ? "AND clock_timestamp() < least(r.deadline_at, r.accepted_at + interval '56 seconds')"
    : "";
  const result = await client.query(
    `UPDATE livnext.research_runs AS r SET status = $6, coverage = $7
     FROM livnext.jobs AS j, livnext.businesses AS b WHERE ${fenceSql} ${publicationCutoff}`,
    [...jobScope(job), status, coverage],
  );
  if (!result.rowCount) return false;
  await client.query(
    `UPDATE livnext.jobs SET finished_at = clock_timestamp()
     WHERE tenant_id = $1 AND business_id = $2 AND run_id = $3`,
    [job.tenantId, job.businessId, job.runId],
  );
  return true;
}

export async function finishJob(job: ClaimedJob, status: "needs_input" | "failed", coverage: Coverage) {
  return tenantTransaction(job.tenantId, async (client) => {
    if (!await lockActiveJob(client, job)) return false;
    return settleJob(client, job, status, coverageSchema.parse(coverage));
  }, "worker");
}
