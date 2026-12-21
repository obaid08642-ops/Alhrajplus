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
  // seeded row might carry, caps phrase length. Returns '' when nothing
  // searchable survives.
  const toks = tokenize(String(raw ?? '')).slice(0, MAX_SYNONYM_PHRASE_WORDS);
  const phrase = toks.join(' ');
  return phrase.length <= 80 ? phrase : '';
}

function addToMap(map, key, value) {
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
    for (const key of new Set([term, stemArabicToken(term)])) {
      addToMap(map, key, expansion);
    }
    for (const key of new Set([expansion, stemArabicToken(expansion)])) {
      addToMap(map, key, term);
    }
  }
  return map;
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
        for (const key of new Set([term, stemArabicToken(term)])) {
          addToMap(map, key, other);
        }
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
export async function loadSynonymMap(db, country, { includeDefaults = true } = {}) {
  const code = parseCountryCode(country);
  const defaults = includeDefaults ? defaultSynonymMap(country) : new Map();
  if (!db || code === null || !SUPPORTED_COUNTRIES.includes(code)) return defaults;
  // Bounded + cached: loading the full per-country table on every
  // search/suggest request burns free-tier CPU as synonyms grow.
  let perDb = synonymCache.get(db);
  const cacheKey = code + ':' + (includeDefaults ? '1' : '0');
  const hit = perDb?.get(cacheKey);
  if (hit && Date.now() - hit.atMs < 5 * 60 * 1000) return hit.map;
  let rows;
  try {
    const res = await db.prepare(
      'SELECT country_code, term_norm, expansion_norm FROM search_synonyms WHERE country_code = ? LIMIT 5000',
    ).bind(code).all();
    rows = res?.results ?? res ?? [];
  } catch (err) {
    if (/no such table/i.test(String(err?.message ?? err))) return defaults;
    throw err;
  }
  const map = mergeSynonymMaps(defaults, buildSynonymMap(rows, code));
  if (rows.length > 0) {
    if (!perDb) { perDb = new Map(); synonymCache.set(db, perDb); }
    perDb.set(cacheKey, { atMs: Date.now(), map });
  }
  return map;
}

function resolveMap({ country, synonyms } = {}) {
  if (synonyms instanceof Map) return synonyms;
  return defaultSynonymMap(country);
}

/**
 * Exact alternatives for one query token: itself, stem variants, and
 * synonym expansions (looked up by token and by stem) with their own
 * stem variants. Capped, deduped, order-stable (original first).
 */
export function expandToken(raw, options = {}) {
  const token = normalizeArabic(String(raw ?? '')).trim();
  if (!token) return [];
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
  return tokenize(query)
    .slice(0, MAX_QUERY_TOKENS)
    .map((token) => ({ token, alternatives: expandToken(token, options) }));
}

/** Quote one term for FTS5 MATCH: embedded quotes doubled, so the term
 *  can never terminate its own string or inject an operator. */
export function escapeFtsTerm(term) {
  return '"' + String(term).replaceAll('"', '""') + '"';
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
    for (const alt of expandToken(token, options)) {
      emit(alt, Boolean(options.prefixLast && isLast && !alt.includes(' ')));
    }
    const stem = stemArabicToken(token);
    if (stem && stem !== token && stem.length >= 3 && !stem.includes(' ')) {
      emit(stem, true);
    }
    return '(' + parts.join(' OR ') + ')';
  });
  return groups.join(' AND ');
}
