# Livnext Business Research

Livnext turns a public business website into a cited research profile. Workspace members can submit a website with an optional business name or location hint, track research progress, review findings and coverage gaps, download a private PDF, and ask questions about a published profile.

## What the application includes

- A Next.js dashboard for workspace sign-in, research history, progress, citations, and agent preferences.
- Official-site research through Gemini URL Context or OpenAI hosted web search. External research runs in parallel when eligible sources are configured. The server checks approved sources and validates evidence before publishing.
- A standalone Node.js worker backed by PostgreSQL. Run IDs, job leases, and publication deadlines let the dashboard resume an existing run and show a partial result or a recovery state when needed.
- Cited chat retrieves claims and passages from the selected PostgreSQL revision and uses Gemini or OpenAI to answer questions and follow-ups. Private PDF downloads use the same revision. Agent style settings are versioned separately from research.

## Run locally

Use Node.js 20.9 or newer. Install the locked dependencies and start the web application.

```sh
npm ci
npm run dev
```

Open [the local workspace](http://localhost:3000). The sign-in screen is available before you configure research services.

Apply the migrations and configure the application login using the [Railway database setup guide](db/README.md). Set `DATABASE_URL` in `.env` to enable sign-up and sign-in. The worker and provider credentials are needed when you test research.

For research, configure `DATABASE_WORKER_URL` and `GEMINI_API_KEY` using `.env.example`. Users can submit a public business website directly. Gemini reads the submitted page through [URL Context](https://ai.google.dev/gemini-api/docs/url-context). For independent corroboration, add approved publication or directory hosts to `RESEARCH_ALLOWED_DOMAINS` and configure their page URLs or optional search discovery. Gemini takes precedence if both provider keys are set. The OpenAI connector uses `OPENAI_API_KEY` when the Gemini key is absent.

Set `GEMINI_API_KEY` or `OPENAI_API_KEY` in the web process environment for generated chat answers. Without a key, chat can still return matching saved claims. Restart the web process after configuring it. In a separate terminal, start the worker from the project directory.

```sh
npm run worker:dev
```

Create an account or sign in, submit an approved business website, and follow the run. A cited official-only result can publish as a partial revision with grounded chat and a knowledge PDF. The PDF is available from Research results and the Knowledge library when the revision includes exportable evidence.

## Checks

```sh
npm run lint
npm run typecheck
npm run build
npm run worker:build
```

For hosted operation, run the Next.js app and the continuously polling research worker as separate processes against the same configured database. Set the runtime secrets in each service's environment. The initial browser workflow targets a useful result, cited partial result, clarification, or retry state within 60 seconds. The launch success rate requires measurement with live services. Vector retrieval, review connectors, and optional video remain follow-up work.

See the [product requirements](REQUIREMENTS.md), [implementation plan](Plan.md), and [API contracts](CONTRACTS.md) for workflow, evidence permissions, and operational details.
