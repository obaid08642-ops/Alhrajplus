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

export const MESSAGE_KINDS = Object.freeze([
  'text', 'image', 'video', 'audio', 'document', 'location', 'system',
]);
export const TEXT_MAX = 4000;
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const DELETE_FOR_ALL_WINDOW_MS = 60 * 60 * 1000;
export const TYPING_TTL_MS = 4000;
export const PRESENCE_ONLINE_WINDOW_MS = 60 * 1000;
export const CALL_RING_TIMEOUT_MS = 45 * 1000;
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
  const r = Math.min(1, Math.max(0, Number(random01()) || 0));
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
    .replace(/\s+(?:dot|دوت)\s+/g, '.');
}

const URL_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|\b[a-z0-9][a-z0-9-]{1,62}\.(?:com|net|org|io|co|me|ly|site|online|xyz|top|click|link|info|biz|app|shop|store|page|club|vip|fun|icu|buzz|work|live|life|world|today|pro|cc|gg|to|at|st|su|sa|ae|kw|qa|bh|om|eg)(?:\/[^\s<>"']*)?/g;
const PAYMENT_STRONG = /pay|payment|checkout|billing|invoice|wallet|transfer|refund|دفع|سداد|تسديد|فاتوره|تحويل|استرداد|محفظه|ادخل بيانات/;
const PAYMENT_WEAK = /delivery|shipping|courier|parcel|tracking|verify|verification|secure|account|login|confirm|bank|شحن|توصيل|مندوب|طرد|تتبع|تاكيد|تحقق|بنك/;
const LINK_WORD_WEAK = /(?:رابط|link)\s+(?:ال)?(?:توصيل|شحن|دفع|سداد|تتبع|تحقق|تاكيد)|(?:delivery|shipping|payment|tracking|verification)\s+link/;
const QR_RE = /\bqr\b|كيو\s?ار|رمز\s+(?:ال)?استجابه|(?:امسح|مسح|scan)\s+(?:this\s+|the\s+|هذا\s+|هذي\s+)?(?:ال)?(?:رمز|كود|code)/;
const OTP_WARN_RE = /\botp\b|\bcvv\b|one[-\s]?time\s+(?:code|password)|verification\s+code|security\s+code|pin\s+(?:code|number)|your\s+pin\b|الرقم\s+السري|رمز\s+(?:ال)?(?:تحقق|تاكيد|دخول|امان)|كود\s+(?:ال)?(?:تحقق|تاكيد)|(?:ارسل|ابعث|اعطني|اعطيني|شارك|قل\s?لي|send|share|give)[\w\u0600-\u06FF]*\s+(?:ال)?(?:رمز|كود|code)|(?:اعطني|اعطيني|ارسل|ابعث|شارك)[\w\u0600-\u06FF]*\s+(?:ال)?رقم\s+(?:اللي|الي)\s+(?:وصلك|جاك|جاتك|وصل)|(?:send|share|give)\s+(?:me\s+)?(?:the\s+)?\d+\s*[- ]?digit|(?:الكود|الرمز)\s+(?:اللي|الي)\s+(?:وصلك|جاك)/;
const ADVANCE_RE = /دفعه\s+مقدمه|مبلغ\s+مقدم|دفع\s+مقدم|(?:ادفع|حو+ل|ارسل|ابعت)[\w\u0600-\u06FF]*\s+(?:\d+\s*[\w\u0600-\u06FF]*\s+)?مقدما|رسوم\s+(?:حجز|توصيل|شحن)|(?:ادفع|حو+ل|ارسل|ابعث|ابعت)[\w\u0600-\u06FF]*\s+(?:لي\s+|لنا\s+)?(?:ال)?عربون|عربون\s+(?:\d|قبل|للحجز|مطلوب)|العربون\s+مطلوب|حو+ل\s+(?:لي\s+)?(?:المبلغ|الفلوس|مبلغ|نص|نصف|جزء|\d|على\s+حساب|لحساب)|ادفع\s+(?:اولا|قبل|الان\s+للحجز|نص|نصف|جزء)|الدفع\s+قبل|قبل\s+(?:الاستلام|المقابله|الشحن)\s+(?:حو+ل|ادفع)|(?:ابعت|ارسل|حو+ل)[\w\u0600-\u06FF]*\s+(?:فلوس|مبلغ)\s+(?:الحجز|التوصيل|الشحن)|حواله\s+(?:بنكيه\s+)?قبل|(?:pay|send|transfer)\s+(?:a\s+|the\s+)?deposit|deposit\s+(?:of\s+\d|required|first|before)|advance\s+payment|pay\s+(?:first|in\s+advance|before|half|part)|booking\s+fee|(?:transfer|send|pay)\s+(?:the\s+)?(?:money|amount|deposit|\d+\s*(?:sar|sr|egp|aed|kwd|qar|bhd|omr|ريال|جنيه|درهم)?)\s+(?:first|now|before|to\s+reserve)/;
const OFF_PLATFORM_RE = /whats\s?app|watsapp|whatsap|واتس\s?اب|واتساب|الواتس|واتس(?=[\s0-9]|$)|wa\.me|telegram|تيليجرام|تلغرام|t\.me\/|signal\s+app|كلمني\s+(?:على\s+)?(?:واتس|برا|خارج)|تواصل\s+(?:معي\s+)?(?:واتس|خارج\s+(?:التطبيق|المنصه))/;
const SAFE_ADVICE = {
  otp_code: /(?:لا|لات|ما)\s*(?:تشارك|ترسل|تعطي|تبعث)[\w\u0600-\u06FF]*\s+(?:رمز|كود|الرقم\s+السري)|(?:don't|do\s+not|never)\s+(?:share|send|give)[\w\u0600-\u06FF]*\s+(?:your\s+|the\s+)?(?:otp|code|pin|cvv)/,
  advance_payment: /(?:لا|لات|ما)\s*(?:ترسل|تدفع|تحول|تبعث)[\w\u0600-\u06FF]*\s+(?:عربون|مبلغ|فلوس|مال)|(?:never|don't|do\s+not)\s+pay\s+(?:in\s+advance|first|a\s+deposit)/,
  payment_link: /(?:لا|لات)\s*(?:تفتح|تدفع\s+من|تضغط)[\w\u0600-\u06FF]*\s+(?:رابط|روابط)|(?:don't|do\s+not|never)\s+(?:open|click|pay\s+via)[\w\u0600-\u06FF]*\s+(?:payment\s+|delivery\s+)?links?/,
};

export function detectSafetyWarnings(text, priorMessageCount = 0) {
  const raw = String(text ?? '').trim();
  if (!raw) return [];
  const s = normalizeArabic(raw);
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
  if ((priorMessageCount || 0) <= EARLY_MESSAGE_LIMIT && OFF_PLATFORM_RE.test(s)) {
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
  const codes = new Set([
    ...(Array.isArray(existing) ? existing.map((w) => w?.code) : []),
    ...(Array.isArray(incoming) ? incoming.map((w) => w?.code) : []),
  ]);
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
    ar: 'تحتوي الرسالة على رابط خارج المنصة. الروابط الخارجية محظورة في المحادثة حمايةً لك من روابط الدفع والتوصيل الاحتيالية — احذف الرابط وأعد الإرسال، أو شارك رابط الإعلان داخل المنصة.',
    en: 'Your message contains an external link. External links are blocked in chat to protect you from payment/delivery scams — remove the link and resend, or share the in-platform listing link.',
  },
  phone_number: {
    ar: 'تحتوي الرسالة على رقم هاتف. مشاركة أرقام الهواتف محظورة في المحادثة — أبقِ التواصل داخل المنصة واستخدم المكالمات داخل التطبيق، واحذف الرقم وأعد الإرسال.',
    en: 'Your message contains a phone number. Sharing phone numbers is blocked in chat — keep contact inside the platform and use in-app calls; remove the number and resend.',
  },
  otp_code: {
    ar: 'تحتوي الرسالة على رمز تحقق أو طلب له. لا تشارك رمز التحقق (OTP) مع أي شخص أبداً ولن تطلبه المنصة — احذف الرمز وأعد الإرسال.',
    en: 'Your message contains a verification code or a request for one. Never share your OTP with anyone; the platform will never ask for it — remove the code and resend.',
  },
};
const APPEAL_HINT = {
  ar: 'إذا كنت تعتقد أن هذا الحظر خطأ، يمكنك طلب مراجعة من زر «طلب مراجعة» دون إرسال الرسالة كما هي.',
  en: 'If you believe this block is a mistake, you can request a review — the message is not sent as-is.',
};
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g;
const EMAIL_RE = /\b[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}\b/g;
const DOMAIN_RE = /(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,24}\b(?:\/[^\s<>"']*)?/g;
const FILE_TLDS = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'mp4', 'mov', 'pdf', 'doc', 'docx',
  'xls', 'xlsx', 'zip', 'txt', 'mp3', 'wav',
]);
const PHONE_CANDIDATE = /\+?\d[\d\s\-().]{5,18}\d/g;
const DIGIT_WORDS = {
  'صفر': '0', 'واحد': '1', 'اثنين': '2', 'اتنين': '2', 'ثلاثه': '3',
  'تلاته': '3', 'اربعه': '4', 'خمسه': '5', 'سته': '6', 'سبعه': '7',
  'ثمانيه': '8', 'تمانيه': '8', 'تسعه': '9',
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5',
  six: '6', seven: '7', eight: '8', nine: '9',
};
const OTP_VALUE_RE = /(?:otp|رمز|كود|code|تحقق|verification|pin|cvv|الرقم\s+السري)[^0-9]{0,24}?(\d{4,8})\b|\b(\d{4,8})\b[^0-9]{0,24}?(?:otp|رمز\s+(?:ال)?تحقق|كود\s+(?:ال)?تحقق|verification\s+code)/;

function hostOf(token) {
  let host = token.replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  host = host.split('@').pop() ?? host;
  return host.startsWith('www.') ? host.slice(4) : host;
}
const isAllowedHost = (host, allowed) =>
  [...allowed].some((a) => host === a || host.endsWith('.' + a));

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
  for (const word of s.split(/[\s\-،,]+/)) {
    if (word in DIGIT_WORDS || /^\d$/.test(word)) {
      run += 1;
      if (run >= 9) return true;
    } else if (word) run = 0;
  }
  return false;
}

export function checkChatBlock(text, allowedHosts = []) {
  const raw = String(text ?? '').trim();
  const verdict = {
    blocked: false, codes: [], reasons: { ar: '', en: '' },
    appeal_hint: { ...APPEAL_HINT },
  };
  if (!raw) return verdict;
  const allowed = new Set(
    (allowedHosts ?? [])
      .map((h) => String(h).trim().toLowerCase().replace(/^www\./, ''))
      .filter(Boolean),
  );
  const s = normalizeArabic(raw);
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
  return {
    code: 'chat_message_blocked',
    blocked_codes: [...(verdict?.codes ?? [])],
    reason_ar: verdict?.reasons?.ar ?? '',
    reason_en: verdict?.reasons?.en ?? '',
    appeal_hint_ar: APPEAL_HINT.ar,
    appeal_hint_en: APPEAL_HINT.en,
    appeal_path: '/chat/safety/appeal',
    edit_and_resend: true,
  };
}

// Pre-send guardian (legacy novel3 port): client holds sending
// hold_seconds and shows the warning; it never blocks by itself.
const GUARDIAN_PATTERNS = [
  ['external_payment_link', /https?:\/\/|www\.|bit\.ly|t\.me\/|wa\.me/,
    'رابط خارجي في المحادثة هو النمط الأول لروابط التوصيل والدفع المزيفة'],
  ['otp_request',
    /((رمز|كود|otp).{0,30}(ابعت|ارسل|send|share|قوله|قول)|(ابعت|ارسل|send|share).{0,30}(رمز|كود|otp))/,
    'لا أحد حقيقي يطلب رمز التحقق أبدًا — مشاركته تسلّم حسابك'],
  ['bank_details', /(رقم الحساب|الايبان|iban|بيانات البطاقه|بيانات البطاقة|cvv|رقم الكارت)/,
    'طلب بيانات بنكية أو بطاقة داخل المحادثة نمط احتيال معروف'],
  ['advance_deposit',
    /(عربون|حوّل|حول|تحويل|deposit|transfer).{0,40}(قبل|الان|الآن|now|مسافر|بره البلد|خارج)/,
    'تحويل عربون قبل المعاينة — خصوصًا لشخص «مسافر» — هو احتيال العربون الكلاسيكي'],
  ['fake_delivery',
    /(شركه الشحن|شركة الشحن|ارامكس|أرامكس|المندوب هيوصل|رابط التوصيل|delivery link)/,
    'لا يوجد توصيل أو شحن عبر روابط في المحادثة عندنا — اللقاء مباشر فقط'],
];
export const GUARDIAN_HOLD_SECONDS = 10;

export function guardianCheck(text) {
  const t = normalizeArabic(String(text ?? ''));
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
  return s.length >= 1 && s.length <= 128 && !/[\s/\\]/.test(s) ? s : null;
};

export function validateClientMsgId(raw) {
  const s = typeof raw === 'string' ? raw.trim() : '';
  return s.length >= 8 && s.length <= 128 && !/\s/.test(s) ? s : null;
}

/**
 * Validate a send payload. Returns { value } or { error } (machine code).
 * Kind rules: text needs body; media kinds need media_id (ownership +
 * country + ready state are checked against media_assets by the caller);
 * location needs in-range coordinates; audio is the voice-note kind and
 * may carry duration_ms + waveform peaks in payload.
 */
export function validateSend(body) {
  if (!isRecord(body)) return { error: 'body_invalid' };
  const clientMsgId = validateClientMsgId(body.client_msg_id ?? body.client_message_id);
  if (!clientMsgId) return { error: 'client_msg_id_required' };
  const kind = typeof body.kind === 'string' ? body.kind : 'text';
  if (!MESSAGE_KINDS.includes(kind) || kind === 'system') return { error: 'kind_invalid' };
  const text = typeof (body.text ?? body.body) === 'string'
    ? (body.text ?? body.body).trim() : '';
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
  if (kind === 'text' && !text && !forwardedFromId) return { error: 'text_required' };
  if (['image', 'video', 'audio', 'document'].includes(kind) && !mediaId) {
    return { error: 'media_required' };
  }
  if (kind === 'location') {
    const loc = isRecord(body.location) ? body.location : body;
    const lat = Number(loc.lat);
    const lng = Number(loc.lng);
    if (!Number.isFinite(lat) || lat < -90 || lat > 90
      || !Number.isFinite(lng) || lng < -180 || lng > 180) {
      return { error: 'location_invalid' };
    }
    payload.lat = lat;
    payload.lng = lng;
    if (typeof loc.label === 'string' && loc.label.trim()) {
      payload.label = loc.label.trim().slice(0, 200);
    }
    if (loc.live === true) payload.live = true;
  }
  if (kind === 'audio') {
    const duration = Number(body.duration_ms ?? body.voice_duration_ms);
    if (Number.isFinite(duration) && duration > 0) {
      if (duration > 10 * 60 * 1000) return { error: 'voice_too_long' };
      payload.duration_ms = Math.round(duration);
    }
    if (Array.isArray(body.waveform)) {
      const peaks = body.waveform.slice(0, 100)
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 1);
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
  if (!s || s.length > 16 || /\s/.test(s) || /[a-zA-Z0-9]/.test(s)) {
    return { error: 'reaction_invalid' };
  }
  return { value: s };
}

export const canEditMessage = (createdAt, nowMs) =>
  nowMs - createdAt <= EDIT_WINDOW_MS;
export const canDeleteForAll = (createdAt, nowMs) =>
  nowMs - createdAt <= DELETE_FOR_ALL_WINDOW_MS;

/** Monotonic receipt watermark: never moves backwards, never past the
 *  conversation's last seq. Returns the new watermark. */
export function advanceWatermark(current, proposed, lastSeq) {
  const cur = Number.isInteger(current) && current > 0 ? current : 0;
  const prop = Number.isInteger(proposed) && proposed > 0 ? proposed : cur;
  const cap = Number.isInteger(lastSeq) && lastSeq >= 0 ? lastSeq : cur;
  return Math.min(Math.max(cur, prop), Math.max(cap, cur));
}

export function messageStatus(seq, otherDeliveredSeq, otherReadSeq) {
  if (seq <= (otherReadSeq || 0)) return 'seen';
  if (seq <= (otherDeliveredSeq || 0)) return 'delivered';
  return 'sent';
}

/** Reconnect sync plan: fetch (afterSeq, serverLastSeq] in pages. */
export function syncPlan(afterSeq, serverLastSeq, pageLimit = 100) {
  const after = Number.isInteger(afterSeq) && afterSeq > 0 ? afterSeq : 0;
  const last = Number.isInteger(serverLastSeq) && serverLastSeq > 0 ? serverLastSeq : 0;
  const limit = Math.min(200, Math.max(1, pageLimit || 100));
  if (after >= last) return { from: after, to: after, hasMore: false, missing: 0 };
  const to = Math.min(last, after + limit);
  return { from: after, to, hasMore: to < last, missing: last - after };
}

export function isTyping(expiresAt, nowMs) {
  return typeof expiresAt === 'number' && expiresAt > nowMs;
}

/** Presence privacy: everyone / contacts (mutual conversation) / nobody.
 *  Self always sees own state. Hidden presence leaks neither online nor
 *  last-seen. */
export function presenceView({ visibility, isContact, online, lastSeenAt }, viewerIsSelf) {
  if (viewerIsSelf) return { online: Boolean(online), last_seen_at: lastSeenAt ?? null, visible: true };
  const visible = visibility === 'everyone'
    || (visibility === 'contacts' && Boolean(isContact));
  if (!visible) return { online: false, last_seen_at: null, visible: false };
  return { online: Boolean(online), last_seen_at: lastSeenAt ?? null, visible: true };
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
    if (action === 'fail') return 'failed';
  }
  if (state === 'accepted') {
    if (action === 'end' && (actor === 'caller' || actor === 'callee')) return 'ended';
    if (action === 'fail') return 'failed';
  }
  return null;
}

export function validateSignal(body) {
  if (!isRecord(body)) return { error: 'body_invalid' };
  const type = typeof body.type === 'string' ? body.type : '';
  if (!SIGNAL_TYPES.includes(type)) return { error: 'signal_type_invalid' };
  const clientSignalId = validateClientMsgId(body.client_signal_id);
  if (!clientSignalId) return { error: 'client_signal_id_required' };
  const payload = isRecord(body.payload) ? body.payload : {};
  if (JSON.stringify(payload).length > SIGNAL_PAYLOAD_MAX) {
    return { error: 'signal_payload_too_large' };
  }
  if ((type === 'offer' || type === 'answer')
    && (typeof payload.sdp !== 'string' || !payload.sdp)) {
    return { error: 'sdp_required' };
  }
  if (type === 'ice' && !isRecord(payload.candidate) && payload.candidate !== null) {
    return { error: 'candidate_invalid' };
  }
  return { value: { type, client_signal_id: clientSignalId, payload } };
}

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
        .filter((u) => typeof u === 'string' && /^(stun|turn|turns):/.test(u))
        .slice(0, 4);
      if (!urls.length) continue;
      if (urls.some((u) => u.startsWith('turn'))) turn = true;
      clean.push({
        urls: urls.length === 1 ? urls[0] : urls,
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
export function validateBid({ amountMinor, currentPriceMinor, startPriceMinor,
  minIncrementMinor, endsAt, nowMs, status }) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    return { error: 'amount_invalid' };
  }
  if (status !== 'live') return { error: 'auction_not_live' };
  if (nowMs >= endsAt) return { error: 'auction_ended' };
  const floor = currentPriceMinor == null
    ? startPriceMinor
    : currentPriceMinor + minIncrementMinor;
  if (amountMinor < floor) {
    return { error: 'bid_too_low', minimum_minor: floor };
  }
  return { value: { amount_minor: amountMinor, minimum_minor: floor } };
}

/** Anti-sniping: a bid inside the final window extends the end to
 *  now + window, capped by extension count so an auction cannot run
 *  forever. Returns the new ends_at (or the old one). */
export function extendedEndsAt(endsAt, nowMs, extensionCount) {
  if (extensionCount >= AUCTION_MAX_EXTENSIONS) return endsAt;
  if (endsAt - nowMs > AUCTION_ANTI_SNIPE_MS) return endsAt;
  return Math.max(endsAt, nowMs + AUCTION_ANTI_SNIPE_MS);
}

export function auctionViewState(row, nowMs) {
  if (!row) return null;
  const ended = row.status === 'ended' || row.status === 'sold'
    || row.status === 'cancelled'
    || (row.status === 'live' && nowMs >= row.ends_at);
  return {
    status: ended && row.status === 'live' ? 'ended' : row.status,
    ended,
    reserve_met: row.reserve_price_minor == null
      ? true
      : (row.current_price_minor ?? 0) >= row.reserve_price_minor,
    seconds_left: Math.max(0, Math.floor((row.ends_at - nowMs) / 1000)),
  };
}
