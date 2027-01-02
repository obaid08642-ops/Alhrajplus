// Phase 2 search expansion: search_synonyms table (migration 0006) wired
// to query expansion + Arabic normalization/light stemming + FTS5-safe
// MATCH construction. Pure logic, no Cloudflare APIs: the only I/O is
// loadSynonymMap(db, country), which takes any D1-shaped handle
// (prepare().bind().all()) so node tests drive it with real SQLite.
//
// Isolation contract: synonyms are per-country DATA. A row seeded for EG
// never widens an SA query: buildSynonymMap drops foreign-country rows,
// loadSynonymMap queries WHERE country_code = ?, and the built-in
// dialect defaults come from listings.mjs SYNONYM_GROUPS filtered by
// country ('all' groups + that country's own groups only). An
// unsupported country gets NO synonyms (fail narrow, never widen);
// stemming still applies because it is language, not market, data.
//
// Why stemming lives here and not in the index: listings.title_norm /
// desc_norm are normalizeArabic() output (unstemmed). A stemmed query
// term alone would not match them, so expandedFtsQuery emits the
// original token AND its stem variants, with the bare stem as a quoted
// FTS5 prefix ("\u0645\u0648\u0638\u0641"*) so \u0645\u0648\u0638\u0641\u0648\u0646/\u0645\u0648\u0638\u0641\u064a\u0646/\u0645\u0648\u0638\u0641 all recall each other.
// Every alternative is a quoted string with embedded quotes doubled, and
// expansion text is re-tokenized before use, so neither user input nor a
// poisoned synonym row can inject FTS operators (OR/NEAR/column:).
import { normalizeArabic, tokenize, parseCountryCode, SUPPORTED_COUNTRIES } from './logic.mjs';
import { SYNONYM_GROUPS } from './listings.mjs';

export const MAX_QUERY_TOKENS = 8;
export const MAX_EXPANSIONS_PER_TOKEN = 16;
export const MAX_SYNONYM_PHRASE_WORDS = 4;

// Words whose opening \u0627\u0644 is part of the word, not the definite article
// (normalized forms: \u0629->\u0647, \u0649->\u064a, hamza alefs folded).
const AL_EXCEPTIONS = new Set([
  '\u0627\u0644\u0644\u0647', '\u0627\u0644\u0630\u064a', '\u0627\u0644\u062a\u064a', '\u0627\u0644\u0630\u064a\u0646', '\u0627\u0644\u0627\u0646', '\u0627\u0644\u0639\u0627\u0628', '\u0627\u0644\u0648\u0627\u0646', '\u0627\u0644\u062a\u0647\u0627\u0628',
]);
// Words ending in \u0648\u0646/\u064a\u0646 where the suffix is part of the root: stripping
// \u0642\u0627\u0646\u0648\u0646->\u0642\u0627\u0646 or \u062d\u0633\u064a\u0646->\u062d\u0633 would over-merge unrelated listings.
const SUFFIX_EXCEPTIONS = new Set([
  '\u0642\u0627\u0646\u0648\u0646', '\u062a\u0644\u0641\u0648\u0646', '\u062a\u0644\u064a\u0641\u0648\u0646', '\u0645\u0644\u064a\u0648\u0646', '\u0628\u0644\u064a\u0648\u0646', '\u0632\u064a\u062a\u0648\u0646', '\u0644\u064a\u0645\u0648\u0646',
  '\u0635\u0627\u0644\u0648\u0646', '\u0643\u0631\u062a\u0648\u0646', '\u0628\u0627\u0644\u0648\u0646', '\u062d\u0633\u064a\u0646', '\u0641\u0644\u0633\u0637\u064a\u0646', '\u064a\u0627\u0633\u0645\u064a\u0646', '\u0628\u0646\u0632\u064a\u0646',
  '\u062a\u0645\u0631\u064a\u0646', '\u062a\u0639\u064a\u064a\u0646', '\u062a\u0643\u0648\u064a\u0646', '\u062a\u0644\u0648\u064a\u0646', '\u0632\u064a\u062a\u0648\u0646',
]);

/**
 * Light Arabic stem of one token: normalizeArabic first (diacritics and
 * tatweel stripped, \u0623\u0625\u0622->\u0627, \u0629->\u0647, \u0649->\u064a, \u0624->\u0648, \u0626->\u064a), then strip the
 * definite article \u0627\u0644 and ONE common suffix (\u0648\u0646/\u064a\u0646/\u0627\u062a/\u0647\u0627), each only
 * when a stem of >= 3 chars survives. Deliberately conservative: this is
 * recall widening inside one country, not a morphological analyzer.
 * Non-Arabic tokens pass through normalized (lowercased) unchanged.
 */
export function stemArabicToken(raw) {
  let t = normalizeArabic(String(raw ?? '')).trim();
  if (!t || t.includes(' ')) return t;
  if (t.startsWith('\u0627\u0644') && t.length - 2 >= 3 && !AL_EXCEPTIONS.has(t)) {
    t = t.slice(2);
  }
  if (SUFFIX_EXCEPTIONS.has(t)) return t;
  for (const suffix of ['\u0648\u0646', '\u064a\u0646', '\u0627\u062a', '\u0647\u0627']) {
    if (t.endsWith(suffix) && t.length - suffix.length >= 3) {
      t = t.slice(0, -suffix.length);
      // \u0633\u064a\u0627\u0631\u062a\u0647\u0627 -> \u0633\u064a\u0627\u0631\u062a -> \u0633\u064a\u0627\u0631\u0647; \u0645\u062f\u0631\u0633\u062a\u0647\u0627 -> \u0645\u062f\u0631\u0633\u0647. Only for \u0647\u0627, and
      // only when the \u062a is the \u0629 of a longer noun (\u0628\u0646\u062a\u0647\u0627 -> \u0628\u0646\u062a stays).
      if (suffix === '\u0647\u0627' && t.endsWith('\u062a') && t.length >= 5) {
        t = t.slice(0, -1) + '\u0647';
      }
      break;
    }
  }
  return t;
}

/**
 * Exact-match variants of one token: the normalized token, its stem,
 * and for \u0627\u062a-plurals the \u0629-singular the stem implies (\u0633\u064a\u0627\u0631\u0627\u062a -> \u0633\u064a\u0627\u0631 +
 * \u0633\u064a\u0627\u0631\u0647, \u062e\u062f\u0645\u0627\u062a -> \u062e\u062f\u0645 + \u062e\u062f\u0645\u0647). The bare stem is ALSO used as an FTS
 * prefix by expandedFtsQuery; here everything is an exact term.
 */
export function stemVariants(raw) {
  const token = normalizeArabic(String(raw ?? '')).trim();
  if (!token) return [];
  const out = [token];
  const stem = stemArabicToken(token);
  if (stem && stem !== token) {
    out.push(stem);
    const bare = token.startsWith('\u0627\u0644') ? token.slice(2) : token;
    if (bare.endsWith('\u0627\u062a') && stem.length >= 3) out.push(stem + '\u0647');
  }
  return [...new Set(out)];
}

function cleanPhrase(raw) {
  // Re-tokenize expansion text: drops quotes/operators/punctuation a
  // seeded row might carry. Returns '' when nothing searchable
  // survives, when the field is not a string (a numeric/boolean row
  // field is malformed data, not a term), or when the phrase exceeds
  // the word cap -- truncating a longer phrase would silently turn it
  // into a different, wider phrase.
  if (typeof raw !== 'string') return '';
  const toks = tokenize(raw);
  if (toks.length > MAX_SYNONYM_PHRASE_WORDS) return '';
  const phrase = toks.join(' ');
  return phrase.length <= 80 ? phrase : '';
}

function addToMap(map, key, value) {
  if (typeof key !== 'string' || typeof value !== 'string') return;
  if (!key || !value || key === value) return;
  let list = map.get(key);
  if (!list) {
    list = [];
    map.set(key, list);
  }
  if (!list.includes(value) && list.length < MAX_EXPANSIONS_PER_TOKEN) {
    list.push(value);
  }
}

/**
 * Build a synonym map from search_synonyms rows for ONE country.
 * Rows: { country_code, term_norm, expansion_norm } (term/expansion also
 * accepted). Foreign-country rows are dropped, never merged. Expansion
 * is symmetric (a \u0633\u064a\u0627\u0643\u0644->\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629 row also lets \u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629 find
 * \u0633\u064a\u0627\u0643\u0644 listings, matching the legacy search_blob injection), and keys
 * are indexed by both the normalized term and its stem so \u0627\u0644\u0633\u064a\u0627\u0643\u0644 and
 * \u0633\u064a\u0627\u0643\u0644 hit the same row. Unsupported country -> empty map.
 */
export function buildSynonymMap(rows, country) {
  const map = new Map();
  const code = parseCountryCode(country);
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) return map;
  if (!Array.isArray(rows)) return map;
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rowCountry = parseCountryCode(row.country_code ?? code);
    if (rowCountry !== code) continue; // isolation: foreign rows dropped
    const term = cleanPhrase(row.term_norm ?? row.term);
    const expansion = cleanPhrase(row.expansion_norm ?? row.expansion);
    if (!term || !expansion || term === expansion) continue;
    for (const key of termKeys(term)) addToMap(map, key, expansion);
    for (const key of termKeys(expansion)) addToMap(map, key, term);
  }
  return map;
}

// Lookup keys for one term: itself, its stem, and for plural terms
// (\u0627\u062a/\u0648\u0646/\u064a\u0646 endings) the \u0629-singular the stem implies, so a singular
// query (\u0633\u064a\u0627\u0631\u0629) hits a plural synonym row (\u0633\u064a\u0627\u0631\u0627\u062a) whose stem key alone
// (\u0633\u064a\u0627\u0631) the singular token never looks up.
function termKeys(term) {
  const keys = new Set([term]);
  const stem = stemArabicToken(term);
  if (stem && stem !== term) {
    keys.add(stem);
    if (!term.includes(' ') &&
        (term.endsWith('\u0627\u062a') || term.endsWith('\u0648\u0646') || term.endsWith('\u064a\u0646'))) {
      keys.add(stem + '\u0647');
    }
  }
  return keys;
}

/** Built-in dialect defaults for one country (listings.mjs seed groups,
 *  country-filtered). The DB table augments/replaces these over time;
 *  core pairs (\u062f\u0628\u0627\u0628/\u0645\u0648\u062a\u0648\u0633\u064a\u0643\u0644, \u0633\u064a\u0627\u0643\u0644/\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629) work before seeding. */
export function defaultSynonymMap(country) {
  const code = parseCountryCode(country);
  const map = new Map();
  if (code === null || !SUPPORTED_COUNTRIES.includes(code)) return map;
  for (const group of SYNONYM_GROUPS) {
    if (group.countries !== 'all' && !group.countries.includes(code)) continue;
    for (const term of group.terms) {
      for (const other of group.terms) {
        if (other === term) continue;
        for (const key of termKeys(term)) addToMap(map, key, other);
      }
    }
  }
  return map;
}

export function mergeSynonymMaps(...maps) {
  const out = new Map();
  for (const map of maps) {
    if (!(map instanceof Map)) continue;
    for (const [key, values] of map) {
      // A non-array value is malformed: a string would otherwise be
      // iterated char by char into single-letter expansions.
      if (!Array.isArray(values)) continue;
      for (const value of values) addToMap(out, key, value);
    }
  }
  return out;
}

/**
 * Load the per-country synonym map from D1 (search_synonyms, migration
 * 0006), merged over the built-in dialect defaults. A missing table
 * (migration not yet applied) degrades to defaults only instead of
 * breaking search; any other DB error propagates.
 */
const synonymCache = new WeakMap();
export async function loadSynonymMap(db, country, options = {}) {
  const { includeDefaults = true } = options ?? {};
  const code = parseCountryCode(country);
  const defaults = includeDefaults ? defaultSynonymMap(country) : new Map();
  if (!db || code === null || !SUPPORTED_COUNTRIES.includes(code)) return defaults;
  // Bounded + cached: loading the full per-country table on every
  // search/suggest request burns free-tier CPU as synonyms grow.
  let perDb = synonymCache.get(db);
  const cacheKey = code + ':' + (includeDefaults ? '1' : '0');
  const hit = perDb?.get(cacheKey);
  // Return a copy: the cached map is shared across requests, and a
  // caller mutating its result must not poison later searches.
  // Empty-table results cache for 60s only: long enough to stop a
  // D1 probe on every search while unseeded, short enough that a
  // fresh seed is visible within a minute. Non-empty: 30min (was
  // 5; one load scans ~930 synonym rows, D1 analytics 2027-01-02;
  // synonyms change by seed/admin edit, not per minute).
  const hitTtlMs = hit?.empty ? 60 * 1000 : 30 * 60 * 1000;
  if (hit && Date.now() - hit.atMs < hitTtlMs) {
    return mergeSynonymMaps(hit.map);
  }
  let rows;
  try {
    const res = await db.prepare(
      'SELECT country_code, term_norm, expansion_norm FROM search_synonyms WHERE country_code = ? LIMIT 5000',
    ).bind(code).all();
    const rawRows = res?.results ?? res ?? [];
    rows = Array.isArray(rawRows) ? rawRows : [];
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? err))) return defaults;
    throw err;
  }
  const map = mergeSynonymMaps(defaults, buildSynonymMap(rows, code));
  if (!perDb) { perDb = new Map(); synonymCache.set(db, perDb); }
  perDb.set(cacheKey, { atMs: Date.now(), map, empty: rows.length === 0 });
  return mergeSynonymMaps(map);
}

function resolveMap(options = {}) {
  const { country, synonyms } = options ?? {};
  if (synonyms instanceof Map) return synonyms;
  return defaultSynonymMap(country);
}

// Reverse expansions for multi-word synonym keys matched by consecutive
// query tokens. expandToken alone can never reach a phrase key (it
// looks up one token at a time), so without this the documented
// symmetric expansion is dead in the phrase -> single-token direction
// (\u062f\u0631\u0627\u062c\u0629 \u0647\u0648\u0627\u0626\u064a\u0629 never recalled \u0633\u064a\u0627\u0643\u0644 listings). Returns, per token
// index, the reverse terms to add to that token's alternatives: every
// token of a matched phrase carries them, so a listing titled with
// only the single-token synonym satisfies every AND group, and a
// listing matching only one phrase token still fails the others.
// Longest match wins, matches do not overlap.
function phraseReverseTerms(toks, map) {
  const perToken = toks.map(() => []);
  let i = 0;
  while (i < toks.length) {
    let matched = 0;
    const maxLen = Math.min(MAX_SYNONYM_PHRASE_WORDS, toks.length - i);
    for (let len = maxLen; len >= 2; len -= 1) {
      const phrase = toks.slice(i, i + len).join(' ');
      const reverse = map.get(phrase);
      if (Array.isArray(reverse) && reverse.length) {
        for (let j = i; j < i + len; j += 1) {
          for (const term of reverse) {
            if (typeof term === 'string' && term &&
                !perToken[j].includes(term)) {
              perToken[j].push(term);
            }
          }
        }
        matched = len;
        break;
      }
    }
    i += matched || 1;
  }
  return perToken;
}

/**
 * Exact alternatives for one query token: itself, stem variants, and
 * synonym expansions (looked up by token and by stem) with their own
 * stem variants. Capped, deduped, order-stable (original first).
 */
export function expandToken(raw, options = {}) {
  const token = normalizeArabic(String(raw ?? '')).trim();
  // A token longer than any synonym phrase is not a word: emitting it
  // would build an unbounded MATCH string from user input.
  if (!token || token.length > 80) return [];
  const map = resolveMap(options);
  const out = [];
  const push = (term) => {
    if (term && !out.includes(term) && out.length < MAX_EXPANSIONS_PER_TOKEN) {
      out.push(term);
    }
  };
  for (const variant of stemVariants(token)) push(variant);
  const keys = new Set([token, stemArabicToken(token)]);
  for (const key of keys) {
    for (const expansion of map.get(key) ?? []) {
      push(expansion);
      if (!expansion.includes(' ')) {
        for (const variant of stemVariants(expansion)) push(variant);
      }
    }
  }
  return out;
}

/** Per-token expansion of a whole query (AND across tokens, OR inside). */
export function expandQueryTerms(query, options = {}) {
  const toks = tokenize(query).slice(0, MAX_QUERY_TOKENS);
  const reverse = phraseReverseTerms(toks, resolveMap(options));
  return toks.map((token, i) => {
    const alternatives = expandToken(token, options);
    for (const term of reverse[i]) {
      if (!alternatives.includes(term) &&
          alternatives.length < MAX_EXPANSIONS_PER_TOKEN) {
        alternatives.push(term);
      }
    }
    return { token, alternatives };
  });
}

/** Quote one term for FTS5 MATCH: embedded quotes doubled, so the term
 *  can never terminate its own string or inject an operator. */
export function escapeFtsTerm(term) {
  if (typeof term !== 'string') return '""';
  return '"' + term.replaceAll('"', '""') + '"';
}

/**
 * FTS5 MATCH expression for a user query, or null when nothing is
 * searchable. Each token becomes a parenthesized OR group of quoted
 * alternatives; the bare stem (when shorter than the token) is emitted
 * as a quoted prefix so plural/definite forms recall each other against
 * the unstemmed index. With prefixLast, the final token's alternatives
 * are prefixes (search-as-you-type suggestions). The caller MUST still
 * add the country_code = ? predicate in SQL: expansion widens matching
 * inside one country, the predicate is the border.
 */
export function expandedFtsQuery(query, options = {}) {
  const toks = tokenize(query).slice(0, MAX_QUERY_TOKENS);
  if (!toks.length) return null;
  const expanded = expandQueryTerms(query, options);
  const groups = toks.map((token, i) => {
    const isLast = i === toks.length - 1;
    const parts = [];
    const seen = new Set();
    const emit = (term, prefix) => {
      const key = term + (prefix ? '*' : '');
      if (!term || seen.has(key)) return;
      seen.add(key);
      parts.push(escapeFtsTerm(term) + (prefix ? '*' : ''));
    };
    for (const alt of expanded[i].alternatives) {
      emit(alt, Boolean(options?.prefixLast && isLast && !alt.includes(' ')));
    }
    const stem = stemArabicToken(token);
    if (stem && stem !== token && stem.length >= 3 && !stem.includes(' ')) {
      emit(stem, true);
    }
    return parts.length ? '(' + parts.join(' OR ') + ')' : null;
  });
  // An empty group would be invalid FTS5 ('()'); a token with no
  // searchable alternative matches nothing, never widens.
  if (groups.includes(null)) return null;
  return groups.join(' AND ');
}

// --- Fuzzy / did-you-mean (S14) -------------------------------------------
// Bounded edit-distance correction for zero-result searches. The caller
// supplies a bounded vocabulary (fts5vocab prefix range + synonym keys);
// this module only ranks candidates. A correction is suggested only
// after the caller verifies it returns results inside the same country,
// so a term that exists only in another market is never leaked.

/** Damerau-Levenshtein distance (adjacent transposition costs 1),
 *  capped: returns maxDistance+1 as soon as the bound is provably
 *  exceeded. Pure; inputs are normalized first. */
export function editDistance(rawA, rawB, maxDistance = 2) {
  const a = normalizeArabic(String(rawA ?? '')).trim();
  const b = normalizeArabic(String(rawB ?? '')).trim();
  const cap = Number.isInteger(maxDistance) && maxDistance >= 0
    ? Math.min(maxDistance, 4) : 2;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  if (a === b) return 0;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && prev2 &&
          a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > cap) return cap + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Ranked correction candidates for one token from a bounded
 *  vocabulary iterable of strings or {term, doc} rows. Short tokens
 *  (<3) and pure numbers are never corrected (too ambiguous / model
 *  numbers must stay exact). Distance budget: 1 for length <=5, else 2.
 *  Ranking: distance, then document frequency, then length closeness. */
export function fuzzyCandidates(rawToken, vocabulary, limit = 5) {
  const token = normalizeArabic(String(rawToken ?? '')).trim();
  if (token.length < 3 || token.length > 40 || /^\d+$/.test(token)) return [];
  const maxDistance = token.length <= 5 ? 1 : 2;
  const cap = Number.isInteger(limit) && limit > 0 ? Math.min(limit, 10) : 5;
  const seen = new Map();
  let examined = 0;
  for (const entry of vocabulary ?? []) {
    if (++examined > 20000) break;
    const term = typeof entry === 'string' ? entry
      : entry && typeof entry === 'object' ? entry.term : null;
    if (typeof term !== 'string') continue;
    const clean = normalizeArabic(term).trim();
    if (!clean || clean === token || clean.includes(' ') ||
        clean.length < 3 || clean.length > 40 ||
        Math.abs(clean.length - token.length) > maxDistance) continue;
    // First letter must survive or be a transposition away: keeps
    // corrections in the same word family (سيايرة->سيارة, ايفوم->ايفون)
    // and never jumps to an unrelated category.
    if (clean[0] !== token[0] &&
        !(clean[0] === token[1] && clean[1] === token[0])) continue;
    const distance = editDistance(token, clean, maxDistance);
    if (distance < 1 || distance > maxDistance) continue;
    const doc = entry && typeof entry === 'object' &&
      typeof entry.doc === 'number' && Number.isFinite(entry.doc)
      ? entry.doc : 0;
    const prior = seen.get(clean);
    if (!prior || doc > prior.doc) seen.set(clean, { term: clean, distance, doc });
  }
  return [...seen.values()]
    .sort((x, y) => x.distance - y.distance || y.doc - x.doc ||
      Math.abs(x.term.length - token.length) -
        Math.abs(y.term.length - token.length) ||
      x.term.localeCompare(y.term))
    .slice(0, cap);
}
