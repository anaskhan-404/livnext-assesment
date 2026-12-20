import { z } from "zod";
import { researchRequestSchema, type ConnectorOutcome } from "../../lib/contracts";
import { claimedJobSchema } from "../db/types";
import {
  claimJob, finishJob, listQueuedTenants, publishJob, renewLease, updateConnector,
  type ClaimedJob, type PublishEvidence,
} from "../db/repository";
import { extract } from "./extract";
import { ResearchError } from "./responses";
import { search, type Branch } from "./search";

const jobSchema = claimedJobSchema.extend(researchRequestSchema.omit({ agentProfile: true }).shape);

function stageSignal(parent: AbortSignal, until: number) {
  const remaining = until - Date.now();
  return remaining <= 0 ? AbortSignal.abort() : AbortSignal.any([parent, AbortSignal.timeout(remaining)]);
}

function record(job: ClaimedJob, stage: string, start: number, fields: {
  code?: string; evidenceCount?: number; consulted?: number;
  usage?: { input_tokens: number; output_tokens: number };
} = {}) {
  console.info(JSON.stringify({ runId: job.runId, stage, elapsedMs: Date.now() - start, ...fields }));
}

function failureCode(error: unknown, signal: AbortSignal) {
  if (signal.aborted) return "deadline_exceeded";
  return error instanceof ResearchError ? error.code : "provider_unavailable";
}

async function runJob(job: ClaimedJob) {
  const accepted = Date.parse(job.acceptedAt);
  const deadline = Date.parse(job.deadlineAt);
  const lease = new AbortController();
  // Leave the database a final margin to check and commit publication at 56s.
  const signal = stageSignal(lease.signal, Math.min(deadline, accepted + 55_000));
  record(job, "queue", accepted);
  let renewalPending = false;
  const heartbeat = setInterval(async () => {
    if (renewalPending || signal.aborted) return;
    renewalPending = true;
    try {
      if (!await renewLease(job)) lease.abort();
    } catch {
      lease.abort();
    } finally {
      renewalPending = false;
    }
  }, 5000);
  const stopped = () => signal.aborted || Date.now() >= deadline;
  const fail = async (status: "failed" | "needs_input", message: string) => {
    if (!stopped()) await finishJob(job, status, { missing: [], limitations: [message] });
  };
  const grace = new AbortController();
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const branch = async (name: Branch) => {
    const started = Date.now();
    const cutoff = stageSignal(signal, Math.min(accepted + 31_000, deadline - 5000));
    const searchSignal = name === "external" ? AbortSignal.any([cutoff, grace.signal]) : cutoff;
    let outcome: ConnectorOutcome;
    let evidence: PublishEvidence[] = [];
    try {
      const result = await search(name, job, searchSignal);
      searchSignal.throwIfAborted();
      evidence = result.evidence;
      outcome = { status: "succeeded", evidenceCount: evidence.length };
      record(job, name, started, { evidenceCount: evidence.length, usage: result.usage, consulted: result.consulted });
      if (name === "official" && evidence.length >= 3) {
        graceTimer = setTimeout(() => grace.abort(), 4500);
      }
    } catch (error) {
      const code = failureCode(error, searchSignal);
      outcome = {
        status: searchSignal.aborted ? "timed_out" : code === "usage_restricted" ? "skipped" : "unavailable",
        reasonCode: code, evidenceCount: 0,
      };
      record(job, name, started, { code, evidenceCount: 0 });
    }
    if (!stopped() && !await updateConnector(job, name, outcome)) lease.abort();
    return { evidence, outcome };
  };
  try {
    const [official, external] = await Promise.all([branch("official"), branch("external")]);
    if (stopped()) return;
    if (!official.evidence.length) {
      switch (official.outcome.reasonCode) {
        case "usage_restricted":
          return await fail("failed", "Website research requires source reuse approval. Ask the administrator to approve this host.");
        case "provider_unconfigured":
          return await fail("failed", "Research is not configured. Ask the administrator to connect the search provider.");
        case "provider_auth_failed":
          return await fail("failed", "The research provider rejected the credentials. Check the API key and model access.");
        case "provider_rate_limited":
          return await fail("failed", "The research provider's quota or rate limit was reached. Check the provider quota or retry shortly.");
        case "no_citations":
          return await fail("needs_input", "No cited official information was found. Check the website and provide a business name or branch.");
        default:
          return await fail("failed", "The official website search could not finish. Please retry.");
      }
    }
    const started = Date.now();
    const extractionSignal = stageSignal(signal, Math.min(accepted + 44_000, deadline - 3000));
    let result;
    try {
      result = await extract(job, [...official.evidence, ...external.evidence], extractionSignal);
      extractionSignal.throwIfAborted();
      record(job, "extract", started, { usage: result.usage });
    } catch (error) {
      record(job, "extract", started, { code: failureCode(error, extractionSignal) });
      return await fail("failed", "We could not verify the cited information in time. Retry the research.");
    }
    if (stopped()) return;
    if (!result.revision) return await fail("needs_input", "We could not match the business with confidence. Confirm its name, website and location.");
    if (Date.now() >= accepted + 52_000) return await fail("failed", "There was not enough time to prepare the report. Please retry.");
    if (external.outcome.reasonCode === "usage_restricted") {
      result.revision.coverage.limitations.push("No approved external sources were configured for this research provider.");
    }
    const publishStarted = Date.now();
    const published = await publishJob(job, result.revision);
    record(job, "publish", publishStarted, { code: published ? "published" : "lease_or_deadline" });
  } finally {
    clearInterval(heartbeat);
    clearTimeout(graceTimer);
    lease.abort();
  }
}

// Each caller holds at most one job. A failed database operation is left to
// lease expiry and redelivery. The repository fences every write independently.
export async function runNextJob(tenantId?: string, runId?: string): Promise<boolean> {
  if (runId && !tenantId) throw new Error("missing_tenant_scope");
  const tenants = tenantId ? [z.uuid().parse(tenantId)] : await listQueuedTenants();
  for (const tenant of tenants) {
    const claimed = await claimJob(tenant, runId);
    if (!claimed) continue;
    const parsed = jobSchema.safeParse(claimed);
    if (!parsed.success || parsed.data.tenantId !== tenant || (runId && parsed.data.runId !== runId)) {
      throw new Error("invalid_worker_job");
    }
    await runJob(parsed.data);
    return true;
  }
  return false;
}
