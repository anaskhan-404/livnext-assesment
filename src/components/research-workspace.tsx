"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { defaultAgentProfile, publicWebsiteUrlSchema, type ResearchAdmission, type ResearchRunStatus } from "@/lib/contracts";
import {
  AgentPanel, ChatPanel, PanelHeading, ReadySteps, ReportLink, RunProgress, SnapshotPanel,
  formatDate, isActive, runLabels, websiteLabel, workspaceRequest, type VersionedProfile,
} from "./workspace-panels";
import { Icon, type IconName } from "./workspace-icons";

const initialWindow = 60000;
const resultRenderAllowance = 500;
const defaultProfile: VersionedProfile = { profile: defaultAgentProfile, version: 1 };
const lastRunStorageKey = "livnext.lastRun";

const views = [
  { key: "overview", label: "Overview", icon: "overview" },
  { key: "research", label: "Research", icon: "research" },
  { key: "knowledge", label: "Knowledge library", icon: "library" },
  { key: "agent", label: "Agent settings", icon: "agent" },
] as const satisfies ReadonlyArray<{ key: string; label: string; icon: IconName }>;

type View = (typeof views)[number]["key"];
type ResearchForm = { websiteUrl: string; businessNameHint: string; locationHint: string };
type LastRun = { runId: string; browserDeadline?: number };
const emptyForm: ResearchForm = { websiteUrl: "", businessNameHint: "", locationHint: "" };

function readLastRun(): LastRun | undefined {
  try {
    const value = window.localStorage.getItem(lastRunStorageKey);
    if (!value) return undefined;
    if (!value.startsWith("{")) return { runId: value };
    const saved = JSON.parse(value);
    if (typeof saved?.runId !== "string") return undefined;
    return { runId: saved.runId, browserDeadline: Number.isFinite(saved.browserDeadline) ? saved.browserDeadline : undefined };
  } catch { return undefined; }
}

function rememberLastRun(run?: LastRun) {
  try {
    if (run) window.localStorage.setItem(lastRunStorageKey, JSON.stringify(run));
    else window.localStorage.removeItem(lastRunStorageKey);
  } catch {
    // The authenticated history remains available when browser storage is disabled.
  }
}

function restoredDeadline(run: ResearchAdmission, saved?: LastRun) {
  const serverDeadline = Date.parse(run.deadlineAt) - resultRenderAllowance;
  return saved?.runId === run.runId && saved.browserDeadline !== undefined
    ? Math.min(saved.browserDeadline, serverDeadline)
    : serverDeadline;
}

function formFromRun(run: ResearchAdmission | ResearchRunStatus): ResearchForm {
  return { websiteUrl: run.websiteUrl, businessNameHint: run.businessNameHint ?? "", locationHint: run.locationHint ?? "" };
}

function errorMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.name !== "TimeoutError" && error.name !== "AbortError" ? error.message : fallback;
}

export function ResearchWorkspace() {
  const [view, setView] = useState<View>("overview");
  const [session, setSession] = useState<"loading" | "signed-out" | "signed-in">("loading");
  const [history, setHistory] = useState<ResearchAdmission[]>([]);
  const [historyError, setHistoryError] = useState("");
  const [historyCheck, setHistoryCheck] = useState(0);
  const [selected, setSelected] = useState<ResearchAdmission>();
  const [details, setDetails] = useState<ResearchRunStatus>();
  const [previousRevision, setPreviousRevision] = useState<ResearchRunStatus>();
  const [pollError, setPollError] = useState(false);
  const [pollAgain, setPollAgain] = useState(0);
  const [form, setForm] = useState<ResearchForm>(emptyForm);
  const [hintsOpen, setHintsOpen] = useState(false);
  const [deadline, setDeadline] = useState<number>();
  const [time, setTime] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [draftProfile, setDraftProfile] = useState(defaultProfile);
  const [savedProfile, setSavedProfile] = useState<{ businessId: string; profile: VersionedProfile }>();
  const [token, setToken] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [signInError, setSignInError] = useState("");
  const signInDialog = useRef<HTMLDialogElement>(null);
  const websiteInput = useRef<HTMLInputElement>(null);
  const businessNameInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ body: string; key: string }>(null);
  const admissionController = useRef<{ controller: AbortController; deadline: number }>(null);

  const current = details?.runId === selected?.runId ? details : undefined;
  const run = submitting ? undefined : current ?? selected;
  const prior = previousRevision?.businessId === selected?.businessId ? previousRevision : undefined;
  const snapshotRun = current?.snapshot ? current : prior;
  const snapshot = snapshotRun?.snapshot;
  const businessId = selected?.businessId;
  const serverProfile = current?.agentProfile ?? prior?.agentProfile;
  const localProfile = savedProfile?.businessId === businessId ? savedProfile?.profile : undefined;
  const versionedProfile = localProfile && localProfile.version >= (serverProfile?.version ?? 0) ? localProfile : serverProfile ?? draftProfile;
  const seconds = deadline ? Math.max(0, Math.ceil((deadline - time) / 1000)) : 0;
  const timedOut = deadline !== undefined && seconds === 0;
  const waiting = !timedOut && (submitting || isActive(run?.status));
  const activeRunId = selected?.runId;
  const previousRunId = history.find((item) => item.businessId === businessId && item.runId !== activeRunId && (!selected || item.acceptedAt < selected.acceptedAt) && (item.status === "ready" || item.status === "partial"))?.runId;

  useEffect(() => {
    const controller = new AbortController();
    workspaceRequest<{ authenticated: boolean }>("/api/session", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
      .then((result) => setSession(result.authenticated ? "signed-in" : "signed-out"))
      .catch(() => { if (!controller.signal.aborted) setSession("signed-out"); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (session !== "signed-in") return;
    const controller = new AbortController();
    workspaceRequest<{ runs: ResearchAdmission[] }>("/api/research-runs", { signal: controller.signal })
      .then(({ runs }) => {
        if (controller.signal.aborted) return;
        setHistory(runs);
        setHistoryError("");
        if (activeRunId || admissionController.current) return;
        const lastRun = readLastRun();
        const restored = runs.find((item) => item.runId === lastRun?.runId) ?? runs[0];
        if (restored) {
          setSelected(restored);
          setForm(formFromRun(restored));
          setHintsOpen(Boolean(restored.businessNameHint || restored.locationHint));
          setTime(Date.now());
          const browserDeadline = restoredDeadline(restored, lastRun);
          setDeadline(browserDeadline);
          rememberLastRun({ runId: restored.runId, browserDeadline });
        }
      })
      .catch((error) => { if (!controller.signal.aborted) setHistoryError(errorMessage(error, "Could not load the research history.")); });
    return () => controller.abort();
  }, [session, historyCheck, activeRunId]);

  useEffect(() => {
    if (!deadline) return;
    const updateClock = () => setTime(Date.now());
    const timer = window.setInterval(updateClock, 1000);
    const expiration = window.setTimeout(() => {
      setTime(Math.max(Date.now(), deadline));
      if (admissionController.current?.deadline === deadline) admissionController.current.controller.abort();
      window.clearInterval(timer);
    }, Math.max(0, deadline - Date.now()));
    document.addEventListener("visibilitychange", updateClock);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(expiration);
      document.removeEventListener("visibilitychange", updateClock);
    };
  }, [deadline]);

  useEffect(() => {
    if (session !== "signed-in" || !activeRunId) return;
    const controller = new AbortController();
    let nextCheck: number | undefined;
    async function check() {
      try {
        const status = await workspaceRequest<ResearchRunStatus>(`/api/research-runs/${encodeURIComponent(activeRunId!)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
        });
        if (controller.signal.aborted) return;
        setDetails(status);
        setPollError(false);
        setHistory((items) => items.map((item) => item.runId === status.runId ? { ...item, status: status.status } : item));
        if (isActive(status.status) && deadline && Date.now() < deadline) {
          nextCheck = window.setTimeout(check, 1000);
        }
      } catch {
        if (controller.signal.aborted) return;
        setPollError(true);
        if (deadline && Date.now() < deadline) nextCheck = window.setTimeout(check, 1000);
      }
    }
    void check();
    return () => { controller.abort(); window.clearTimeout(nextCheck); };
  }, [session, activeRunId, deadline, pollAgain]);

  useEffect(() => {
    if (!previousRunId || current?.snapshot || session !== "signed-in") return;
    const controller = new AbortController();
    workspaceRequest<ResearchRunStatus>(`/api/research-runs/${encodeURIComponent(previousRunId)}`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted && result.snapshot) setPreviousRevision(result); })
      .catch(() => undefined);
    return () => controller.abort();
  }, [previousRunId, current?.snapshot, session]);

  function selectRun(saved: ResearchAdmission) {
    setSelected(saved);
    setForm(formFromRun(saved));
    setHintsOpen(Boolean(saved.businessNameHint || saved.locationHint));
    setTime(Date.now());
    const browserDeadline = restoredDeadline(saved, readLastRun());
    setDeadline(browserDeadline);
    setPollError(false);
    setPollAgain((value) => value + 1);
    setSubmitError("");
    rememberLastRun({ runId: saved.runId, browserDeadline });
    navigate("overview");
  }

  function openSignIn() {
    setSignInError("");
    signInDialog.current?.showModal();
  }

  async function signIn(event: FormEvent) {
    event.preventDefault();
    if (signingIn || !token.trim()) return;
    setSigningIn(true);
    setSignInError("");
    try {
      const result = await workspaceRequest<{ authenticated: boolean }>("/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accessToken: token.trim() }),
        signal: AbortSignal.timeout(10000),
      });
      if (!result.authenticated) throw new Error("The access token did not start a session.");
      setSession("signed-in");
      signInDialog.current?.close();
    } catch (error) {
      setSignInError(errorMessage(error, "Sign-in timed out. Please try again."));
    } finally {
      setToken("");
      setSigningIn(false);
    }
  }

  async function signOut() {
    setAccountError("");
    try {
      const response = await fetch("/api/session", { method: "DELETE", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Could not sign out. Please try again.");
      setSession("signed-out");
      setSelected(undefined);
      setDetails(undefined);
      setHistory([]);
      setHistoryError("");
      setDeadline(undefined);
      setPreviousRevision(undefined);
      setSavedProfile(undefined);
      setDraftProfile(defaultProfile);
      setForm(emptyForm);
      setSubmitError("");
      setView("overview");
      attempt.current = null;
      rememberLastRun();
    } catch (error) { setAccountError(errorMessage(error, "Could not sign out. Please try again.")); }
  }

  async function startResearch(input: ResearchForm) {
    if (submitting || waiting) return;
    if (session !== "signed-in") { openSignIn(); return; }
    const url = input.websiteUrl.trim();
    const parsed = publicWebsiteUrlSchema.safeParse(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    if (!parsed.success) {
      setSubmitError("Enter a public business website, such as example.com.");
      websiteInput.current?.focus();
      return;
    }
    const body = JSON.stringify({
      websiteUrl: parsed.data,
      ...(input.businessNameHint.trim() && { businessNameHint: input.businessNameHint.trim() }),
      ...(input.locationHint.trim() && { locationHint: input.locationHint.trim() }),
      ...(!businessId && { agentProfile: draftProfile.profile }),
    });
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
    const submittedAt = Date.now();
    const browserDeadline = submittedAt + initialWindow - resultRenderAllowance;
    setTime(submittedAt);
    setDeadline(browserDeadline);
    setSubmitError("");
    setSubmitting(true);
    setPollError(false);
    const controller = new AbortController();
    admissionController.current = { controller, deadline: browserDeadline };
    try {
      const accepted = await workspaceRequest<ResearchAdmission>("/api/research-runs", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": attempt.current.key },
        body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(initialWindow)]),
      });
      if (current?.snapshot) setPreviousRevision(current);
      setSelected(accepted);
      setHistory((items) => [accepted, ...items.filter((item) => item.runId !== accepted.runId)]);
      setForm(formFromRun(accepted));
      const cutoff = Math.min(browserDeadline, restoredDeadline(accepted));
      setDeadline(cutoff);
      rememberLastRun({ runId: accepted.runId, browserDeadline: cutoff });
      attempt.current = null;
      setPollAgain((value) => value + 1);
    } catch (error) {
      setSubmitError(errorMessage(error, "Submission did not finish within 60 seconds. Retry to check the same request."));
    } finally {
      admissionController.current = null;
      setSubmitting(false);
    }
  }

  function navigate(next: View) {
    if (next === view) return;
    setView(next);
    window.scrollTo(0, 0);
  }

  function focusHints() {
    setHintsOpen(true);
    window.requestAnimationFrame(() => {
      businessNameInput.current?.scrollIntoView({ block: "center" });
      businessNameInput.current?.focus({ preventScroll: true });
    });
  }

  function updateForm(field: keyof ResearchForm, value: string) {
    setForm((previous) => ({ ...previous, [field]: value }));
    setSubmitError("");
  }

  async function checkReport() {
    if (!snapshotRun?.snapshot) return undefined;
    const updated = await workspaceRequest<ResearchRunStatus>(`/api/research-runs/${encodeURIComponent(snapshotRun.runId)}`, { signal: AbortSignal.timeout(6000) });
    if (updated.snapshot?.snapshotId !== snapshotRun.snapshot.snapshotId) return undefined;
    if (snapshotRun.runId === activeRunId) setDetails((value) => value?.runId === updated.runId ? updated : value);
    else setPreviousRevision((value) => value?.runId === updated.runId ? updated : value);
    return updated.snapshot.pdfStatus;
  }

  const websiteForm = (
    <section className="panel start-panel" id="start-panel">
      <PanelHeading icon="globe" title="Research a business" subtitle="Enter a public website to start building its profile." />
      <form className="research-form" onSubmit={(event) => { event.preventDefault(); void startResearch(form); }}>
        <label className="field-label" htmlFor="website-url">Business website</label>
        <div className="url-row">
          <div className="input-shell url-field"><Icon name="link" size={18} /><input ref={websiteInput} id="website-url" placeholder="https://example.com" value={form.websiteUrl} onChange={(event) => updateForm("websiteUrl", event.target.value)} inputMode="url" autoComplete="url" maxLength={2048} required /></div>
          <button className="button primary start-button" type="submit" disabled={waiting || session === "loading"}>{waiting ? "Research in progress" : "Start research"} <Icon name="arrow" size={17} /></button>
        </div>
        <button className="text-button hint-toggle" type="button" aria-expanded={hintsOpen} aria-controls="identity-hints" onClick={() => setHintsOpen(!hintsOpen)}><Icon name={hintsOpen ? "down" : "plus"} size={16} /> Business name or location hints <span className="optional">Optional</span></button>
        <div className="field-pair" id="identity-hints" hidden={!hintsOpen}>
          <label className="field">Business name<input ref={businessNameInput} autoComplete="organization" placeholder="Acme Studio" value={form.businessNameHint} onChange={(event) => updateForm("businessNameHint", event.target.value)} maxLength={160} /></label>
          <label className="field">Location<input placeholder="Portland, Oregon" value={form.locationHint} onChange={(event) => updateForm("locationHint", event.target.value)} maxLength={160} /></label>
        </div>
        {submitError && <p className="form-error" role="alert">{submitError}</p>}
      </form>
    </section>
  );

  const researchProgress = (run || submitting || (timedOut && !submitError)) ?
    <RunProgress run={run} timedOut={timedOut} secondsLeft={seconds} networkError={pollError} onCheck={() => setPollAgain((value) => value + 1)} /> : <ReadySteps />;

  const historyPanel = (
    <section className="panel history-panel">
      <PanelHeading icon="clock" title="Research history" subtitle="Reopen a run or review its published evidence." />
      {historyError && <p className="form-error" role="alert">{historyError} <button type="button" className="text-button" onClick={() => setHistoryCheck((value) => value + 1)}>Retry</button></p>}
      {history.length === 0 ? <div className="empty-state"><span className="empty-icon"><Icon name="clock" size={24} /></span><h3>No research runs yet</h3><p>Your submitted websites will appear here.</p></div> : (
        <ul className="history-list">{history.map((item) => <li key={item.runId}>
          <button type="button" onClick={() => selectRun(item)} aria-current={activeRunId === item.runId ? "true" : undefined}>
            <span className="feature-icon"><Icon name="globe" size={17} /></span>
            <span className="history-name"><strong>{item.businessNameHint || websiteLabel(item.websiteUrl)}</strong><small>{formatDate(item.acceptedAt)}{item.locationHint && ` · ${item.locationHint}`}</small></span>
            <span className={`tag status-${item.status}`}>{runLabels[item.status]}</span><Icon name="chevron" size={16} />
          </button>
        </li>)}</ul>
      )}
    </section>
  );

  return (
    <div className="workspace">
      <a className="skip-link" href="#workspace-main">Skip to content</a>
      <aside className="sidebar">
        <button type="button" className="brand" onClick={() => navigate("overview")} aria-label="Livnext overview"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span><span>livnext<span className="brand-period">.</span></span></button>
        <div className="sidebar-body">
          <nav aria-label="Workspace navigation">
            <p className="nav-label">WORKSPACE</p>
            {views.map(({ key, label, icon }) => <button type="button" key={key} className={view === key ? "nav-item current" : "nav-item"} aria-current={view === key ? "page" : undefined} onClick={() => navigate(key)}><Icon name={icon} size={18} /><span>{label}</span></button>)}
          </nav>
          <div className="sidebar-bottom">
            <div className="workspace-identity"><span className="workspace-symbol"><Icon name="globe" size={18}/></span><span><strong>Research workspace</strong><small>{session === "signed-in" ? "Private session" : "Guest session"}</small></span></div>
          </div>
        </div>
      </aside>

      <div className="workspace-body">
        <header className="topbar">
          <div className="breadcrumb"><span>Workspace</span><Icon name="chevron" size={14} /><strong>{views.find(({ key }) => key === view)?.label}</strong></div>
          <div className="account">
            {session === "signed-in" ? <button type="button" className="button secondary account-button" onClick={() => void signOut()} disabled={submitting}><Icon name="logout" size={17} /> Sign out</button> : <button type="button" className="button secondary account-button" onClick={openSignIn} disabled={session === "loading"}><Icon name="key" size={17} /> Sign in</button>}
          </div>
        </header>
        <main id="workspace-main" className="main-content" tabIndex={-1}>
          {accountError && <p className="form-error account-error" role="alert">{accountError}</p>}
          {view === "overview" && <>
            <section className="hero">
              <div className="hero-art" aria-hidden="true"><span className="orbit orbit-one" /><span className="orbit orbit-two" /><span className="orbit orbit-three" /><span className="orbit orbit-four" /><span className="orbit orbit-five" /><span className="orbit-dot dot-one" /><span className="orbit-dot dot-two" /><span className="orbit-dot dot-three" /></div>
              <div className="hero-content">
                <h1>Business research,<br />with sources built in.</h1>
                <p>Turn a business website into a cited profile, a downloadable report, and an assistant you can ask.</p>
              </div>
            </section>
            <div className="content-grid start-grid">{websiteForm}{researchProgress}</div>
            {current?.status === "needs_input" && <div className="notice"><Icon name="pin" size={20} /><div><strong>Confirm the business or location</strong><p>Add the business name or a location hint, then start a new run.</p></div><button type="button" className="button secondary" onClick={focusHints}>Add hints</button></div>}
            {current?.status === "failed" && <div className="notice"><Icon name="alert" size={20} /><div><strong>Research could not be completed</strong><p>{current.coverage.limitations[0] ?? "Check the website and start another run."}</p></div><button type="button" className="button secondary" onClick={() => void startResearch(formFromRun(current))} disabled={waiting}><Icon name="refresh" size={17} /> Retry research</button></div>}
            <div className="section-heading knowledge-heading"><div><h2>Research results</h2>{snapshot && prior?.snapshot === snapshot && <p>Showing your previous published revision.</p>}</div>
              {snapshot && snapshotRun && <div className="report-actions"><button type="button" className="button secondary" disabled={waiting} onClick={() => void startResearch(formFromRun(current ?? snapshotRun))}><Icon name="refresh" size={17} /> Refresh research</button><ReportLink businessId={snapshotRun.businessId} snapshot={snapshot} onCheck={checkReport} /></div>}
              {!snapshot && <button type="button" className="text-button" onClick={() => navigate("knowledge")}>Open library <Icon name="arrow" size={17} /></button>}
            </div>
            <div className="content-grid results-grid"><SnapshotPanel key={`knowledge-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} run={snapshotRun ?? current} /><ChatPanel key={`chat-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} businessId={snapshotRun?.businessId} profile={versionedProfile.profile} /></div>
          </>}
          {view === "research" && <>
            <div className="section-heading page-heading"><div><h1>Research</h1><p>Start a new run or revisit earlier work.</p></div></div>
            <div className="content-grid start-grid">{websiteForm}{researchProgress}</div>
            {historyPanel}
          </>}
          {view === "knowledge" && <>
            <div className="section-heading page-heading"><div><h1>Knowledge library</h1><p>Browse the claims and sources in your published research.</p></div>{snapshot && snapshotRun && <ReportLink businessId={snapshotRun.businessId} snapshot={snapshot} onCheck={checkReport} />}</div>
            <div className="content-grid results-grid"><SnapshotPanel key={`knowledge-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} run={snapshotRun ?? current} library /><ChatPanel key={`chat-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} businessId={snapshotRun?.businessId} profile={versionedProfile.profile} /></div>
            {historyPanel}
          </>}
          {view === "agent" && <>
            <div className="section-heading page-heading"><div><h1>Agent settings</h1><p>Personalize your research assistant.</p></div></div>
            <AgentPanel key={businessId ? `${businessId}-${current ? "loaded" : "initial"}` : "draft"} businessId={current?.businessId} current={versionedProfile} onSaved={(profile) => { if (current) setSavedProfile({ businessId: current.businessId, profile }); else setDraftProfile(profile); }} />
          </>}
        </main>
      </div>

      <dialog className="sign-in-dialog" ref={signInDialog} aria-labelledby="workspace-sign-in-title" onClose={() => { setToken(""); setSignInError(""); }}>
        <div className="dialog-heading"><PanelHeading icon="key" title="Sign in to Livnext" subtitle="Enter your workspace access token." titleId="workspace-sign-in-title" /><button type="button" className="icon-button" onClick={() => signInDialog.current?.close()} aria-label="Close sign-in"><Icon name="close" size={19} /></button></div>
        <form className="agent-form" onSubmit={signIn}>
          <label className="field">Access token<input type="password" value={token} onChange={(event) => setToken(event.target.value)} required autoComplete="off" autoFocus /></label>
          {signInError && <p className="form-error" role="alert">{signInError}</p>}
          <button type="submit" className="button primary" disabled={signingIn || !token.trim()}>{signingIn ? "Signing in…" : "Sign in"} <Icon name="arrow" size={16} /></button>
        </form>
      </dialog>
    </div>
  );
}
