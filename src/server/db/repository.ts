import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  agentProfileSchema,
  connectorOutcomeSchema,
  defaultAgentProfile,
  researchAdmissionSchema,
  researchRunStatusSchema,
  type AgentProfile,
  type ConnectorOutcome,
  type ResearchAdmission,
  type ResearchRequest,
  type ResearchRunStatus,
} from "../../lib/contracts";
import { getPool, tenantTransaction } from "./connection";
import { getSnapshotForRun } from "./retrieval";
import { readAgentProfile } from "./profile";

export { getKnowledgeDocument, getReport, retrieveChatContext } from "./retrieval";
export { claimJob, finishJob, listQueuedTenants, renewLease, updateConnector } from "./worker";
export { publishJob } from "./publication";
export type { ChatContext, ClaimedJob, PublishClaim, PublishEvidence, PublishRevision } from "./types";

interface RunRow {
  id: string;
  business_id: string;
  website_url: string;
  business_name_hint: string | null;
  location_hint: string | null;
  accepted_at: Date;
  deadline_at: Date;
  status: ResearchAdmission["status"];
  expired: boolean;
  request_fingerprint: string;
  official: ConnectorOutcome;
  external: ConnectorOutcome;
  coverage: ResearchRunStatus["coverage"];
}

export class IdempotencyConflictError extends Error {
  constructor() {
    super("Idempotency key was used for a different research request");
  }
}

export class AdmissionLimitError extends Error {
  constructor(public readonly retryAfter: number) {
    super("Tenant research admission limit reached");
  }
}

export class ProfileVersionConflictError extends Error {
  constructor() {
    super("Agent profile version has changed");
  }
}

function toAdmission(row: RunRow): ResearchAdmission {
  return researchAdmissionSchema.parse({
    runId: row.id,
    businessId: row.business_id,
    websiteUrl: row.website_url,
    businessNameHint: row.business_name_hint,
    locationHint: row.location_hint,
    acceptedAt: row.accepted_at.toISOString(),
    deadlineAt: row.deadline_at.toISOString(),
    status: row.expired ? "failed" : row.status,
  });
}

const expiredSql = "(status IN ('queued', 'running') AND deadline_at <= clock_timestamp()) AS expired";

function fingerprint(input: ResearchRequest) {
  const profileFields = Object.entries(input.agentProfile ?? {}).sort(([left], [right]) => left.localeCompare(right));
  return createHash("sha256").update(JSON.stringify([
    input.websiteUrl, input.businessNameHint ?? null, input.locationHint ?? null, profileFields,
  ])).digest("hex");
}

export async function findSessionTenant(tokenHash: string) {
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) return null;
  const result = await getPool().query<{ tenant_id: string; principal_id: string }>(
    "SELECT tenant_id, principal_id FROM livnext.lookup_session($1)", [tokenHash],
  );
  const row = result.rows[0];
  return row ? { tenantId: row.tenant_id, principalId: row.principal_id } : null;
}

export async function admitResearchRun(tenantId: string, input: ResearchRequest, idempotencyKey: string) {
  return tenantTransaction(tenantId, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [tenantId]);
    const requestFingerprint = fingerprint(input);
    const replay = await client.query<RunRow>(
      `SELECT *, ${expiredSql} FROM livnext.research_runs WHERE tenant_id = $1 AND idempotency_key = $2`,
      [tenantId, idempotencyKey],
    );
    if (replay.rows[0]) {
      if (replay.rows[0].request_fingerprint !== requestFingerprint) throw new IdempotencyConflictError();
      return toAdmission(replay.rows[0]);
    }

    const scopeKey = (input.locationHint ?? "").normalize("NFKC").trim().toLowerCase();
    await client.query(
      `INSERT INTO livnext.businesses (tenant_id, id, website_url, scope_key)
       VALUES ($1, $2, $3, $4) ON CONFLICT (tenant_id, website_url, scope_key) DO NOTHING`,
      [tenantId, randomUUID(), input.websiteUrl, scopeKey],
    );
    const business = await client.query<{ id: string; current_run_id: string | null }>(
      `SELECT id, current_run_id FROM livnext.businesses
       WHERE tenant_id = $1 AND website_url = $2 AND scope_key = $3 FOR UPDATE`,
      [tenantId, input.websiteUrl, scopeKey],
    );
    const { id: businessId, current_run_id: previousRunId } = business.rows[0];
    const active = await client.query<{ count: number; retry_after: number | null }>(
      `SELECT count(*)::int AS count,
         greatest(1, ceil(extract(epoch FROM (min(deadline_at) - clock_timestamp()))))::int AS retry_after
       FROM livnext.research_runs
       WHERE tenant_id = $1 AND status IN ('queued', 'running') AND deadline_at > clock_timestamp()
         AND id IS DISTINCT FROM $2::uuid`,
      [tenantId, previousRunId],
    );
    const { count, retry_after: retryAfter } = active.rows[0];
    if (count >= 5) throw new AdmissionLimitError(retryAfter ?? 1);

    const profile = await readAgentProfile(client, tenantId, businessId);
    if (!profile || Object.keys(input.agentProfile ?? {}).length) {
      await insertProfile(client, tenantId, businessId, (profile?.version ?? 0) + 1,
        agentProfileSchema.parse({ ...(profile?.profile ?? defaultAgentProfile), ...input.agentProfile }));
    }

    if (previousRunId) {
      await client.query(
        `UPDATE livnext.jobs AS j SET finished_at = clock_timestamp()
         WHERE j.tenant_id = $1 AND j.business_id = $2 AND j.run_id = $3 AND j.finished_at IS NULL
           AND EXISTS (
             SELECT 1 FROM livnext.research_runs AS r WHERE r.tenant_id = j.tenant_id
               AND r.business_id = j.business_id AND r.id = j.run_id AND r.status IN ('queued', 'running')
           )`,
        [tenantId, businessId, previousRunId],
      );
      await client.query(
        `UPDATE livnext.research_runs SET status = 'failed',
           coverage = '{"missing":["research"],"limitations":["A newer research run was started."]}'
         WHERE tenant_id = $1 AND business_id = $2 AND id = $3 AND status IN ('queued', 'running')
           AND deadline_at > clock_timestamp()`,
        [tenantId, businessId, previousRunId],
      );
    }

    const result = await client.query<RunRow>(
      `WITH admission AS (SELECT clock_timestamp() AS accepted_at)
       INSERT INTO livnext.research_runs (
         tenant_id, business_id, id, idempotency_key, request_fingerprint, website_url,
         business_name_hint, location_hint, accepted_at, deadline_at
       )
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, accepted_at, accepted_at + interval '60 seconds'
       FROM admission RETURNING *, false AS expired`,
      [tenantId, businessId, randomUUID(), idempotencyKey, requestFingerprint,
        input.websiteUrl, input.businessNameHint ?? null, input.locationHint ?? null],
    );
    const run = result.rows[0];
    await client.query(
      `INSERT INTO livnext.jobs (tenant_id, business_id, run_id, enqueued_at, deadline_at)
       SELECT tenant_id, business_id, id, accepted_at, deadline_at
       FROM livnext.research_runs WHERE tenant_id = $1 AND business_id = $2 AND id = $3`,
      [tenantId, businessId, run.id],
    );
    await client.query(
      "UPDATE livnext.businesses SET current_run_id = $3 WHERE tenant_id = $1 AND id = $2",
      [tenantId, businessId, run.id],
    );
    return toAdmission(run);
  });
}

export async function listRuns(tenantId: string): Promise<ResearchAdmission[]> {
  return tenantTransaction(tenantId, async (client) => {
    const result = await client.query<RunRow>(
      `SELECT *, ${expiredSql} FROM livnext.research_runs
       WHERE tenant_id = $1 ORDER BY accepted_at DESC, id DESC LIMIT 50`,
      [tenantId],
    );
    return result.rows.map(toAdmission);
  });
}

function expireConnector(outcome: ConnectorOutcome): ConnectorOutcome {
  if (outcome.status !== "pending" && outcome.status !== "running") return outcome;
  return { status: "timed_out", evidenceCount: outcome.evidenceCount, reasonCode: "deadline_elapsed" };
}

export async function getRunStatus(tenantId: string, runId: string): Promise<ResearchRunStatus | null> {
  return tenantTransaction(tenantId, async (client) => {
    const result = await client.query<RunRow>(
      `SELECT *, ${expiredSql} FROM livnext.research_runs WHERE tenant_id = $1 AND id = $2`,
      [tenantId, runId],
    );
    const run = result.rows[0];
    if (!run) return null;
    const official = connectorOutcomeSchema.parse(run.official);
    const external = connectorOutcomeSchema.parse(run.external);
    const profile = await readAgentProfile(client, tenantId, run.business_id);
    // Publication commits the snapshot and terminal state in one transaction.
    const snapshot = run.status === "ready" || run.status === "partial"
      ? await getSnapshotForRun(client, tenantId, run.business_id, runId)
      : null;
    return researchRunStatusSchema.parse({
      ...toAdmission(run),
      connectors: {
        official: run.expired ? expireConnector(official) : official,
        external: run.expired ? expireConnector(external) : external,
      },
      coverage: run.expired
        ? { missing: [...new Set([...run.coverage.missing, "research"])],
            limitations: [...run.coverage.limitations, run.status === "queued"
              ? "The research worker did not pick up this run. Check that the worker is running, then retry."
              : "The research deadline elapsed. Start a new run to retry."] }
        : run.coverage,
      snapshot: snapshot ?? undefined,
      agentProfile: profile,
    });
  }, "app", true);
}

async function insertProfile(
  client: PoolClient, tenantId: string, businessId: string, version: number, profile: AgentProfile,
) {
  await client.query(
    "INSERT INTO livnext.agent_profile_versions (tenant_id, business_id, version, profile) VALUES ($1, $2, $3, $4)",
    [tenantId, businessId, version, profile],
  );
  return { profile, version };
}

export async function updateAgentProfile(
  tenantId: string, businessId: string, patch: Partial<AgentProfile>, expectedVersion: number,
) {
  return tenantTransaction(tenantId, async (client) => {
    await client.query("SELECT id FROM livnext.businesses WHERE tenant_id = $1 AND id = $2 FOR UPDATE",
      [tenantId, businessId]);
    const current = await readAgentProfile(client, tenantId, businessId);
    if (!current) return null;
    if (current.version !== expectedVersion) throw new ProfileVersionConflictError();
    return insertProfile(client, tenantId, businessId, current.version + 1,
      agentProfileSchema.parse({ ...current.profile, ...patch }));
  });
}
