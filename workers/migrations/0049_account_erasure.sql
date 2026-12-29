-- Account hard-delete finalization (2026-12-29 lane B).
-- request-account-deletion soft-deletes the user (status='deleted',
-- deleted_at set, sessions revoked) and the clients promise admin
-- review within 48 hours, but nothing ever erased the personal data:
-- email/phone/name/profile, identities, listings, messages, media
-- rows and R2 objects all survived forever. erased_at is the
-- tombstone stamp written by account-erasure.mjs once the final
-- erasure batch commits; the users row itself is kept as an
-- anonymized tombstone (id + country + status only) so counterpart
-- conversations, coins ledger and audit history keep referential
-- integrity without retaining personal data.
ALTER TABLE users ADD COLUMN erased_at INTEGER;
CREATE INDEX idx_users_erasure_due
  ON users(status, deleted_at, erased_at)
  WHERE status = 'deleted' AND erased_at IS NULL;
