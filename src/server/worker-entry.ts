import { setTimeout as wait } from "node:timers/promises";
import { getPool } from "./db/connection";
import { missingResearchSettings } from "./research/config";
import { runNextJob } from "./research/worker";

const stop = new AbortController();

process.once("SIGTERM", () => stop.abort());
process.once("SIGINT", () => stop.abort());

async function poll() {
  while (!stop.signal.aborted) {
    let delay = 750;
    try {
      if (await runNextJob()) continue;
    } catch {
      console.error(JSON.stringify({ code: "worker_poll_failed" }));
      delay = 5000;
    }
    await wait(delay, undefined, { signal: stop.signal }).catch((error: unknown) => {
      if (!stop.signal.aborted) throw error;
    });
  }
}

async function main() {
  const missing = missingResearchSettings();
  if (missing.length) {
    console.error(JSON.stringify({ code: "worker_missing_settings", missing }));
    process.exitCode = 1;
    return;
  }
  const pool = getPool("worker");
  try {
    console.info(JSON.stringify({ event: "research_worker_started", concurrency: 2 }));
    await Promise.all([poll(), poll()]);
  } finally {
    stop.abort();
    await pool.end();
  }
}

void main().catch(() => {
  console.error(JSON.stringify({ code: "worker_startup_failed" }));
  process.exitCode = 1;
});
