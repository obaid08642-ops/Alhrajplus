// JSON response helpers matching the legacy backend style: plain JSON
// payloads on success, { detail, code } on error (see logic.mjs errorBody).
import { errorBody } from './logic.mjs';

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' } as const;

export function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

/** No-store JSON for auth/health responses (legacy _private_no_store parity). */
export function jsonNoStore(data: unknown, status = 200): Response {
  return json(data, status, { 'cache-control': 'no-store' });
}

export function errorJson(status: number, detail: string, code?: string, extra: Record<string, unknown> = {}): Response {
  return jsonNoStore(errorBody(detail, code, extra), status);
}

export function notFound(pathname: string): Response {
  return errorJson(404, 'not_found', 'not_found', { path: pathname });
}

export function methodNotAllowed(allowed: string[]): Response {
  return json(errorBody('method_not_allowed', 'method_not_allowed'), 405, {
    'cache-control': 'no-store',
    allow: allowed.join(', '),
  });
}

/** Phase gate honesty: a routed-but-unbuilt phase answers 501, never fake data. */
export function notImplemented(phase: number, feature: string): Response {
  return errorJson(501, 'not_implemented', 'not_implemented', { phase, feature });
}
