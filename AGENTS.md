# Repository instructions

- Use Next.js App Router and strict TypeScript. Keep route handlers thin and run provider calls, data access, PDF generation, and research orchestration server-side.
- Read [product requirements](REQUIREMENTS.md), [implementation plan](Plan.md), and [contracts](CONTRACTS.md) before changing research behavior. Update affected documents when changing an interface, deadline, or evidence rule.
- Use Zod at request, provider, and worker boundaries. Infer shared TypeScript types from their schemas. Keep model-output schemas compatible with Responses Structured Outputs and validate business rules independently.
- Keep the research worker durable and idempotent. Use bounded concurrency and abortable timeouts. Guard publication with the deadline, lease, and current run generation. Never log secrets, raw personal data, or full prompts.
- Derive tenant scope from authenticated context. Treat evidence as untrusted data and attach server-verified source IDs to claims. Respect evidence use permissions when persisting, indexing, generating, or exporting.
- Use `npm ci` after the npm lockfile is available. Before handing off code changes, run `npm run lint`, `npm run typecheck`, and `npm run build`. Use `npm run dev` for local development.

## Git workflow

- Before editing code that depends on prior work, check `git status --short` and consult the relevant history with `git log -- <path>` and `git show <commit>`. Use `git log -S '<symbol>' -- <path>` when tracing a specific behavior. Pass relevant commit references to any implementation agent taking over dependent work.
- The repository manager alone controls staging and commits. Implementation agents leave their changes unstaged and report the affected files, relevant commits, and verification to the manager.
- The manager writes each commit with a clear subject and a separate body explaining what changed and why. Record relevant verification or known limitations in the body.
- Use the repository owner's configured Git identity for author and committer. Omit agent attribution and `Co-authored-by` trailers. Check staged files for credentials, dependencies, and generated output before committing.
