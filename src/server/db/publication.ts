import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Citation, PublishedClaim } from "../../lib/contracts";
import { tenantTransaction } from "./connection";
import { renderReport } from "./pdf";
import { publishRevisionSchema, type ClaimedJob, type PublishClaim, type PublishEvidence, type PublishRevision } from "./types";
import { finishJob, lockActiveJob, settleJob } from "./worker";

class PublicationFenceError extends Error {}

function cite(claim: PublishClaim, ledger: Map<string, PublishEvidence>) {
  const citations = new Map<string, Citation>();
  for (const evidenceId of claim.evidenceIds) {
    const entry = ledger.get(evidenceId);
    if (entry) {
      const { sourceId, url, title, kind, observedAt, retrievedAt } = entry.source;
      citations.set(sourceId, { sourceId, url, title, kind, observedAt, retrievedAt });
    }
  }
  const { id, kind, statement, status } = claim;
  return { id, kind, statement, status, citations: [...citations.values()] } satisfies PublishedClaim;
}

async function persistEvidence(client: PoolClient, scope: string[], evidence: PublishEvidence[]) {
  const sources = [...new Map(evidence.map((entry) => [entry.source.sourceId, entry.source])).values()];
  await client.query(
    `INSERT INTO livnext.sources (tenant_id, business_id, snapshot_id, id, url, title, kind, provider, observed_at, retrieved_at)
     SELECT $1, $2, $3, s."sourceId", s.url, s.title, s.kind, s.provider, s."observedAt", s."retrievedAt"
     FROM jsonb_to_recordset($4::jsonb) AS s(
       "sourceId" uuid, url text, title text, kind text, provider text, "observedAt" timestamptz, "retrievedAt" timestamptz
     )`,
    [...scope, JSON.stringify(sources)],
  );
  await client.query(
    `INSERT INTO livnext.evidence (
       tenant_id, business_id, snapshot_id, id, source_id, attributed_text,
       display_allowed, process_allowed, retain_allowed, export_allowed, index_allowed
     )
     SELECT $1, $2, $3, e.id, (e.source->>'sourceId')::uuid, e.text,
       (e.permissions->>'display')::boolean, (e.permissions->>'process')::boolean,
       (e.permissions->>'retain')::boolean, (e.permissions->>'export')::boolean, (e.permissions->>'index')::boolean
     FROM jsonb_to_recordset($4::jsonb) AS e(id uuid, source jsonb, text text, permissions jsonb)`,
    [...scope, JSON.stringify(evidence)],
  );
  await client.query(
    `INSERT INTO livnext.passages (tenant_id, business_id, snapshot_id, evidence_id, search_terms)
     SELECT tenant_id, business_id, snapshot_id, id, to_tsvector('simple', attributed_text)
     FROM livnext.evidence WHERE tenant_id = $1 AND business_id = $2 AND snapshot_id = $3
       AND index_allowed AND process_allowed AND display_allowed AND retain_allowed`,
    scope,
  );
}

async function persistClaims(client: PoolClient, scope: string[], claims: PublishClaim[]) {
  const rows = claims.map((claim, ordinal) => ({ ...claim, ordinal }));
  await client.query(
    `INSERT INTO livnext.claims (tenant_id, business_id, snapshot_id, id, ordinal, kind, statement, status)
     SELECT $1, $2, $3, c.id, c.ordinal, c.kind, c.statement, c.status
     FROM jsonb_to_recordset($4::jsonb) AS c(id uuid, ordinal int, kind text, statement text, status text)`,
    [...scope, JSON.stringify(rows)],
  );
  await client.query(
    `INSERT INTO livnext.claim_evidence (tenant_id, business_id, snapshot_id, claim_id, evidence_id)
     SELECT $1, $2, $3, c.id, e.evidence_id::uuid
     FROM jsonb_to_recordset($4::jsonb) AS c(id uuid, "evidenceIds" jsonb)
     CROSS JOIN LATERAL jsonb_array_elements_text(c."evidenceIds") AS e(evidence_id)`,
    [...scope, JSON.stringify(rows)],
  );
}

async function resolveLocation(client: PoolClient, job: ClaimedJob, name: string | null) {
  if (!name) return null;
  const normalized = name.normalize("NFKC").trim().toLowerCase();
  const scope = [job.tenantId, job.businessId, normalized];
  await client.query(
    `INSERT INTO livnext.locations (tenant_id, business_id, normalized_name, id, name)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (tenant_id, business_id, normalized_name) DO NOTHING`,
    [...scope, randomUUID(), name],
  );
  const result = await client.query<{ id: string }>(
    "SELECT id FROM livnext.locations WHERE tenant_id = $1 AND business_id = $2 AND normalized_name = $3",
    scope,
  );
  return result.rows[0].id;
}

const substantiveKinds = new Set(["services", "products", "hours", "pricing", "location", "description", "contact"]);

function containsName(text: string, name: string) {
  const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const normalized = normalize(name);
  return Boolean(normalized) && ` ${normalize(text)} `.includes(` ${normalized} `);
}

export async function publishJob(job: ClaimedJob, revision: PublishRevision) {
  const input = publishRevisionSchema.parse(revision);
  const ledger = new Map(input.evidence
    .filter((entry) => entry.permissions.retain && entry.permissions.display && entry.permissions.process)
    .map((entry) => [entry.id, entry]));
  const claims = [...new Map(input.claims
    .filter((claim) => claim.evidenceIds.every((id) => ledger.has(id)))
    .map((claim) => [claim.id, { ...claim, evidenceIds: [...new Set(claim.evidenceIds)] }])).values()];
  if (!claims.length) {
    return finishJob(job, "failed", {
      missing: [...input.coverage.missing, "publishable claims"],
      limitations: input.coverage.limitations,
    });
  }

  const referencedEvidence = new Set(claims.flatMap((claim) => claim.evidenceIds));
  const evidence = [...referencedEvidence].flatMap((id) => ledger.get(id) ?? []);
  const exportable = claims.filter((claim) => claim.evidenceIds.every((id) => ledger.get(id)?.permissions.export));
  const safeTitle = exportable.some((claim) => claim.kind === "identity" || claim.evidenceIds.some((id) => {
    const entry = ledger.get(id);
    return entry?.source.kind === "official" && containsName(entry.text, input.businessName);
  }));
  const safeLocation = safeTitle && exportable.some((claim) => claim.kind === "location");
  const acceptedSnapshot = await tenantTransaction(job.tenantId, async (client) => {
    if (!await lockActiveJob(client, job)) return null;
    const result = await client.query<{ published_at: Date }>("SELECT clock_timestamp() AS published_at");
    return result.rows[0].published_at;
  }, "worker");
  if (!acceptedSnapshot) return false;

  let report: Buffer | undefined;
  if (exportable.length) {
    try {
      report = await renderReport({
        businessName: safeTitle ? input.businessName : "Business research report",
        locationName: safeLocation ? input.locationName : null,
        publishedAt: acceptedSnapshot,
        claims: exportable.map((claim) => cite(claim, ledger)),
      });
    } catch {
      console.error("Research report rendering failed");
    }
  }

  const status = input.status === "ready" && input.chatAvailable && report &&
    claims.some((claim) => claim.status === "supported" && substantiveKinds.has(claim.kind)) ? "ready" : "partial";
  const coverage = { ...input.coverage, missing: [...input.coverage.missing] };
  if (!report && !coverage.missing.includes("pdf")) coverage.missing.push("pdf");
  if (!input.chatAvailable && !coverage.missing.includes("chat")) coverage.missing.push("chat");

  try {
    return await tenantTransaction(job.tenantId, async (client) => {
      const businessScope = [job.tenantId, job.businessId];
      await client.query("SELECT id FROM livnext.businesses WHERE tenant_id = $1 AND id = $2 FOR UPDATE", businessScope);
      if (!await lockActiveJob(client, job)) return false;
      const snapshotId = randomUUID();
      const scope = [...businessScope, snapshotId];
      const locationId = await resolveLocation(client, job, input.locationName);
      await client.query(
        `INSERT INTO livnext.snapshots (
           tenant_id, business_id, id, run_id, location_id, business_name, published_at, chat_available, pdf_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [...scope, job.runId, locationId, input.businessName, acceptedSnapshot, input.chatAvailable, report ? "ready" : "failed"],
      );
      await persistEvidence(client, scope, evidence);
      await persistClaims(client, scope, claims);
      if (report) {
        await client.query(
          "INSERT INTO livnext.artifacts (tenant_id, business_id, snapshot_id, kind, contents) VALUES ($1, $2, $3, 'pdf', $4)",
          [...scope, report],
        );
      }
      await client.query(
        "UPDATE livnext.businesses SET current_snapshot_id = $3 WHERE tenant_id = $1 AND id = $2",
        scope,
      );
      if (!await settleJob(client, job, status, coverage)) throw new PublicationFenceError();
      return true;
    }, "worker");
  } catch (error) {
    if (error instanceof PublicationFenceError) return false;
    throw error;
  }
}
