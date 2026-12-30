-- Alhrajplus D1 migration 0062: S17 unified publish pipeline, safe
-- media, full listing lifecycle.
--
-- 1) Archive/restore/copy/retention: archived_at + the status the
--    listing held when archived. The stored status moves to a
--    non-public lifecycle state at archive time, so every existing
--    public predicate (status='active') excludes archived listings
--    with no query changes and no listings table rebuild (a rebuild
--    on live D1 would cascade through every FK child of listings).
--    purged_at stamps the retention purge (deleted > 30 days: media
--    bytes deleted from R2, content cleared, row kept as tombstone).
ALTER TABLE listings ADD COLUMN archived_at INTEGER;
ALTER TABLE listings ADD COLUMN archived_from_status TEXT;
ALTER TABLE listings ADD COLUMN purged_at INTEGER;
CREATE INDEX idx_listings_archived
  ON listings(seller_id, archived_at DESC) WHERE archived_at IS NOT NULL;
CREATE INDEX idx_listings_retention_purge
  ON listings(deleted_at) WHERE status = 'deleted' AND purged_at IS NULL;
CREATE INDEX idx_listings_expired_retention
  ON listings(expires_at) WHERE status = 'expired' AND archived_at IS NULL;
CREATE INDEX idx_media_listing_s17
  ON media_assets(listing_id, country_code, status)
  WHERE listing_id IS NOT NULL;

-- 2) True ISO 4217 minor units. Pre-S17 every *_minor column stored
--    centi-units (major x100) even for KWD/BHD/OMR, whose ISO
--    exponent is 3: 1.234 KWD was unrepresentable and any ISO
--    consumer was off by x10. Scale every stored minor amount in
--    KW/BH/OM by x10 exactly once, here, so code (currency.mjs)
--    can convert at the true ISO scale. Two-digit currencies
--    (SAR/AED/QAR/EGP) are unchanged. Run BEFORE deploying S17 code;
--    deploying code first would display KW/BH/OM prices x10 low
--    until this lands, deploying this first displays them x10 high
--    on old code -- apply in the same maintenance step.
--    WARNING: the x10 scaling below is NOT idempotent. Apply this
--    file exactly once, in that single maintenance step together
--    with the S17 code deploy; never re-run it (a second run
--    scales KW/BH/OM amounts x10 again and the ADD COLUMNs fail).
UPDATE listings SET price_minor = price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM') AND price_minor IS NOT NULL;
UPDATE auctions SET
  start_price_minor = start_price_minor * 10,
  min_increment_minor = min_increment_minor * 10,
  buy_now_price_minor = buy_now_price_minor * 10,
  current_price_minor = current_price_minor * 10,
  reserve_price_minor = reserve_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE bids SET amount_minor = amount_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE saved_searches SET
  min_price_minor = min_price_minor * 10,
  max_price_minor = max_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE price_drop_schedules SET floor_price_minor = floor_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE price_votes SET price_at_vote_minor = price_at_vote_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE trade_ins SET
  listing_price_minor = listing_price_minor * 10,
  trade_in_value_minor = trade_in_value_minor * 10,
  estimated_difference_minor = estimated_difference_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE listing_offers SET
  amount_minor = amount_minor * 10,
  original_amount_minor = original_amount_minor * 10,
  counter_amount_minor = counter_amount_minor * 10,
  accepted_amount_minor = accepted_amount_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE haggle_rules SET floor_price_minor = floor_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE haggle_events SET
  offer_amount_minor = offer_amount_minor * 10,
  counter_amount_minor = counter_amount_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE deal_confirmations SET
  asking_price_minor = asking_price_minor * 10,
  final_price_minor = final_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE deal_receipts SET
  asking_price_minor = asking_price_minor * 10,
  final_price_minor = final_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE deal_stories SET
  final_price_minor = final_price_minor * 10,
  asking_price_minor = asking_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE buy_requests SET
  budget_min_minor = budget_min_minor * 10,
  budget_max_minor = budget_max_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE buy_request_matches SET price_minor = price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE bundle_offers SET
  subtotal_minor = subtotal_minor * 10,
  discount_amount_minor = discount_amount_minor * 10,
  total_minor = total_minor * 10,
  agreed_total_minor = agreed_total_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE seller_offers SET
  amount_minor = amount_minor * 10,
  asking_price_minor = asking_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE rental_requests SET
  price_per_day_minor = price_per_day_minor * 10,
  total_estimate_minor = total_estimate_minor * 10,
  deposit_amount_declared_minor = deposit_amount_declared_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE waitlist_entries SET max_price_minor = max_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE price_alerts SET
  target_price_minor = target_price_minor * 10,
  current_price_minor = current_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
UPDATE watches SET
  target_price_minor = target_price_minor * 10,
  last_price_minor = last_price_minor * 10
  WHERE country_code IN ('KW', 'BH', 'OM');
