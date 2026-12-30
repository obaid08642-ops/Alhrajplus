-- S07: stamp the session that actually passed MFA (login verify or
-- enrollment confirm). ADMIN_MFA_REQUIRED enforcement reads this stamp;
-- a first-factor-only admin session has NULL and gets no staff privilege.
ALTER TABLE sessions ADD COLUMN mfa_verified_at INTEGER;
