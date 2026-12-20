# PostgreSQL setup

Use a dedicated Railway PostgreSQL database with pgvector available. Apply [the research migration](migrations/001_research.sql) and [the accounts migration](migrations/002_accounts.sql) in order as the migration owner. On an existing database with the research migration applied, apply only the accounts migration. Use separate login roles for the application and worker, with the worker inheriting the application role. Supply production credentials via environment secrets. [Railway PostgreSQL](https://docs.railway.com/databases/postgresql)

```sql
CREATE ROLE livnext_app LOGIN NOSUPERUSER NOBYPASSRLS;
CREATE ROLE livnext_worker LOGIN INHERIT NOSUPERUSER NOBYPASSRLS;
GRANT livnext_app TO livnext_worker;
```

Set each login password in the provisioning console or with psql's `\password` command. After the migration, run the following with the migration owner.

```sql
GRANT USAGE ON SCHEMA livnext TO livnext_app;
GRANT SELECT ON livnext.businesses, livnext.locations, livnext.agent_profile_versions,
  livnext.research_runs, livnext.jobs, livnext.snapshots, livnext.sources,
  livnext.evidence, livnext.claims, livnext.claim_evidence, livnext.passages,
  livnext.passage_embeddings, livnext.artifacts TO livnext_app;
GRANT INSERT ON livnext.businesses, livnext.agent_profile_versions, livnext.research_runs,
  livnext.jobs TO livnext_app;
GRANT UPDATE (current_run_id) ON livnext.businesses TO livnext_app;
GRANT UPDATE (status, coverage) ON livnext.research_runs TO livnext_app;
GRANT UPDATE (finished_at) ON livnext.jobs TO livnext_app;
GRANT INSERT ON livnext.locations, livnext.snapshots, livnext.sources, livnext.evidence,
  livnext.claims, livnext.claim_evidence, livnext.passages, livnext.artifacts TO livnext_worker;
GRANT UPDATE (current_snapshot_id) ON livnext.businesses TO livnext_worker;
GRANT UPDATE ON livnext.research_runs, livnext.jobs TO livnext_worker;
GRANT EXECUTE ON FUNCTION livnext.lookup_session(text) TO livnext_app;
GRANT EXECUTE ON FUNCTION livnext.queued_tenants() TO livnext_worker;
GRANT EXECUTE ON FUNCTION livnext.register_account(text, text, text),
  livnext.begin_account_login(text), livnext.open_account_session(text, text, text),
  livnext.revoke_account_session(text) TO livnext_app;
```

Set `DATABASE_URL` to the application login and `DATABASE_WORKER_URL` to the worker login. Use the Railway private database host when the services share a Railway environment. The web service uses Railway's public domain for same-origin checks. Set `APP_ORIGIN` to override it. Every scoped repository operation uses a transaction-local tenant setting on one checked-out connection. The scheduler function exposes eligible tenant IDs. [Railway private networking](https://docs.railway.com/networking/private-networking) · [Railway variables](https://docs.railway.com/variables/reference)

The dashboard creates accounts with email and password. Each new account receives a private workspace and a session that expires after seven days. The app role reaches accounts through the granted functions. The credential table stays private to the migration owner.

## Existing access tokens

Generate 32 cryptographically random bytes and encode them as an unpadded, 43-character base64url token. Hash the encoded UTF-8 string with SHA-256 and store its lowercase hex digest. Give the original token only to the authorized member. In psql, set the named variables as part of the trusted provisioning workflow.

```sql
INSERT INTO livnext.tenants DEFAULT VALUES RETURNING id AS tenant_id \gset
INSERT INTO livnext.memberships (tenant_id, principal_id)
VALUES (:'tenant_id', :'principal_id');
INSERT INTO livnext.sessions (token_hash, tenant_id, principal_id, expires_at)
VALUES (:'token_hash', :'tenant_id', :'principal_id', :'expires_at');
```

Set `revoked_at` to revoke a session or set `memberships.enabled` to false to disable all sessions for a membership. Tenant deletion cascades through stored evidence, embeddings, and generated PDFs.
