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

export default barePathOf;
