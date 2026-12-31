// Fraud account linkage on Workers/D1 (2026-12-31): honest port of
// backend/fraud_linkage.py restricted to the signals D1 actually
// holds today:
//
//   * shared phone / canonical e-mail -- users + identities rows,
//     canonicalised in memory (Arabic-Indic digits, 00/trunk/dial
//     variants; +tag stripped, Gmail dots removed, googlemail
//     folded, *.local placeholders excluded) and compared as
//     domain-separated HMAC hashes only;
//   * identical listing fingerprint -- SHA-256 over the stored
//     title_norm/desc_norm/category/city/price/currency plus the
//     sorted exact media identities (url_hash / content_sha256);
//   * shared listing photos -- exact url_hash, exact
//     content_sha256, and near-duplicate dHash (Hamming <= 6 via
//     the 0044 LSH bands).
//
// NOT ported, and never claimed: signup device/network hashes,
// session subnets, declared-identifier (IMEI/VIN) linkage,
// embedded-contact extraction and deep text similarity -- the
// Python module has them, D1/this slice does not compute them, so
// scores here can be LOWER than Python's for the same pair. The
// response names them in signals_not_computed.
//
// Privacy law (Python parity): raw phone/e-mail values are
// canonicalised in memory, hashed, and discarded; neither raw
// values nor hash values are returned or persisted. Outputs carry
// signal kinds, points, counts and listing ids only. The HMAC key
// is FRAUD_LINKAGE_HASH_KEY when planted, else an ephemeral
// per-isolate key (hashes never leave the request, which is fine
// because they are never stored).
//
// Human-review law: linkage NEVER bans, restricts or hides
// anything. It produces an explainable score and, on an admin's
// explicit action, rows in fraud_link_reviews (0073) for a human
// to confirm or dismiss. Confirming a link bans nobody.
import { hammingHex, hashBands, validDhash } from './dhash.mjs';

export const REVIEW_THRESHOLD = 25;
export const LINK_DECISIONS = ['confirmed_link', 'dismissed', 'needs_more_info'];
export const SIGNALS_NOT_COMPUTED = [
  'shared_device_hash', 'shared_network_hash', 'shared_identifier',
  'embedded_contact', 'deep_similarity',
];

// code -> [points, label_ar, label_en] (Python SIGNALS parity for
// the four D1-available signals).
export const LINK_SIGNALS = {
  shared_phone: [40, 'نفس رقم الهاتف (بعد التوحيد)',
    'Same phone number (canonicalised)'],
  shared_canonical_email: [35, 'نفس البريد بعد التوحيد (+tag/نقاط Gmail)',
    'Same canonical e-mail (+tag/Gmail dots)'],
  listing_fingerprint: [35, 'بصمة إعلان مطابقة لحساب آخر',
    'Identical listing fingerprint'],
  media_overlap: [25, 'صور إعلانات مشتركة/شبه مطابقة',
    'Shared / near-duplicate listing photos'],
};

const DIAL_CODES = {
  SA: '966', AE: '971', KW: '965', QA: '974', BH: '973', OM: '968',
  EG: '20', JO: '962', LB: '961', IQ: '964', SY: '963', YE: '967',
  PS: '970', MA: '212', DZ: '213', TN: '216', LY: '218', SD: '249',
  MR: '222', SO: '252', DJ: '253', KM: '269', TR: '90', PK: '92',
  IN: '91', BD: '880', ID: '62', MY: '60', US: '1', GB: '44', FR: '33',
};

// Lazy: Cloudflare forbids random generation in global scope
// (deploy validation 10021); first handler call creates it.
let EPHEMERAL_KEY = null;
function ephemeralKey() {
  if (!EPHEMERAL_KEY) {
    EPHEMERAL_KEY = crypto.getRandomValues(new Uint8Array(32));
  }
  return EPHEMERAL_KEY;
}
const enc = new TextEncoder();

async function hmacHex(keyMaterial, text) {
  const key = await crypto.subtle.importKey(
    'raw', keyMaterial, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(text));
  return [...new Uint8Array(sig)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Domain-separated HMAC of a canonical value. Never returned. */
export async function signalHash(kind, canonical, plantedKey) {
  const material = typeof plantedKey === 'string' && plantedKey.trim()
    ? new Uint8Array(await crypto.subtle.digest(
      'SHA-256', enc.encode(plantedKey.trim())))
    : ephemeralKey();
  return hmacHex(material, `${kind}:${canonical}`);
}

// ---------------------------------------------------------- canonical
const DIGIT_FOLD = {};
'٠١٢٣٤٥٦٧٨٩'.split('').forEach((c, i) => { DIGIT_FOLD[c] = String(i); });
'۰۱۲۳۴۵۶۷۸۹'.split('').forEach((c, i) => { DIGIT_FOLD[c] = String(i); });

/** Digits-only international form, or null (Python parity). */
export function canonicalPhone(value, countryCode) {
  if (typeof value !== 'string') return null;
  let digits = value.split('')
    .map((c) => DIGIT_FOLD[c] ?? c).join('').replace(/\D/g, '');
  if (digits.startsWith('00')) digits = digits.slice(2);
  const dial = DIAL_CODES[String(countryCode ?? '').toUpperCase()];
  if (dial) {
    if (digits.startsWith('0')) digits = dial + digits.replace(/^0+/, '');
    else if (!digits.startsWith(dial) && digits.length <= 10) {
      digits = dial + digits;
    }
    if (digits.startsWith(`${dial}0`)) {
      digits = dial + digits.slice(dial.length + 1).replace(/^0+/, '');
    }
  }
  return digits.length >= 7 && digits.length <= 15 ? digits : null;
}

/** Lowercased, +tag stripped; Gmail dots removed (Python parity). */
export function canonicalEmail(value) {
  if (typeof value !== 'string') return null;
  const addr = value.trim().toLowerCase();
  if ((addr.match(/@/g) ?? []).length !== 1 || addr.length > 254) return null;
  let [local, domain] = addr.split('@');
  domain = domain.replace(/\.+$/, '');
  if (!local || !domain.includes('.') || domain === 'local' ||
      domain.endsWith('.local')) return null;
  local = local.split('+')[0];
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return local ? `${local}@${domain}` : null;
}

/** Exact listing fingerprint over stored D1 fields (see header). */
export async function listingFingerprint(listing, mediaIdentities) {
  const title = typeof listing?.title_norm === 'string'
    ? listing.title_norm.trim() : '';
  if (!title) return null;
  const blob = [
    title,
    typeof listing.desc_norm === 'string' ? listing.desc_norm.trim() : '',
    String(listing.category_id ?? '').trim().toLowerCase(),
    String(listing.city_id ?? '').trim().toLowerCase(),
    listing.price_minor === null || listing.price_minor === undefined
      ? '' : String(listing.price_minor),
    String(listing.currency_code ?? '').trim().toUpperCase(),
    [...(mediaIdentities ?? [])].sort().join(','),
  ].join('|');
  return sha256Hex(blob);
}

function levelOf(score) {
  if (score >= 70) return 'critical';
  if (score >= 45) return 'high';
  if (score >= 25) return 'medium';
  return score >= 1 ? 'low' : 'none';
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanId = (v) => typeof v === 'string' && v.length >= 1 &&
  v.length <= 128 && !/[\s/\\]/.test(v) ? v : null;

async function all(db, sql, binds) {
  const out = await db.prepare(sql).bind(...binds).all();
  return Array.isArray(out?.results) ? out.results.filter(isObj) : [];
}
async function first(db, sql, binds) {
  const row = await db.prepare(sql).bind(...binds).first();
  return isObj(row) ? row : null;
}
const chunks = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};
const placeholders = (arr) => arr.map(() => '?').join(',');

/**
 * Other accounts in the same country sharing D1 signals with
 * `userId`, scored and explained. Bounded scans; kinds/counts/ids
 * only in the output. Returns null when the target does not exist
 * in this country (foreign/deleted are indistinguishable).
 */
export async function linkAccounts(db, {
  country, userId, hashKey = null,
  threshold = REVIEW_THRESHOLD, limit = 50,
} = {}) {
  if (!db || typeof db.prepare !== 'function' ||
      typeof country !== 'string' || !/^[A-Z]{2}$/.test(country) ||
      !cleanId(userId)) return null;
  const target = await first(db,
    'SELECT id, country_code, display_name, email, phone_e164, role, ' +
    'status, email_verified_at, phone_verified_at, created_at ' +
    'FROM users WHERE id = ? AND country_code = ? AND deleted_at IS NULL',
    [userId, country]);
  if (!target || target.id !== userId) return null;

  const linked = new Map(); // uid -> {signals:Map, pairs:[], best}
  const entry = (uid) => {
    if (!linked.has(uid)) {
      linked.set(uid, { signals: new Map(), pairs: [], best: 0 });
    }
    return linked.get(uid);
  };
  const seenOnce = new Set();
  const add = (uid, code, { count = 1, pair = null, once = false } = {}) => {
    if (!cleanId(uid) || uid === userId) return;
    if (once) {
      const key = `${uid}:${code}`;
      if (seenOnce.has(key)) return;
      seenOnce.add(key);
    }
    const row = entry(uid);
    if (!row.signals.has(code)) {
      const [points, labelAr, labelEn] = LINK_SIGNALS[code];
      row.signals.set(code, {
        code, points, count: 0, label_ar: labelAr, label_en: labelEn,
      });
    }
    row.signals.get(code).count += count;
    if (pair && row.pairs.length < 5 &&
        !row.pairs.some((p) => p.own_listing_id === pair.own_listing_id &&
          p.other_listing_id === pair.other_listing_id)) {
      row.pairs.push(pair);
    }
  };

  // -- phone / canonical e-mail (users + identities), HMAC-compared
  const targetPhone = canonicalPhone(target.phone_e164, country);
  const targetEmail = canonicalEmail(target.email);
  const targetPhoneHash = targetPhone
    ? await signalHash('phone', targetPhone, hashKey) : null;
  const targetEmailHash = targetEmail
    ? await signalHash('email', targetEmail, hashKey) : null;
  // Identity rows of the target itself widen the target side: a
  // provider e-mail/phone on this account matching another account
  // is the same signal.
  const ownIdentities = await all(db,
    'SELECT email, phone_e164 FROM identities WHERE user_id = ? LIMIT 20',
    [userId]);
  const phoneHashes = new Set(targetPhoneHash ? [targetPhoneHash] : []);
  const emailHashes = new Set(targetEmailHash ? [targetEmailHash] : []);
  const phoneSuffixes = new Set(targetPhone ? [targetPhone.slice(-9)] : []);
  const canonicalEmails = new Set(targetEmail ? [targetEmail] : []);
  for (const row of ownIdentities) {
    const phone = canonicalPhone(row.phone_e164, country);
    if (phone) {
      phoneHashes.add(await signalHash('phone', phone, hashKey));
      phoneSuffixes.add(phone.slice(-9));
    }
    const email = canonicalEmail(row.email);
    if (email) {
      emailHashes.add(await signalHash('email', email, hashKey));
      canonicalEmails.add(email);
    }
  }

  // Candidate narrowing only -- the HMAC comparison decides. A bare
  // domain scan would drown in gmail.com rows at scale, so Gmail
  // narrows by local-part initial (dots/+tags move the rest) and
  // other domains by exact local or local+tag prefix.
  const escapeLike = (v) => v.replace(/[\\%_]/g, '\\$&');
  const contactClauses = (phoneCol, emailCol) => {
    const clauses = [];
    const binds = [];
    for (const suffix of [...phoneSuffixes].slice(0, 10)) {
      clauses.push(`${phoneCol} LIKE ?`);
      binds.push(`%${suffix}`);
    }
    for (const email of [...canonicalEmails].slice(0, 10)) {
      const [local, domain] = email.split('@');
      if (domain === 'gmail.com') {
        for (const d of ['gmail.com', 'googlemail.com']) {
          clauses.push(`lower(${emailCol}) LIKE ? ESCAPE '\\'`);
          binds.push(`${escapeLike(local[0])}%@${d}`);
        }
      } else {
        clauses.push(`lower(${emailCol}) = ?`);
        binds.push(email);
        clauses.push(`lower(${emailCol}) LIKE ? ESCAPE '\\'`);
        binds.push(`${escapeLike(local)}+%@${escapeLike(domain)}`);
      }
    }
    return { clauses, binds };
  };
  const checkContact = async (uid, phoneRaw, emailRaw) => {
    const phone = canonicalPhone(phoneRaw, country);
    if (phone && phoneHashes.size &&
        phoneHashes.has(await signalHash('phone', phone, hashKey))) {
      add(uid, 'shared_phone', { once: true });
    }
    const email = canonicalEmail(emailRaw);
    if (email && emailHashes.size &&
        emailHashes.has(await signalHash('email', email, hashKey))) {
      add(uid, 'shared_canonical_email', { once: true });
    }
  };
  {
    const { clauses, binds } = contactClauses('phone_e164', 'email');
    if (clauses.length) {
      const rows = await all(db,
        'SELECT id, email, phone_e164 FROM users WHERE country_code = ? ' +
        "AND id <> ? AND deleted_at IS NULL AND role <> 'admin' AND (" +
        `${clauses.join(' OR ')}) LIMIT 500`,
        [country, userId, ...binds]);
      for (const row of rows) {
        await checkContact(row.id, row.phone_e164, row.email);
      }
      const idRows = await all(db,
        'SELECT i.user_id AS uid, i.email, i.phone_e164 FROM identities i ' +
        'JOIN users u ON u.id = i.user_id AND u.country_code = ? ' +
        "AND u.deleted_at IS NULL AND u.role <> 'admin' " +
        'WHERE i.user_id <> ? AND (' +
        `${contactClauses('i.phone_e164', 'i.email').clauses.join(' OR ')}) ` +
        'LIMIT 500',
        [country, userId,
          ...contactClauses('i.phone_e164', 'i.email').binds]);
      for (const row of idRows) {
        await checkContact(row.uid, row.phone_e164, row.email);
      }
    }
  }

  // -- own listings + exact media identities + dHashes
  const own = await all(db,
    'SELECT id, title_norm, desc_norm, category_id, city_id, ' +
    'price_minor, currency_code FROM listings WHERE seller_id = ? ' +
    'AND country_code = ? AND deleted_at IS NULL ' +
    "AND status NOT IN ('deleted', 'rejected') " +
    'ORDER BY created_at DESC LIMIT 100',
    [userId, country]);
  const ownIds = own.map((r) => r.id).filter((id) => cleanId(id));
  const ownMedia = new Map(ownIds.map((id) => [id, new Set()]));
  const ownDhashes = []; // {listingId, dhash}
  for (const ids of chunks(ownIds, 50)) {
    const urlRows = await all(db,
      'SELECT listing_id, url_hash FROM listing_media_url_hashes ' +
      `WHERE country_code = ? AND listing_id IN (${placeholders(ids)}) ` +
      'LIMIT 1000', [country, ...ids]);
    for (const row of urlRows) {
      if (ownMedia.has(row.listing_id) &&
          typeof row.url_hash === 'string' &&
          /^[0-9a-f]{64}$/.test(row.url_hash)) {
        ownMedia.get(row.listing_id).add(`url:${row.url_hash}`);
      }
    }
    const mediaRows = await all(db,
      'SELECT listing_id, content_sha256, dhash FROM media_assets ' +
      `WHERE country_code = ? AND listing_id IN (${placeholders(ids)}) ` +
      "AND kind = 'image' AND status = 'ready' AND deleted_at IS NULL " +
      'LIMIT 1000', [country, ...ids]);
    for (const row of mediaRows) {
      if (!ownMedia.has(row.listing_id)) continue;
      if (typeof row.content_sha256 === 'string' &&
          /^[0-9a-f]{64}$/.test(row.content_sha256)) {
        ownMedia.get(row.listing_id).add(`sha:${row.content_sha256}`);
      }
      const dhash = validDhash(row.dhash);
      if (dhash && ownDhashes.length < 200) {
        ownDhashes.push({ listingId: row.listing_id, dhash });
      }
    }
  }

  // -- identical listing fingerprint (candidate join on stored norms)
  let fingerprintCandidates = 0;
  if (ownIds.length) {
    const candRows = await all(db,
      'SELECT a.id AS own_id, b.id AS other_id, b.seller_id AS uid, ' +
      'b.title_norm, b.desc_norm, b.category_id, b.city_id, ' +
      'b.price_minor, b.currency_code FROM listings a ' +
      'JOIN listings b ON b.country_code = a.country_code ' +
      'AND b.title_norm = a.title_norm AND b.desc_norm = a.desc_norm ' +
      'AND b.category_id = a.category_id AND b.seller_id <> a.seller_id ' +
      "AND b.deleted_at IS NULL AND b.status NOT IN ('deleted', 'rejected') " +
      'WHERE a.seller_id = ? AND a.country_code = ? ' +
      'AND a.deleted_at IS NULL ' +
      "AND a.status NOT IN ('deleted', 'rejected') " +
      "AND trim(a.title_norm) <> '' LIMIT 500",
      [userId, country]);
    fingerprintCandidates = candRows.length;
    const otherIds = [...new Set(candRows.map((r) => r.other_id)
      .filter((id) => cleanId(id)))];
    const otherMedia = new Map(otherIds.map((id) => [id, new Set()]));
    for (const ids of chunks(otherIds, 50)) {
      const urlRows = await all(db,
        'SELECT listing_id, url_hash FROM listing_media_url_hashes ' +
        `WHERE country_code = ? AND listing_id IN (${placeholders(ids)}) ` +
        'LIMIT 1000', [country, ...ids]);
      for (const row of urlRows) {
        if (otherMedia.has(row.listing_id) &&
            typeof row.url_hash === 'string' &&
            /^[0-9a-f]{64}$/.test(row.url_hash)) {
          otherMedia.get(row.listing_id).add(`url:${row.url_hash}`);
        }
      }
      const mediaRows = await all(db,
        'SELECT listing_id, content_sha256 FROM media_assets ' +
        `WHERE country_code = ? AND listing_id IN (${placeholders(ids)}) ` +
        "AND kind = 'image' AND status = 'ready' AND deleted_at IS NULL " +
        'LIMIT 1000', [country, ...ids]);
      for (const row of mediaRows) {
        if (otherMedia.has(row.listing_id) &&
            typeof row.content_sha256 === 'string' &&
            /^[0-9a-f]{64}$/.test(row.content_sha256)) {
          otherMedia.get(row.listing_id).add(`sha:${row.content_sha256}`);
        }
      }
    }
    const ownById = new Map(own.map((r) => [r.id, r]));
    const ownFingerprints = new Map();
    for (const row of own) {
      ownFingerprints.set(row.id,
        await listingFingerprint(row, ownMedia.get(row.id)));
    }
    for (const cand of candRows) {
      if (!ownById.has(cand.own_id) || !cleanId(cand.other_id)) continue;
      const otherFp = await listingFingerprint(
        { ...cand, title_norm: cand.title_norm },
        otherMedia.get(cand.other_id));
      if (otherFp && otherFp === ownFingerprints.get(cand.own_id)) {
        add(cand.uid, 'listing_fingerprint', {
          pair: {
            own_listing_id: cand.own_id,
            other_listing_id: cand.other_id, similarity: 1,
          },
        });
        entry(cand.uid).best = 1;
      }
    }
  }

  // -- shared photos: exact url_hash / content_sha256 joins
  const mediaCounted = new Set(); // uid|identity, count each photo once
  const addMedia = (uid, identity, pair) => {
    const key = `${uid}|${identity}`;
    if (mediaCounted.has(key)) return;
    mediaCounted.add(key);
    add(uid, 'media_overlap', { pair });
  };
  if (ownIds.length) {
    const urlHits = await all(db,
      'SELECT DISTINCT h2.url_hash AS identity, h1.listing_id AS own_id, ' +
      'h2.listing_id AS other_id, l2.seller_id AS uid ' +
      'FROM listing_media_url_hashes h1 ' +
      'JOIN listings l1 ON l1.id = h1.listing_id ' +
      'AND l1.country_code = h1.country_code AND l1.seller_id = ? ' +
      'JOIN listing_media_url_hashes h2 ' +
      'ON h2.country_code = h1.country_code AND h2.url_hash = h1.url_hash ' +
      'JOIN listings l2 ON l2.id = h2.listing_id ' +
      'AND l2.country_code = h2.country_code AND l2.seller_id <> ? ' +
      'AND l2.deleted_at IS NULL ' +
      "AND l2.status NOT IN ('deleted', 'rejected') " +
      'WHERE h1.country_code = ? LIMIT 500',
      [userId, userId, country]);
    for (const row of urlHits) {
      if (typeof row.identity === 'string') {
        addMedia(row.uid, `url:${row.identity}`, {
          own_listing_id: row.own_id, other_listing_id: row.other_id,
          similarity: 0,
        });
      }
    }
    const shaHits = await all(db,
      'SELECT DISTINCT m2.content_sha256 AS identity, ' +
      'm1.listing_id AS own_id, m2.listing_id AS other_id, ' +
      'l2.seller_id AS uid FROM media_assets m1 ' +
      'JOIN listings l1 ON l1.id = m1.listing_id ' +
      'AND l1.country_code = m1.country_code AND l1.seller_id = ? ' +
      'JOIN media_assets m2 ON m2.country_code = m1.country_code ' +
      'AND m2.content_sha256 = m1.content_sha256 ' +
      'AND m2.content_sha256 IS NOT NULL ' +
      'JOIN listings l2 ON l2.id = m2.listing_id ' +
      'AND l2.country_code = m2.country_code AND l2.seller_id <> ? ' +
      'AND l2.deleted_at IS NULL ' +
      "AND l2.status NOT IN ('deleted', 'rejected') " +
      "WHERE m1.country_code = ? AND m1.kind = 'image' " +
      "AND m1.status = 'ready' AND m1.deleted_at IS NULL " +
      "AND m2.kind = 'image' AND m2.status = 'ready' " +
      'AND m2.deleted_at IS NULL LIMIT 500',
      [userId, userId, country]);
    for (const row of shaHits) {
      if (typeof row.identity === 'string') {
        addMedia(row.uid, `sha:${row.identity}`, {
          own_listing_id: row.own_id, other_listing_id: row.other_id,
          similarity: 0,
        });
      }
    }
    // Near-duplicate dHash via LSH bands, exact Hamming decides.
    const bands = [...new Set(ownDhashes.flatMap((d) => hashBands(d.dhash)))];
    const seenMedia = new Set();
    for (const bandChunk of chunks(bands, 40)) {
      const rows = await all(db,
        'SELECT DISTINCT m.id AS media_id, m.dhash, m.listing_id AS ' +
        'other_id, l.seller_id AS uid FROM media_dhash_bands b ' +
        'JOIN media_assets m ON m.id = b.media_id ' +
        'AND m.country_code = b.country_code ' +
        'JOIN listings l ON l.id = m.listing_id ' +
        'AND l.country_code = m.country_code AND l.seller_id <> ? ' +
        'AND l.deleted_at IS NULL ' +
        "AND l.status NOT IN ('deleted', 'rejected') " +
        `WHERE b.country_code = ? AND b.band IN (${placeholders(bandChunk)}) ` +
        "AND m.kind = 'image' AND m.status = 'ready' " +
        'AND m.deleted_at IS NULL LIMIT 300',
        [userId, country, ...bandChunk]);
      for (const row of rows) {
        if (!cleanId(row.media_id) || seenMedia.has(row.media_id)) continue;
        const match = ownDhashes.find((d) => {
          const dist = hammingHex(d.dhash, row.dhash);
          return dist !== null && dist <= 6;
        });
        if (!match) continue;
        seenMedia.add(row.media_id);
        addMedia(row.uid, `dhash:${row.media_id}`, {
          own_listing_id: match.listingId,
          other_listing_id: row.other_id, similarity: 0,
        });
      }
    }
  }

  // -- assemble with public identity only
  const floor = Math.max(1, Math.min(100,
    Number.isInteger(threshold) ? threshold : REVIEW_THRESHOLD));
  const items = [];
  const uids = [...linked.keys()];
  const usersById = new Map();
  for (const ids of chunks(uids, 50)) {
    const rows = await all(db,
      'SELECT id, display_name, status, role, email_verified_at, ' +
      'phone_verified_at, created_at FROM users ' +
      `WHERE country_code = ? AND deleted_at IS NULL AND role <> 'admin' ` +
      `AND id IN (${placeholders(ids)})`,
      [country, ...ids]);
    for (const row of rows) usersById.set(row.id, row);
  }
  for (const [uid, row] of linked) {
    const user = usersById.get(uid);
    if (!user) continue;
    const signals = [...row.signals.values()]
      .sort((a, b) => b.points - a.points);
    const score = Math.min(100,
      signals.reduce((sum, s) => sum + s.points, 0));
    if (score < floor) continue;
    items.push({
      user_id: uid,
      name: typeof user.display_name === 'string'
        ? user.display_name.slice(0, 200) : '',
      country_code: country,
      account_created_at: typeof user.created_at === 'number'
        ? user.created_at : null,
      verified: user.email_verified_at !== null ||
        user.phone_verified_at !== null,
      banned: user.status === 'banned',
      score, level: levelOf(score), signals,
      best_similarity: row.best,
      listing_pairs: row.pairs,
      action: 'human_review_only', auto_ban: false,
    });
  }
  items.sort((a, b) => b.score - a.score ||
    (a.user_id < b.user_id ? -1 : 1));
  const cap = Math.max(1, Math.min(100,
    Number.isInteger(limit) ? limit : 50));
  return {
    user_id: userId, country_code: country,
    items: items.slice(0, cap), total: items.length, threshold: floor,
    scanned: {
      own_listings: own.length,
      fingerprint_candidates: fingerprintCandidates,
      own_dhashes: ownDhashes.length,
    },
    signals_computed: Object.keys(LINK_SIGNALS),
    signals_not_computed: SIGNALS_NOT_COMPUTED,
    action: 'human_review_only', auto_ban: false,
    privacy: 'hashes_only_no_raw_phone_email_or_hash_values',
  };
}

// ------------------------------------------------------- human review
export async function pairKey(country, a, b) {
  return sha256Hex(`${country}|${[String(a), String(b)].sort().join('|')}`);
}

function publicReview(row) {
  const parse = (raw, fallback) => {
    try {
      const value = JSON.parse(typeof raw === 'string' ? raw : '');
      return Array.isArray(value) ? value : fallback;
    } catch { return fallback; }
  };
  const signals = parse(row.signals_json, []).filter(isObj).slice(0, 20)
    .map((s) => ({
      code: typeof s.code === 'string' ? s.code.slice(0, 64) : '',
      points: typeof s.points === 'number' ? s.points : 0,
      count: typeof s.count === 'number' ? s.count : 0,
      label_ar: typeof s.label_ar === 'string' ? s.label_ar.slice(0, 120) : '',
      label_en: typeof s.label_en === 'string' ? s.label_en.slice(0, 120) : '',
    })).filter((s) => s.code in LINK_SIGNALS);
  const pairs = parse(row.listing_pairs_json, []).filter(isObj).slice(0, 5)
    .map((p) => ({
      own_listing_id: cleanId(p.own_listing_id),
      other_listing_id: cleanId(p.other_listing_id),
      similarity: typeof p.similarity === 'number' ? p.similarity : 0,
    })).filter((p) => p.own_listing_id && p.other_listing_id);
  return {
    id: row.id, country_code: row.country_code,
    user_id: row.user_id, linked_user_id: row.linked_user_id,
    score: row.score, level: row.level, signals, listing_pairs: pairs,
    status: row.status, created_at: row.created_at,
    updated_at: row.updated_at, decided_by: row.decided_by ?? null,
    decision_reason: row.decision_reason ?? null,
    decided_at: row.decided_at ?? null,
    action: 'human_review_only', auto_ban: false,
  };
}

const REVIEW_COLUMNS =
  'id, country_code, user_id, linked_user_id, score, level, ' +
  'signals_json, listing_pairs_json, status, created_by, decided_by, ' +
  'decision_reason, decided_at, created_at, updated_at';

/**
 * Persist open review cases for linked pairs at/over threshold.
 * Idempotent per pair; a dismissed pair reopens only on materially
 * stronger evidence (+16, Python parity). Never touches either
 * account. Throws on a pre-0073 D1 (caller answers 503).
 */
export async function enqueueLinkReviews(db, linkage, {
  country, createdBy, now = Date.now(),
} = {}) {
  let created = 0;
  let updated = 0;
  let skipped = 0;
  for (const item of linkage?.items ?? []) {
    const key = await pairKey(country, linkage.user_id, item.user_id);
    const existing = await first(db,
      `SELECT ${REVIEW_COLUMNS} FROM fraud_link_reviews ` +
      'WHERE country_code = ? AND pair_key = ?', [country, key]);
    const signalsJson = JSON.stringify(item.signals).slice(0, 8192);
    const pairsJson = JSON.stringify(item.listing_pairs ?? [])
      .slice(0, 4096);
    if (!existing) {
      await db.prepare(
        'INSERT INTO fraud_link_reviews (id, country_code, pair_key, ' +
        'user_id, linked_user_id, score, level, signals_json, ' +
        'listing_pairs_json, status, created_by, created_at, updated_at) ' +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)",
      ).bind(crypto.randomUUID(), country, key, linkage.user_id,
        item.user_id, item.score, item.level, signalsJson, pairsJson,
        createdBy, now, now).run();
      created += 1;
    } else if (existing.status === 'dismissed' &&
        item.score <= (typeof existing.score === 'number'
          ? existing.score : 0) + 15) {
      skipped += 1;
    } else {
      const status = existing.status === 'dismissed'
        ? 'open' : existing.status;
      await db.prepare(
        'UPDATE fraud_link_reviews SET score = ?, level = ?, ' +
        'signals_json = ?, listing_pairs_json = ?, status = ?, ' +
        'updated_at = ? WHERE country_code = ? AND pair_key = ?',
      ).bind(item.score, item.level, signalsJson, pairsJson, status,
        now, country, key).run();
      updated += 1;
    }
  }
  return {
    created, updated, skipped,
    action: 'human_review_only', auto_ban: false,
  };
}

export async function listLinkReviews(db, {
  country, status = 'open', limit = 50,
} = {}) {
  const cap = Math.max(1, Math.min(100,
    Number.isInteger(limit) ? limit : 50));
  const binds = [country];
  let sql = `SELECT ${REVIEW_COLUMNS} FROM fraud_link_reviews ` +
    'WHERE country_code = ?';
  if (status !== 'all') { sql += ' AND status = ?'; binds.push(status); }
  const totalRow = await first(db,
    `SELECT COUNT(*) AS n FROM (${sql})`, binds);
  const rows = await all(db,
    `${sql} ORDER BY score DESC, created_at DESC LIMIT ?`,
    [...binds, cap]);
  return {
    items: rows.map(publicReview),
    total: typeof totalRow?.n === 'number' ? totalRow.n : rows.length,
    status, country_code: country,
    action: 'human_review_only', auto_ban: false,
  };
}

/**
 * Human decision on a link case. Confirms/dismisses the LINK only
 * -- banning remains a separate, existing admin action. Null when
 * the case is missing, foreign, or already decided.
 */
export async function decideLinkReview(db, reviewId, {
  country, decision, reason, adminId, now = Date.now(),
} = {}) {
  if (!LINK_DECISIONS.includes(decision) || !cleanId(reviewId)) return null;
  const row = await first(db,
    `SELECT ${REVIEW_COLUMNS} FROM fraud_link_reviews ` +
    'WHERE id = ? AND country_code = ? ' +
    "AND status IN ('open', 'needs_more_info')",
    [reviewId, country]);
  if (!row) return null;
  const res = await db.prepare(
    'UPDATE fraud_link_reviews SET status = ?, decided_by = ?, ' +
    'decision_reason = ?, decided_at = ?, updated_at = ? ' +
    'WHERE id = ? AND country_code = ? AND status = ?',
  ).bind(decision, adminId, String(reason).trim().slice(0, 500),
    now, now, reviewId, country, row.status).run();
  const changes = res?.meta?.changes;
  if (typeof changes !== 'number' || changes !== 1) return null;
  return publicReview({
    ...row, status: decision, decided_by: adminId,
    decision_reason: String(reason).trim().slice(0, 500),
    decided_at: now, updated_at: now,
  });
}
