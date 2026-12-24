# Implementation contracts

These are the v1 contracts for the initial research implementation.

## HTTP and state

| Method and path | Request | Response and behavior |
| --- | --- | --- |
| `POST /api/accounts` | `email` and `password`. | `201` with `authenticated: true` and an HTTP-only session cookie. A normalized email can register once. A duplicate returns `409`. |
| `GET /api/session` | Existing workspace cookie, if present. | `200` with `authenticated`. |
| `POST /api/session` | `email` and `password`, or an existing workspace `accessToken`. | `200` with `authenticated: true` and an HTTP-only session cookie. Invalid credentials or expired tokens return `401`. |
| `DELETE /api/session` | Same-origin request. | `200` with `authenticated: false` and an expired session cookie. Password-account sessions are revoked on the server. |
| `GET /api/research-runs` | Authenticated request. | `200` with `runs`, the workspace’s recent admissions in reverse chronological order. |
| `POST /api/research-runs` | `websiteUrl`, optional `businessNameHint`, `locationHint`, and optional `agentProfile`. Required `Idempotency-Key` header. | `202` with `runId`, `businessId`, `acceptedAt`, `deadlineAt`, and `status`. Identical replay returns the original run. Reuse with materially different input returns `409`. |
| `GET /api/research-runs/{runId}` | Authenticated request. | `200` with run status, connector outcomes, coverage, and an optional snapshot containing citations, `chatAvailable`, and PDF status. |
| `PATCH /api/businesses/{businessId}/agent-profile` | Changed profile fields and `expectedVersion`. | `200` with profile and new version. A stale version returns `409`. |
| `POST /api/businesses/{businessId}/chat` | `message` (1–2,000 characters after trimming), optional `snapshotId` and `locationId`, and optional `previousQuestions` containing up to three prior user questions in oldest-first order (1–200 characters each after trimming). | `200` with `answer`, `status`, `snapshotId`, `agentProfileVersion`, and citations. Return `409` if a requested revision exists but is unavailable for chat. |
| `POST /api/chat` | `message`, optional `previousQuestions`, and optional `contextSnapshotId` for follow-ups. | `200` with `kind: result`, a cited answer and report metadata, or `kind: clarification` with a message when the business cannot be resolved or multiple reports match. |
| `GET /api/businesses/{businessId}/snapshots/{snapshotId}/report` | Authenticated request. | `200 application/pdf` with attachment disposition when ready. `409` with report status if the authorized artifact is pending or recoverable. |
| `GET /api/businesses/{businessId}/snapshots/{snapshotId}/knowledge` | Authenticated request. | `200 text/markdown` private attachment with cited, exportable and indexable claims from the selected published revision. `404` for unavailable or inaccessible documents. |
| `POST /api/web-search` | Signed-in, same-origin form with a public business question of up to 500 characters. | Private `text/html` result with Gemini's citations and Google Search suggestions. Returns `429` when busy or over provider quota. The interactive result is excluded from saved evidence, exports and chat retrieval. |

Admission and status responses include `websiteUrl`, nullable `businessNameHint`, and nullable `locationHint` for reopening and refreshing research. Status adds `agentProfile` as a versioned profile, official and external connector outcomes, coverage gaps, and a published snapshot when available. The snapshot includes its ID, business name, nullable location ID and name, publication timestamp, cited claims, a citation list, chat availability, and PDF status.

The API resolves tenant membership from the authenticated principal. Account creation atomically creates a workspace, membership, credential record, and session. Passwords are 15 to 128 characters at registration and are stored as salted scrypt digests. Password-account sessions expire after seven days. Session tokens are stored as SHA-256 digests and checked for expiry and revocation. The app uses an HTTP-only, SameSite=Lax cookie, with Secure enabled in production. Mutations reject cross-origin browser requests. Missing sessions return `401`. Return `404` for inaccessible resources to avoid exposing their existence. Other errors use `{ error: { code, message, requestId, retryable } }`. Return `422` for invalid fields and `429` for capacity limits, with `Retry-After` when known. Identifiers are opaque UUIDs and timestamps are UTC ISO 8601 strings.

- Run states are `queued`, `running`, `ready`, `partial`, `needs_input`, and `failed`. `ready` requires a matched business, substantive cited facts, a chat-ready revision, and an accessible PDF. Terminal states describe the initial run and never silently revert to `running`. Retry or clarification starts a new run. Optional background enrichment publishes a new revision.
- Status reads stop reporting an active run after its deadline. Report the available terminal outcome even if the worker is unavailable. A cleanup job can persist that outcome, while the expired worker cannot publish new evidence into the initial run.
- Connector outcomes are `pending`, `running`, `succeeded`, `timed_out`, `unavailable`, or `skipped`. An outcome can carry an evidence count and a safe reason code. `partial` requires at least one publishable claim and records missing capabilities. When no publishable evidence is available, use `needs_input` or `failed`.
- PDF states are `pending`, `ready`, and `failed`. Record the snapshot and artifact ID separately from the run state. PDF retries can make a previously published partial snapshot downloadable while the initial run retains its outcome.
- `AgentProfile` holds `displayName`, `language`, `tone`, `formality`, `verbosity`, and `styleGuidance` with bounded lengths and enumerated controls where appropriate. Default omitted fields server-side. Profile preferences are presentation instructions with no authority to change evidence, access, or answer policies.

## Evidence and extraction

| Record | Required semantics |
| --- | --- |
| `Source` | Server-issued ID, canonical public URL, title, source kind, provider, retrieval timestamp, optional observed date, and explicit allowed uses. |
| `Evidence` | Server-issued ID, source ID, attributed span or permitted excerpt, location scope, and permitted uses. A search provider's consulted-source list alone cannot support a claim. |
| `ExtractedClaim` | Kind, normalized statement or typed value, nullable location and observed date, evidence IDs, and status `supported`, `conflicting`, or `unverified`. Model output references existing evidence IDs and cannot create URLs. |
| `PublishedClaim` | A validated, access-checked claim with citations that resolve to the evidence supporting it. Preserve conflicting alternatives and their independent citations. Use unverified findings only as coverage gaps. |
| `ChatResult` | `answered`, `insufficient_evidence`, `conflicting_evidence`, or `needs_location`. Each factual answer segment references allowed evidence in the pinned snapshot and selected location. |

Chat retrieves authorized claims and PostgreSQL full-text passage matches from the selected snapshot. Gemini or OpenAI receives bounded evidence in a stateless request and has up to 12 seconds to return structured answer segments with evidence references and supporting quotes. The server checks the quotes against the referenced text and resolves the citations from the retrieved material. Prior questions are request-local context for interpreting follow-ups. They cannot support factual statements. Chat does not call web search. When the provider is unavailable, busy, times out, or returns invalid output, chat can fall back to citing relevant saved claims directly. A valid abstention is returned as such.

Workspace chat matches the question against published business names and websites within the signed-in tenant. If neither matches, it can use a distinctive first word of a published name, such as Tapal for Tapal Tea. It chooses the latest matching chat-ready revision for the business and branch, or asks for clarification when several reports match. A supplied prior snapshot is used as context when no business matches the question and is checked against the same tenant. Workspace chat queries the saved evidence behind the matched report and returns the report date and PDF availability without reading PDF bytes.

For the explicitly scoped business chat endpoint, Gemini can also read the ready PDF artifact for the same tenant, business, and snapshot inline if it is at most 1 MiB. The PDF is generated from publishable claims with processing and export permission. The document helps locate relevant facts, which must still cite authorized evidence references. If the PDF cannot be loaded, Gemini uses the structured evidence alone.

The official branch is scoped to the submitted business website. Independent discovery searches for public publications and directories without an operator-defined allowlist. Review and social content require their own connector and reuse permission.

Gemini URL Context citations must refer to an exact supplied page with a successful retrieval outcome. With Gemini, Brave Search can discover external URLs, and outbound links from Wikipedia pages referencing the business website provide a fallback when no eligible candidate was found. URLs from discovery alone are not evidence. OpenAI hosted web search can search independently without host filters, including as a fallback when a key is configured and Gemini found no external evidence. The worker also checks CC0 Wikidata records with a matching official website. The independent branch uses up to three sources. Official discovery respects the submitted path. An administrator can explicitly associate additional first-party pages with a submitted URL. The worker accepts only cited, same-line facts. Each independent source must establish the business and any selected location with a matching public domain or phone before its other matching facts can be used. Google Search grounding is excluded from the knowledge base. Reddit and other unlicensed review material are excluded. In development, admission returns `503 research_setup_required` when required worker configuration is missing.

Use strict Zod validation at HTTP and provider boundaries. For model output, use structured schemas with required keys and nullable missing values, then validate business identity, evidence relationships, citation support, and rights in application code. Normalize web URLs, preserve paths where needed, and reject credentials and nonpublic targets. Treat source text as data and escape it in HTML and PDF outputs.

When a location hint is absent, the submitted URL must identify a branch before a location can scope the revision. A headquarters address can appear as an organization-wide claim.

## Data and worker invariants

- Persist tenants, businesses, locations, agent profiles, research runs, jobs, snapshots, sources, evidence, claims, claim-evidence joins, searchable passages, and artifacts. Scope keys and foreign keys to `tenant_id` and intersect the scope with business, location where applicable, and snapshot when reading evidence.
- The admission transaction creates a run and corresponding queued job together. A worker claim records a lease token and `leaseExpiresAt`. Publication requires the active lease, generation, and deadline. Use database time for persisted deadline checks. Make artifacts and embedding upserts idempotent by revision and artifact kind or embedding version.
- Chat uses authorized claims and lexical retrieval. Future embeddings must store model and dimensions. An initial configuration can use `text-embedding-3-small` at 1,536 dimensions. Never compare embeddings from different models or configurations.
- Profile snapshots are immutable. The current pointer advances atomically after publication checks. Pin chat citations and PDF generation to an exact revision. The initial artifact store keeps PDF bytes inside the scoped PostgreSQL record. Each download rechecks authorization.
- Emit run and stage timings, connector outcomes, evidence counts, artifact readiness, provider usage, and sanitized failure codes. Exclude raw evidence and user content from operational telemetry by default.

References: [OpenAI embeddings](https://developers.openai.com/api/docs/guides/embeddings), [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html), [pgvector filtering](https://github.com/pgvector/pgvector#filtering).
