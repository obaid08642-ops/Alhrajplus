// Cloudflare Queues consumer for `shaary-jobs` (wrangler.toml
// [[queues.consumers]], dead-letter queue `shaary-jobs-dlq`).
//
// Each message is a wake-up (see queue-messages.ts): the consumer runs
// ONE bounded drain chunk of the existing D1-backed job tables — the
// exact functions the cron ticks call — then acks. If a broadcast
// chunk made progress there may be more chunks, so it enqueues the
// next wake-up instead of waiting for the 1-minute cron; a chunk that
// processed nothing (job done, claimed elsewhere, or table missing)
// stops the chain and cron remains the fallback. IndexNow drains one
// bounded batch per message; rows that still fail stay queued for the
// hourly cron (drainIndexNowQueue reports submitted=0 without
// distinguishing empty from failed, so requeueing on 0 would hot-loop
// against a down endpoint).
//
// Failure policy per message: malformed/unknown body = ack + drop
// (poison; retrying can never fix it). Drain throws = retry with a
// capped backoff delay; after max_retries (wrangler.toml) Cloudflare
// moves it to the DLQ. The D1 rows are untouched by a lost wake-up,
// so DLQ contents are diagnostics, not lost work.
import type { Env } from './env.ts';
import { dbForCountry } from './logic.mjs';
import { processBroadcastJobs } from './phase6-notifications.ts';
import { drainIndexNowQueue } from './phase7-seo.ts';
import {
  enqueueJobWake, parseJobWake, type JobWakeMessage,
} from './queue-messages.ts';

export interface QueueConsumerDeps {
  broadcastDrain: (env: Env, country: string) =>
    Promise<{ processed: number }>;
  indexnowDrain: (env: Env, country: string) =>
    Promise<{ configured: boolean; submitted: number }>;
  wake: (env: Env, msg: JobWakeMessage) => Promise<boolean>;
}

const defaultDeps: QueueConsumerDeps = {
  async broadcastDrain(env, country) {
    const db: unknown = dbForCountry(env, country);
    if (!db || typeof db !== 'object' ||
        typeof (db as D1Database).prepare !== 'function') {
      return { processed: 0 };
    }
    const r = await processBroadcastJobs(
      env, db as D1Database, Date.now(), undefined, country);
    return { processed: r.processed };
  },
  async indexnowDrain(env, country) {
    return drainIndexNowQueue(env, country, 100);
  },
  async wake(env, msg) {
    return enqueueJobWake(env, msg.kind, msg.country);
  },
};

export interface QueueBatchSummary {
  acked: number;
  retried: number;
  dropped: number;
  requeued: number;
}

function logQueue(fields: Record<string, unknown>): void {
  try { console.log(JSON.stringify({ event: 'queue.consumer', ...fields })); }
  catch { /* logging is best-effort */ }
}

/** Handle one delivered batch. Never throws: every message ends acked
 *  or retried exactly once, whatever shape the batch arrives in. */
export async function handleQueueBatch(
  batch: MessageBatch<unknown>, env: Env,
  deps: QueueConsumerDeps = defaultDeps,
): Promise<QueueBatchSummary> {
  const summary: QueueBatchSummary =
    { acked: 0, retried: 0, dropped: 0, requeued: 0 };
  let messages: readonly Message<unknown>[] = [];
  try {
    const raw: unknown = (batch as { messages?: unknown })?.messages;
    if (Array.isArray(raw)) messages = raw.slice(0, 100);
  } catch { messages = []; }
  // Duplicate wake-ups in one batch (several producers can wake the
  // same kind+country between consumer runs) drain identical work:
  // the first drains a bounded chunk and requeues itself if it made
  // progress, so later copies in the same batch only re-probe the
  // same D1 job table. Ack them without a second drain.
  const drained = new Set<string>();
  for (const message of messages) {
    let body: unknown;
    try { body = message?.body; } catch { body = undefined; }
    const msg = parseJobWake(body);
    if (!msg) {
      summary.dropped += 1;
      summary.acked += 1;
      try { message.ack(); } catch { /* already settled */ }
      continue;
    }
    const wakeKey = `${msg.kind}:${msg.country}`;
    if (drained.has(wakeKey)) {
      summary.dropped += 1;
      summary.acked += 1;
      try { message.ack(); } catch { /* already settled */ }
      continue;
    }
    drained.add(wakeKey);
    try {
      if (msg.kind === 'broadcast_drain') {
        const r = await deps.broadcastDrain(env, msg.country);
        if (r && typeof r.processed === 'number' && r.processed > 0) {
          // More chunks may remain: chain the next wake-up now rather
          // than on the next minute tick. Claim guards make a
          // duplicate wake-up harmless.
          if (await deps.wake(env, msg)) summary.requeued += 1;
        }
      } else {
        await deps.indexnowDrain(env, msg.country);
      }
      summary.acked += 1;
      try { message.ack(); } catch { /* already settled */ }
    } catch {
      summary.retried += 1;
      let attempts = 1;
      try {
        const a: unknown = message?.attempts;
        if (typeof a === 'number' && Number.isFinite(a) && a > 0) {
          attempts = Math.trunc(a);
        }
      } catch { /* keep default */ }
      // 30s, 60s, 120s, ... capped at 15 minutes.
      const delaySeconds = Math.min(30 * 2 ** (attempts - 1), 900);
      try { message.retry({ delaySeconds }); } catch { /* settled */ }
    }
  }
  logQueue({ ...summary, messages: messages.length });
  return summary;
}
