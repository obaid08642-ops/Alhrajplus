// Cloudflare Queues (`shaary-jobs`) message contract + producer helper.
//
// The queue carries only WAKE-UP signals, never the work itself: the
// durable state stays in D1 (`notification_broadcast_jobs`,
// `indexnow_submissions`), drained by the same bounded functions the
// cron ticks call. That keeps every job idempotent (claim-guarded
// chunks, dedupe prefixes, url_hash upserts) if a message is delivered
// twice, and the 1-minute/hourly cron remains the fallback drain if
// the queue binding is absent or a wake-up is lost. A message body is
// therefore tiny and carries no user data: kind + country only.
import type { Env } from './env.ts';
import { isSupportedCountry } from './logic.mjs';

export type JobWakeKind = 'broadcast_drain' | 'indexnow_drain';

export interface JobWakeMessage {
  kind: JobWakeKind;
  country: string; // supported ISO alpha-2, uppercase
  v: 1;
}

const KINDS: ReadonlySet<string> = new Set(['broadcast_drain', 'indexnow_drain']);

/** Strict body validation for the consumer: anything else is a poison
 *  message (acked and dropped, never retried into the DLQ). */
export function parseJobWake(raw: unknown): JobWakeMessage | null {
  try {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    if (typeof r.kind !== 'string' || !KINDS.has(r.kind)) return null;
    if (r.v !== 1) return null;
    const country = r.country;
    if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) return null;
    if (isSupportedCountry(country) !== true) return null;
    return { kind: r.kind as JobWakeKind, country, v: 1 };
  } catch {
    return null;
  }
}

/** Producer: enqueue a wake-up. Fail-soft by design — returns false
 *  when the JOBS binding is absent/malformed or the send fails, and
 *  the caller carries on; the cron drain still does the work, just
 *  later. Never throws into a request path. */
export async function enqueueJobWake(
  env: Env, kind: JobWakeKind, country: string,
  opts: { delaySeconds?: number } = {},
): Promise<boolean> {
  try {
    const msg = parseJobWake({ kind, country, v: 1 });
    if (!msg) return false;
    const queue: unknown = env?.JOBS;
    if (!queue || typeof queue !== 'object' ||
        typeof (queue as Queue).send !== 'function') return false;
    const delay = opts.delaySeconds;
    const sendOpts = typeof delay === 'number' && Number.isFinite(delay) &&
      delay > 0 ? { delaySeconds: Math.min(Math.trunc(delay), 86_400) } : undefined;
    await (queue as Queue<JobWakeMessage>).send(msg, sendOpts);
    return true;
  } catch {
    return false;
  }
}
