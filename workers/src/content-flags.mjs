// Deterministic content flags (S08-A): ONE producer for every
// listing publish path (direct create, edit, draft-publish via
// the listings risk gate, bulk-import, story) plus comments /
// questions. Flags use the exact tokens the admin panel already
// filters on (phase5-admin FLAG_KIND_SQL):
//   banned_word:<word> | external_link | bank_request |
//   offsite_contact
// A flag only routes the listing to pending_review for a human;
// nothing here ever bans an account or rejects content outright.
//
// Banned words come from two sources, always both:
//   * the country's own banned_words rows (admin-managed), and
//   * a built-in multi-language seed, so a fresh country with an
//     empty table is never unprotected (legacy Python law).
// Country isolation: only the listing country's rows are read;
// one country's word never flags another country's listing.
//
// Evasion folding (Arabic first): diacritics / tatweel /
// zero-width and bidi marks stripped, hamza-alefs -> bare alef,
// ة -> ه, ى -> ي, ؤ -> و, ئ -> ي, Persian ی/ک folded,
// Arabic-Indic digits -> ASCII, repeated letters squeezed
// (حشيششش -> حشيش), and banned matching runs over the
// separator-free compact text so spaces / dots / dashes inside
// a word (ح ش ي ش, ح.ش.ي.ش, مخ درات) cannot split it past
// the filter. Seed entries are phrases wherever a bare word is
// common legitimate classifieds vocabulary (عربون, تحويل,
// تصيد alone never flag; حوّل عربون / تحويل بنكي / رابط تصيد
// do).

const MAX_TEXT_CHARS = 20000;
const MAX_BANNED_FLAGS = 5;
const MAX_STORED_FLAGS = 32;
const MAX_COUNTRY_WORDS = 5000;

export const DETERMINISTIC_FLAGS = Object.freeze([
  'external_link', 'bank_request', 'offsite_contact',
]);

// Built-in seed. Deliberately phrase-shaped for scam cues that
// share vocabulary with honest listings; bare nouns only where
// the word itself is the contraband/service being sold.
export const DEFAULT_BANNED_WORDS = Object.freeze([
  // Arabic — drugs / weapons / adult (legacy seed, ambiguous
  // entries dropped: كرستال = crystal decor, نصب = installation,
  // احتيال / سلاح bare appear in honest warnings/listings).
  'مخدرات', 'حشيش', 'كوكايين', 'هيروين', 'كبتاجون', 'كبتاغون',
  'ترامادول', 'أسلحة', 'مسدس', 'بندقية', 'رشاش', 'ذخيرة',
  'قنبلة', 'دعارة', 'علاقة محرمة',
  // Arabic — fraud finance / forgery.
  'غسيل أموال', 'قرض ربوي', 'تسليف فوري', 'تضاعف رأس مالك',
  'أرباح مضمونة', 'ربح مضمون', 'استثمار مضمون',
  'شهادة مزورة', 'رخصة مزورة', 'جواز مزور', 'وثائق مزورة',
  // Arabic — phishing / OTP harvesting (phrases only).
  'رابط تصيد', 'موقع تصيد', 'صفحة تصيد', 'رابط الدفع',
  'بيانات بطاقتك', 'أرسل رمز التحقق', 'ابعث رمز التحقق',
  'ارسل الكود', 'ابعث الكود',
  // Arabic — advance-deposit scam cues (عربون bare is honest
  // vocabulary; demanding it transferred before viewing is not).
  'حوّل عربون', 'تحويل عربون', 'ادفع عربون',
  'عربون قبل المعاينة', 'عربون مقدما', 'مقدم قبل المعاينة',
  'ادفع قبل الاستلام', 'الدفع خارج المنصة',
  // English — spam / illegal / crypto-scam.
  'drugs', 'cocaine', 'heroin', 'weapons', 'firearm',
  'money laundering', 'loan shark', 'fast cash loan',
  'porn', 'adult only', 'escort service',
  'double your money', 'guaranteed roi', 'guaranteed profit',
  'send otp', 'share otp', 'pay with gift card',
  // Urdu / Hindi / Bengali — drugs (legacy seed).
  'ड्रग्स', 'ہیروئن', 'মাদক',
]);

const DIACRITICS = /[\u064b-\u065f\u0670\u0640]/g;
const INVISIBLE =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff]/g;

/** Fold one text for matching. squeeze=true also collapses
 *  repeated letters (word/cue matching); link/phone/IBAN
 *  detection uses squeeze=false so www and digit runs survive. */
export function foldContentText(text, squeeze = true) {
  if (typeof text !== 'string') return '';
  let s = text
    .slice(0, MAX_TEXT_CHARS)
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(DIACRITICS, '')
    .replace(/[\u0660-\u0669]/g,
      (d) => String(d.charCodeAt(0) - 0x660))
    .replace(/[\u06f0-\u06f9]/g,
      (d) => String(d.charCodeAt(0) - 0x6f0))
    .replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627') // hamza/madda/wasla alefs -> alef
    .replace(/\u0649/g, '\u064a') // alef maksura -> yaa
    .replace(/\u0629/g, '\u0647') // taa marbuta -> haa
    .replace(/\u0624/g, '\u0648') // waw hamza -> waw
    .replace(/\u0626/g, '\u064a') // yaa hamza -> yaa
    .replace(/\u06cc/g, '\u064a') // Persian yeh -> yaa
    .replace(/\u06a9/g, '\u0643') // Persian kaf -> kaf
    .toLowerCase();
  if (squeeze) s = s.replace(/(\p{L})\1+/gu, '$1');
  return s;
}

/** Separator-free compact form: letters/digits only. Banned
 *  matching over this is what defeats ح ش ي ش / ح.ش.ي.ش. */
function compactOf(folded) {
  return folded.replace(/[^\p{L}\p{N}]+/gu, '');
}

function tokensOf(folded) {
  return folded.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

// --- Aho-Corasick over compact banned forms -------------------
// One scan of the compact text finds every banned word/phrase,
// however it was split by separators. Short forms (<= 3 chars)
// are excluded here: compact cross-word-boundary hits would
// false-positive (عن صبر contains نصب); they match inside a
// single token only, below.
function buildAutomaton(words) {
  const nodes = [{ next: new Map(), fail: 0, out: [] }];
  const entries = [];
  for (const raw of words) {
    if (typeof raw !== 'string') continue;
    const word = raw.trim().slice(0, 80);
    if (!word) continue;
    const compact = compactOf(foldContentText(word));
    if (compact.length <= 3) {
      entries.push({ word, compact, short: true });
      continue;
    }
    const idx = entries.length;
    entries.push({ word, compact, short: false });
    let state = 0;
    for (const ch of compact) {
      let next = nodes[state].next.get(ch);
      if (next === undefined) {
        next = nodes.length;
        nodes.push({ next: new Map(), fail: 0, out: [] });
        nodes[state].next.set(ch, next);
      }
      state = next;
    }
    nodes[state].out.push(idx);
  }
  const queue = [];
  for (const [, child] of nodes[0].next) queue.push(child);
  while (queue.length) {
    const state = queue.shift();
    for (const [ch, child] of nodes[state].next) {
      let fail = nodes[state].fail;
      while (fail !== 0 && !nodes[fail].next.has(ch)) {
        fail = nodes[fail].fail;
      }
      nodes[child].fail = nodes[fail].next.get(ch) ?? 0;
      nodes[child].out.push(...nodes[nodes[child].fail].out);
      queue.push(child);
    }
  }
  return { nodes, entries };
}

function scanAutomaton(auto, compact, hits) {
  let state = 0;
  let pos = 0;
  for (const ch of compact) {
    pos += 1;
    while (state !== 0 && !auto.nodes[state].next.has(ch)) {
      state = auto.nodes[state].fail;
    }
    state = auto.nodes[state].next.get(ch) ?? 0;
    for (const idx of auto.nodes[state].out) {
      const entry = auto.entries[idx];
      if (!hits.has(entry.word)) {
        hits.set(entry.word, pos - entry.compact.length);
      }
    }
  }
}

const seedAutomaton = buildAutomaton(DEFAULT_BANNED_WORDS);
const extraAutomatonCache = new WeakMap();

function automatonFor(words) {
  if (!Array.isArray(words) || words.length === 0) return null;
  let auto = extraAutomatonCache.get(words);
  if (!auto) {
    auto = buildAutomaton(words.slice(0, MAX_COUNTRY_WORDS));
    extraAutomatonCache.set(words, auto);
  }
  return auto;
}

function bannedHits(folded, extraWords) {
  const compact = compactOf(folded);
  // Digit-stuffed evasion (حش1ش): also scan the variant with
  // digits removed between letters.
  const undigited = compact.replace(/(\p{L})\d+(?=\p{L})/gu, '$1');
  const hits = new Map();
  const autos = [seedAutomaton, automatonFor(extraWords)]
    .filter(Boolean);
  for (const auto of autos) {
    scanAutomaton(auto, compact, hits);
    if (undigited !== compact) scanAutomaton(auto, undigited, hits);
    // Short forms: single-token containment only.
    const short = auto.entries.filter((e) => e.short && e.compact);
    if (short.length) {
      const tokens = tokensOf(folded);
      for (const entry of short) {
        if (hits.has(entry.word)) continue;
        const at = tokens.findIndex((t) => t.includes(entry.compact));
        if (at >= 0) hits.set(entry.word, at);
      }
    }
  }
  return [...hits.entries()]
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
    .slice(0, MAX_BANNED_FLAGS)
    .map(([word]) => `banned_word:${word}`);
}

// --- external_link ---------------------------------------------
const TLDS =
  'com|net|org|io|me|co|eg|sa|ae|kw|qa|bh|om|ly|gl|gd|gg|app|' +
  'site|online|store|xyz|top|click|link|info|biz|tv|cc|ws|mobi|' +
  'name|pro|tech|live|shop|chat|social|page|website|space|fun|' +
  'vip|club|press|host|pw|su|ru|cn|uk|de|fr|it|es|nl|us|ca|au|' +
  'in|pk|bd|lk|np|ph|id|my|sg|th|vn|jp|kr|br|mx|ar|tr|ir|iq|' +
  'jo|lb|ps|ye|sd|ma|dz|tn|fm|to';
const OWN_HOSTS = new Set([
  'shaary.net', 'www.shaary.net', 'shaary.com', 'www.shaary.com',
  'shaary.online', 'www.shaary.online',
]);
const DOMAIN_RE = new RegExp(
  '\\b(?:[a-z0-9][a-z0-9-]*\\s*\\.\\s*)+(?:' + TLDS + ')\\b', 'g');
const SCHEME_RE =
  /\b(?:hxxps?|https?|ftp)\s*:\s*\/\s*\/\s*([a-z0-9.-]+)/g;
const IP_RE = /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/;

function hasExternalLink(rawFolded) {
  // Defanged dots: example[.]com, example (dot) com,
  // example dot com, example نقطة com.
  const text = rawFolded
    .replace(/\[\s*\.\s*\]|\(\s*\.\s*\)|\{\s*\.\s*\}/g, '.')
    .replace(/\(\s*dot\s*\)|\[\s*dot\s*\]/g, '.')
    .replace(/([a-z0-9])\s+(?:dot|نقطه|نقطة)\s+([a-z0-9])/g, '$1.$2');
  for (const match of text.matchAll(SCHEME_RE)) {
    if (!OWN_HOSTS.has(match[1])) return true;
  }
  for (const match of text.matchAll(DOMAIN_RE)) {
    const host = match[0].replace(/\s+/g, '');
    if (!OWN_HOSTS.has(host)) return true;
  }
  return IP_RE.test(text);
}

// --- bank_request ----------------------------------------------
// Cues are compact squeezed forms (ة folded to ه, repeats
// squeezed: تحويييل -> تحويل). Matched over compact text so
// spacing/separators inside the phrase cannot evade.
const BANK_CUES = [
  'تحويلبنكي', 'حوالهبنكيه', 'حساببنكي', 'الحسابالبنكي',
  'رقمالحساب', 'حولعليحسابي', 'التحويلعليالحساب',
  'حولالمبلغ', 'تحويلالمبلغ', 'ارسلالمبلغ', 'ابعتالفلوس',
  'الدفعبالتحويل', 'ادفعتحويل', 'ايبان', 'بايبال',
  'ويسترنيونيون', 'banktransfer', 'wiretransfer', 'paypal',
  'westernunion',
];
const IBAN_RE =
  /\b[a-z]{2}\d{2}(?:\s?[a-z0-9]{4}){3,7}(?:\s?[a-z0-9]{1,3})?\b/;

function hasBankRequest(compact, rawFolded) {
  if (BANK_CUES.some((cue) => compact.includes(cue))) return true;
  if (/\biban\b/.test(rawFolded)) return true;
  // IBAN-shaped account string (SA44 8000 ... / EG38 ...).
  const squashed = rawFolded.replace(/[^a-z0-9 ]+/g, ' ');
  return IBAN_RE.test(squashed) &&
    /\b(?:sa|ae|kw|qa|bh|om|eg|jo|lb|iq|ps|sd|ly|tn|dz|ma|ye|sy|gb|de|fr|ch|tr)\d{2}\b/
      .test(squashed);
}

// --- offsite_contact -------------------------------------------
const OFFSITE_CUES = [
  'واتساب', 'واتس', 'تيليجرام', 'تلجرام', 'سيجنال',
  'whatsap', 'telegram', // squeezed forms (whatsapp -> whatsap)
  'اتصلخارج', 'تواصلخارج', 'راسلنيخارج', 'كلمنيخارج',
  'خارجالمنصه', 'خارجالتطبيق', 'تواصلمعيعليالرقم',
  'اتصلبعليالرقم',
];
const EMAIL_RE = /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/;

/** Phone-shaped digit cluster: 9-15 digits, grouped the way
 *  people type numbers. Price/model clusters (2026 50000:
 *  a 5-digit group) and dates (2026-12-30: 8 digits) stay clean. */
function hasPhone(rawFolded) {
  const candidates = rawFolded.match(
    /\+?\d(?:[\s\-()._/]*\d){7,}/g) ?? [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length < 9 || digits.length > 15) continue;
    const groups = candidate.split(/[^\d]+/).filter(Boolean);
    if (groups.length === 1) return true; // contiguous run
    if (groups.some((g) => g.length > 4)) {
      // One long tail group is phone-like only with a local /
      // international head (0100 1234567, +966 512345678).
      const head = groups[0];
      if (!(candidate.startsWith('+') || head.startsWith('0') ||
            head.length <= 3) || groups.length > 3) continue;
    }
    return true;
  }
  return false;
}

function hasOffsiteContact(compact, rawFolded) {
  if (OFFSITE_CUES.some((cue) => compact.includes(cue))) return true;
  if (EMAIL_RE.test(rawFolded)) return true;
  // English "signal" is also a phone-spec word; require a
  // contact context (number / handle / "on signal" / "signal me").
  if (/\bsignal\s*(?:me\b|[:@]?\s*\+?\d)/.test(rawFolded) ||
      /\bon\s+signal\b/.test(rawFolded)) return true;
  return hasPhone(rawFolded);
}

/**
 * Detect deterministic flags in one text.
 * extraWords: the listing country's banned_words (seed always
 * applies on top). Returns flag tokens, banned_word first
 * (occurrence order, capped), then the three pattern flags.
 */
export function detectContentFlags(text, extraWords = []) {
  if (typeof text !== 'string' || text.trim() === '') return [];
  const folded = foldContentText(text);
  const rawFolded = foldContentText(text, false);
  const compact = compactOf(folded);
  const flags = bannedHits(folded, extraWords);
  if (hasExternalLink(rawFolded)) flags.push('external_link');
  if (hasBankRequest(compact, rawFolded)) flags.push('bank_request');
  if (hasOffsiteContact(compact, rawFolded)) {
    flags.push('offsite_contact');
  }
  return [...new Set(flags)];
}

/** Title + description scanned separately (a digit cluster or
 *  phrase must not be fabricated across the field boundary),
 *  flags unioned, banned_word cap applied across both. */
export function detectListingContentFlags(input, extraWords = []) {
  const title = typeof input?.title === 'string' ? input.title : '';
  const description =
    typeof input?.description === 'string' ? input.description : '';
  const merged = [
    ...detectContentFlags(title, extraWords),
    ...detectContentFlags(description, extraWords),
  ];
  const banned = [...new Set(
    merged.filter((f) => f.startsWith('banned_word:')))]
    .slice(0, MAX_BANNED_FLAGS);
  const patterns = DETERMINISTIC_FLAGS
    .filter((f) => merged.includes(f));
  return [...banned, ...patterns];
}

/**
 * Load ONLY the given country's banned words. checked=false
 * when the table is missing/unreadable or the list overflowed
 * the cap: the seed + patterns still ran, but the check is
 * incomplete and auto-approve must stay fail-closed.
 */
export async function loadCountryBannedWords(db, country) {
  if (typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) ||
      typeof db?.prepare !== 'function') {
    return { words: [], checked: false };
  }
  try {
    const found = await db.prepare(
      'SELECT word FROM banned_words WHERE country_code = ? ' +
      'ORDER BY word ASC LIMIT ?',
    ).bind(country, MAX_COUNTRY_WORDS + 1).all();
    const rows = Array.isArray(found?.results) ? found.results : null;
    if (rows === null) return { words: [], checked: false };
    const words = rows
      .map((r) => (r && typeof r.word === 'string'
        ? r.word.trim().slice(0, 80) : ''))
      .filter(Boolean);
    return {
      words: words.slice(0, MAX_COUNTRY_WORDS),
      checked: rows.length <= MAX_COUNTRY_WORDS,
    };
  } catch {
    return { words: [], checked: false };
  }
}

/** Full listing scan: seed + patterns always; country words
 *  when readable. Never throws. */
export async function scanListingContent(db, input) {
  const { words, checked } =
    await loadCountryBannedWords(db, input?.country);
  return {
    flags: detectListingContentFlags(input, words),
    checked,
  };
}

/** Single-text scan (comments / questions). Never throws. */
export async function scanTextContent(db, country, text) {
  const { words, checked } = await loadCountryBannedWords(db, country);
  return { flags: detectContentFlags(text, words), checked };
}

export function isDeterministicContentFlag(flag) {
  return typeof flag === 'string' &&
    (DETERMINISTIC_FLAGS.includes(flag) ||
     (flag.startsWith('banned_word:') &&
      flag.length > 'banned_word:'.length));
}

const ASCII_FLAG_RE = /^[a-z0-9][a-z0-9_:\-]{0,63}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

/** Stored-flags sanitizer that, unlike listings.mjs
 *  sanitizeModerationFlags, survives banned_word:<Arabic>
 *  tokens. Corrupt/oversized JSON reads null (unknown), never
 *  a fabricated clean []. */
export function sanitizeStoredFlags(flagsJson) {
  if (typeof flagsJson !== 'string' || flagsJson.length > 4096) {
    return null;
  }
  let parsed;
  try { parsed = JSON.parse(flagsJson); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > MAX_STORED_FLAGS ||
      !parsed.every((f) => typeof f === 'string' &&
        f.length >= 1 && f.length <= 100 && !CONTROL_RE.test(f) &&
        f !== 'banned_word:' &&
        (ASCII_FLAG_RE.test(f) || f.startsWith('banned_word:')))) {
    return null;
  }
  return [...new Set(parsed)];
}

/** Union stored flags with newly produced ones, preserving
 *  order and Arabic banned_word tokens. Corrupt stored flags
 *  cannot be preserved alongside a fresh hold (the fresh flags
 *  are the routing record); overflow keeps routing flags. */
export function mergeStoredFlags(existingJson, added) {
  const existing = sanitizeStoredFlags(existingJson) ?? [];
  const merged = [...existing];
  for (const flag of Array.isArray(added) ? added : []) {
    if (typeof flag === 'string' && flag.length <= 100 &&
        !CONTROL_RE.test(flag) && flag !== 'banned_word:' &&
        (ASCII_FLAG_RE.test(flag) || flag.startsWith('banned_word:')) &&
        !merged.includes(flag)) {
      merged.push(flag);
    }
  }
  if (merged.length <= MAX_STORED_FLAGS) return merged;
  const routing = merged.filter((f) =>
    f === 'risk_high' || isDeterministicContentFlag(f));
  const rest = merged.filter((f) => !routing.includes(f));
  return [...routing, ...rest].slice(0, MAX_STORED_FLAGS);
}

/**
 * Persist deterministic flags onto a listing row (bulk-import
 * and story paths, whose main INSERT/UPDATE predates the 0042
 * flags column). A completed scan replaces stale deterministic
 * flags; an incomplete one only adds. Best-effort by design:
 * a pre-0042 database has no column and the status hold (set
 * by the caller in the main write) is the protection there.
 * Returns true when the flags column was written.
 */
export async function persistContentFlags(db, input) {
  try {
    if (typeof db?.prepare !== 'function' ||
        typeof input?.id !== 'string' ||
        typeof input?.country !== 'string') return false;
    const flags = (Array.isArray(input.flags) ? input.flags : [])
      .filter(isDeterministicContentFlag);
    let existingJson = null;
    try {
      const row = await db.prepare(
        'SELECT moderation_flags_json FROM listings ' +
        'WHERE id = ? AND country_code = ?',
      ).bind(input.id, input.country).first();
      existingJson = typeof row?.moderation_flags_json === 'string'
        ? row.moderation_flags_json : null;
    } catch { return false; /* pre-0042: no flag store */ }
    const existing = sanitizeStoredFlags(existingJson);
    if (existing === null && existingJson !== null &&
        flags.length === 0) {
      return false; // corrupt record: never wipe unknowns
    }
    const base = existing === null ? []
      : input.checked === true
        ? existing.filter((f) => !isDeterministicContentFlag(f))
        : existing;
    const merged = mergeStoredFlags(JSON.stringify(base), flags);
    await db.prepare(
      'UPDATE listings SET moderation_flags_json = ? ' +
      'WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    ).bind(JSON.stringify(merged), input.id, input.country).run();
    return true;
  } catch { return false; }
}
