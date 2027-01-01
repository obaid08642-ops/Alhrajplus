// AI FAB bottom reserve (post-740 audit): the FAB must clear
// whatever bottom chrome the current route actually carries — the
// glass bar (72px + 12px offset, capsule protruding) on tab routes,
// the listing/posting sticky action bar on those routes at EVERY
// width (desktop reserve used to be 16px, so the FAB sat on the
// listing CTA), and nothing on bare routes (auth/admin/download),
// where a 132px reserve left it floating mid-screen.
import { barePathOf } from "./barePath";

export function fabBottomReserveOf(pathname, width) {
    const bare = barePathOf(typeof pathname === "string" ? pathname : "/");
    const w = typeof width === "number" && Number.isFinite(width) ? width : 360;
    if (/^\/listing\/[^/]+/.test(bare) || bare === "/post") return 108;
    if (/^\/(login|register|forgot-password|reset-password|verify-email|cancel-deletion|delete-account|download|admin)(\/|$)/.test(bare)
        || bare.startsWith("/auth/")) return 16;
    return w < 1024 ? 132 : 16;
}
