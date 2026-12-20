# Livnext Business Research

Livnext turns a public business website into a cited research profile. Workspace members can submit a website with an optional business name or location hint, track research progress, review findings and coverage gaps, download a private PDF, and ask questions about a published profile.

## What the application includes

- A Next.js dashboard for workspace sign-in, research history, progress, citations, and agent preferences.
- Parallel official-site and external research through OpenAI hosted web search. The server checks citations against approved source domains and validates the evidence used for published claims.
- A standalone Node.js worker backed by PostgreSQL. Run IDs, job leases, and publication deadlines let the dashboard resume an existing run and show a partial result or a recovery state when needed.
- Tenant-scoped storage, PostgreSQL full-text retrieval for cited chat, and private PDF downloads tied to the same published revision. Agent style settings are versioned separately from research.

## Run locally

Use Node.js 20.9 or newer. Install the locked dependencies and start the web application.

```sh
npm ci
npm run dev
```

Open [the local workspace](http://localhost:3000). The sign-in screen is available before you configure research services.

To enable authenticated research, follow the [database setup guide](db/README.md) to apply the migration, configure separate application and worker roles, and provision a workspace access token. Copy `.env.example` to `.env` and set `DATABASE_URL`, `DATABASE_WORKER_URL`, `OPENAI_API_KEY`, `OPENAI_RESEARCH_MODEL`, and `RESEARCH_ALLOWED_DOMAINS`. Keep the access token and `.env` values private. Approve domains for each required evidence use before adding them to the list.

Restart the web process after configuring it. In a separate terminal, build and start the worker from the project directory.

```sh
npm run worker:build
node --env-file=.env dist/worker/server/worker-entry.js
```

Sign in with the workspace access token, submit an approved business website, and use the run page to follow the result. Availability of chat and PDF downloads depends on the evidence and published revision.

## Checks

```sh
npm run lint
npm run typecheck
npm run build
npm run worker:build
```

For hosted operation, run the Next.js app and the continuously polling research worker as separate processes against the same configured database. Set the runtime secrets in each service's environment. The initial browser workflow targets a useful result, cited partial result, clarification, or retry state within 60 seconds. The launch success rate requires measurement with live services. Vector retrieval, review connectors, and optional video remain follow-up work.

See the [product requirements](REQUIREMENTS.md), [implementation plan](Plan.md), and [API contracts](CONTRACTS.md) for workflow, evidence permissions, and operational details.
