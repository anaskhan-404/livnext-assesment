import { useState, type FormEvent } from "react";
import {
  agentFormalities,
  agentProfileSchema,
  agentTones,
  agentVerbosities,
  chatHistoryLimit,
  chatHistoryQuestionLimit,
  type AgentProfile,
  type WorkspaceChatResult,
  type Citation,
  type ResearchAdmission,
  type ResearchRunStatus,
} from "@/lib/contracts";
import { Icon, type IconName } from "./workspace-icons";

export type Snapshot = NonNullable<ResearchRunStatus["snapshot"]>;
export type VersionedProfile = ResearchRunStatus["agentProfile"];

export const runLabels = {
  queued: "Queued",
  running: "In progress",
  ready: "Ready",
  partial: "Partial result",
  needs_input: "Needs clarification",
  failed: "Research paused",
};

const connectorLabels = {
  pending: "Waiting",
  running: "In progress",
  succeeded: "Complete",
  timed_out: "Timed out",
  unavailable: "Unavailable",
  skipped: "Skipped",
};

const chatLabels = {
  answered: "Answer",
  insufficient_evidence: "Insufficient evidence",
  conflicting_evidence: "Conflicting evidence",
  needs_location: "Location needed",
};

export class WorkspaceRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export async function workspaceRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, { cache: "no-store", ...init });
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new WorkspaceRequestError(response.status, payload?.error?.message ?? "The request could not be completed. Please try again.");
  if (!payload) throw new Error("The server returned an empty response. Please try again.");
  return payload as T;
}

export function formatDate(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat("en", { month: "short", day: "numeric", year: "numeric", ...(value.length === 10 && { timeZone: "UTC" }) }).format(date);
}

export function websiteLabel(value: string) {
  try { return new URL(value).hostname.replace(/^www\./, ""); }
  catch { return value; }
}

export function isActive(status: ResearchAdmission["status"] | undefined) {
  return status === "queued" || status === "running";
}

function sentenceCase(value: string) {
  const label = value.replaceAll("_", " ").replaceAll("-", " ");
  return label.charAt(0).toUpperCase() + label.slice(1);
}

export function PanelHeading({ icon, title, subtitle, titleId }: { icon: IconName; title: string; subtitle?: string; titleId?: string }) {
  return <div className="panel-heading"><span className="panel-icon"><Icon name={icon} size={19} /></span><div><h2 id={titleId}>{title}</h2>{subtitle && <p>{subtitle}</p>}</div></div>;
}

export function ReadySteps() {
  return (
    <div className="panel steps-panel">
      <PanelHeading icon="agent" title="What you’ll get" />
      <ol className="steps-list">
        <li><span className="step-number"><Icon name="library" size={14} /></span><div><strong>A business profile</strong><p>Key facts backed by clickable sources.</p></div></li>
        <li><span className="step-number"><Icon name="chat" size={14} /></span><div><strong>A grounded assistant</strong><p>Ask questions about the published evidence.</p></div></li>
        <li><span className="step-number"><Icon name="report" size={14} /></span><div><strong>A downloadable report</strong><p>Save the published research as a PDF.</p></div></li>
      </ol>
    </div>
  );
}

export function RunProgress({ run, timedOut, secondsLeft, networkError, onCheck }: {
  run?: ResearchAdmission | ResearchRunStatus;
  timedOut: boolean;
  secondsLeft: number;
  networkError: boolean;
  onCheck: () => void;
}) {
  const connectors = run && "connectors" in run ? run.connectors : undefined;
  const status = run?.status;
  const finished = status && !isActive(status);
  const stages = [
    { label: "Official website", icon: "globe", step: connectors?.official },
    { label: "External sources", icon: "research", step: connectors?.external },
    { label: "Knowledge document and chat", icon: "report", step: undefined },
  ] as const;
  const publishing = status === "running" && connectors && Object.values(connectors)
    .every((step) => step.status !== "pending" && step.status !== "running");

  return (
    <section className="panel steps-panel">
      <div className="panel-heading-row">
        <PanelHeading icon="clock" title="Research progress" subtitle={run ? websiteLabel(run.websiteUrl) : "Submitting your website"} />
        {status === "queued" && !timedOut && <span className="tag status-queued">Queued</span>}
        {finished && <span className={`tag status-${status}`}>{runLabels[status]}</span>}
        {!finished && !timedOut && <span className="tag"><Icon name="clock" size={14} /> {secondsLeft}s</span>}
      </div>
      <ol className="steps-list progress-list" aria-live="polite" aria-atomic="true">
        {stages.map(({ label, icon, step }) => (
          <li key={label}>
            <span className="step-number"><Icon name={step?.status === "succeeded" || (icon === "report" && status === "ready") ? "check" : icon} size={15} /></span>
            <div><strong>{label}</strong><p>{step ? connectorLabels[step.status] : icon === "report" && status === "ready" ? "Published" : icon === "report" && status === "partial" ? "Partial revision published" : icon === "report" && publishing ? "Verifying evidence and preparing the PDF" : finished ? "See research outcome" : "Waiting"}{step?.evidenceCount ? ` · ${step.evidenceCount} evidence item${step.evidenceCount === 1 ? "" : "s"}` : ""}</p></div>
          </li>
        ))}
      </ol>
      {networkError && !finished && !timedOut && <p className="progress-message" role="status">Connection interrupted. Retrying status…</p>}
      {timedOut && !finished && <div className="progress-message" role="status"><p>The 60-second window ended. {networkError ? "The latest status check failed. Try checking again." : "Check for an available result or retry submission."}</p>{run && <button className="text-button" type="button" onClick={onCheck}><Icon name="refresh" size={16} /> Check status</button>}</div>}
    </section>
  );
}

function SourceLink({ citation, full = false }: { citation: Citation; full?: boolean }) {
  const label = citation.title || websiteLabel(citation.url);
  return /^https?:\/\//i.test(citation.url) ?
    <a className={full ? "source-link" : "citation-link"} href={citation.url} target="_blank" rel="noreferrer">
      <span>{label}</span><Icon name="external" size={13} />
    </a> : <span>{label}</span>;
}

export function SnapshotPanel({ snapshot, run, library = false }: { snapshot?: Snapshot; run?: ResearchRunStatus; library?: boolean }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"facts" | "sources">("facts");
  const search = query.trim().toLowerCase();
  const matches = (...values: Array<string | null>) => !search || values.some((value) => value?.toLowerCase().includes(search));
  const claims = snapshot?.claims.filter((claim) => matches(claim.statement, claim.kind, ...claim.citations.map((citation) => citation.title)));
  const citations = snapshot?.citations.filter((citation) => matches(citation.title, citation.url, citation.kind));
  const coverage = run ? [...run.coverage.missing, ...run.coverage.limitations] : [];

  return (
    <section className="panel knowledge-panel" id="knowledge-panel">
      <div className="panel-heading-row">
        <PanelHeading icon="library" title={library ? "Knowledge library" : (snapshot?.businessName ?? "Business knowledge")} subtitle={snapshot ? `Published ${formatDate(snapshot.publishedAt)}` : "Published facts and their sources."} />
        {snapshot && <span className="tag status-ready">Published</span>}
      </div>
      {!snapshot ? <div className="empty-state"><span className="empty-icon"><Icon name="library" size={24} /></span><h3>No research published yet</h3><p>Start with a business website to build your knowledge library.</p></div> : (
        <>
          {snapshot.locationName && <p className="snapshot-location"><Icon name="pin" size={16} />{snapshot.locationName}</p>}
          <div className="knowledge-controls">
            <div className="segmented" aria-label="Knowledge type">
              <button type="button" aria-pressed={filter === "facts"} onClick={() => setFilter("facts")}>Facts <span>{snapshot.claims.length}</span></button>
              <button type="button" aria-pressed={filter === "sources"} onClick={() => setFilter("sources")}>Sources <span>{snapshot.citations.length}</span></button>
            </div>
            <label className="input-shell search-field"><Icon name="research" size={16} /><input aria-label="Search published knowledge" placeholder="Search knowledge" type="search" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          </div>
          {filter === "facts" && <div className="fact-list">
            {claims?.map((claim) => <article key={claim.id} className="fact">
              <div className="fact-heading"><span>{sentenceCase(claim.kind)}</span>{claim.status === "conflicting" && <span className="tag status-needs_input">Conflict</span>}</div>
              <p>{claim.statement}</p>
              {claim.citations.length > 0 && <div className="citation-list">
                {claim.citations.map((citation) => <SourceLink citation={citation} key={citation.sourceId} />)}
              </div>}
            </article>)}
            {claims?.length === 0 && <p className="empty-query">{search ? "No facts match this search." : "No facts are available in this revision."}</p>}
          </div>}
          {filter === "sources" && <div className="fact-list">
            {citations?.map((citation) => <article key={citation.sourceId} className="fact source-entry">
              <SourceLink full citation={citation} />
              <p>{sentenceCase(citation.kind)} · Retrieved {formatDate(citation.retrievedAt)}{citation.observedAt && ` · Observed ${formatDate(citation.observedAt)}`}</p>
            </article>)}
            {citations?.length === 0 && <p className="empty-query">{search ? "No sources match this search." : "No sources are available in this revision."}</p>}
          </div>}
        </>
      )}
      {coverage.length > 0 && <div className="coverage-notes"><h3><Icon name="alert" size={16} /> Coverage notes</h3><ul>{coverage.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>}
    </section>
  );
}

export function ReportLink({ businessId, snapshot, onCheck }: { businessId: string; snapshot: Snapshot; onCheck: () => Promise<Snapshot["pdfStatus"] | undefined> }) {
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState("");
  const base = `/api/businesses/${encodeURIComponent(businessId)}/snapshots/${encodeURIComponent(snapshot.snapshotId)}`;

  async function check() {
    setChecking(true);
    setNote("");
    try {
      const status = await onCheck();
      if (status !== "ready") setNote(status === "pending" ? "The PDF is still preparing." : "The PDF is currently unavailable.");
    } catch {
      setNote("Could not check the PDF. Try again.");
    } finally {
      setChecking(false);
    }
  }

  return <div className="report-actions">
    {snapshot.pdfStatus === "ready"
      ? <a className="button secondary" href={`${base}/report`}><Icon name="download" size={17} /> Download knowledge PDF</a>
      : <>
        <span className="tag status-partial"><Icon name="report" size={16} />{snapshot.pdfStatus === "pending" ? "PDF preparing" : "PDF unavailable"}</span>
        <button className="text-button" type="button" onClick={() => void check()} disabled={checking}><Icon name="refresh" size={16} /> {checking ? "Checking PDF…" : "Check PDF status"}</button>
        {note && <span className="small-note" role="status">{note}</span>}
      </>}
    {snapshot.chatAvailable && <a className="button secondary" href={`${base}/knowledge`}><Icon name="download" size={17} /> Download knowledge Markdown</a>}
  </div>;
}

export function ChatPanel({ snapshot, signedIn }: { snapshot?: Snapshot; signedIn: boolean }) {
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<Array<{ question: string; response: WorkspaceChatResult }>>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function ask(event: FormEvent) {
    event.preventDefault();
    if (!signedIn || !message.trim() || pending) return;
    const question = message.trim();
    setPending(true);
    setError("");
    try {
      const lastResponse = history.at(-1)?.response;
      const contextSnapshotId = lastResponse?.kind === "result" ? lastResponse.result.snapshotId : snapshot?.snapshotId;
      const response = await workspaceRequest<WorkspaceChatResult>("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: question,
          previousQuestions: history.slice(-chatHistoryLimit).map(({ question }) => question.slice(0, chatHistoryQuestionLimit)),
          contextSnapshotId,
        }),
        signal: AbortSignal.timeout(30000),
      });
      setHistory((previous) => [...previous, { question, response }]);
      setMessage("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not answer the question. Try again.");
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="panel chat-panel">
      <PanelHeading icon="chat" title="Ask your agent" subtitle="Search your saved research" />
      {history.length === 0 && <div className="empty-state"><span className="empty-icon"><Icon name="chat" size={24} /></span><h3>{signedIn ? "What would you like to know?" : "Sign in to ask your agent"}</h3><p>{signedIn ? "Include a business name or website from a saved report." : "Sign in to search your workspace’s published reports."}</p></div>}
      {history.length > 0 && <div className="chat-history" role="log" aria-label="Research chat">
        {history.map(({ question, response }, index) => <article key={index}>
          <p className="question">{question}</p>
          {response.kind === "clarification" ? <div className="answer"><p>{response.message}</p></div> :
            <div className="answer">
              <span className="fact-heading">{chatLabels[response.result.status]}</span><p>{response.result.answer}</p>
              <p className="small-note">{response.report.businessName}{response.report.locationName && ` · ${response.report.locationName}`} · {formatDate(response.report.publishedAt)}</p>
              <div className="citation-list">{response.result.citations.map((citation) => <SourceLink citation={citation} key={citation.sourceId} />)}</div>
              {response.report.downloadAvailable && <a className="text-button" href={`/api/businesses/${response.report.businessId}/snapshots/${response.result.snapshotId}/report`}>Download source PDF</a>}
            </div>}
        </article>)}
      </div>}
      {pending && <p className="small-note" role="status">Checking the published evidence…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      <form className="chat-form" onSubmit={ask}>
        <label className="input-shell"><input aria-label="Question about your saved research" placeholder="Ask about a researched business…" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={2000} disabled={!signedIn || pending} /></label>
        <button className="button primary send-button" type="submit" disabled={!signedIn || !message.trim() || pending} aria-label="Send question"><Icon name="send" size={17} /></button>
      </form>
      <details>
        <summary>Search the web with Gemini</summary>
        <p className="small-note">Ask about public business information. Results open in a new tab.</p>
        <form className="chat-form" action="/api/web-search" method="post" target="_blank" rel="noopener">
          <label className="input-shell"><input name="question" aria-label="Gemini web search question"
            placeholder="Ask about a business…" minLength={3} maxLength={500} required /></label>
          <button className="button secondary" type="submit">Search web</button>
        </form>
      </details>
    </section>
  );
}

function previewCopy(profile: AgentProfile) {
  const english = profile.language.trim().toLowerCase().split("-")[0] === "en";
  if (!english) {
    const translations: Record<string, string> = {
      es: "Puedo ayudarte a explorar el perfil de la empresa y sus fuentes publicadas.",
      fr: "Je peux vous aider à consulter le profil de l’entreprise et ses sources publiées.",
      de: "Ich helfe Ihnen gern, das Unternehmensprofil und die veröffentlichten Quellen zu erkunden.",
      pt: "Posso ajudar você a explorar o perfil da empresa e as fontes publicadas.",
      ur: "میں کاروباری پروفائل اور شائع شدہ ذرائع دیکھنے میں آپ کی مدد کر سکتا ہوں۔",
    };
    const translation = translations[profile.language.trim().toLowerCase().split("-")[0]];
    if (translation) return translation;
  }
  const opening = profile.formality === "formal" ? "Hello." : profile.formality === "casual" ? "Hey there!" : "Hello!";
  const introduction = profile.tone === "warm" ? "I’m happy to help you explore the business profile." : profile.tone === "direct" ? "Ask me about the business profile." : "I can help you navigate the business profile.";
  const detail = profile.verbosity === "concise" ? "" : " I’ll include links to the published sources.";
  const extra = profile.verbosity === "detailed" ? " If the evidence leaves a gap, I’ll explain what remains uncertain." : "";
  return `${opening} ${introduction}${detail}${extra}`;
}

export function AgentPanel({ businessId, current, onSaved }: {
  businessId?: string;
  current: VersionedProfile;
  onSaved: (profile: VersionedProfile) => void;
}) {
  const [draft, setDraft] = useState(current.profile);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const changed = Object.fromEntries(Object.entries(draft).filter(([field, value]) => current.profile[field as keyof AgentProfile] !== value));

  function update(field: keyof AgentProfile, value: string) {
    setDraft((previous) => ({ ...previous, [field]: value }));
    setFeedback(undefined);
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    const validation = agentProfileSchema.safeParse(draft);
    if (!validation.success) {
      setFeedback({ message: validation.error.issues[0]?.message ?? "Check the profile entries.", error: true });
      return;
    }
    if (!businessId) {
      onSaved({ profile: validation.data, version: current.version });
      setFeedback({ message: "Profile preferences will be saved with your next research run.", error: false });
      return;
    }
    setSaving(true);
    try {
      const normalizedChanges = Object.fromEntries(Object.keys(changed).map((field) => [field, validation.data[field as keyof AgentProfile]]));
      const saved = await workspaceRequest<VersionedProfile>(`/api/businesses/${encodeURIComponent(businessId)}/agent-profile`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...normalizedChanges, expectedVersion: current.version }),
        signal: AbortSignal.timeout(10000),
      });
      setDraft(saved.profile);
      onSaved(saved);
      setFeedback({ message: "Agent profile saved.", error: false });
    } catch (failure) {
      setFeedback({ message: failure instanceof Error ? failure.message : "Could not save the profile.", error: true });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="content-grid agent-grid">
      <section className="panel">
        <PanelHeading icon="agent" title="Agent personality" subtitle="Choose how your assistant communicates." />
        <form className="agent-form" onSubmit={save}>
          <div className="field-pair">
            <label className="field">Display name<input value={draft.displayName} onChange={(event) => update("displayName", event.target.value)} required /></label>
            <label className="field">Language code<input placeholder="en or es" title="Use a language code such as en, es, or fr" value={draft.language} onChange={(event) => update("language", event.target.value)} required /></label>
          </div>
          <div className="field-pair">
            <label className="field">Tone<select value={draft.tone} onChange={(event) => update("tone", event.target.value)}>{agentTones.map((value) => <option value={value} key={value}>{sentenceCase(value)}</option>)}</select></label>
            <label className="field">Formality<select value={draft.formality} onChange={(event) => update("formality", event.target.value)}>{agentFormalities.map((value) => <option value={value} key={value}>{sentenceCase(value)}</option>)}</select></label>
          </div>
          <label className="field">Verbosity<select value={draft.verbosity} onChange={(event) => update("verbosity", event.target.value)}>{agentVerbosities.map((value) => <option value={value} key={value}>{sentenceCase(value)}</option>)}</select></label>
          <label className="field">Style guidance <span className="optional">(optional)</span><textarea rows={4} placeholder="For example, use short paragraphs and explain technical terms." value={draft.styleGuidance} onChange={(event) => update("styleGuidance", event.target.value)} /></label>
          {feedback && <p className={feedback.error ? "form-error" : "small-note"} role={feedback.error ? "alert" : "status"}>{feedback.message}</p>}
          <button className="button primary" type="submit" disabled={saving || Object.keys(changed).length === 0}>{saving ? "Saving…" : "Save personality"}</button>
        </form>
      </section>
      <section className="panel preview-panel">
        <PanelHeading icon="chat" title="Style preview" subtitle="A sample message as you edit." />
        <div className="preview-message"><strong>{draft.displayName.trim() || "Research Assistant"}</strong><p>{previewCopy(draft)}</p></div>
        {draft.styleGuidance.trim() && <p className="small-note">Saved guidance applies to live answers.</p>}
      </section>
    </div>
  );
}
