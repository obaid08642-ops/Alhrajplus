// S16 durable AI quota + usage + idempotency (migration 0061).
// Free for users: this caps platform provider cost, never charges.
// Stored rows carry hashes + operational metadata only -- never the
// photo, message, title or any other sensitive content.
import { AI_MODEL } from './ai-listing.mjs';

export type AiOutcome = 'success' | 'provider_error' | 'provider_429' |
  'invalid_response' | 'tool_only';

export async function sha256HexText(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

export interface AiReservation {
  id: string;
  actorHash: string;
  startedAt: number;
}
export type ReserveResult =
  | { ok: true; reservation: AiReservation; usedToday: number }
  | { ok: false; reason: 'quota_exceeded' | 'duplicate_request' |
      'idempotency_conflict' | 'quota_unavailable'; usedToday: number };

const IDEMPOTENCY_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{7,127}$/;
export function cleanIdempotencyKey(raw: unknown): string | null {
  return typeof raw === 'string' && IDEMPOTENCY_RE.test(raw) ? raw : null;
}

/** Reserve one provider call: idempotency first (a replay never
 *  re-spends), then the actor's daily quota, then insert the
 *  reservation row that later records the outcome. Fails closed
 *  (quota_unavailable) when the ledger is not migrated, so an
 *  unmigrated deploy cannot burn unbounded provider cost. */
export async function reserveAiCall(
  db: D1Database, opts: {
    country: string; actorId: string; feature: string;
    dailyQuota: number; idempotencyKey: string | null;
    requestHash: string; provider?: string;
  },
): Promise<ReserveResult> {
  const actorHash = await sha256HexText(
    `${opts.country}:${opts.actorId}`);
  const dayStart = new Date();
  dayStart.setUTCHours(0, 0, 0, 0);
  try {
    if (opts.idempotencyKey) {
      const prior = await db.prepare(
        'SELECT request_hash FROM ai_usage_events WHERE country_code = ? ' +
        'AND actor_hash = ? AND feature = ? AND idempotency_key = ? LIMIT 1',
      ).bind(opts.country, actorHash, opts.feature,
        opts.idempotencyKey).first<{ request_hash: string | null }>();
      if (prior) {
        return { ok: false, usedToday: 0,
          reason: prior.request_hash === opts.requestHash
            ? 'duplicate_request' : 'idempotency_conflict' };
      }
    }
    const counted = await db.prepare(
      'SELECT COUNT(*) AS n FROM ai_usage_events WHERE country_code = ? ' +
      'AND actor_hash = ? AND feature = ? AND created_at >= ? ' +
      "AND outcome <> 'tool_only'",
    ).bind(opts.country, actorHash, opts.feature,
      dayStart.getTime()).first<{ n: number }>();
    const usedToday = typeof counted?.n === 'number' ? counted.n : 0;
    if (usedToday >= opts.dailyQuota) {
      return { ok: false, reason: 'quota_exceeded', usedToday };
    }
    const id = crypto.randomUUID();
    const now = Date.now();
    await db.prepare(
      'INSERT INTO ai_usage_events (id, country_code, provider, model, ' +
      'feature, units, created_at, actor_hash, outcome, ' +
      'idempotency_key, request_hash) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ' +
      "'reserved', ?, ?)",
    ).bind(id, opts.country, opts.provider ?? 'gemini', AI_MODEL,
      opts.feature, now, actorHash, opts.idempotencyKey,
      opts.requestHash).run();
    return { ok: true, usedToday: usedToday + 1,
      reservation: { id, actorHash, startedAt: now } };
  } catch (e) {
    // Unique-index race on the idempotency key = duplicate replay.
    const msg = e instanceof Error ? e.message : '';
    if (/unique|constraint/i.test(msg) && opts.idempotencyKey) {
      return { ok: false, reason: 'duplicate_request', usedToday: 0 };
    }
    return { ok: false, reason: 'quota_unavailable', usedToday: 0 };
  }
}

/** Record the final outcome + latency on the reservation row.
 *  Best-effort: accounting failure never breaks the user journey. */
export async function finishAiCall(
  db: D1Database, reservation: AiReservation, outcome: AiOutcome,
): Promise<void> {
  try {
    await db.prepare(
      'UPDATE ai_usage_events SET outcome = ?, latency_ms = ? WHERE id = ?',
    ).bind(outcome, Math.max(0, Date.now() - reservation.startedAt),
      reservation.id).run();
  } catch { /* ledger update is best-effort */ }
}

/** Tool-only assistant answers (search/price/policy from D1) spend no
 *  provider quota but are still counted for operations visibility. */
export async function recordAiToolUse(
  db: D1Database, opts: { country: string; actorId: string; feature: string },
): Promise<void> {
  try {
    const actorHash = await sha256HexText(`${opts.country}:${opts.actorId}`);
    await db.prepare(
      'INSERT INTO ai_usage_events (id, country_code, provider, model, ' +
      'feature, units, created_at, actor_hash, outcome) ' +
      "VALUES (?, ?, 'none', '', ?, 0, ?, ?, 'tool_only')",
    ).bind(crypto.randomUUID(), opts.country, opts.feature, Date.now(),
      actorHash).run();
  } catch { /* best-effort */ }
}
