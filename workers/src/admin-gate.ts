// S07 admin MFA gate (shared by every requireActor copy + admin family).
//
// Owner law: when ADMIN_MFA_REQUIRED is on, an admin account reaches
// staff privilege only through a session that actually passed MFA
// (sessions.mfa_verified_at, migration 0052, stamped by MFA login
// verify / enrollment confirm and preserved across refresh rotation).
// A first-factor-only admin session is downgraded to a plain user for
// every route: admin families answer 403 admin_mfa_required, staff
// branches inside user routes simply lose the privilege, and ordinary
// user actions (chat, own listings, MFA enrollment itself) keep
// working so the admin can enroll instead of being locked out.
import type { Env } from './env.ts';

export function adminMfaRequired(env: Env): boolean {
  const raw = (env as unknown as Record<string, unknown> | null)?.ADMIN_MFA_REQUIRED;
  return typeof raw === 'string' &&
    ['true', '1', 'on', 'yes'].includes(raw.trim().toLowerCase());
}

/** True when this session must not carry admin privilege. */
export function adminMfaBlocked(
  env: Env,
  role: unknown,
  mfaVerifiedAt: unknown,
): boolean {
  if (role !== 'admin' || !adminMfaRequired(env)) return false;
  return !(typeof mfaVerifiedAt === 'number' &&
    Number.isSafeInteger(mfaVerifiedAt) && mfaVerifiedAt > 0);
}

/**
 * Downgrade a fetched user row in place when the session is MFA-blocked.
 * Returns true when blocked so admin families can answer the explicit
 * admin_mfa_required code instead of a misleading admin_required.
 * `auth` is the authenticateRequest result (carries mfaVerifiedAt).
 */
export function applyAdminMfaDowngrade(
  env: Env,
  auth: unknown,
  user: { role?: unknown } | null | undefined,
): boolean {
  if (!user || typeof user !== 'object') return false;
  const stamp = auth && typeof auth === 'object'
    ? (auth as Record<string, unknown>).mfaVerifiedAt
    : undefined;
  if (!adminMfaBlocked(env, user.role, stamp)) return false;
  (user as Record<string, unknown>).role = 'user';
  return true;
}
