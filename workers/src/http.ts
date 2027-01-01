// JSON response helpers matching the legacy backend style: plain JSON
// payloads on success, { detail, code } on error (see logic.mjs errorBody).
//
// Malformed-input hardening (2026-12-22): these helpers sit on every route,
// so a malformed status/header/body must never throw (an uncaught throw is
// a 500 with runtime internals), never let a caller-controlled header
// override content-type or smuggle framing headers, and never reflect
// unbounded or bidi/control text back to the client. Valid inputs keep
// byte-identical behavior.
import { errorBody } from './logic.mjs';
import {
  d1LimitRetryAfterSeconds, isD1LimitError,
} from './public-cache.mjs';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' } as const;

// Headers a JSON helper must never accept from a caller: content-type
// override turns JSON into sniffable HTML, framing headers desync the
// body, set-cookie belongs to dedicated auth code, not a generic helper.
const FORBIDDEN_HEADERS = new Set([
  'content-type', 'content-length', 'transfer-encoding', 'connection',
  'keep-alive', 'te', 'trailer', 'upgrade', 'host', 'set-cookie',
]);
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]{1,64}$/;
const BAD_TEXT = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/;
const METHOD_TOKEN = /^[A-Z]{2,20}$/;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function safeStatus(status: unknown, min: number): number {
  return typeof status === 'number' && Number.isInteger(status)
    && status >= min && status <= 599
    ? status
    : 500;
}

function cleanHeaders(extra: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
  let keys: string[] = [];
  try {
    keys = Object.keys(extra).slice(0, 32);
  } catch {
    return out;
  }
  for (const key of keys) {
    const name = key.toLowerCase();
    if (!HEADER_NAME.test(key) || FORBIDDEN_HEADERS.has(name)) continue;
    let value: unknown;
    try {
      value = (extra as Record<string, unknown>)[key];
    } catch {
      continue; // a throwing getter drops its header, never the response
    }
    if (typeof value !== 'string' || value.length > 8192 || BAD_TEXT.test(value)) continue;
    out[key] = value;
  }
  return out;
}

function serialize(data: unknown): string | null {
  try {
    const text = JSON.stringify(data) as string | undefined;
    // undefined / function / symbol stringify to undefined: emit an honest
    // JSON null instead of an empty body under a JSON content-type.
    return text === undefined ? 'null' : text;
  } catch {
    return null; // BigInt, circular, throwing toJSON
  }
}

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  const safe = safeStatus(status, 200);
  const headers = { ...JSON_HEADERS, ...cleanHeaders(extraHeaders) };
  if (NULL_BODY_STATUSES.has(safe)) {
    return new Response(null, { status: safe, headers });
  }
  const body = serialize(data);
  if (body === null || safe !== status) {
    // Unserializable payload or malformed status: generic 500, no leak of
    // the payload or the exception that rejected it.
    return new Response(
      JSON.stringify({ detail: 'internal_error', code: 'internal_error' }),
      { status: 500, headers: { ...headers, 'cache-control': 'no-store' } },
    );
  }
  return new Response(body, { status: safe, headers });
}

/** No-store JSON for auth/health responses (legacy _private_no_store parity). */
export function jsonNoStore(data: unknown, status = 200): Response {
  return json(data, status, { 'cache-control': 'no-store' });
}

function cleanDetail(detail: unknown): string {
  return typeof detail === 'string' && detail.length >= 1 && detail.length <= 512
    && !BAD_TEXT.test(detail)
    ? detail
    : 'error';
}

function cleanCode(code: unknown): string | undefined {
  return typeof code === 'string' && /^[A-Za-z0-9_.\-]{1,128}$/.test(code)
    ? code
    : undefined;
}

function cleanExtra(extra: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return out;
  let keys: string[] = [];
  try {
    keys = Object.keys(extra).slice(0, 64);
  } catch {
    return out;
  }
  for (const key of keys) {
    // Extra fields are additive only: never override detail/code, never
    // carry prototype-chain keys (main logic.mjs errorBody spreads extra
    // last, so this guard cannot be delegated to it).
    if (key === 'detail' || key === 'code' || key === '__proto__'
        || key === 'constructor' || key === 'prototype') continue;
    try {
      out[key] = (extra as Record<string, unknown>)[key];
    } catch {
      // skip unreadable field
    }
  }
  return out;
}

export function errorJson(status: number, detail: string, code?: string, extra: Record<string, unknown> = {}): Response {
  // An error helper answering 2xx/3xx (or a malformed status) hides the
  // failure from clients and monitors: fail to a generic 500 instead.
  const safe = safeStatus(status, 400);
  return jsonNoStore(errorBody(cleanDetail(detail), cleanCode(code), cleanExtra(extra)), safe);
}

export function notFound(pathname: string): Response {
  const path = typeof pathname === 'string' && pathname.length <= 2048
    && !BAD_TEXT.test(pathname)
    ? pathname
    : '';
  return errorJson(404, 'not_found', 'not_found', { path });
}

export function methodNotAllowed(allowed: string[]): Response {
  const methods: string[] = [];
  if (Array.isArray(allowed)) {
    for (const method of allowed.slice(0, 32)) {
      if (typeof method === 'string' && METHOD_TOKEN.test(method)
          && !methods.includes(method)) {
        methods.push(method);
      }
      if (methods.length >= 16) break;
    }
  }
  return json(errorBody('method_not_allowed', 'method_not_allowed'), 405, {
    'cache-control': 'no-store',
    allow: methods.length > 0 ? methods.join(', ') : 'GET',
  });
}

/** Phase gate honesty: a routed-but-unbuilt phase answers 501, never fake data. */
export function notImplemented(phase: number, feature: string): Response {
  const safePhase = typeof phase === 'number' && Number.isInteger(phase)
    && phase >= 0 && phase <= 99
    ? phase
    : 0;
  const safeFeature = typeof feature === 'string'
    && /^[A-Za-z0-9_.\-]{1,128}$/.test(feature)
    ? feature
    : 'feature';
  return errorJson(501, 'not_implemented', 'not_implemented', {
    phase: safePhase,
    feature: safeFeature,
  });
}

/**
 * D1 daily-limit degradation (2027-01-01): when the free-plan rows
 * cap is exhausted every statement throws, and a raw 500
 * internal_error on login/browse reads as a broken site. Answer a
 * clean 503 with a localized message and Retry-After until the UTC
 * reset instead. Non-limit errors keep the honest generic 500.
 */
export function d1LimitResponse(): Response {
  const retry = d1LimitRetryAfterSeconds();
  return json({
    detail: 'service_temporarily_unavailable',
    code: 'd1_daily_limit',
    message_ar: 'الخدمة مشغولة مؤقتًا بسبب حد الاستخدام اليومي، حاول مرة أخرى لاحقًا.', // i18n-allow: localized API error payload
    message_en: 'The service is temporarily busy due to the daily usage limit; please try again later.',
    retry_after_seconds: retry,
  }, 503, { 'cache-control': 'no-store', 'retry-after': String(retry) });
}

export function d1LimitOrInternal(err: unknown): Response {
  return isD1LimitError(err)
    ? d1LimitResponse()
    : errorJson(500, 'internal_error', 'internal_error');
}
