// D1 outage / daily-limit classification for sign-in surfaces
// (2026-01-01, slice D1-c).
//
// Production sign-in used to surface a raw 500 internal_error (or a
// misleading invalid-credentials / not-configured verdict) when D1
// refused reads after the free-tier daily rows-read limit was
// exhausted. That is a temporary capacity state, not a credential
// verdict: clients must show «الخدمة مشغولة مؤقتًا» and retry later,
// and the attempt must not burn an OTP, a nonce, or a lockout slot.
//
// This module is the ONE classifier every auth surface shares
// (OTP, Telegram, social, native, password, MFA, staging test
// login). It deliberately does NOT classify constraint violations
// (unique/foreign-key/check/not-null): those are data verdicts the
// callers already translate (replay, already-registered, races),
// and masking them as "busy" would hide real conflicts and invite
// retries that can never succeed.

export const SERVICE_BUSY_CODE = 'service_busy';
export const SERVICE_BUSY_RETRY_AFTER_SECONDS = 300;
export const SERVICE_BUSY_MESSAGE_AR =
  'الخدمة مشغولة مؤقتًا. حاول مرة أخرى بعد قليل.';
export const SERVICE_BUSY_MESSAGE_EN =
  'The service is temporarily busy. Please try again in a few minutes.';

// Data verdicts, never capacity: excluded even when wrapped in a
// D1_ERROR envelope.
const CONSTRAINT_RE =
  /unique constraint|foreign key constraint|check constraint|not null constraint|constraint failed/i;

// Capacity / availability signatures. D1 surfaces its daily limits
// as e.g. "D1_ERROR: ... exceeded ... limit" / rows-read quota
// text; locks and throttling have their own spellings. Matching is
// on the message chain only -- the raw text never reaches clients.
const BUSY_RES = [
  /exceeded[^.]{0,80}(limit|quota)/i,
  /(limit|quota)[^.]{0,80}exceeded/i,
  /rows?\s+read[^.]{0,80}(limit|quota|exceeded)/i,
  /daily[^.]{0,40}(limit|quota)/i,
  /too many requests/i,
  /rate[\s_-]?limit(ed)?\b/i,
  /database is locked/i,
  /sqlite_busy/i,
  /\bD1_ERROR\b[^.]{0,120}(busy|unavailable|overloaded|timeout|timed out)/i,
  /service unavailable/i,
  /temporarily unavailable/i,
  /network connection lost/i,
  /connection (reset|closed|timed out)/i,
];

function messageChain(err) {
  const parts = [];
  let cur = err;
  for (let depth = 0; depth < 4 && cur != null; depth += 1) {
    try {
      const msg = typeof cur === 'string' ? cur : cur.message;
      if (typeof msg === 'string' && msg) parts.push(msg.slice(0, 1024));
      cur = typeof cur === 'object' ? cur.cause : null;
    } catch {
      break; // hostile error shape: classify on what we have
    }
  }
  return parts.join(' | ');
}

/** True only for D1 capacity/availability failures, never data verdicts. */
export function isDbUnavailableError(err) {
  const text = messageChain(err);
  if (!text) return false;
  if (CONSTRAINT_RE.test(text)) return false;
  return BUSY_RES.some((re) => re.test(text));
}

/**
 * The one sign-in outage response: 503 + Retry-After, localized
 * detail, machine code, no internal detail. `extra` may add bounded
 * machine fields (e.g. provider) but can never override the core
 * fields.
 */
export function serviceBusyResponse(extra = {}) {
  const safeExtra = {};
  if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
    for (const key of Object.keys(extra).slice(0, 8)) {
      if (['detail', 'code', 'retry_after_seconds', 'message_ar',
        'message_en', '__proto__', 'constructor', 'prototype']
        .includes(key)) continue;
      try {
        const v = extra[key];
        if (typeof v === 'string' && /^[A-Za-z0-9_.\-]{1,64}$/.test(v)) {
          safeExtra[key] = v;
        }
      } catch { /* skip unreadable field */ }
    }
  }
  return new Response(JSON.stringify({
    detail: SERVICE_BUSY_MESSAGE_AR,
    code: SERVICE_BUSY_CODE,
    message_ar: SERVICE_BUSY_MESSAGE_AR,
    message_en: SERVICE_BUSY_MESSAGE_EN,
    retry_after_seconds: SERVICE_BUSY_RETRY_AFTER_SECONDS,
    ...safeExtra,
  }), {
    status: 503,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'retry-after': String(SERVICE_BUSY_RETRY_AFTER_SECONDS),
    },
  });
}
