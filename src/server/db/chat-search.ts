import { tenantTransaction } from "./connection";

interface ReportMatch {
  businessId: string;
  snapshotId: string;
  businessName: string;
  locationName: string | null;
  publishedAt: Date;
  downloadAvailable: boolean;
}

function normalizeQuery(value: string) {
  return ` ${value.normalize("NFKC").toLowerCase().replace(/['’]/gu, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

export async function findChatReports(tenantId: string, message: string, contextSnapshotId?: string) {
  return tenantTransaction(tenantId, async (client) => {
    const matches = await client.query<ReportMatch>(
      `WITH candidates AS (
         SELECT s.business_id, s.id, s.business_name, s.location_id, l.name AS location_name,
           s.published_at, s.pdf_status,
           CASE
             WHEN (length(aliases.name_alias) >= 2 AND strpos($2, ' ' || aliases.name_alias || ' ') > 0) OR
                  (aliases.domain_alias <> '' AND strpos($2, ' ' || aliases.domain_alias || ' ') > 0) OR
                  (length(aliases.host_label) >= 4 AND aliases.host_label NOT IN ('sites', 'github', 'linktr', 'medium')
                    AND strpos($2, ' ' || aliases.host_label || ' ') > 0) THEN 2
             WHEN length(short.name) >= 4 AND short.name NOT IN ('about', 'company', 'global', 'international', 'national', 'online', 'tell', 'what')
               AND strpos($2, ' ' || short.name || ' ') > 0 THEN 1
             ELSE 0
           END AS match_strength,
           aliases.location_alias <> '' AND strpos($2, ' ' || aliases.location_alias || ' ') > 0 AS location_match
         FROM livnext.snapshots AS s
         JOIN livnext.businesses AS b ON (b.tenant_id, b.id) = (s.tenant_id, s.business_id)
         LEFT JOIN livnext.locations AS l ON (l.tenant_id, l.business_id, l.id) = (s.tenant_id, s.business_id, s.location_id)
         CROSS JOIN LATERAL (
           SELECT regexp_replace(lower(substring(b.website_url from '^https?://([^/:?#]+)')), '^www[.]', '') AS host
         ) AS website
         CROSS JOIN LATERAL (
           SELECT trim(regexp_replace(lower(translate(normalize(s.business_name, NFKC), $chars$'’$chars$, '')), '[^[:alnum:]]+', ' ', 'g')) AS name_alias,
             trim(regexp_replace(lower(coalesce(l.name, '')), '[^[:alnum:]]+', ' ', 'g')) AS location_alias,
             trim(regexp_replace(website.host, '[^[:alnum:]]+', ' ', 'g')) AS domain_alias,
             split_part(website.host, '.', 1) AS host_label
         ) AS aliases
         CROSS JOIN LATERAL (SELECT split_part(aliases.name_alias, ' ', 1) AS name) AS short
         WHERE s.tenant_id = $1 AND s.chat_available
       ), latest AS (
         SELECT DISTINCT ON (business_id, location_id) * FROM candidates
         WHERE match_strength > 0 AND match_strength = (SELECT max(match_strength) FROM candidates)
         ORDER BY business_id, location_id, published_at DESC, id DESC
       )
       SELECT business_id AS "businessId", id AS "snapshotId", business_name AS "businessName",
         location_name AS "locationName", published_at AS "publishedAt", pdf_status = 'ready' AS "downloadAvailable"
       FROM latest
       WHERE location_match OR (NOT EXISTS (SELECT 1 FROM latest AS branch WHERE branch.location_match
         AND lower(branch.business_name) = lower(latest.business_name)) AND (
         location_id IS NULL OR NOT EXISTS (SELECT 1 FROM latest AS other WHERE other.location_id IS NULL
           AND lower(other.business_name) = lower(latest.business_name))
       ))
       ORDER BY published_at DESC, id DESC LIMIT 5`,
      [tenantId, normalizeQuery(message)],
    );
    if (matches.rows.length || !contextSnapshotId) return matches.rows;

    const context = await client.query<ReportMatch>(
      `SELECT s.business_id AS "businessId", s.id AS "snapshotId", s.business_name AS "businessName",
         l.name AS "locationName", s.published_at AS "publishedAt", s.pdf_status = 'ready' AS "downloadAvailable"
       FROM livnext.snapshots AS s
       LEFT JOIN livnext.locations AS l ON (l.tenant_id, l.business_id, l.id) = (s.tenant_id, s.business_id, s.location_id)
       WHERE s.tenant_id = $1 AND s.id = $2 AND s.chat_available`,
      [tenantId, contextSnapshotId],
    );
    return context.rows;
  }, "app", true);
}
