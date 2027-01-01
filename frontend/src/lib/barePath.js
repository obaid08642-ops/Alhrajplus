// Country-prefixed SPA routes (/{cc}/profile, /{cc}/post, ...) are
// the same screens as their unprefixed form. Chrome that matches on
// pathname (bottom-nav active tab, back suppression, compare bar,
// AI restore) must compare the bare path, or every country-prefixed
// landing silently loses that behavior (post-736 web audit).
const COUNTRY_PREFIX = /^\/(sa|ae|kw|qa|bh|om|eg)(?=\/|$)/;

export function barePathOf(pathname) {
    const p = typeof pathname === "string" && pathname ? pathname : "/";
    return p.replace(COUNTRY_PREFIX, "") || "/";
}

// Uppercase country code pinned by a /{cc}/... URL, or "" when the
// path carries none. Pages whose data scope is the URL's country
// (compare ids, guides) must not fall back to the visitor's stored
// market on a canonical country link (country isolation).
export function countryFromPath(pathname) {
    const p = typeof pathname === "string" ? pathname : "";
    const m = COUNTRY_PREFIX.exec(p);
    return m ? m[1].toUpperCase() : "";
}

export default barePathOf;
