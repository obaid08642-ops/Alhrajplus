// Client-side visibility/routing helper only. The backend `require_admin` guard
// remains authoritative for every privileged API operation.
// MFA flags must be real booleans: a malformed "false" string is truthy
// and must never satisfy the enrollment check (fail closed).

// Read each field exactly once, guarded: a throwing getter (or a hostile
// Proxy) must fail closed instead of crashing the admin gate, and a getter
// that flips its answer between reads must not be able to pass one check
// with one value and the next check with another.
function snapshot(user) {
    if (!user || (typeof user !== "object" && typeof user !== "function")) {
        return null;
    }
    const snap = { readError: false };
    for (const field of ["role", "admin_mfa_required", "mfa_enabled", "mfa_session_verified"]) {
        try {
            snap[field] = user[field];
        } catch (_) {
            snap[field] = undefined;
            snap.readError = true;
        }
    }
    return snap;
}

function enrollmentRequired(snap) {
    if (!snap || snap.role !== "admin") return false;
    // An unreadable flag on an admin fails closed: enrollment is treated
    // as required until every flag can actually be read.
    if (snap.readError) return true;
    return Boolean(
        snap.admin_mfa_required &&
        (snap.mfa_enabled !== true || snap.mfa_session_verified !== true)
    );
}

export function adminMfaEnrollmentRequired(user) {
    return enrollmentRequired(snapshot(user));
}

export function canAccessAdmin(user) {
    const snap = snapshot(user);
    return Boolean(snap && !snap.readError && snap.role === "admin" && !enrollmentRequired(snap));
}
