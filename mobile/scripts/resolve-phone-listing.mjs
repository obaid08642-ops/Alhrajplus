// Resolve a live SA listing whose detail renders mobile-show-number-btn
// for flow 156 (guest reveal-number gate), instead of pinning one
// listing UUID that dies when the listing/phone is removed.
// Prints ONLY the listing id on stdout; diagnostics to stderr.
// Exit 1 when none found -- runners then fall back to the last known
// pinned id with a warning, and flow 156's non-optional button
// assertion still fails loudly at the button (never weakened).
// Env: E2E_API_BASE (default https://alhrajplus.onrender.com, the
// same backend mobile/src/api.js defaults to), E2E_PHONE_COUNTRY=SA.
const BASE = (process.env.E2E_API_BASE || 'https://alhrajplus.onrender.com')
  .replace(/\/+$/, '');
const COUNTRY = process.env.E2E_PHONE_COUNTRY || 'SA';

export function detailHasPhone(d) {
  if (!d || typeof d !== 'object' || d.show_phone === false) return false;
  const seller = d.seller && typeof d.seller === 'object' ? d.seller : {};
  return seller.has_phone === true
    || seller.phone_reveal_available === true
    || (typeof seller.phone_full === 'string' && seller.phone_full.length > 0)
    || (typeof d.contact_phone === 'string' && d.contact_phone.length > 0);
}
export function pickPhoneListing(details) {
  for (const d of details) {
    if (detailHasPhone(d) && typeof d.id === 'string' && d.id) return d.id;
  }
  return null;
}

async function getJson(path) {
  const res = await fetch(`${BASE}${path}`, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`${path} -> HTTP ${res.status}`);
  return res.json();
}

async function main() {
  if (process.argv.includes('--self-test')) {
    const cases = [
      [{ id: 'a', show_phone: true, seller: {} }, null],
      [{ id: 'b', show_phone: false, seller: { has_phone: true } }, null],
      [{ id: 'c', seller: { phone_full: '+9665' } }, 'c'],
      [{ id: 'd', seller: { phone_reveal_available: true } }, 'd'],
    ];
    for (const [detail, want] of cases) {
      const got = pickPhoneListing([detail]);
      if (got !== want) throw new Error(`self-test ${detail.id}: ${got} != ${want}`);
    }
    console.error('resolve-phone-listing self-test ok');
    return;
  }
  const list = await getJson(
    `/api/listings?country_code=${encodeURIComponent(COUNTRY)}&limit=20`);
  const items = Array.isArray(list) ? list
    : (Array.isArray(list?.items) ? list.items : []);
  const ids = items.map((i) => i?.id).filter((id) => typeof id === 'string' && id);
  console.error(`resolve-phone-listing: ${ids.length} ${COUNTRY} listings from ${BASE}`);
  const details = [];
  for (const id of ids.slice(0, 20)) {
    try {
      details.push(await getJson(
        `/api/listings/${encodeURIComponent(id)}?country_code=${encodeURIComponent(COUNTRY)}`));
    } catch (e) {
      console.error(`resolve-phone-listing: detail ${id} failed: ${e.message}`);
    }
    const picked = pickPhoneListing(details);
    if (picked) { console.log(picked); return; }
  }
  console.error('resolve-phone-listing: no phone-bearing listing found');
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(`resolve-phone-listing: ${e.message}`); process.exit(1); });
}
