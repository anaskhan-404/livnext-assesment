"use client";

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { defaultAgentProfile, publicWebsiteUrlSchema, type ResearchAdmission, type ResearchRunStatus } from "@/lib/contracts";
import {
  AgentPanel, ChatPanel, PanelHeading, ReadySteps, ReportLink, RunProgress, SnapshotPanel, WorkspaceRequestError,
  formatDate, isActive, runLabels, websiteLabel, workspaceRequest, type VersionedProfile,
} from "./workspace-panels";
import { Icon, type IconName } from "./workspace-icons";

const initialWindow = 60000;
const resultRenderAllowance = 500;
const defaultProfile: VersionedProfile = { profile: defaultAgentProfile, version: 1 };
const lastRunStorageKey = "livnext.lastRun";
const subscribeToHydration = () => () => {};
const browserSnapshot = () => true;
const serverSnapshot = () => false;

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
  const hydrated = useSyncExternalStore(subscribeToHydration, browserSnapshot, serverSnapshot);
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
  const [authMode, setAuthMode] = useState<"sign-in" | "sign-up" | "access-token">("sign-in");
  const [email, setEmail] = useState("");
  const [credential, setCredential] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [accountError, setAccountError] = useState("");
  const [signInError, setSignInError] = useState("");
  const signInDialog = useRef<HTMLDialogElement>(null);
  const websiteInput = useRef<HTMLInputElement>(null);
  const businessNameInput = useRef<HTMLInputElement>(null);
  const attempt = useRef<{ body: string; key: string }>(null);
  const pendingResearch = useRef<ResearchForm>(null);
  const admissionController = useRef<{ controller: AbortController; deadline: number }>(null);

  const current = details?.runId === selected?.runId ? details : undefined;
  const run = submitting ? undefined : current ?? selected;
  const prior = previousRevision && selected && previousRevision.businessId === selected.businessId &&
    previousRevision.acceptedAt < selected.acceptedAt ? previousRevision : undefined;
  const snapshotRun = current?.snapshot ? current : prior;
  const snapshot = snapshotRun?.snapshot;
  const businessId = selected?.businessId;
  const serverProfile = current?.agentProfile ?? prior?.agentProfile;
  const localProfile = savedProfile?.businessId === businessId ? savedProfile?.profile : undefined;
  const versionedProfile = localProfile && localProfile.version >= (serverProfile?.version ?? 0) ? localProfile : serverProfile ?? draftProfile;
  const seconds = deadline ? Math.max(0, Math.ceil((deadline - time) / 1000)) : 0;
  const timedOut = deadline !== undefined && seconds === 0;
  const waiting = !timedOut && (submitting || isActive(run?.status));
  const trackDeadline = submitting || !run || isActive(run.status);
  const activeRunId = selected?.runId;
  const previousRunId = history.find((item) => item.businessId === businessId && item.runId !== activeRunId && (!selected || item.acceptedAt < selected.acceptedAt) && (item.status === "ready" || item.status === "partial"))?.runId;

  const restoreHistory = useEffectEvent((runs: ResearchAdmission[]) => {
    setHistory((items) => {
      const byId = new Map(runs.map((item) => [item.runId, item]));
      for (const item of items) {
        const fetched = byId.get(item.runId);
        if (!fetched || (isActive(fetched.status) && !isActive(item.status))) byId.set(item.runId, item);
      }
      return [...byId.values()].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt)).slice(0, 50);
    });
    setHistoryError("");
    if (activeRunId || admissionController.current) return;
    const lastRun = readLastRun();
    const restored = runs.find((item) => item.runId === lastRun?.runId) ?? runs[0];
    if (!restored) return;
    setSelected(restored);
    setForm(formFromRun(restored));
    setHintsOpen(Boolean(restored.businessNameHint || restored.locationHint));
    setTime(Date.now());
    const browserDeadline = restoredDeadline(restored, lastRun);
    setDeadline(browserDeadline);
    rememberLastRun({ runId: restored.runId, browserDeadline });
  });

  useEffect(() => {
    const controller = new AbortController();
    const resolveSession = (result: "signed-in" | "signed-out") => {
      if (!controller.signal.aborted) setSession((previous) => previous === "loading" ? result : previous);
    };
    workspaceRequest<{ authenticated: boolean }>("/api/session", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) })
      .then((result) => resolveSession(result.authenticated ? "signed-in" : "signed-out"))
      .catch(() => resolveSession("signed-out"));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (session !== "signed-in") return;
    const controller = new AbortController();
    workspaceRequest<{ runs: ResearchAdmission[] }>("/api/research-runs", { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]) })
      .then(({ runs }) => {
        if (!controller.signal.aborted) restoreHistory(runs);
      })
      .catch((error) => { if (!controller.signal.aborted) setHistoryError(errorMessage(error, "Could not load the research history.")); });
    return () => controller.abort();
  }, [session, historyCheck]);

  useEffect(() => {
    if (!deadline || !trackDeadline) return;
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
  }, [deadline, trackDeadline]);

  useEffect(() => {
    if (session !== "signed-in" || !activeRunId) return;
    const controller = new AbortController();
    let nextCheck: number | undefined;
    let failures = 0;
    async function check() {
      try {
        const status = await workspaceRequest<ResearchRunStatus>(`/api/research-runs/${encodeURIComponent(activeRunId!)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(6000)]),
        });
        if (controller.signal.aborted) return;
        setDetails(status);
        failures = 0;
        setPollError(false);
        setHistory((items) => items.map((item) => item.runId === status.runId ? { ...item, status: status.status } : item));
        if (isActive(status.status) && deadline && Date.now() < deadline) {
          nextCheck = window.setTimeout(check, 1000);
        }
      } catch {
        if (controller.signal.aborted) return;
        setPollError(true);
        if (deadline && Date.now() < deadline) nextCheck = window.setTimeout(check, Math.min(1000 * 2 ** failures++, 4000));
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
    changeAuthMode("sign-in");
    signInDialog.current?.showModal();
  }

  function changeAuthMode(mode: typeof authMode) {
    setAuthMode(mode);
    setCredential("");
    setSignInError("");
  }

  async function authenticate(event: FormEvent) {
    event.preventDefault();
    if (signingIn || !credential) return;
    setSigningIn(true);
    setSignInError("");
    const signingUp = authMode === "sign-up";
    const body = authMode === "access-token" ? { accessToken: credential.trim() } : { email, password: credential };
    try {
      const result = await workspaceRequest<{ authenticated: boolean }>(signingUp ? "/api/accounts" : "/api/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      if (!result.authenticated) throw new Error("The workspace session could not be started.");
      const pending = pendingResearch.current;
      pendingResearch.current = null;
      setSession("signed-in");
      signInDialog.current?.close();
      if (pending) void startResearch(pending, true);
    } catch (error) {
      setSignInError(errorMessage(error, "The request timed out. Please try again."));
    } finally {
      setCredential("");
      setSigningIn(false);
    }
  }

  function clearWorkspace() {
    setSession("signed-out");
    setSelected(undefined);
    setDetails(undefined);
    setHistory([]);
    setHistoryError("");
    setDeadline(undefined);
    setPreviousRevision(undefined);
    setSavedProfile(undefined);
    setDraftProfile(defaultProfile);
    attempt.current = null;
    rememberLastRun();
  }

  async function signOut() {
    setAccountError("");
    try {
      const response = await fetch("/api/session", { method: "DELETE", signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error("Could not sign out. Please try again.");
      clearWorkspace();
      setForm(emptyForm);
      setSubmitError("");
      setView("overview");
    } catch (error) { setAccountError(errorMessage(error, "Could not sign out. Please try again.")); }
  }

  async function startResearch(input: ResearchForm, signedIn = session === "signed-in") {
    if (admissionController.current || submitting || waiting) return;
    const url = input.websiteUrl.trim();
    const parsed = publicWebsiteUrlSchema.safeParse(/^[a-z][a-z\d+.-]*:\/\//i.test(url) ? url : `https://${url}`);
    if (!parsed.success) {
      setSubmitError("Enter a public business website, such as example.com.");
      websiteInput.current?.focus();
      return;
    }
    if (!signedIn) {
      pendingResearch.current = input;
      openSignIn();
      return;
    }
    const body = JSON.stringify({
      websiteUrl: parsed.data,
      ...(input.businessNameHint.trim() && { businessNameHint: input.businessNameHint.trim() }),
      ...(input.locationHint.trim() && { locationHint: input.locationHint.trim() }),
      ...(!businessId && { agentProfile: draftProfile.profile }),
    });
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
      if (attempt.current?.body !== body) {
        const random = crypto.getRandomValues(new Uint8Array(16));
        attempt.current = { body, key: Array.from(random, (byte) => byte.toString(16).padStart(2, "0")).join("") };
      }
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
      if (error instanceof WorkspaceRequestError && error.status === 401) {
        clearWorkspace();
        pendingResearch.current = input;
        openSignIn();
      }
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
      <form className="research-form" method="post" onSubmit={(event) => { event.preventDefault(); void startResearch(form); }}>
        <label className="field-label" htmlFor="website-url">Business website</label>
        <div className="url-row">
          <div className="input-shell url-field"><Icon name="link" size={18} /><input ref={websiteInput} id="website-url" placeholder="https://example.com" value={form.websiteUrl} onChange={(event) => updateForm("websiteUrl", event.target.value)} inputMode="url" autoComplete="url" maxLength={2048} required /></div>
          <button className="button primary start-button" type="submit" disabled={!hydrated || waiting}>{waiting ? "Research in progress" : "Start research"} <Icon name="arrow" size={17} /></button>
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

  const researchNotice = !submitting && (current?.status === "needs_input" ? (
    <div className="notice"><Icon name="pin" size={20} /><div><strong>Confirm the business or location</strong><p>Add the business name or a location hint, then start a new run.</p></div><button type="button" className="button secondary" onClick={focusHints}>Add hints</button></div>
  ) : current?.status === "failed" && (
    <div className="notice"><Icon name="alert" size={20} /><div><strong>Research could not be completed</strong><p>{current.coverage.limitations[0] ?? "Check the website and start another run."}</p></div><button type="button" className="button secondary" onClick={() => void startResearch(formFromRun(current))} disabled={waiting}><Icon name="refresh" size={17} /> Retry research</button></div>
  ));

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
            {session === "signed-in" ? <button type="button" className="button secondary account-button" onClick={() => void signOut()} disabled={submitting}><Icon name="logout" size={17} /> Sign out</button> : <button type="button" className="button secondary account-button" onClick={openSignIn}><Icon name="key" size={17} /> Sign in</button>}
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
            {researchNotice}
            <div className="section-heading knowledge-heading"><div><h2>Research results</h2>{snapshot && prior?.snapshot === snapshot && <p>Showing your previous published revision.</p>}</div>
              {snapshot && snapshotRun && <div className="report-actions"><button type="button" className="button secondary" disabled={waiting} onClick={() => void startResearch(formFromRun(current ?? snapshotRun))}><Icon name="refresh" size={17} /> Refresh research</button><ReportLink businessId={snapshotRun.businessId} snapshot={snapshot} onCheck={checkReport} /></div>}
              {!snapshot && <button type="button" className="text-button" onClick={() => navigate("knowledge")}>Open library <Icon name="arrow" size={17} /></button>}
            </div>
            <div className="content-grid results-grid"><SnapshotPanel key={`knowledge-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} run={snapshotRun ?? current} /><ChatPanel key={`chat-${snapshot?.snapshotId ?? "empty"}`} snapshot={snapshot} businessId={snapshotRun?.businessId} profile={versionedProfile.profile} /></div>
          </>}
          {view === "research" && <>
            <div className="section-heading page-heading"><div><h1>Research</h1><p>Start a new run or revisit earlier work.</p></div></div>
            <div className="content-grid start-grid">{websiteForm}{researchProgress}</div>
            {researchNotice}
            {current?.snapshot && <button type="button" className="button secondary" onClick={() => navigate("knowledge")}>View knowledge document <Icon name="arrow" size={17} /></button>}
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

      <dialog className="sign-in-dialog" ref={signInDialog} aria-labelledby="workspace-sign-in-title" onClose={() => { pendingResearch.current = null; setCredential(""); setSignInError(""); }}>
        <div className="dialog-heading"><PanelHeading icon="key" title={authMode === "sign-up" ? "Create your account" : "Sign in to Livnext"} subtitle={authMode === "access-token" ? "Enter your workspace access token." : undefined} titleId="workspace-sign-in-title" /><button type="button" className="icon-button" onClick={() => signInDialog.current?.close()} aria-label="Close account dialog"><Icon name="close" size={19} /></button></div>
        <form className="agent-form" onSubmit={authenticate}>
          {authMode !== "access-token" && <label className="field">Email<input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" maxLength={254} required autoFocus /></label>}
          <label className="field">{authMode === "access-token" ? "Access token" : "Password"}
            <input key={authMode} type="password" value={credential} onChange={(event) => setCredential(event.target.value)} required
              minLength={authMode === "sign-up" ? 15 : undefined} maxLength={128}
              autoComplete={authMode === "sign-up" ? "new-password" : authMode === "access-token" ? "off" : "current-password"}
              aria-describedby={authMode === "sign-up" ? "signup-password-help" : undefined} />
            {authMode === "sign-up" && <small id="signup-password-help">Use at least 15 characters.</small>}
          </label>
          {signInError && <p className="form-error" role="alert">{signInError}</p>}
          <button type="submit" className="button primary" disabled={signingIn}>{signingIn ? "Please wait…" : authMode === "sign-up" ? "Create account" : "Sign in"} <Icon name="arrow" size={16} /></button>
          {authMode === "sign-in" ? <div className="report-actions">
            <button type="button" className="text-button" onClick={() => changeAuthMode("sign-up")} disabled={signingIn}>Create an account</button>
            <button type="button" className="text-button" onClick={() => changeAuthMode("access-token")} disabled={signingIn}>Use an access token</button>
          </div> : <button type="button" className="text-button" onClick={() => changeAuthMode("sign-in")} disabled={signingIn}>Back to sign in</button>}
        </form>
      </dialog>
    </div>
  );
}
