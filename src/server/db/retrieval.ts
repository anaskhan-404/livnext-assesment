import type { PoolClient } from "pg";
import { citationSchema, publishedClaimSchema, type Citation, type ResearchRunStatus } from "../../lib/contracts";
import { tenantTransaction } from "./connection";
import { readAgentProfile } from "./profile";
import type { ChatContext } from "./types";

type Snapshot = NonNullable<ResearchRunStatus["snapshot"]>;

interface SnapshotRow {
  id: string;
  business_name: string;
  location_id: string | null;
  location_name: string | null;
  published_at: Date;
  chat_available: boolean;
  pdf_status: Snapshot["pdfStatus"];
}

interface SourceRow {
  source_id: string;
  url: string;
  title: string;
  source_kind: string;
  observed_at: Date | null;
  retrieved_at: Date;
}

function toCitation(row: SourceRow): Citation {
  return citationSchema.parse({
    sourceId: row.source_id,
    url: row.url,
    title: row.title,
    kind: row.source_kind,
    observedAt: row.observed_at?.toISOString() ?? null,
    retrievedAt: row.retrieved_at.toISOString(),
  });
}

const snapshotFields = `s.*, l.name AS location_name FROM livnext.snapshots AS s
  LEFT JOIN livnext.locations AS l ON (l.tenant_id, l.business_id, l.id) = (s.tenant_id, s.business_id, s.location_id)`;
const sourceFields = "s.id AS source_id, s.url, s.title, s.kind AS source_kind, s.observed_at, s.retrieved_at";

const searchStopWords = new Set([
  "about", "and", "any", "are", "been", "business", "can", "could", "does", "for", "from", "have", "how",
  "its", "not", "or", "please", "some", "tell", "than", "that", "the", "their", "there", "these", "they",
  "this", "was", "were", "what", "when", "where", "which", "who", "will", "with", "would", "you", "your",
]);

function searchText(message: string) {
  const words = message.normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter((word) => word.length >= 2 && word.length <= 40 && !searchStopWords.has(word)))]
    .slice(0, 24).join(" OR ");
}

async function listClaims(client: PoolClient, scope: string[], use: "display" | "chat" | "export" = "display") {
  const result = await client.query<SourceRow & { id: string; kind: string; statement: string; status: string }>(
    `SELECT c.id, c.kind, c.statement, c.status, ${sourceFields}
     FROM livnext.claims AS c
     JOIN livnext.claim_evidence AS ce
       ON (ce.tenant_id, ce.business_id, ce.snapshot_id, ce.claim_id) = (c.tenant_id, c.business_id, c.snapshot_id, c.id)
     JOIN livnext.evidence AS e
       ON (e.tenant_id, e.business_id, e.snapshot_id, e.id) = (ce.tenant_id, ce.business_id, ce.snapshot_id, ce.evidence_id)
     JOIN livnext.sources AS s
       ON (s.tenant_id, s.business_id, s.snapshot_id, s.id) = (e.tenant_id, e.business_id, e.snapshot_id, e.source_id)
     WHERE c.tenant_id = $1 AND c.business_id = $2 AND c.snapshot_id = $3
       AND e.display_allowed AND e.retain_allowed AND ($4::text <> 'chat' OR e.process_allowed)
       AND ($4::text <> 'export' OR NOT EXISTS (
         SELECT 1 FROM livnext.claim_evidence AS linked
         JOIN livnext.evidence AS item ON (item.tenant_id, item.business_id, item.snapshot_id, item.id) =
           (linked.tenant_id, linked.business_id, linked.snapshot_id, linked.evidence_id)
         WHERE (linked.tenant_id, linked.business_id, linked.snapshot_id, linked.claim_id) =
           (c.tenant_id, c.business_id, c.snapshot_id, c.id)
         AND NOT (item.display_allowed AND item.retain_allowed AND item.process_allowed AND item.export_allowed AND item.index_allowed)
       ))
     ORDER BY c.ordinal, s.id`,
    [...scope, use],
  );
  type ClaimWithSources = { id: string; kind: string; statement: string; status: string; citations: Citation[] };
  const claims = new Map<string, ClaimWithSources>();
  for (const row of result.rows) {
    const claim: ClaimWithSources = claims.get(row.id) ??
      { id: row.id, kind: row.kind, statement: row.statement, status: row.status, citations: [] };
    if (!claim.citations.some((citation) => citation.sourceId === row.source_id)) claim.citations.push(toCitation(row));
    claims.set(row.id, claim);
  }
  return [...claims.values()].map((claim) => publishedClaimSchema.parse(claim));
}

async function listPassages(client: PoolClient, scope: string[], queries: string[]) {
  if (!queries.length) return [];
  const result = await client.query<SourceRow & { attributed_text: string; claim_ids: string[] }>(
    `WITH search_queries AS (
       SELECT priority, websearch_to_tsquery('simple', text) AS exact,
         websearch_to_tsquery('english', text) AS stemmed
       FROM unnest($4::text[]) WITH ORDINALITY AS input(text, priority)
     )
     SELECT e.attributed_text, linked.claim_ids, ${sourceFields}
     FROM livnext.passages AS p
     JOIN livnext.evidence AS e
       ON (e.tenant_id, e.business_id, e.snapshot_id, e.id) = (p.tenant_id, p.business_id, p.snapshot_id, p.evidence_id)
     JOIN livnext.sources AS s
       ON (s.tenant_id, s.business_id, s.snapshot_id, s.id) = (e.tenant_id, e.business_id, e.snapshot_id, e.source_id)
     JOIN LATERAL (
       SELECT array_agg(ce.claim_id ORDER BY ce.claim_id) AS claim_ids
       FROM livnext.claim_evidence AS ce
       WHERE (ce.tenant_id, ce.business_id, ce.snapshot_id, ce.evidence_id) =
         (p.tenant_id, p.business_id, p.snapshot_id, p.evidence_id)
     ) AS linked ON linked.claim_ids IS NOT NULL
     CROSS JOIN LATERAL (SELECT to_tsvector('english', e.attributed_text) AS terms) AS english
     JOIN LATERAL (
       SELECT q.priority, 2 * ts_rank(p.search_terms, q.exact, 32) + ts_rank(english.terms, q.stemmed, 32) AS score
       FROM search_queries AS q
       WHERE p.search_terms @@ q.exact OR english.terms @@ q.stemmed
       ORDER BY q.priority
       LIMIT 1
     ) AS ranked ON true
     WHERE p.tenant_id = $1 AND p.business_id = $2 AND p.snapshot_id = $3
       AND e.display_allowed AND e.retain_allowed AND e.process_allowed AND e.index_allowed
     ORDER BY ranked.priority, ranked.score DESC, p.evidence_id
     LIMIT 8`,
    [...scope, queries],
  );
  return result.rows.map((row) => ({ text: row.attributed_text, citation: toCitation(row), claimIds: row.claim_ids }));
}

export async function getSnapshotForRun(
  client: PoolClient, tenantId: string, businessId: string, runId: string,
): Promise<Snapshot | null> {
  const result = await client.query<SnapshotRow>(
    `SELECT ${snapshotFields} WHERE s.tenant_id = $1 AND s.business_id = $2 AND s.run_id = $3`,
    [tenantId, businessId, runId],
  );
  const snapshot = result.rows[0];
  if (!snapshot) return null;
  const claims = await listClaims(client, [tenantId, businessId, snapshot.id]);
  const citations = [...new Map(claims.flatMap((claim) => claim.citations)
    .map((citation) => [citation.sourceId, citation])).values()];
  return {
    snapshotId: snapshot.id,
    businessName: snapshot.business_name,
    locationName: snapshot.location_name,
    locationId: snapshot.location_id,
    publishedAt: snapshot.published_at.toISOString(),
    claims,
    citations,
    chatAvailable: snapshot.chat_available,
    pdfStatus: snapshot.pdf_status,
  };
}

export async function retrieveChatContext(
  tenantId: string, businessId: string, message: string, snapshotId?: string, locationId?: string,
  previousQuestions: readonly string[] = [],
): Promise<ChatContext | null> {
  return tenantTransaction(tenantId, async (client) => {
    const business = await client.query<{ current_snapshot_id: string | null }>(
      "SELECT current_snapshot_id FROM livnext.businesses WHERE tenant_id = $1 AND id = $2", [tenantId, businessId],
    );
    if (!business.rows[0]) return null;
    const selected = snapshotId ?? business.rows[0].current_snapshot_id;
    if (!selected) return locationId ? null : { chatAvailable: false };
    const scope = [tenantId, businessId, selected];
    const result = await client.query<SnapshotRow>(
      `SELECT ${snapshotFields} WHERE s.tenant_id = $1 AND s.business_id = $2 AND s.id = $3
        AND ($4::uuid IS NULL OR s.location_id = $4)`,
      [...scope, locationId ?? null],
    );
    const snapshot = result.rows[0];
    if (!snapshot) return null;
    if (!snapshot.chat_available) return { chatAvailable: false };
    const profile = await readAgentProfile(client, tenantId, businessId);
    if (!profile) return { chatAvailable: false };
    const queries = [message, ...previousQuestions.slice(-3).reverse()].map(searchText).filter(Boolean);
    const claims = await listClaims(client, scope, "chat");
    const passages = await listPassages(client, scope, queries);
    return {
      chatAvailable: true,
      snapshotId: snapshot.id,
      businessName: snapshot.business_name,
      locationName: snapshot.location_name,
      locationId: snapshot.location_id,
      profile: profile.profile,
      profileVersion: profile.version,
      claims,
      passages,
    };
  }, "app", true);
}

function markdownText(value: string) {
  return value.replace(/\s+/g, " ").trim().replace(/[\\`*_{}\[\]()#+.!|<>]/g, "\\$&");
}

export async function getKnowledgeDocument(tenantId: string, businessId: string, snapshotId: string) {
  return tenantTransaction(tenantId, async (client) => {
    const scope = [tenantId, businessId, snapshotId];
    const result = await client.query<Pick<SnapshotRow, "published_at">>(
      "SELECT published_at FROM livnext.snapshots WHERE tenant_id = $1 AND business_id = $2 AND id = $3", scope,
    );
    const snapshot = result.rows[0];
    if (!snapshot) return null;
    const claims = await listClaims(client, scope, "export");
    if (!claims.length) return null;
    const citations = new Map<string, { citation: Citation; number: number }>();
    const lines = ["# Business knowledge", "", `Revision ${snapshotId}`,
      `Published ${snapshot.published_at.toISOString()}`, "", "## Cited findings", ""];
    for (const claim of claims) {
      const numbers = claim.citations.map((citation) => {
        const entry = citations.get(citation.sourceId) ?? { citation, number: citations.size + 1 };
        citations.set(citation.sourceId, entry);
        return `[${entry.number}]`;
      });
      const conflict = claim.status === "conflicting" ? " (unresolved conflict)" : "";
      lines.push(`- **${markdownText(claim.kind)}${conflict}** — ${markdownText(claim.statement)} ${numbers.join(" ")}`);
    }
    lines.push("", "## Sources", "");
    for (const { citation, number } of citations.values()) {
      const url = citation.url.replaceAll("<", "%3C").replaceAll(">", "%3E");
      const observed = citation.observedAt ? `, observed ${citation.observedAt.slice(0, 10)}` : "";
      lines.push(`${number}. [${markdownText(citation.title)}](<${url}>) (${citation.kind}, retrieved ${citation.retrievedAt.slice(0, 10)}${observed})`);
    }
    return lines.join("\n") + "\n";
  }, "app", true);
}

type Report = { status: "pending" | "failed" } | { status: "ready"; bytes: Buffer };

export async function getReport(tenantId: string, businessId: string, snapshotId: string): Promise<Report | null> {
  return tenantTransaction(tenantId, async (client) => {
    const result = await client.query<{ pdf_status: Snapshot["pdfStatus"]; contents: Buffer | null }>(
      `SELECT s.pdf_status, a.contents FROM livnext.snapshots AS s
       LEFT JOIN livnext.artifacts AS a
         ON (a.tenant_id, a.business_id, a.snapshot_id) = (s.tenant_id, s.business_id, s.id) AND a.kind = 'pdf'
       WHERE s.tenant_id = $1 AND s.business_id = $2 AND s.id = $3`,
      [tenantId, businessId, snapshotId],
    );
    const row = result.rows[0];
    if (!row) return null;
    if (row.pdf_status === "ready" && row.contents) return { status: "ready", bytes: row.contents };
    return { status: row.pdf_status === "ready" ? "failed" : row.pdf_status };
  });
}
