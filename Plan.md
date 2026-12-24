# Implementation plan

## Foundation

- [x] Add a Next.js App Router and TypeScript scaffold with Zod, `pdf-lib`, lint, type-check, and build commands.
- [x] Record the independent architecture review in this plan and the implementation contracts.
- [x] Implement tenant-scoped workspace sessions, SQL migrations, private PostgreSQL PDF storage, and a standalone Node worker.
- [x] Add self-service email and password accounts and document the Railway PostgreSQL setup.
- [ ] Provision an isolated Railway PostgreSQL database, deploy the worker in the database region, and verify the browser-to-publication path with approved sources and provider credentials.

## Initial implementation

The first vertical slice uses PostgreSQL for durable work and private PDF storage. The API supports self-service accounts and existing workspace access tokens and resolves tenant membership server-side. The worker runs independently of the web process. The dashboard supports research admission, resuming and browsing recent runs, profile editing, cited chat, and PDF downloads.

1. Set up a dedicated Railway PostgreSQL database using [the database setup guide](db/README.md).
2. Set the runtime values from [.env.example](.env.example). Configure Brave Search for broad URL discovery with Gemini. Provide separate application and worker credentials.
3. Install with `npm ci`. Run the web process with `npm run dev`. In a separate terminal, use `npm run worker:dev` locally or deploy the compiled worker with `npm run worker` and the worker environment variables set.
4. Create a workspace account on the dashboard. Prove the 60-second outcome with real provider credentials, approved source fixtures, and browser timing under the agreed test load.

The current implementation uses Gemini Interactions or OpenAI Responses with JSON Schema and local Zod validation for claim extraction and cited chat. Chat retrieves published claims and matching PostgreSQL passages, then generates an answer with server-resolved citations. The dashboard provides recent user questions to clarify follow-ups. On provider failure or invalid output, chat can fall back to relevant saved claims. Embedding ingestion, vector retrieval, persisted conversation history, same-revision PDF retries, authorized document upload, optional video, and a measured launch SLO remain follow-up work.

The private Markdown knowledge document is generated from the immutable revision behind chat retrieval. Refresh publishes another revision and keeps the old document addressable. Independent search checks CC0 Wikidata records in parallel with public directory and publication discovery.

The dashboard chat resolves a business name or website against saved workspace research and answers from indexed evidence in the matched revision. It shows which report it used and links to the PDF when ready. The business-specific chat endpoint also supports sending an eligible PDF inline to Gemini.

Interactive Gemini web search uses Google Search grounding in the web service. It requires Google Search quota and shows the grounded answer, citations and Google suggestions together in a private, non-persisted result page.

## First usable research revision

1. **0–3 s · Accept and dispatch.** Validate the URL and optional identity hints. Insert the research run and job in one PostgreSQL transaction. Return `202` with `runId` and `deadlineAt`. Poll status immediately and roughly once per second while active. End the waiting state at the browser's 60-second deadline even if polling fails.
2. **3–31 s · Search in parallel.** Start official and external research together. OpenAI uses hosted `web_search` with host scoping for the official branch and open discovery for the external branch. Preserve the submitted path for shared hosting and require corroborating identity signals before merging external results. Cap search calls, output size, and retries. Start extraction when both branches resolve or reach their search deadline.
3. **31–44 s · Extract and validate.** Build an evidence ledger from cited spans. Send a compact, bounded ledger to a tool-free classification call using JSON Schema and validate the result with Zod. Handle refusals, incomplete responses, and unknown evidence IDs. Validate identity, citation support, and permissions before accepting claims. Reuse already validated facts when a branch times out.
4. **44–52 s · Prepare publication.** Persist the staged revision and lexical search material. Render the PDF from the same revision on a parallel branch. Start batched embeddings as background work. A failed PDF can be retried against its original revision.
5. **52–56 s · Publish.** Check that the revision can serve chat and that the PDF is downloadable before declaring the initial run ready. Commit a consistent status and revision pointer. Publish a safe partial result if evidence or artifacts are missing. Keep 4 seconds for delivery and browser rendering.

These are elapsed-time budgets from admission planning, with browser measurements beginning at submission. Use a server deadline and absolute cutoffs in the worker. Use explicit abort signals and disable automatic SDK retries on the deadline path. Meter queue delay, provider latency, PDF generation, and client delivery separately.

Gemini researches the submitted page and up to two more official pages, plus up to three independent pages. Configured seeds and broad Brave search supply candidate URLs. If they produce no eligible external URL, the worker looks for outbound links from Wikipedia articles that reference the business website. Pages run in parallel with one bounded retry for missing citations, a missing domain identity line when a business name was supplied, or a transient provider failure. OpenAI web search can fall back within the existing deadline when configured. Google Search grounding is excluded from persisted evidence.

## Persistence, retrieval, and media

- Use a PostgreSQL jobs table and a warm worker. Claim jobs with `FOR UPDATE SKIP LOCKED`, release the claim transaction before calling providers, and fence subsequent writes with a lease token and run generation. Keep initial publication and later enrichment distinct. Retry bounded, recoverable work idempotently.
- Use composite tenant foreign keys and row-level security with a non-owner, non-`BYPASSRLS` application role. Set tenant context transaction-locally on pooled connections. Bootstrap scoped exact vector search and PostgreSQL full-text search. Benchmark approximate indexing only as corpus sizes grow.
- Retrieve typed facts for precise queries, then merge authorized lexical and semantic passages where available. Pin the snapshot for each answer; verify the final cited claims before delivery. Keep editable personality in a separate revision from the facts.
- Render a compact PDF using `pdf-lib`, with deterministic layout, wrapping, pagination, licensed embedded fonts, and clickable source links. Store by revision in private storage. Validate multilingual glyph coverage and presentation before launch.
- Queue optional video independently using an approved script and licensed media. Generate claims from the selected research revision and track generation, retry, and download state independently.

## Verification and rollout

1. Prove the official and external search paths with live provider credentials and synthetic or authorized fixtures. Test same-name companies, shared sites, chain branches, sparse results, conflicting claims, and missing citations.
2. Test admission idempotency, lease expiry, duplicate workers, late commits, configuration edits, refresh isolation, PDF failures, and cross-tenant access across queries and artifacts.
3. Measure cold and warm runs, including queue delay under concurrency and clock-to-screen timing. Report p50, p95, all-run deadline success, evidence-eligible deadline success, citation accuracy, and cost per useful run. Tune the budget before committing to any measured customer SLO.
4. Release website research, PDF, and grounded chat first. Enable source-specific review connectors once their terms and retrieval permissions are verified. Enable video independently.

References: [Responses web search](https://developers.openai.com/api/docs/guides/tools-web-search), [Structured Outputs](https://developers.openai.com/api/docs/guides/structured-outputs), [OpenAI Node timeouts and retries](https://github.com/openai/openai-node#retries), [Neon pooling](https://neon.com/docs/connect/connection-pooling), [Neon pgvector](https://neon.com/docs/extensions/pgvector), [PostgreSQL job claiming](https://www.postgresql.org/docs/current/sql-select.html), [pdf-lib](https://pdf-lib.js.org/).
