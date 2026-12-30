// U-017 report context snapshot: a server-captured, immutable copy
// of what was reported (message/comment/question/listing/user
// context at report time), so a reviewer — and the reporter in
// "my reports" — sees the evidence as it was even if the target is
// later edited or deleted. Captured ONLY from server rows, never
// from client-supplied text (a client snapshot could be forged).
// Contact details are masked (phone/email -> ***); URLs keep only
// their host (scam-domain evidence without path/query tokens).
// No auto-ban anywhere: a snapshot is evidence for a human.

const CTRL_RE_G =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const KINDS = new Set([
  'listing', 'user', 'comment', 'question', 'answer', 'message',
  'auction', 'viewing_no_show',
]);
const TEXT_FIELDS = {
  title: 200, text: 1000, listing_title: 200, author_name: 120,
  question: 1000, answer: 1000, status: 40, message_kind: 20,
  currency_code: 3, category_id: 80, city_id: 80,
};
const ID_FIELDS = [
  'target_id', 'listing_id', 'author_id', 'conversation_id',
  'auction_id', 'viewing_id',
];

export function maskSnapshotText(value, max) {
  if (typeof value !== 'string') return '';
  let text = value.replace(CTRL_RE_G, '');
  // URLs -> host only (drop path/query/fragment tokens).
  text = text.replace(/https?:\/\/[^\s<>"']+/gi, (raw) => {
    try { return new URL(raw).hostname || '***'; } catch { return '***'; }
  });
  text = text
    .replace(/[^\s@]+@[^\s@]+\.[^\s@]+/g, '***')
    .replace(/\+?\p{Nd}(?:[\s\-./_(),:|*]*\p{Nd}){7,}/gu, '***');
  return text.trim().slice(0, max);
}

/** Whitelist-sanitize a snapshot object; null when nothing usable. */
export function sanitizeReportContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const kind = typeof raw.kind === 'string' && KINDS.has(raw.kind)
    ? raw.kind : null;
  if (!kind) return null;
  const out = { v: 1, kind };
  for (const field of ID_FIELDS) {
    const v = raw[field];
    if (typeof v === 'string' && ID_RE.test(v)) out[field] = v;
  }
  for (const [field, max] of Object.entries(TEXT_FIELDS)) {
    const v = maskSnapshotText(raw[field], max);
    if (v) out[field] = v;
  }
  if (Number.isSafeInteger(raw.price_minor) && raw.price_minor >= 0) {
    out.price_minor = raw.price_minor;
  }
  if (Number.isSafeInteger(raw.target_created_at)
      && raw.target_created_at > 0) {
    out.target_created_at = raw.target_created_at;
  }
  if (Number.isSafeInteger(raw.captured_at) && raw.captured_at > 0) {
    out.captured_at = raw.captured_at;
  }
  // A snapshot with no identifying/content field is useless.
  const meaningful = ['target_id', 'title', 'text', 'question',
    'answer', 'listing_title', 'author_name'];
  if (!meaningful.some((f) => out[f])) return null;
  return out;
}

/** Serialize for storage; null when unusable or over the DB cap. */
export function reportContextJson(raw, now) {
  const clean = sanitizeReportContext(
    { ...(raw && typeof raw === 'object' ? raw : {}),
      captured_at: Number.isSafeInteger(now) ? now : Date.now() });
  if (!clean) return null;
  const json = JSON.stringify(clean);
  return json.length <= 4000 ? json : null;
}

/** Parse a stored snapshot back through the same whitelist. */
export function parseReportContext(stored) {
  if (typeof stored !== 'string' || !stored || stored.length > 4000) {
    return null;
  }
  try { return sanitizeReportContext(JSON.parse(stored)); }
  catch { return null; }
}
