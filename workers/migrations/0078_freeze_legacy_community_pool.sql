-- 0078: freeze the legacy meetup-stake community pool (2026-12-31).
--
-- coins_community_pool / coins_community_pool_ledger (0015) were the
-- burn destination for viewing stakes. The owner no-payments law
-- (2026-12-29/30) removed stakes and burning entirely: every legacy
-- stake is refunded to its owner, nothing is ever burned or pooled,
-- and no code path reads or writes either table (verified by grep
-- over workers/src at 6d2bfc8b). The tables stay for audit of any
-- pre-law rows -- legacy data is not deleted -- but they must never
-- silently come back to life. These triggers make INSERT/UPDATE
-- fail closed at the database layer, so a future route, cron or
-- manual SQL session cannot resurrect a burn/pool economy without
-- deliberately dropping the freeze in a reviewed migration.
-- DELETE stays allowed for account erasure / owner cleanup.
-- Re-runnable: triggers are dropped and recreated.
DROP TRIGGER IF EXISTS trg_pool_frozen_insert;
CREATE TRIGGER trg_pool_frozen_insert
BEFORE INSERT ON coins_community_pool
BEGIN
  SELECT RAISE(ABORT, 'frozen_legacy: coins_community_pool is retired (no stakes, no burn, no pool)');
END;
DROP TRIGGER IF EXISTS trg_pool_frozen_update;
CREATE TRIGGER trg_pool_frozen_update
BEFORE UPDATE ON coins_community_pool
BEGIN
  SELECT RAISE(ABORT, 'frozen_legacy: coins_community_pool is retired (no stakes, no burn, no pool)');
END;
DROP TRIGGER IF EXISTS trg_pool_ledger_frozen_insert;
CREATE TRIGGER trg_pool_ledger_frozen_insert
BEFORE INSERT ON coins_community_pool_ledger
BEGIN
  SELECT RAISE(ABORT, 'frozen_legacy: coins_community_pool_ledger is retired (no stakes, no burn, no pool)');
END;
DROP TRIGGER IF EXISTS trg_pool_ledger_frozen_update;
CREATE TRIGGER trg_pool_ledger_frozen_update
BEFORE UPDATE ON coins_community_pool_ledger
BEGIN
  SELECT RAISE(ABORT, 'frozen_legacy: coins_community_pool_ledger is retired (no stakes, no burn, no pool)');
END;
