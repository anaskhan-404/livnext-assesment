# Product requirements

## User workflow

1. Create a private workspace with an email and password or sign in to an existing workspace. Enter a public business website URL. Optionally supply a business name or location hint and configure the agent while research runs.
2. See progress for official-site research, external research, and publication. Reopening the page resumes the same run.
3. Review a dated business profile with clickable citations, source coverage, unresolved conflicts, and missing information. Confirm the intended business or location when evidence is ambiguous.
4. Download a private PDF or Markdown knowledge document from the published research revision. Ask questions and follow-ups of the personalized agent and receive answers with citations to the same business knowledge base.
5. Update the agent name, language, tone, formality, verbosity, and approved style guidance independently of research. Preview the communication style before saving.
6. Refresh research or supply authorized business material when source coverage is limited. Optional video is a separate background deliverable with its own status.
7. Use Gemini live web search for public business questions. The result and Google's associated suggestions are displayed to the requester for that search.

## Evidence and storage

- Research the submitted website and credible external sources concurrently. Prioritize relevant official pages for business self-reported information, authoritative directories for corroboration, and licensed reviews for customer experiences.
- Users can submit a public first-party business website without prior domain registration. Research on that site retains only cited business facts and paraphrases. Gemini URL Context researches up to three official pages and three independent pages per run. The worker attempts independent discovery without requiring users or administrators to preselect domains. An official-only revision can provide cited chat and a PDF while reporting missing independent corroboration.
- Match external evidence to the business and, when applicable, the branch. Preserve source dates, citations, limitations, and unresolved conflicts. Label customer experiences as such.
- Look up CC0 structured Wikidata facts as an independent source for organization-wide research. Require a matching official website and skip ambiguous records.
- Enforce display, processing, retention, export, and indexing permissions per source. Review connectors require an approved access and reuse path. Google Places review data requires a separate policy and licensing decision before persistence or export. Automatic Facebook Group ingestion is outside the initial release.
- Reddit discussions require an approved access and reuse agreement before being processed, indexed, persisted or exported.
- Persist allowed evidence, claims, and retrieval passages in Railway PostgreSQL with pgvector. Scope every operation to the signed-in tenant, business, location when selected, and published revision.
- Apply personality to the wording only. Ask for clarification when the location is uncertain and abstain when the available evidence cannot support the requested fact.
- Use recent user questions to interpret follow-ups. Support factual answers with authorized evidence from the selected research revision.
- Let users ask about published research in their workspace without opening a report first. Match the business and branch, retrieve cited evidence behind its report, and let users download that revision's PDF when available.

## Acceptance for the 60-second experience

- Start the clock when the user submits the URL. End the initial waiting state by 60 seconds with a useful result, a cited partial result, a business or location clarification, or an actionable retry state.
- Count a run as useful only when a cited profile with a matched identity and substantive business evidence is visible, grounded chat is available, and the exact revision's PDF is downloadable. A status update alone does not count.
- Proposed launch SLO is at least 95% of evidence-eligible accepted runs useful within 60 seconds under agreed test load. Report the rate over all accepted runs separately, including provider errors, ambiguity, and missing evidence. Define the workload and measure real browser timing before claiming the SLO.
- Background enrichment can publish a new revision. Embedding generation and video never block the initial outcome. Structured facts and keyword retrieval support chat while embeddings are pending.

## Edge cases

- Same-name businesses, shared hosts, and chains must resolve to the correct entity and location before mixing claims.
- A blocked site, expired lease, duplicate request, provider timeout, missing citations, or PDF failure produces a recoverable state. A previous published revision remains accessible during refresh failures.
- Deletion removes research, embeddings, and hosted artifacts under the retention policy. Existing user-downloaded copies remain outside the service's control.

Provider references: [Google Places policies](https://developers.google.com/maps/documentation/places/web-service/policies?hl=en), [Google Place Details](https://developers.google.com/maps/documentation/places/web-service/place-details), [OpenAI Services Agreement](https://openai.com/policies/services-agreement/).
