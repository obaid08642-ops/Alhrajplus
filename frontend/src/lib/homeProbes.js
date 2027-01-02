// Home carousel content probes (web + mobile identical copy:
// frontend/src/lib/homeProbes.js, mobile/src/homeProbes.js).
//
// The deals/auctions carousel cards join only when those surfaces
// have content, probed with limit=1 on every home mount. Returning
// home (web remounts the page per navigation) re-probed both
// endpoints every time: 2 Workers requests per home visit for two
// booleans. Results are cached per country for 10 minutes and
// in-flight probes are shared; a failed probe is not cached.
const PROBE_TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // key -> { at, has }
const inFlight = new Map(); // key -> Promise<boolean>

function countOf(data) {
    const rows = Array.isArray(data)
        ? data
        : (data && Array.isArray(data.items) ? data.items : []);
    return rows.length;
}

async function probe(api, key, url) {
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < PROBE_TTL_MS) return hit.has;
    if (inFlight.has(key)) return inFlight.get(key);
    const promise = (async () => {
        try {
            const res = await api.get(url, {
                params: { limit: 1 }, retry: false,
            });
            const has = countOf(res?.data) > 0;
            cache.set(key, { at: Date.now(), has });
            return has;
        } catch (_) {
            return false;
        } finally {
            if (inFlight.get(key) === promise) inFlight.delete(key);
        }
    })();
    inFlight.set(key, promise);
    return promise;
}

// Returns { hasDeals, hasAuctions } for the browsing country.
export async function fetchHomeProbes(api, country) {
    const cc = typeof country === "string"
        && /^[A-Za-z]{2}$/.test(country.trim())
        ? country.trim().toUpperCase() : "";
    const [hasDeals, hasAuctions] = await Promise.all([
        probe(api, `deals|${cc}`, "/deals/today"),
        probe(api, `auctions|${cc}`, "/auctions/active"),
    ]);
    return { hasDeals, hasAuctions };
}

export function clearHomeProbesCache() {
    cache.clear();
    inFlight.clear();
}
