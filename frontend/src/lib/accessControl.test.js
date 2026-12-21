import { adminMfaEnrollmentRequired, canAccessAdmin } from "./accessControl";

describe("accessControl malformed MFA flags", () => {
  const admin = { role: "admin", admin_mfa_required: true };
  test("healthy booleans unchanged", () => {
    expect(canAccessAdmin({ ...admin, mfa_enabled: true, mfa_session_verified: true })).toBe(true);
    expect(canAccessAdmin({ role: "admin", admin_mfa_required: false })).toBe(true);
    expect(canAccessAdmin({ role: "user" })).toBe(false);
    expect(canAccessAdmin(null)).toBe(false);
  });
  test("truthy non-boolean MFA flags never satisfy enrollment", () => {
    for (const bad of ["false", "true", 1, {}, []]) {
      const user = { ...admin, mfa_enabled: bad, mfa_session_verified: bad };
      expect(adminMfaEnrollmentRequired(user)).toBe(true);
      expect(canAccessAdmin(user)).toBe(false);
    }
  });
});
