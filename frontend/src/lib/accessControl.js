// Client-side visibility/routing helper only. The backend `require_admin` guard
// remains authoritative for every privileged API operation.
// MFA flags must be real booleans: a malformed "false" string is truthy
// and must never satisfy the enrollment check (fail closed).
export function adminMfaEnrollmentRequired(user) {
    return Boolean(
        user?.role === "admin" &&
        user?.admin_mfa_required &&
        (user?.mfa_enabled !== true || user?.mfa_session_verified !== true)
    );
}

export function canAccessAdmin(user) {
    return Boolean(user?.role === "admin" && !adminMfaEnrollmentRequired(user));
}
