// Phase 4 pure logic: chat guardian + safety warnings (ported from the
// legacy backend/chat_blocking.py + chat_safety.py + novel3 guardian,
// behaviour preserved), message/call/bid validation, receipt watermarks,
// typing/presence rules, the offline-queue retry contract, and ICE
// server parsing. No Cloudflare APIs here: everything is unit-testable
// with plain `node --test`. The Durable Objects (chat-do.ts) serialize
// mutations; D1 (migrations 0001 + 0013) is the durable record.
//
// Reliability contract (plan chat spec items 9-12):
//   * every send carries a client-generated client_msg_id; the server
//     stores it once per conversation (UNIQUE) and a retry returns the
//     same row -- a message can never duplicate;
//   * the conversation Durable Object assigns a server sequence (seq);
//     clients order by seq, never by device clock, and sync "everything
//     after my last known seq" on reconnect;
//   * delivered/seen are per-participant watermarks (last_delivered_seq
//     / last_read_seq), so multi-device read state cannot fork.
import { normalizeArabic } from './logic.mjs';

// Malformed-input hardening (2026-12-22 audit): every export below must
// fail closed -- never throw, never coerce a malformed value into a
// permission, a price, a watermark or a safety verdict -- on null /
// BigInt / Symbol / NaN / Infinity / hex-string / array / object /
// throwing-getter input. Valid-input behaviour is preserved exactly.
const isSafeInt = (v) => Number.isSafeInteger(v);
const isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);
// Text inputs: only real strings (and harmless number/bigint/boolean
// primitives) are scanned; objects are never stringified (a throwing
// toString must not crash the guard, a custom toString must not smuggle
// unscanned text past it -- callers validate message text as a string).
const safeText = (v) => (typeof v === 'string' ? v
  : (typeof v === 'number' || typeof v === 'bigint' || typeof v === 'boolean')
    ? String(v) : '');
// Fold every Unicode decimal-digit block to ASCII (normalizeArabic
// already folds Arabic-Indic; Devanagari/Bengali/Thai/... digits must
// not bypass the phone/OTP guards).
const DIGIT_ZEROS = [0x660, 0x6f0, 0x7c0, 0x966, 0x9e6, 0xa66, 0xae6,
  0xb66, 0xbe6, 0xc66, 0xce6, 0xd66, 0xde6, 0xe50, 0xed0, 0xf20,
  0x1040, 0x1090, 0x17e0, 0x1810, 0x1946, 0x19d0, 0x1a80, 0x1a90,
  0x1b50, 0x1bb0, 0x1c40, 0x1c50, 0xa620, 0xa8d0, 0xa900, 0xa9d0,
  0xa9f0, 0xaa50, 0xabf0, 0xff10];
function foldDigits(str) {
  let out = '';
  for (const ch of str) {
    const cp = ch.codePointAt(0);
    const zero = DIGIT_ZEROS.find((z) => cp >= z && cp <= z + 9);
    out += zero === undefined ? ch : String(cp - zero);
  }
  return out;
}
// Cyrillic/Greek lookalikes and unicode dots must not bypass the
// link / off-platform / payment scans (wh<cyrllic-a>tsapp, evil<ideographic dot>com).
const CONFUSABLES = {
  '\u0430': 'a', '\u0435': 'e', '\u043e': 'o', '\u0440': 'p',
  '\u0441': 'c', '\u0445': 'x', '\u0443': 'y', '\u0456': 'i',
  '\u0458': 'j', '\u0455': 's', '\u04bb': 'h', '\u043a': 'k',
  '\u043c': 'm', '\u043d': 'h', '\u0442': 't', '\u0432': 'b',
  '\u03b1': 'a', '\u03bf': 'o', '\u03c1': 'p', '\u03c4': 't',
  '\u03c5': 'u', '\u03c7': 'x', '\u03b9': 'i', '\u03ba': 'k',
  '\u03bd': 'v', '\u03b5': 'e', '\u0251': 'a',
  '\u3002': '.', '\uff0e': '.', '\u2024': '.', '\u00b7': '.',
  '\u30fb': '.', '\uff61': '.',
};
const foldScan = (v) => foldDigits(normalizeArabic(safeText(v)))
  .replace(/[\u0430\u0435\u043e\u0440\u0441\u0445\u0443\u0456\u0458\u0455\u04bb\u043a\u043c\u043d\u0442\u0432\u03b1\u03bf\u03c1\u03c4\u03c5\u03c7\u03b9\u03ba\u03bd\u03b5\u0251\u3002\uff0e\u2024\u00b7\u30fb\uff61]/g,
    (ch) => CONFUSABLES[ch] ?? ch);
const INVISIBLE_RE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;
const hasControlOrInvisible = (str) =>
  /[\u0000-\u001f\u007f-\u009f]/.test(str)
  || /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/.test(str);
// Plain decimal only: a number, or a decimal string (Arabic-Indic
// digits folded). Hex / boolean / null / array / empty never coerce.
function parseDecimal(v) {
  if (isFiniteNum(v)) return v;
  if (typeof v !== 'string') return null;
  const t = foldDigits(v.trim());
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

export const MESSAGE_KINDS = Object.freeze([
  'text', 'image', 'video', 'audio', 'document', 'location', 'system',
]);
export const TEXT_MAX = 4000;
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const DELETE_FOR_ALL_WINDOW_MS = 60 * 60 * 1000;
export const TYPING_TTL_MS = 4000;
export const PRESENCE_ONLINE_WINDOW_MS = 60 * 1000;
export const CALL_RING_TIMEOUT_MS = 45 * 1000;
// An accepted call with no end after this long is a crashed/abandoned
// client, not a conversation: it is swept to ended so it can never
// lock either party out of calling forever (per-user busy guard).
export const CALL_ACCEPTED_STALE_MS = 12 * 60 * 60 * 1000;
export const SIGNAL_PAYLOAD_MAX = 65536;
export const AUCTION_ANTI_SNIPE_MS = 120 * 1000;
export const AUCTION_MAX_EXTENSIONS = 15;

// ---------------------------------------------------------------------------
// Offline queue contract (client obligation, server guarantees the dedupe
// half). FIFO per conversation; a queued message renders immediately as
// "pending"; on reconnect the queue drains in order reusing the SAME
// client_msg_id, so a send that actually landed before the drop returns
// the original row instead of duplicating. Retry only on network error /
// 429 / 5xx (honour Retry-After); a 4xx guard verdict (422 link/phone/
// OTP, 403 blocked) stops that message for edit-and-resend, never loops.
// After OFFLINE_QUEUE.maxAttempts the message stays visible as failed
// with manual resend (same client_msg_id again).
// ---------------------------------------------------------------------------
export const OFFLINE_QUEUE = Object.freeze({
  maxAttempts: 8,
  baseDelayMs: 1000,
  factor: 2,
  capDelayMs: 60000,
  jitter: 'full',
  retryOn: Object.freeze(['network', 429, 500, 502, 503, 504]),
  stopOn: Object.freeze([400, 401, 403, 404, 409, 422]),
});

/** Full-jitter exponential backoff; random01 injectable for tests. */
export function nextRetryDelayMs(attempt, random01 = Math.random) {
  const n = Number.isInteger(attempt) && attempt > 0 ? attempt : 1;
  const ceiling = Math.min(
    OFFLINE_QUEUE.capDelayMs,
    OFFLINE_QUEUE.baseDelayMs * OFFLINE_QUEUE.factor ** (n - 1),
  );
  let roll = 0;
  try {
    const v = typeof random01 === 'function' ? random01() : 0;
    roll = isFiniteNum(v) ? v : 0;
  } catch { roll = 0; }
  const r = Math.min(1, Math.max(0, roll));
  return Math.floor(r * ceiling);
}

export function shouldRetrySend(status) {
  if (status === 'network' || status === null || status === undefined) return true;
  return OFFLINE_QUEUE.retryOn.includes(status);
}

// ---------------------------------------------------------------------------
// Chat safety warnings (warn-only, legacy chat_safety.py port). Flags
// attach to the message/conversation; the message is never altered.
// ---------------------------------------------------------------------------
export const EARLY_MESSAGE_LIMIT = 5;
const SEVERITY = {
  payment_link: 'high', otp_code: 'high', advance_payment: 'high',
  qr_code: 'medium', off_platform_early: 'medium',
};
export const SAFETY_FLAG_ORDER = Object.freeze([
  'payment_link', 'qr_code', 'otp_code', 'advance_payment', 'off_platform_early',
]);

function deobfuscate(s) {
  return s
    .replace(/\bhxxps?\b/g, 'https')
    .replaceAll('[.]', '.').replaceAll('(.)', '.').replaceAll('{.}', '.')
    .replace(/\[\s*dot\s*\]|\(\s*dot\s*\)/g, '.')
    .replace(/\s*\.\s*/g, '.')
    .replace(/\s+(?:dot|\u062f\u0648\u062a)\s+/g, '.');
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|co|me|ly|site|online|xyz|top|click|link|info|biz|app|shop|store|page|club|vip|fun|icu|buzz|work|live|life|world|today|pro|cc|gg|to|at|st|su|sa|ae|kw|qa|bh|om|eg)(?:\/[^\s<>"']*)?/g;
const PAYMENT_STRONG = /pay|payment|checkout|billing|invoice|wallet|transfer|refund|\u062f\u0641\u0639|\u0633\u062f\u0627\u062f|\u062a\u0633\u062f\u064a\u062f|\u0641\u0627\u062a\u0648\u0631\u0647|\u062a\u062d\u0648\u064a\u0644|\u0627\u0633\u062a\u0631\u062f\u0627\u062f|\u0645\u062d\u0641\u0638\u0647|\u0627\u062f\u062e\u0644 \u0628\u064a\u0627\u0646\u0627\u062a/;
const PAYMENT_WEAK = /delivery|shipping|courier|parcel|tracking|verify|verification|secure|account|login|confirm|bank|\u0634\u062d\u0646|\u062a\u0648\u0635\u064a\u0644|\u0645\u0646\u062f\u0648\u0628|\u0637\u0631\u062f|\u062a\u062a\u0628\u0639|\u062a\u0627\u0643\u064a\u062f|\u062a\u062d\u0642\u0642|\u0628\u0646\u0643/;
const LINK_WORD_WEAK = /(?:\u0631\u0627\u0628\u0637|link)\s+(?:\u0627\u0644)?(?:\u062a\u0648\u0635\u064a\u0644|\u0634\u062d\u0646|\u062f\u0641\u0639|\u0633\u062f\u0627\u062f|\u062a\u062a\u0628\u0639|\u062a\u062d\u0642\u0642|\u062a\u0627\u0643\u064a\u062f)|(?:delivery|shipping|payment|tracking|verification)\s+link/;
const QR_RE = /\bqr\b|\u0643\u064a\u0648\s?\u0627\u0631|\u0631\u0645\u0632\s+(?:\u0627\u0644)?\u0627\u0633\u062a\u062c\u0627\u0628\u0647|(?:\u0627\u0645\u0633\u062d|\u0645\u0633\u062d|scan)\s+(?:this\s+|the\s+|\u0647\u0630\u0627\s+|\u0647\u0630\u064a\s+)?(?:\u0627\u0644)?(?:\u0631\u0645\u0632|\u0643\u0648\u062f|code)/;
const OTP_WARN_RE = /\botp\b|\bcvv\b|one[-\s]?time\s+(?:code|password)|verification\s+code|security\s+code|pin\s+(?:code|number)|your\s+pin\b|\u0627\u0644\u0631\u0642\u0645\s+\u0627\u0644\u0633\u0631\u064a|\u0631\u0645\u0632\s+(?:\u0627\u0644)?(?:\u062a\u062d\u0642\u0642|\u062a\u0627\u0643\u064a\u062f|\u062f\u062e\u0648\u0644|\u0627\u0645\u0627\u0646)|\u0643\u0648\u062f\s+(?:\u0627\u0644)?(?:\u062a\u062d\u0642\u0642|\u062a\u0627\u0643\u064a\u062f)|(?:\u0627\u0631\u0633\u0644|\u0627\u0628\u0639\u062b|\u0627\u0639\u0637\u0646\u064a|\u0627\u0639\u0637\u064a\u0646\u064a|\u0634\u0627\u0631\u0643|\u0642\u0644\s?\u0644\u064a|send|share|give)[\w\u0600-\u06FF]*\s+(?:\u0627\u0644)?(?:\u0631\u0645\u0632|\u0643\u0648\u062f|code)|(?:\u0627\u0639\u0637\u0646\u064a|\u0627\u0639\u0637\u064a\u0646\u064a|\u0627\u0631\u0633\u0644|\u0627\u0628\u0639\u062b|\u0634\u0627\u0631\u0643)[\w\u0600-\u06FF]*\s+(?:\u0627\u0644)?\u0631\u0642\u0645\s+(?:\u0627\u0644\u0644\u064a|\u0627\u0644\u064a)\s+(?:\u0648\u0635\u0644\u0643|\u062c\u0627\u0643|\u062c\u0627\u062a\u0643|\u0648\u0635\u0644)|(?:send|share|give)\s+(?:me\s+)?(?:the\s+)?\d+\s*[- ]?digit|(?:\u0627\u0644\u0643\u0648\u062f|\u0627\u0644\u0631\u0645\u0632)\s+(?:\u0627\u0644\u0644\u064a|\u0627\u0644\u064a)\s+(?:\u0648\u0635\u0644\u0643|\u062c\u0627\u0643)/;
const ADVANCE_RE = /\u062f\u0641\u0639\u0647\s+\u0645\u0642\u062f\u0645\u0647|\u0645\u0628\u0644\u063a\s+\u0645\u0642\u062f\u0645|\u062f\u0641\u0639\s+\u0645\u0642\u062f\u0645|(?:\u0627\u062f\u0641\u0639|\u062d\u0648+\u0644|\u0627\u0631\u0633\u0644|\u0627\u0628\u0639\u062a)[\w\u0600-\u06FF]*\s+(?:\d+\s*[\w\u0600-\u06FF]*\s+)?\u0645\u0642\u062f\u0645\u0627|\u0631\u0633\u0648\u0645\s+(?:\u062d\u062c\u0632|\u062a\u0648\u0635\u064a\u0644|\u0634\u062d\u0646)|(?:\u0627\u062f\u0641\u0639|\u062d\u0648+\u0644|\u0627\u0631\u0633\u0644|\u0627\u0628\u0639\u062b|\u0627\u0628\u0639\u062a)[\w\u0600-\u06FF]*\s+(?:\u0644\u064a\s+|\u0644\u0646\u0627\s+)?(?:\u0627\u0644)?\u0639\u0631\u0628\u0648\u0646|\u0639\u0631\u0628\u0648\u0646\s+(?:\d|\u0642\u0628\u0644|\u0644\u0644\u062d\u062c\u0632|\u0645\u0637\u0644\u0648\u0628)|\u0627\u0644\u0639\u0631\u0628\u0648\u0646\s+\u0645\u0637\u0644\u0648\u0628|\u062d\u0648+\u0644\s+(?:\u0644\u064a\s+)?(?:\u0627\u0644\u0645\u0628\u0644\u063a|\u0627\u0644\u0641\u0644\u0648\u0633|\u0645\u0628\u0644\u063a|\u0646\u0635|\u0646\u0635\u0641|\u062c\u0632\u0621|\d|\u0639\u0644\u0649\s+\u062d\u0633\u0627\u0628|\u0644\u062d\u0633\u0627\u0628)|\u0627\u062f\u0641\u0639\s+(?:\u0627\u0648\u0644\u0627|\u0642\u0628\u0644|\u0627\u0644\u0627\u0646\s+\u0644\u0644\u062d\u062c\u0632|\u0646\u0635|\u0646\u0635\u0641|\u062c\u0632\u0621)|\u0627\u0644\u062f\u0641\u0639\s+\u0642\u0628\u0644|\u0642\u0628\u0644\s+(?:\u0627\u0644\u0627\u0633\u062a\u0644\u0627\u0645|\u0627\u0644\u0645\u0642\u0627\u0628\u0644\u0647|\u0627\u0644\u0634\u062d\u0646)\s+(?:\u062d\u0648+\u0644|\u0627\u062f\u0641\u0639)|(?:\u0627\u0628\u0639\u062a|\u0627\u0631\u0633\u0644|\u062d\u0648+\u0644)[\w\u0600-\u06FF]*\s+(?:\u0641\u0644\u0648\u0633|\u0645\u0628\u0644\u063a)\s+(?:\u0627\u0644\u062d\u062c\u0632|\u0627\u0644\u062a\u0648\u0635\u064a\u0644|\u0627\u0644\u0634\u062d\u0646)|\u062d\u0648\u0627\u0644\u0647\s+(?:\u0628\u0646\u0643\u064a\u0647\s+)?\u0642\u0628\u0644|(?:pay|send|transfer)\s+(?:a\s+|the\s+)?deposit|deposit\s+(?:of\s+\d|required|first|before)|advance\s+payment|pay\s+(?:first|in\s+advance|before|half|part)|booking\s+fee|(?:transfer|send|pay)\s+(?:the\s+)?(?:money|amount|deposit|\d+\s*(?:sar|sr|egp|aed|kwd|qar|bhd|omr|\u0631\u064a\u0627\u0644|\u062c\u0646\u064a\u0647|\u062f\u0631\u0647\u0645)?)\s+(?:first|now|before|to\s+reserve)/;
const OFF_PLATFORM_RE = /whats\s?app|watsapp|whatsap|\u0648\u0627\u062a\u0633\s?\u0627\u0628|\u0648\u0627\u062a\u0633\u0627\u0628|\u0627\u0644\u0648\u0627\u062a\u0633|\u0648\u0627\u062a\u0633(?=[\s0-9]|$)|wa\.me|telegram|\u062a\u064a\u0644\u064a\u062c\u0631\u0627\u0645|\u062a\u0644\u063a\u0631\u0627\u0645|t\.me\/|signal\s+app|\u0643\u0644\u0645\u0646\u064a\s+(?:\u0639\u0644\u0649\s+)?(?:\u0648\u0627\u062a\u0633|\u0628\u0631\u0627|\u062e\u0627\u0631\u062c)|\u062a\u0648\u0627\u0635\u0644\s+(?:\u0645\u0639\u064a\s+)?(?:\u0648\u0627\u062a\u0633|\u062e\u0627\u0631\u062c\s+(?:\u0627\u0644\u062a\u0637\u0628\u064a\u0642|\u0627\u0644\u0645\u0646\u0635\u0647))/;
const SAFE_ADVICE = {
  otp_code: /(?:\u0644\u0627|\u0644\u0627\u062a|\u0645\u0627)\s*(?:\u062a\u0634\u0627\u0631\u0643|\u062a\u0631\u0633\u0644|\u062a\u0639\u0637\u064a|\u062a\u0628\u0639\u062b)[\w\u0600-\u06FF]*\s+(?:\u0631\u0645\u0632|\u0643\u0648\u062f|\u0627\u0644\u0631\u0642\u0645\s+\u0627\u0644\u0633\u0631\u064a)|(?:don't|do\s+not|never)\s+(?:share|send|give)[\w\u0600-\u06FF]*\s+(?:your\s+|the\s+)?(?:otp|code|pin|cvv)/,
  advance_payment: /(?:\u0644\u0627|\u0644\u0627\u062a|\u0645\u0627)\s*(?:\u062a\u0631\u0633\u0644|\u062a\u062f\u0641\u0639|\u062a\u062d\u0648\u0644|\u062a\u0628\u0639\u062b)[\w\u0600-\u06FF]*\s+(?:\u0639\u0631\u0628\u0648\u0646|\u0645\u0628\u0644\u063a|\u0641\u0644\u0648\u0633|\u0645\u0627\u0644)|(?:never|don't|do\s+not)\s+pay\s+(?:in\s+advance|first|a\s+deposit)/,
  payment_link: /(?:\u0644\u0627|\u0644\u0627\u062a)\s*(?:\u062a\u0641\u062a\u062d|\u062a\u062f\u0641\u0639\s+\u0645\u0646|\u062a\u0636\u063a\u0637)[\w\u0600-\u06FF]*\s+(?:\u0631\u0627\u0628\u0637|\u0631\u0648\u0627\u0628\u0637)|(?:don't|do\s+not|never)\s+(?:open|click|pay\s+via)[\w\u0600-\u06FF]*\s+(?:payment\s+|delivery\s+)?links?/,
};

export function detectSafetyWarnings(text, priorMessageCount = 0) {
  const raw = safeText(text).trim();
  if (!raw) return [];
  const s = foldScan(raw);
  const codes = new Set();
  const urls = deobfuscate(s).match(URL_RE) ?? [];
  if (urls.length) {
    const nonChat = urls.filter((u) => !u.includes('wa.me') && !u.includes('t.me/'));
    const strong = PAYMENT_STRONG.test(s);
    const weakInUrl = urls.some((u) => PAYMENT_WEAK.test(u) || PAYMENT_STRONG.test(u));
    if (nonChat.length && (strong || weakInUrl || LINK_WORD_WEAK.test(s))) {
      codes.add('payment_link');
    } else if (!nonChat.length && strong) {
      codes.add('payment_link');
    }
  }
  if (QR_RE.test(s)) codes.add('qr_code');
  if (OTP_WARN_RE.test(s)) codes.add('otp_code');
  if (ADVANCE_RE.test(s)) codes.add('advance_payment');
  const prior = isSafeInt(priorMessageCount) && priorMessageCount > 0
    ? priorMessageCount : 0;
  if (prior <= EARLY_MESSAGE_LIMIT && OFF_PLATFORM_RE.test(s)) {
    codes.add('off_platform_early');
  }
  const codeRes = { otp_code: OTP_WARN_RE, advance_payment: ADVANCE_RE };
  for (const [code, advice] of Object.entries(SAFE_ADVICE)) {
    if (!codes.has(code)) continue;
    const m = advice.exec(s);
    if (!m) continue;
    const rest = s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length);
    const pattern = codeRes[code];
    if (!pattern || !pattern.test(rest)) codes.delete(code);
  }
  return SAFETY_FLAG_ORDER
    .filter((code) => codes.has(code))
    .map((code) => ({ code, severity: SEVERITY[code] }));
}

export function mergeSafetyWarnings(existing, incoming) {
  const read = (list) => (Array.isArray(list) ? list.flatMap((w) => {
    try { return [w?.code]; } catch { return []; }
  }) : []);
  const codes = new Set([...read(existing), ...read(incoming)]);
  return SAFETY_FLAG_ORDER
    .filter((code) => codes.has(code))
    .map((code) => ({ code, severity: SEVERITY[code] }));
}

// ---------------------------------------------------------------------------
// Hard block guard (legacy chat_blocking.py port): external links / phone
// numbers / OTP codes never persist or fan out. Appeal-safe: bare prices,
// years, UUIDs, own-platform links and anti-scam advice never block. No
// raw matched value is returned -- codes + ar/en reasons + appeal path.
// allowedHosts comes from the caller (PUBLIC_SITE_URL host); the domain
// is owner-deferred, so there is no baked-in host list here.
// ---------------------------------------------------------------------------
export const BLOCK_CODES = Object.freeze(['external_link', 'phone_number', 'otp_code']);
const BLOCK_REASONS = {
  external_link: {
    ar: '\u062a\u062d\u062a\u0648\u064a \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0639\u0644\u0649 \u0631\u0627\u0628\u0637 \u062e\u0627\u0631\u062c \u0627\u0644\u0645\u0646\u0635\u0629. \u0627\u0644\u0631\u0648\u0627\u0628\u0637 \u0627\u0644\u062e\u0627\u0631\u062c\u064a\u0629 \u0645\u062d\u0638\u0648\u0631\u0629 \u0641\u064a \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0629 \u062d\u0645\u0627\u064a\u0629\u064b \u0644\u0643 \u0645\u0646 \u0631\u0648\u0627\u0628\u0637 \u0627\u0644\u062f\u0641\u0639 \u0648\u0627\u0644\u062a\u0648\u0635\u064a\u0644 \u0627\u0644\u0627\u062d\u062a\u064a\u0627\u0644\u064a\u0629 \u2014 \u0627\u062d\u0630\u0641 \u0627\u0644\u0631\u0627\u0628\u0637 \u0648\u0623\u0639\u062f \u0627\u0644\u0625\u0631\u0633\u0627\u0644\u060c \u0623\u0648 \u0634\u0627\u0631\u0643 \u0631\u0627\u0628\u0637 \u0627\u0644\u0625\u0639\u0644\u0627\u0646 \u062f\u0627\u062e\u0644 \u0627\u0644\u0645\u0646\u0635\u0629.',
    en: 'Your message contains an external link. External links are blocked in chat to protect you from payment/delivery scams \u2014 remove the link and resend, or share the in-platform listing link.',
  },
  phone_number: {
    ar: '\u062a\u062d\u062a\u0648\u064a \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0639\u0644\u0649 \u0631\u0642\u0645 \u0647\u0627\u062a\u0641. \u0645\u0634\u0627\u0631\u0643\u0629 \u0623\u0631\u0642\u0627\u0645 \u0627\u0644\u0647\u0648\u0627\u062a\u0641 \u0645\u062d\u0638\u0648\u0631\u0629 \u0641\u064a \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0629 \u2014 \u0623\u0628\u0642\u0650 \u0627\u0644\u062a\u0648\u0627\u0635\u0644 \u062f\u0627\u062e\u0644 \u0627\u0644\u0645\u0646\u0635\u0629 \u0648\u0627\u0633\u062a\u062e\u062f\u0645 \u0627\u0644\u0645\u0643\u0627\u0644\u0645\u0627\u062a \u062f\u0627\u062e\u0644 \u0627\u0644\u062a\u0637\u0628\u064a\u0642\u060c \u0648\u0627\u062d\u0630\u0641 \u0627\u0644\u0631\u0642\u0645 \u0648\u0623\u0639\u062f \u0627\u0644\u0625\u0631\u0633\u0627\u0644.',
    en: 'Your message contains a phone number. Sharing phone numbers is blocked in chat \u2014 keep contact inside the platform and use in-app calls; remove the number and resend.',
  },
  otp_code: {
    ar: '\u062a\u062d\u062a\u0648\u064a \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0639\u0644\u0649 \u0631\u0645\u0632 \u062a\u062d\u0642\u0642 \u0623\u0648 \u0637\u0644\u0628 \u0644\u0647. \u0644\u0627 \u062a\u0634\u0627\u0631\u0643 \u0631\u0645\u0632 \u0627\u0644\u062a\u062d\u0642\u0642 (OTP) \u0645\u0639 \u0623\u064a \u0634\u062e\u0635 \u0623\u0628\u062f\u0627\u064b \u0648\u0644\u0646 \u062a\u0637\u0644\u0628\u0647 \u0627\u0644\u0645\u0646\u0635\u0629 \u2014 \u0627\u062d\u0630\u0641 \u0627\u0644\u0631\u0645\u0632 \u0648\u0623\u0639\u062f \u0627\u0644\u0625\u0631\u0633\u0627\u0644.',
    en: 'Your message contains a verification code or a request for one. Never share your OTP with anyone; the platform will never ask for it \u2014 remove the code and resend.',
  },
};
const APPEAL_HINT = {
  ar: '\u0625\u0630\u0627 \u0643\u0646\u062a \u062a\u0639\u062a\u0642\u062f \u0623\u0646 \u0647\u0630\u0627 \u0627\u0644\u062d\u0638\u0631 \u062e\u0637\u0623\u060c \u064a\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u0645\u0631\u0627\u062c\u0639\u0629 \u0645\u0646 \u0632\u0631 \u00ab\u0637\u0644\u0628 \u0645\u0631\u0627\u062c\u0639\u0629\u00bb \u062f\u0648\u0646 \u0625\u0631\u0633\u0627\u0644 \u0627\u0644\u0631\u0633\u0627\u0644\u0629 \u0643\u0645\u0627 \u0647\u064a.',
  en: 'If you believe this block is a mistake, you can request a review \u2014 the message is not sent as-is.',
};
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
const EMAIL_RE = /\b[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}\b/g;
const DOMAIN_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,24}\b(?:\/[^\s<>"']*)?/g;
const FILE_TLDS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mov', 'pdf', 'doc', 'docx',
  'xls', 'xlsx', 'zip', 'txt', 'mp3', 'wav',
]);
const PHONE_CANDIDATE = /\+?\d[\d\s\-().\/_,|:*]{5,22}\d/g;
const DIGIT_WORDS = {
  '\u0635\u0641\u0631': '0', '\u0648\u0627\u062d\u062f': '1', '\u0627\u062b\u0646\u064a\u0646': '2', '\u0627\u062a\u0646\u064a\u0646': '2', '\u062b\u0644\u0627\u062b\u0647': '3',
  '\u062a\u0644\u0627\u062a\u0647': '3', '\u0627\u0631\u0628\u0639\u0647': '4', '\u062e\u0645\u0633\u0647': '5', '\u0633\u062a\u0647': '6', '\u0633\u0628\u0639\u0647': '7',
  '\u062b\u0645\u0627\u0646\u064a\u0647': '8', '\u062a\u0645\u0627\u0646\u064a\u0647': '8', '\u062a\u0633\u0639\u0647': '9',
  zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9',
};
const OTP_VALUE_RE = /(?:otp|\u0631\u0645\u0632|\u0643\u0648\u062f|code|\u062a\u062d\u0642\u0642|verification|pin|cvv|\u0627\u0644\u0631\u0642\u0645\s+\u0627\u0644\u0633\u0631\u064a)[^0-9]{0,24}?(\d{4,8})\b|\b(\d{4,8})\b[^0-9]{0,24}?(?:otp|\u0631\u0645\u0632\s+(?:\u0627\u0644)?\u062a\u062d\u0642\u0642|\u0643\u0648\u062f\s+(?:\u0627\u0644)?\u062a\u062d\u0642\u0642|verification\s+code)|(?:otp|\u0631\u0645\u0632|\u0643\u0648\u062f|code|\u062a\u062d\u0642\u0642|verification|pin|cvv|\u0627\u0644\u0631\u0642\u0645\s+\u0627\u0644\u0633\u0631\u064a)[^0-9]{0,24}?(?:\d[\s.\-]){3,7}\d\b|(?:\d[\s.\-]){3,7}\d\b[^0-9]{0,24}?(?:otp|\u0631\u0645\u0632\s+(?:\u0627\u0644)?\u062a\u062d\u0642\u0642|\u0643\u0648\u062f\s+(?:\u0627\u0644)?\u062a\u062d\u0642\u0642|verification\s+code)/;

function hostOf(token) {
  let host = token.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  host = host.split('@').pop() ?? host;
  host = host.replace(/\.+$/, '');
  return host.startsWith('www.') ? host.slice(4) : host;
}
const isAllowedHost = (host, allowed) =>
  [...allowed].some((a) => host === a || host.endsWith('.' + a));
// Only real hostname strings may allowlist a host: a null/number/object
// entry must never become the literal host "null"/"123" and wave an
// external link through. Scheme/path/port/trailing-dot are stripped.
function sanitizeAllowedHosts(allowedHosts) {
  const out = new Set();
  if (!Array.isArray(allowedHosts)) return out;
  for (const entry of allowedHosts) {
    try {
      if (typeof entry !== 'string') continue;
      const host = entry.trim().toLowerCase()
        .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
        .split('/')[0].split(':')[0].split('@').pop()
        .replace(/^www\./, '').replace(/\.+$/, '');
      if (/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}$/.test(host)
        || host === 'localhost'
        || /^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) out.add(host);
    } catch { /* skip malformed entry */ }
  }
  return out;
}

function phoneDigitsOk(digits, hadPlus) {
  if (hadPlus || digits.startsWith('00')) {
    const core = digits.startsWith('00') ? digits.slice(2) : digits;
    return core.length >= 9 && core.length <= 15 && !core.startsWith('0');
  }
  if (/^05\d{8}$/.test(digits)) return true; // SA/AE mobile
  if (/^01[0125]\d{8}$/.test(digits)) return true; // EG mobile
  if (/^0[5-9]\d{7,8}$/.test(digits)) return true; // Gulf local w/ trunk
  if (/^(?:966|971|965|974|973|968|20)\d{8,9}$/.test(digits)) return true;
  return false;
}

function hasPhone(s) {
  for (const m of s.matchAll(PHONE_CANDIDATE)) {
    const digits = m[0].replace(/\D/g, '');
    if (phoneDigitsOk(digits, m[0].trim().startsWith('+'))) return true;
  }
  let run = 0;
  for (const rawWord of s.split(/[\s\-\u060c,\/|_:;*]+/)) {
    // Strip trailing punctuation and a leading Arabic conjunction
    // waw ("wa-khamsa" = "and five"); a bare waw is a connector.
    let word = rawWord.replace(/[.\u061f?!]+$/, '');
    if (word === '\u0648') continue;
    if (word.length > 1 && word.startsWith('\u0648')
      && Object.hasOwn(DIGIT_WORDS, word.slice(1))) word = word.slice(1);
    if (Object.hasOwn(DIGIT_WORDS, word) || /^\d$/.test(word)) {
      run += 1;
      if (run >= 9) return true;
    } else if (word) run = 0;
  }
  return false;
}

export function checkChatBlock(text, allowedHosts = []) {
  const raw = safeText(text).trim();
  const verdict = {
    blocked: false, codes: [], reasons: { ar: '', en: '' },
    appeal_hint: { ...APPEAL_HINT },
  };
  if (!raw) return verdict;
  const allowed = sanitizeAllowedHosts(allowedHosts);
  const s = foldScan(raw);
  const sNoUuid = s.replace(UUID_RE, ' ');
  const codes = new Set();

  for (const m of deobfuscate(sNoUuid).matchAll(DOMAIN_RE)) {
    const token = m[0];
    const host = hostOf(token);
    const tld = host.includes('.') ? host.split('.').pop() : '';
    if (FILE_TLDS.has(tld) && !token.includes('://') && !token.startsWith('www.')) continue;
    if (isAllowedHost(host, allowed)) continue;
    codes.add('external_link');
    break;
  }
  if (!codes.has('external_link')) {
    // Bare IPv4 (with optional port/path) and script/data/file schemes
    // are external links too; DOMAIN_RE alone lets them through.
    const deob = deobfuscate(sNoUuid);
    if (/\b(?:javascript|vbscript)\s*:|\bdata\s*:\s*[a-z]+\/[a-z0-9.+-]+\s*[;,]|\bfile\s*:\/\//.test(deob)) {
      codes.add('external_link');
    } else {
      for (const m of deob.matchAll(/\b(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?::\d{1,5})?(?:\/[^\s<>"']*)?/g)) {
        if ([m[1], m[2], m[3], m[4]].every((o) => Number(o) <= 255)
          && !isAllowedHost(`${m[1]}.${m[2]}.${m[3]}.${m[4]}`, allowed)) {
          codes.add('external_link');
          break;
        }
      }
    }
  }
  if (!codes.has('external_link')) {
    for (const m of sNoUuid.matchAll(EMAIL_RE)) {
      if (!isAllowedHost(hostOf(m[0].split('@').pop() ?? ''), allowed)) {
        codes.add('external_link');
        break;
      }
    }
  }

  const sPhone = sNoUuid
    .replace(/\b\d{4}[-/]\d{1,2}[-/]\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ');
  if (hasPhone(sPhone)) codes.add('phone_number');

  const warnCodes = detectSafetyWarnings(raw).map((w) => w.code);
  if (warnCodes.includes('otp_code') || OTP_VALUE_RE.test(s)) codes.add('otp_code');

  const ordered = BLOCK_CODES.filter((code) => codes.has(code));
  if (ordered.length) {
    verdict.blocked = true;
    verdict.codes = ordered;
    verdict.reasons = {
      ar: ordered.map((c) => BLOCK_REASONS[c].ar).join(' '),
      en: ordered.map((c) => BLOCK_REASONS[c].en).join(' '),
    };
  }
  return verdict;
}

export function blockErrorDetail(verdict) {
  let codes = [];
  let reasonAr = '';
  let reasonEn = '';
  try {
    if (Array.isArray(verdict?.codes)) {
      codes = verdict.codes.filter((code) => BLOCK_CODES.includes(code));
    }
    if (typeof verdict?.reasons?.ar === 'string') reasonAr = verdict.reasons.ar;
    if (typeof verdict?.reasons?.en === 'string') reasonEn = verdict.reasons.en;
  } catch { codes = []; reasonAr = ''; reasonEn = ''; }
  return {
    code: 'chat_message_blocked',
    blocked_codes: codes,
    reason_ar: reasonAr,
    reason_en: reasonEn,
    appeal_hint_ar: APPEAL_HINT.ar,
    appeal_hint_en: APPEAL_HINT.en,
    appeal_path: '/chat/safety/appeal',
    edit_and_resend: true,
  };
}

// Pre-send guardian (legacy novel3 port): client holds sending
// hold_seconds and shows the warning; it never blocks by itself.
const GUARDIAN_PATTERNS = [
  ['external_payment_link', /https?:\/\/|hxxps?:\/\/|www\.|bit\.ly|t\.me\/|wa\.me|\b(?:javascript|vbscript)\s*:|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|co|me|ly|site|online|xyz|top|click|link|info|biz|app|shop|store|page|club|vip|fun|icu|buzz|work|live|life|world|today|pro|cc|gg|to|at|st|su|sa|ae|kw|qa|bh|om|eg)\b/,
    '\u0631\u0627\u0628\u0637 \u062e\u0627\u0631\u062c\u064a \u0641\u064a \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0629 \u0647\u0648 \u0627\u0644\u0646\u0645\u0637 \u0627\u0644\u0623\u0648\u0644 \u0644\u0631\u0648\u0627\u0628\u0637 \u0627\u0644\u062a\u0648\u0635\u064a\u0644 \u0648\u0627\u0644\u062f\u0641\u0639 \u0627\u0644\u0645\u0632\u064a\u0641\u0629'],
  ['otp_request',
    /((\u0631\u0645\u0632|\u0643\u0648\u062f|otp|code|pin).{0,30}(\u0627\u0628\u0639\u062a|\u0627\u0631\u0633\u0644|send|share|\u0642\u0648\u0644\u0647|\u0642\u0648\u0644)|(\u0627\u0628\u0639\u062a|\u0627\u0631\u0633\u0644|send|share).{0,30}(\u0631\u0645\u0632|\u0643\u0648\u062f|otp|code|pin))/,
    '\u0644\u0627 \u0623\u062d\u062f \u062d\u0642\u064a\u0642\u064a \u064a\u0637\u0644\u0628 \u0631\u0645\u0632 \u0627\u0644\u062a\u062d\u0642\u0642 \u0623\u0628\u062f\u064b\u0627 \u2014 \u0645\u0634\u0627\u0631\u0643\u062a\u0647 \u062a\u0633\u0644\u0651\u0645 \u062d\u0633\u0627\u0628\u0643'],
  ['bank_details', /(\u0631\u0642\u0645 \u0627\u0644\u062d\u0633\u0627\u0628|\u0627\u0644\u0627\u064a\u0628\u0627\u0646|iban|i\s*b\s*a\s*n|\u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u0628\u0637\u0627\u0642\u0647|\u0628\u064a\u0627\u0646\u0627\u062a \u0627\u0644\u0628\u0637\u0627\u0642\u0629|cvv|\u0631\u0642\u0645 \u0627\u0644\u0643\u0627\u0631\u062a)/,
    '\u0637\u0644\u0628 \u0628\u064a\u0627\u0646\u0627\u062a \u0628\u0646\u0643\u064a\u0629 \u0623\u0648 \u0628\u0637\u0627\u0642\u0629 \u062f\u0627\u062e\u0644 \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0629 \u0646\u0645\u0637 \u0627\u062d\u062a\u064a\u0627\u0644 \u0645\u0639\u0631\u0648\u0641'],
  ['advance_deposit',
    /(\u0639\u0631\u0628\u0648\u0646|\u062d\u0648\u0651\u0644|\u062d\u0648\u0644|\u062a\u062d\u0648\u064a\u0644|deposit|transfer).{0,40}(\u0642\u0628\u0644|\u0627\u0644\u0627\u0646|\u0627\u0644\u0622\u0646|now|\u0645\u0633\u0627\u0641\u0631|\u0628\u0631\u0647 \u0627\u0644\u0628\u0644\u062f|\u062e\u0627\u0631\u062c)/,
    '\u062a\u062d\u0648\u064a\u0644 \u0639\u0631\u0628\u0648\u0646 \u0642\u0628\u0644 \u0627\u0644\u0645\u0639\u0627\u064a\u0646\u0629 \u2014 \u062e\u0635\u0648\u0635\u064b\u0627 \u0644\u0634\u062e\u0635 \u00ab\u0645\u0633\u0627\u0641\u0631\u00bb \u2014 \u0647\u0648 \u0627\u062d\u062a\u064a\u0627\u0644 \u0627\u0644\u0639\u0631\u0628\u0648\u0646 \u0627\u0644\u0643\u0644\u0627\u0633\u064a\u0643\u064a'],
  ['fake_delivery',
    /(\u0634\u0631\u0643\u0647 \u0627\u0644\u0634\u062d\u0646|\u0634\u0631\u0643\u0629 \u0627\u0644\u0634\u062d\u0646|\u0627\u0631\u0627\u0645\u0643\u0633|\u0623\u0631\u0627\u0645\u0643\u0633|\u0627\u0644\u0645\u0646\u062f\u0648\u0628 \u0647\u064a\u0648\u0635\u0644|\u0631\u0627\u0628\u0637 \u0627\u0644\u062a\u0648\u0635\u064a\u0644|delivery link)/,
    '\u0644\u0627 \u064a\u0648\u062c\u062f \u062a\u0648\u0635\u064a\u0644 \u0623\u0648 \u0634\u062d\u0646 \u0639\u0628\u0631 \u0631\u0648\u0627\u0628\u0637 \u0641\u064a \u0627\u0644\u0645\u062d\u0627\u062f\u062b\u0629 \u0639\u0646\u062f\u0646\u0627 \u2014 \u0627\u0644\u0644\u0642\u0627\u0621 \u0645\u0628\u0627\u0634\u0631 \u0641\u0642\u0637'],
];
export const GUARDIAN_HOLD_SECONDS = 10;

export function guardianCheck(text) {
  const t = deobfuscate(foldScan(text));
  const hits = GUARDIAN_PATTERNS
    .filter(([, pattern]) => pattern.test(t))
    .map(([code, , warningAr]) => ({ code, warning_ar: warningAr }));
  return {
    risk: hits.length > 0,
    patterns: hits,
    hold_seconds: hits.length ? GUARDIAN_HOLD_SECONDS : 0,
    actions: hits.length ? ['report', 'i_understand_continue'] : [],
  };
}

// ---------------------------------------------------------------------------
// Send validation. One shape for REST + WebSocket + room messages.
// ---------------------------------------------------------------------------
const isRecord = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const cleanId = (v) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s.length >= 1 && s.length <= 128 && !/[\s/\\]/.test(s)
    && !hasControlOrInvisible(s) ? s : null;
};

export function validateClientMsgId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s.length >= 8 && s.length <= 128 && !/[\s/\\]/.test(s)
    && !hasControlOrInvisible(s) ? s : null;
}

/**
 * Validate a send payload. Returns { value } or { error } (machine code).
 * Kind rules: text needs body; media kinds need media_id (ownership +
 * country + ready state are checked against media_assets by the caller);
 * location needs in-range coordinates; audio is the voice-note kind and
 * may carry duration_ms + waveform peaks in payload.
 */
export function validateSend(body) {
  try { return validateSendInner(body); }
  catch { return { error: 'body_invalid' }; }
}
function validateSendInner(body) {
  if (!isRecord(body)) return { error: 'body_invalid' };
  const clientMsgId = validateClientMsgId(body.client_msg_id ?? body.client_message_id);
  if (!clientMsgId) return { error: 'client_msg_id_required' };
  if (body.kind !== undefined && typeof body.kind !== 'string') {
    return { error: 'kind_invalid' };
  }
  const kind = typeof body.kind === 'string' ? body.kind : 'text';
  if (!MESSAGE_KINDS.includes(kind) || kind === 'system') return { error: 'kind_invalid' };
  const rawText = body.text ?? body.body;
  if (rawText != null && typeof rawText !== 'string') return { error: 'text_invalid' };
  const text = typeof rawText === 'string' ? rawText.trim() : '';
  if (text.length > TEXT_MAX) return { error: 'text_too_long' };
  const mediaId = body.media_id == null ? null : cleanId(body.media_id);
  if (body.media_id != null && !mediaId) return { error: 'media_id_invalid' };
  const replyToId = body.reply_to_id == null
    ? (isRecord(body.reply_to) ? cleanId(body.reply_to.id) : null)
    : cleanId(body.reply_to_id);
  if ((body.reply_to_id != null || isRecord(body.reply_to)) && !replyToId) {
    return { error: 'reply_to_invalid' };
  }
  const forwardedFromId = body.forwarded_from_id == null
    ? (isRecord(body.forwarded_from) ? cleanId(body.forwarded_from.message_id) : null)
    : cleanId(body.forwarded_from_id);
  if ((body.forwarded_from_id != null || isRecord(body.forwarded_from)) && !forwardedFromId) {
    return { error: 'forwarded_from_invalid' };
  }
  const payload = {};
  if (kind === 'text' && !text.replace(INVISIBLE_RE, '').trim()
    && !forwardedFromId) return { error: 'text_required' };
  if (['image', 'video', 'audio', 'document'].includes(kind) && !mediaId) {
    return { error: 'media_required' };
  }
  if (kind === 'location') {
    const loc = isRecord(body.location) ? body.location : body;
    const lat = parseDecimal(loc.lat);
    const lng = parseDecimal(loc.lng);
    if (lat === null || lat < -90 || lat > 90
      || lng === null || lng < -180 || lng > 180) {
      return { error: 'location_invalid' };
    }
    payload.lat = lat;
    payload.lng = lng;
    if (typeof loc.label === 'string' && loc.label.trim()) {
      payload.label = loc.label.replace(/[\u0000-\u001f\u007f]/g, ' ')
        .trim().slice(0, 200);
    }
    if (loc.live === true) payload.live = true;
  }
  if (kind === 'audio') {
    const rawDuration = body.duration_ms ?? body.voice_duration_ms;
    if (rawDuration != null) {
      const duration = parseDecimal(rawDuration);
      if (duration === null || duration <= 0) {
        return { error: 'voice_duration_invalid' };
      }
      if (duration > 10 * 60 * 1000) return { error: 'voice_too_long' };
      payload.duration_ms = Math.round(duration);
    }
    if (Array.isArray(body.waveform)) {
      const peaks = body.waveform.slice(0, 100)
        .filter((n) => isFiniteNum(n) && n >= 0 && n <= 1);
      if (peaks.length) payload.waveform = peaks;
    }
  }
  return {
    value: {
      client_msg_id: clientMsgId, kind, text, media_id: mediaId,
      reply_to_id: replyToId, forwarded_from_id: forwardedFromId, payload,
    },
  };
}

export function validateReaction(raw) {
  if (raw === null || raw === '') return { value: null }; // remove
  const s = typeof raw === 'string' ? raw.trim() : '';
  const isEmoji = /\p{Extended_Pictographic}/u.test(s)
    || /[\u{1F1E6}-\u{1F1FF}\u20E3]/u.test(s);
  if (!s || s.length > 16 || /\s/.test(s) || !isEmoji
    || /[\p{L}\p{N}]/u.test(s)
    || /[\u0000-\u001f\u007f-\u009f]/.test(s)
    || /[\u00ad\u061c\u180e\u200b-\u200c\u200e-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/.test(s)) {
    return { error: 'reaction_invalid' };
  }
  return { value: s };
}

const withinWindow = (createdAt, nowMs, windowMs) => isFiniteNum(createdAt)
  && isFiniteNum(nowMs) && nowMs - createdAt >= 0
  && nowMs - createdAt <= windowMs;
export const canEditMessage = (createdAt, nowMs) =>
  withinWindow(createdAt, nowMs, EDIT_WINDOW_MS);
export const canDeleteForAll = (createdAt, nowMs) =>
  withinWindow(createdAt, nowMs, DELETE_FOR_ALL_WINDOW_MS);

/** Monotonic receipt watermark: never moves backwards, never past the
 *  conversation's last seq. Returns the new watermark. */
export function advanceWatermark(current, proposed, lastSeq) {
  const cur = isSafeInt(current) && current > 0 ? current : 0;
  const prop = isSafeInt(proposed) && proposed > 0 ? proposed : cur;
  const cap = isSafeInt(lastSeq) && lastSeq >= 0 ? lastSeq : cur;
  return Math.min(Math.max(cur, prop), Math.max(cap, cur));
}

export function messageStatus(seq, otherDeliveredSeq, otherReadSeq) {
  if (!isSafeInt(seq) || seq <= 0) return 'sent';
  const read = isSafeInt(otherReadSeq) && otherReadSeq > 0 ? otherReadSeq : 0;
  const delivered = isSafeInt(otherDeliveredSeq) && otherDeliveredSeq > 0
    ? otherDeliveredSeq : 0;
  if (seq <= read) return 'seen';
  if (seq <= delivered) return 'delivered';
  return 'sent';
}

/** Reconnect sync plan: fetch (afterSeq, serverLastSeq] in pages. */
export function syncPlan(afterSeq, serverLastSeq, pageLimit = 100) {
  const after = isSafeInt(afterSeq) && afterSeq > 0 ? afterSeq : 0;
  const last = isSafeInt(serverLastSeq) && serverLastSeq > 0 ? serverLastSeq : 0;
  const rawLimit = isSafeInt(pageLimit) ? pageLimit
    : (typeof pageLimit === 'string' && /^\d+$/.test(pageLimit.trim())
      ? Number(pageLimit.trim()) : 100);
  const limit = Math.min(200, Math.max(1, rawLimit));
  if (after >= last) return { from: after, to: after, hasMore: false, missing: 0 };
  const to = Math.min(last, after + limit);
  return { from: after, to, hasMore: to < last, missing: last - after };
}

export function isTyping(expiresAt, nowMs) {
  return isFiniteNum(expiresAt) && isFiniteNum(nowMs) && expiresAt > nowMs;
}

/** Presence privacy: everyone / contacts (mutual conversation) / nobody.
 *  Self always sees own state. Hidden presence leaks neither online nor
 *  last-seen. */
export function presenceView(input, viewerIsSelf) {
  const hidden = { online: false, last_seen_at: null, visible: false };
  try {
    if (!isRecord(input)) return hidden;
    const { visibility, isContact, online, lastSeenAt } = input;
    const lastSeen = isFiniteNum(lastSeenAt) ? lastSeenAt : null;
    if (viewerIsSelf === true) {
      return { online: online === true, last_seen_at: lastSeen, visible: true };
    }
    const visible = visibility === 'everyone'
      || (visibility === 'contacts' && isContact === true);
    if (!visible) return hidden;
    return { online: online === true, last_seen_at: lastSeen, visible: true };
  } catch { return hidden; }
}

// ---------------------------------------------------------------------------
// Calls (WebRTC signaling state machine; media is peer-to-peer, the DO
// only relays signaling). TURN is NOT proven: iceServers() reports
// turn_configured honestly and returns STUN-only until the owner wires
// TURN_ICE_SERVERS_JSON.
// ---------------------------------------------------------------------------
export const CALL_KINDS = Object.freeze(['audio', 'video']);
export const CALL_STATES = Object.freeze([
  'ringing', 'accepted', 'rejected', 'missed', 'cancelled', 'ended', 'failed',
]);
export const SIGNAL_TYPES = Object.freeze([
  'offer', 'answer', 'ice', 'renegotiate', 'hangup', 'mute', 'video_toggle',
]);

/**
 * Legal call transitions. actor: 'caller' | 'callee' | 'system' (timeout).
 * Returns the next state or null when the transition is illegal (the
 * caller answers 409 call_state_conflict with the current state).
 */
export function nextCallState(state, action, actor) {
  if (state === 'ringing') {
    if (action === 'accept' && actor === 'callee') return 'accepted';
    if (action === 'reject' && actor === 'callee') return 'rejected';
    if (action === 'cancel' && actor === 'caller') return 'cancelled';
    if (action === 'timeout' && actor === 'system') return 'missed';
    if (action === 'fail'
      && (actor === 'caller' || actor === 'callee' || actor === 'system')) {
      return 'failed';
    }
  }
  if (state === 'accepted') {
    if (action === 'end' && (actor === 'caller' || actor === 'callee')) return 'ended';
    if (action === 'fail'
      && (actor === 'caller' || actor === 'callee' || actor === 'system')) {
      return 'failed';
    }
  }
  return null;
}

export function validateSignal(body) {
  try { return validateSignalInner(body); }
  catch { return { error: 'body_invalid' }; }
}
function validateSignalInner(body) {
  if (!isRecord(body)) return { error: 'body_invalid' };
  const type = typeof body.type === 'string' ? body.type : '';
  if (!SIGNAL_TYPES.includes(type)) return { error: 'signal_type_invalid' };
  const clientSignalId = validateClientMsgId(body.client_signal_id);
  if (!clientSignalId) return { error: 'client_signal_id_required' };
  if (body.payload != null && !isRecord(body.payload)) {
    return { error: 'signal_payload_invalid' };
  }
  const payload = isRecord(body.payload) ? body.payload : {};
  let serialized;
  try { serialized = JSON.stringify(payload); }
  catch { return { error: 'signal_payload_invalid' }; }
  if (typeof serialized !== 'string'
    || serialized.length > SIGNAL_PAYLOAD_MAX) {
    return { error: 'signal_payload_too_large' };
  }
  // S12: real clients wrap the signal body as payload:{data:{...}}
  // (chatSocketQueue/socketQueue callSignalRestRequest) while older
  // callers sent payload:{sdp}/{candidate} directly. Accept both and
  // canonicalize to {data} so stored/broadcast signals have ONE shape
  // every client unwraps. Before this, every real offer/answer/ice
  // was rejected (sdp_required/candidate_invalid) and no call could
  // ever signal media.
  const data = isRecord(payload.data) ? payload.data : payload;
  if ((type === 'offer' || type === 'answer')
    && (typeof data.sdp !== 'string' || !data.sdp.trim()
      || data.sdp.length > SIGNAL_PAYLOAD_MAX)) {
    return { error: 'sdp_required' };
  }
  if (type === 'ice') {
    // data is the RTCIceCandidateInit itself ({candidate, sdpMid,...})
    // or the legacy {candidate:{candidate}} wrapper.
    const cand = isRecord(data.candidate) ? data.candidate : data;
    if (typeof cand.candidate !== 'string' || !cand.candidate
      || cand.candidate.length > 4096) {
      return { error: 'candidate_invalid' };
    }
  }
  return { value: { type, client_signal_id: clientSignalId,
    payload: { data } } };
}

const ICE_URL_RE = /^(stun|turn|turns):(\[[0-9a-fA-F:]+\]|[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?)*)(?::(\d{1,5}))?(?:\?transport=(udp|tcp))?$/;
function isValidIceUrl(u) {
  if (u.length > 512) return false;
  const m = ICE_URL_RE.exec(u);
  if (!m) return false;
  if (m[3] !== undefined && (Number(m[3]) < 1 || Number(m[3]) > 65535)) {
    return false;
  }
  if (m[4] !== undefined && m[1] === 'stun') return false;
  return true;
}
const isValidIceCredential = (v) => typeof v === 'string'
  && v.length >= 1 && v.length <= 512 && !/[\s\u0000-\u001f\u007f]/.test(v);

export function parseIceServers(rawJson) {
  const stun = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  if (typeof rawJson !== 'string' || !rawJson.trim()) {
    return { iceServers: stun, turn_configured: false };
  }
  try {
    const parsed = JSON.parse(rawJson);
    const list = Array.isArray(parsed) ? parsed : parsed?.iceServers;
    if (!Array.isArray(list)) return { iceServers: stun, turn_configured: false };
    const clean = [];
    let turn = false;
    for (const entry of list.slice(0, 8)) {
      if (!isRecord(entry)) continue;
      const urls = (Array.isArray(entry.urls) ? entry.urls : [entry.urls])
        .filter((u) => typeof u === 'string' && isValidIceUrl(u))
        .slice(0, 4);
      if (!urls.length) continue;
      const hasUser = entry.username !== undefined;
      const hasCred = entry.credential !== undefined;
      if (hasUser !== hasCred
        || (hasUser && (!isValidIceCredential(entry.username)
          || !isValidIceCredential(entry.credential)))) continue;
      // A turn:/turns: URL without credentials cannot relay (the
      // server will reject allocation), so it must never flip
      // turn_configured true or reach the peer connection as a
      // fake relay. Keep any STUN URLs from the same entry.
      const usable = (hasUser && hasCred)
        ? urls
        : urls.filter((u) => u.startsWith('stun:'));
      if (!usable.length) continue;
      if (usable.some((u) => u.startsWith('turn'))) turn = true;
      clean.push({
        urls: usable.length === 1 ? usable[0] : usable,
        ...(typeof entry.username === 'string' ? { username: entry.username } : {}),
        ...(typeof entry.credential === 'string' ? { credential: entry.credential } : {}),
      });
    }
    return clean.length
      ? { iceServers: clean, turn_configured: turn }
      : { iceServers: stun, turn_configured: false };
  } catch {
    return { iceServers: stun, turn_configured: false };
  }
}

// ---------------------------------------------------------------------------
// Auctions. Money is integer minor units end to end; floats never bid.
// ---------------------------------------------------------------------------
export function validateBid(input) {
  try { return validateBidInner(input); }
  catch { return { error: 'auction_invalid' }; }
}
function validateBidInner(input) {
  if (!isRecord(input)) return { error: 'auction_invalid' };
  const { amountMinor, currentPriceMinor, startPriceMinor,
    minIncrementMinor, endsAt, nowMs, status } = input;
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    return { error: 'amount_invalid' };
  }
  if (status !== 'live') return { error: 'auction_not_live' };
  if (!isFiniteNum(endsAt) || !isFiniteNum(nowMs)
    || !isSafeInt(startPriceMinor) || startPriceMinor < 0
    || !isSafeInt(minIncrementMinor) || minIncrementMinor < 0
    || (currentPriceMinor != null
      && (!isSafeInt(currentPriceMinor) || currentPriceMinor < 0))) {
    return { error: 'auction_invalid' };
  }
  if (nowMs >= endsAt) return { error: 'auction_ended' };
  const floor = currentPriceMinor == null
    ? startPriceMinor
    : currentPriceMinor + minIncrementMinor;
  if (!isSafeInt(floor)) return { error: 'auction_invalid' };
  if (amountMinor < floor) {
    return { error: 'bid_too_low', minimum_minor: floor };
  }
  return { value: { amount_minor: amountMinor, minimum_minor: floor } };
}

/** Anti-sniping: a bid inside the final window extends the end to
 *  now + window, capped by extension count so an auction cannot run
 *  forever. Returns the new ends_at (or the old one). */
export function extendedEndsAt(endsAt, nowMs, extensionCount) {
  if (!isFiniteNum(endsAt)) return 0;
  if (!isFiniteNum(nowMs)) return endsAt;
  if (!isSafeInt(extensionCount) || extensionCount < 0
    || extensionCount >= AUCTION_MAX_EXTENSIONS) return endsAt;
  if (nowMs >= endsAt) return endsAt; // never resurrect an ended auction
  if (endsAt - nowMs > AUCTION_ANTI_SNIPE_MS) return endsAt;
  return Math.max(endsAt, nowMs + AUCTION_ANTI_SNIPE_MS);
}

export function auctionViewState(row, nowMs) {
  try {
    if (!isRecord(row)) return null;
    if (typeof row.status !== 'string' || !row.status) return null;
    const endsAt = isFiniteNum(row.ends_at) ? row.ends_at : null;
    const now = isFiniteNum(nowMs) ? nowMs : null;
    const ended = row.status === 'ended' || row.status === 'sold'
      || row.status === 'cancelled'
      || (row.status === 'live'
        && (endsAt === null || now === null || now >= endsAt));
    let reserveMet;
    if (row.reserve_price_minor == null) reserveMet = true;
    else if (!isSafeInt(row.reserve_price_minor)
      || row.reserve_price_minor < 0) reserveMet = false;
    else if (row.current_price_minor == null) {
      reserveMet = 0 >= row.reserve_price_minor;
    } else if (!isSafeInt(row.current_price_minor)
      || row.current_price_minor < 0) reserveMet = false;
    else reserveMet = row.current_price_minor >= row.reserve_price_minor;
    return {
      status: ended && row.status === 'live' ? 'ended' : row.status,
      ended,
      reserve_met: reserveMet,
      seconds_left: endsAt === null || now === null
        ? 0 : Math.max(0, Math.floor((endsAt - now) / 1000)),
    };
  } catch { return null; }
}
