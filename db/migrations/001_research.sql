BEGIN;

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;

CREATE SCHEMA livnext;
REVOKE ALL ON SCHEMA livnext FROM PUBLIC;

CREATE TABLE livnext.tenants (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE livnext.memberships (
    tenant_id uuid NOT NULL REFERENCES livnext.tenants(id) ON DELETE CASCADE,
    principal_id uuid NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    PRIMARY KEY (tenant_id, principal_id)
);

CREATE TABLE livnext.sessions (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    tenant_id uuid NOT NULL,
    principal_id uuid NOT NULL,
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    FOREIGN KEY (tenant_id, principal_id)
        REFERENCES livnext.memberships(tenant_id, principal_id) ON DELETE CASCADE
);

CREATE TABLE livnext.businesses (
    tenant_id uuid NOT NULL REFERENCES livnext.tenants(id) ON DELETE CASCADE,
    id uuid NOT NULL,
    website_url text NOT NULL,
    scope_key text NOT NULL,
    current_snapshot_id uuid,
    current_run_id uuid,
    PRIMARY KEY (tenant_id, id),
    UNIQUE (tenant_id, website_url, scope_key)
);

CREATE TABLE livnext.locations (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    id uuid NOT NULL,
    name text NOT NULL,
    normalized_name text NOT NULL,
    PRIMARY KEY (tenant_id, business_id, id),
    UNIQUE (tenant_id, business_id, normalized_name),
    FOREIGN KEY (tenant_id, business_id) REFERENCES livnext.businesses ON DELETE CASCADE
);

CREATE TABLE livnext.agent_profile_versions (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    version integer NOT NULL CHECK (version >= 1),
    profile jsonb NOT NULL,
    PRIMARY KEY (tenant_id, business_id, version),
    FOREIGN KEY (tenant_id, business_id) REFERENCES livnext.businesses ON DELETE CASCADE
);

CREATE TABLE livnext.research_runs (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    id uuid NOT NULL,
    idempotency_key text NOT NULL,
    request_fingerprint text NOT NULL,
    website_url text NOT NULL,
    business_name_hint text,
    location_hint text,
    accepted_at timestamptz NOT NULL,
    deadline_at timestamptz NOT NULL CHECK (deadline_at > accepted_at),
    status text NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'running', 'ready', 'partial', 'needs_input', 'failed')),
    generation integer NOT NULL DEFAULT 0,
    official jsonb NOT NULL DEFAULT '{"status":"pending","evidenceCount":0}',
    external jsonb NOT NULL DEFAULT '{"status":"pending","evidenceCount":0}',
    coverage jsonb NOT NULL DEFAULT '{"missing":[],"limitations":[]}',
    PRIMARY KEY (tenant_id, business_id, id),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, idempotency_key),
    FOREIGN KEY (tenant_id, business_id) REFERENCES livnext.businesses ON DELETE CASCADE
);
CREATE INDEX research_runs_history_idx ON livnext.research_runs (tenant_id, accepted_at DESC, id);

ALTER TABLE livnext.businesses ADD FOREIGN KEY (tenant_id, id, current_run_id)
    REFERENCES livnext.research_runs (tenant_id, business_id, id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE livnext.jobs (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    run_id uuid NOT NULL,
    enqueued_at timestamptz NOT NULL,
    deadline_at timestamptz NOT NULL,
    lease_token uuid,
    lease_expires_at timestamptz,
    finished_at timestamptz,
    PRIMARY KEY (tenant_id, business_id, run_id),
    FOREIGN KEY (tenant_id, business_id, run_id) REFERENCES livnext.research_runs ON DELETE CASCADE,
    CHECK ((lease_token IS NULL) = (lease_expires_at IS NULL))
);
CREATE INDEX jobs_pending_idx ON livnext.jobs (tenant_id, enqueued_at)
    WHERE finished_at IS NULL;
CREATE INDEX jobs_deadline_idx ON livnext.jobs (deadline_at, tenant_id)
    WHERE finished_at IS NULL;

CREATE TABLE livnext.snapshots (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    id uuid NOT NULL,
    run_id uuid NOT NULL,
    location_id uuid,
    business_name text NOT NULL,
    published_at timestamptz NOT NULL,
    chat_available boolean NOT NULL,
    pdf_status text NOT NULL CHECK (pdf_status IN ('pending', 'ready', 'failed')),
    PRIMARY KEY (tenant_id, business_id, id),
    UNIQUE (tenant_id, business_id, run_id),
    FOREIGN KEY (tenant_id, business_id, run_id) REFERENCES livnext.research_runs ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, business_id, location_id) REFERENCES livnext.locations
);

ALTER TABLE livnext.businesses ADD FOREIGN KEY (tenant_id, id, current_snapshot_id)
    REFERENCES livnext.snapshots (tenant_id, business_id, id)
    DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE livnext.sources (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    id uuid NOT NULL,
    url text NOT NULL CHECK (url ~ '^https?://'),
    title text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('official', 'directory', 'publication', 'review', 'other')),
    provider text NOT NULL,
    observed_at timestamptz,
    retrieved_at timestamptz NOT NULL,
    PRIMARY KEY (tenant_id, business_id, snapshot_id, id),
    FOREIGN KEY (tenant_id, business_id, snapshot_id) REFERENCES livnext.snapshots ON DELETE CASCADE
);

CREATE TABLE livnext.evidence (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    id uuid NOT NULL,
    source_id uuid NOT NULL,
    attributed_text text NOT NULL,
    display_allowed boolean NOT NULL,
    process_allowed boolean NOT NULL,
    retain_allowed boolean NOT NULL CHECK (retain_allowed),
    export_allowed boolean NOT NULL,
    index_allowed boolean NOT NULL,
    PRIMARY KEY (tenant_id, business_id, snapshot_id, id),
    FOREIGN KEY (tenant_id, business_id, snapshot_id, source_id) REFERENCES livnext.sources ON DELETE CASCADE
);

CREATE TABLE livnext.claims (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    id uuid NOT NULL,
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    kind text NOT NULL,
    statement text NOT NULL,
    status text NOT NULL CHECK (status IN ('supported', 'conflicting')),
    PRIMARY KEY (tenant_id, business_id, snapshot_id, id),
    UNIQUE (tenant_id, business_id, snapshot_id, ordinal),
    FOREIGN KEY (tenant_id, business_id, snapshot_id) REFERENCES livnext.snapshots ON DELETE CASCADE
);

CREATE TABLE livnext.claim_evidence (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    claim_id uuid NOT NULL,
    evidence_id uuid NOT NULL,
    PRIMARY KEY (tenant_id, business_id, snapshot_id, claim_id, evidence_id),
    FOREIGN KEY (tenant_id, business_id, snapshot_id, claim_id) REFERENCES livnext.claims ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, business_id, snapshot_id, evidence_id) REFERENCES livnext.evidence ON DELETE CASCADE
);

CREATE TABLE livnext.passages (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    evidence_id uuid NOT NULL,
    search_terms tsvector NOT NULL,
    PRIMARY KEY (tenant_id, business_id, snapshot_id, evidence_id),
    FOREIGN KEY (tenant_id, business_id, snapshot_id, evidence_id) REFERENCES livnext.evidence ON DELETE CASCADE
);
CREATE INDEX passages_search_idx ON livnext.passages USING gin (search_terms);

CREATE TABLE livnext.passage_embeddings (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    evidence_id uuid NOT NULL,
    model text NOT NULL,
    dimensions integer NOT NULL CHECK (dimensions > 0),
    embedding public.vector NOT NULL CHECK (public.vector_dims(embedding) = dimensions),
    PRIMARY KEY (tenant_id, business_id, snapshot_id, evidence_id, model, dimensions),
    FOREIGN KEY (tenant_id, business_id, snapshot_id, evidence_id) REFERENCES livnext.passages ON DELETE CASCADE
);

CREATE TABLE livnext.artifacts (
    tenant_id uuid NOT NULL,
    business_id uuid NOT NULL,
    snapshot_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    kind text NOT NULL CHECK (kind = 'pdf'),
    contents bytea NOT NULL,
    PRIMARY KEY (tenant_id, business_id, snapshot_id, kind),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, business_id, snapshot_id) REFERENCES livnext.snapshots ON DELETE CASCADE
);

-- Provisioning operates through the migration owner. Application connections have
-- access to tenant data after they set the tenant for the current transaction.
DO $policies$
DECLARE
    table_name text;
BEGIN
    FOREACH table_name IN ARRAY ARRAY[
        'businesses', 'locations', 'agent_profile_versions', 'research_runs', 'jobs',
        'snapshots', 'sources', 'evidence', 'claims', 'claim_evidence', 'passages',
        'passage_embeddings', 'artifacts'
    ] LOOP
        EXECUTE format('ALTER TABLE livnext.%I ENABLE ROW LEVEL SECURITY', table_name);
        EXECUTE format('ALTER TABLE livnext.%I FORCE ROW LEVEL SECURITY', table_name);
        EXECUTE format(
            'CREATE POLICY tenant_scope ON livnext.%I USING (tenant_id = nullif(current_setting(''livnext.tenant_id'', true), '''')::uuid)
                WITH CHECK (tenant_id = nullif(current_setting(''livnext.tenant_id'', true), '''')::uuid)',
            table_name
        );
    END LOOP;

    -- The scheduler runs as the migration owner and exposes only tenant IDs.
    EXECUTE format(
        'CREATE POLICY scheduler_scope ON livnext.jobs FOR SELECT TO %I USING (finished_at IS NULL)',
        current_user
    );
END;
$policies$;

CREATE FUNCTION livnext.lookup_session(request_token_hash text)
RETURNS TABLE (tenant_id uuid, principal_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $session$
    SELECT s.tenant_id, s.principal_id
    FROM livnext.sessions AS s
    JOIN livnext.memberships AS m USING (tenant_id, principal_id)
    WHERE s.token_hash = request_token_hash
        AND s.revoked_at IS NULL AND s.expires_at > clock_timestamp() AND m.enabled
$session$;
REVOKE ALL ON FUNCTION livnext.lookup_session(text) FROM PUBLIC;

CREATE FUNCTION livnext.queued_tenants()
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog
AS $queue$
    SELECT j.tenant_id
    FROM livnext.jobs AS j
    WHERE j.finished_at IS NULL
        AND j.deadline_at > clock_timestamp()
        AND (j.lease_expires_at IS NULL OR j.lease_expires_at <= clock_timestamp())
    GROUP BY j.tenant_id
    ORDER BY min(j.enqueued_at), j.tenant_id
    LIMIT 64
$queue$;
REVOKE ALL ON FUNCTION livnext.queued_tenants() FROM PUBLIC;

COMMIT;
