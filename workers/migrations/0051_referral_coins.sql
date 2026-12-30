-- 0051: earned-only referral coins (owner decision 2026-12-30).
--
-- Coins exist again ONLY as a referral reward: a fixed, configured
-- amount credited to the REFERRER when an invited account qualifies,
-- spendable only on upgrading/featuring the earner's own listings
-- (boost/feature packages). There is still no payment, wallet, top-up,
-- purchase, subscription, mission/welcome/publish/share reward, ads,
-- affiliate, stake/wager or showcase surface anywhere.
--
-- Legacy isolation (epoch): every pre-0051 ledger row (welcome,
-- missions, publish, admin grants, stake holds/refunds, old referral
-- credits and old spends) stays frozen for audit and can NEVER fund a
-- spend again. The spendable balance is SUM(delta) over
-- reason IN ('referral','boost_spend','feature_spend','expiry')
-- AND created_at >= referral_coins_epoch_ms (stamped below, per
-- country). Legacy visibility markers are cleared the same way: only
-- a boost bought with post-epoch referral coins (boost_kind set by
-- the spend path) may rank or badge a listing.
--
-- Coin lots expire: expires_at is stamped at credit time from
-- coins_expiry_days; the expiry sweep debits only the unspent FIFO
-- remainder of each lot (reason='expiry'), never newer coins.
-- meta_json carries the spend product / referral event snapshot so
-- idempotent replays can be validated exactly.
ALTER TABLE coins_ledger ADD COLUMN expires_at INTEGER;
ALTER TABLE coins_ledger ADD COLUMN meta_json TEXT NOT NULL DEFAULT '{}'
  CHECK (json_valid(meta_json));
CREATE INDEX idx_coins_spendable
  ON coins_ledger(user_id, country_code, reason, created_at);
CREATE INDEX idx_coins_expiry
  ON coins_ledger(country_code, expires_at)
  WHERE expires_at IS NOT NULL AND delta > 0;

-- Suspicious-referral human review: flagged events never credit and
-- never auto-ban anyone; an admin approves (then qualification runs)
-- or rejects with a reason. No arbitrary admin coin grant exists.
ALTER TABLE referral_events ADD COLUMN review_status TEXT NOT NULL
  DEFAULT 'none'
  CHECK (review_status IN ('none', 'flagged', 'approved', 'rejected'));
ALTER TABLE referral_events ADD COLUMN risk_score INTEGER NOT NULL DEFAULT 0
  CHECK (risk_score >= 0);
ALTER TABLE referral_events ADD COLUMN risk_reasons_json TEXT NOT NULL
  DEFAULT '[]' CHECK (json_valid(risk_reasons_json));
ALTER TABLE referral_events ADD COLUMN reviewed_by TEXT REFERENCES users(id);
ALTER TABLE referral_events ADD COLUMN reviewed_at INTEGER;
ALTER TABLE referral_events ADD COLUMN review_reason TEXT;
CREATE INDEX idx_referral_events_review
  ON referral_events(country_code, review_status, status, created_at DESC);

-- Earned-upgrade marker: set ONLY by the coins spend path, cleared
-- when the boost lapses. boost_rank (0031) keeps deriving from
-- boosted_until via its triggers; ordering/badge additionally
-- require boost_kind so a legacy boosted_until can never rank.
ALTER TABLE listings ADD COLUMN boost_kind TEXT
  CHECK (boost_kind IS NULL OR boost_kind IN ('boost', 'feature'));
ALTER TABLE listings ADD COLUMN boost_product_id TEXT;
ALTER TABLE listings ADD COLUMN boost_strength INTEGER NOT NULL DEFAULT 0
  CHECK (boost_strength BETWEEN 0 AND 10);

-- One-time legacy visibility clear (rows/history kept).
UPDATE listings
   SET boosted_until = NULL, boost_rank = 0, showcase_until = NULL,
       boost_kind = NULL, boost_product_id = NULL, boost_strength = 0
 WHERE boosted_until IS NOT NULL OR boost_rank <> 0
    OR showcase_until IS NOT NULL;

-- Spendable-balance epoch per seeded country. Not admin-writable:
-- the economy config allowlist excludes this key, so the epoch can
-- never be moved backwards to resurrect legacy balances.
INSERT OR IGNORE INTO economy_config
  (country_code, key, value_json, updated_by, updated_at)
SELECT code, 'referral_coins_epoch_ms',
       CAST(CAST(strftime('%s', 'now') AS INTEGER) * 1000 AS TEXT),
       NULL, CAST(strftime('%s', 'now') AS INTEGER) * 1000
  FROM countries;
