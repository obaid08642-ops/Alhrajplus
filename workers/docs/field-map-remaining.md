# Field map (remaining collections): Mongo -> D1 — Phase 0 closure (2026-12-22)

Companion to `field-map-core.md` (users/listings/conversations/messages/
categories/locations). This file dispositions **every other collection**
in `schema-map.md` at field level, closing the Phase 0 gate item that
was deferred per-phase. Legacy keys were extracted programmatically
(AST dict keys in `db.<collection>` calls across production
`backend/*.py`, tests excluded; 132 collections / 1,641 keys seen in
code — not a production census). Target columns are read from the
applied migrations, not hand-copied.

## Loader rules (binding for Phase 9)

1. A legacy key listed under **columns** lands in that column with the
   global transforms in `field-map-core.md` (ISO -> epoch ms, float
   major -> integer minor, bool -> 0/1 or status, ObjectId -> text id).
2. **Renamed** keys land in the named target; raw secrets/tokens are
   never migrated (hash-only columns; password hashes only into
   `identities` for external verification or OTP reset, never verified
   with a weakened local scheme).
3. **Quarantine** keys are preserved verbatim in the row's `*_json`
   column (or `payload_json`/`attrs_json`/`profile_json` where that is
   the target) and logged in the migration report — never silently
   dropped, never promoted to a column without a phase decision.
4. Unknown keys found only in production documents follow rule 3.
5. Country: a row whose target table is country-scoped must carry a
   supported `country_code` (derived from its parent listing/user/
   conversation when the legacy doc lacks it); unresolvable rows are
   quarantined whole, never guessed into a country.
6. Ephemeral/retired targets (DO/KV, folds, test fakes) migrate no
   documents; their keys are listed so nothing is unaccounted for.


## `account_deletion_requests` -> account_deletion_requests (phase 1)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `status`, `user_id`

## `admin_logs` -> audit_log (phase 0)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (3): `action`, `id`, `target_id`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (4): `admin_id`, `gte`, `ip`, `meta`

## `ads` -> ads (house/admin ads) (phase 5)

Target table columns: `ads`(id, country_code, title, body, ad_type, image_url, link_url, iframe_url, iframe_width, iframe_height, placement, priority, is_active, starts_at, ends_at, impression_count, click_count, created_by, created_at, updated_at)

- columns (3): `id`, `iframe_url`, `image_url`
- renamed (1): `_id -> id`
- quarantine `*_json` (3): `active`, `or`, `set`

## `agreement_cards` -> deal_agreements (phase 4)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (6): `convo_id`, `country_code`, `id`, `listing_id`, `set`, `setOnInsert`

## `ai_chats` -> ai_chats (pruned) (phase 2/5)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (8): `id`, `in`, `nin`, `role`, `seq`, `session_id`, `text`, `user_id`

## `ai_config` -> site_config ai.* (folded) (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `id`, `set`

## `ai_provider_daily` -> ai_usage aggregate (cron) (phase 5)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `ai_provider_monthly` -> ai_usage aggregate (cron) (phase 5)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `ai_provider_state` -> DO/KV provider state, not D1 (phase 5)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `ai_usage_events` -> ai_usage_events (sampled) (phase 5)

Target table columns: `ai_usage_events`(id, country_code, provider, model, feature, units, created_at)

- columns (3): `created_at`, `model`, `provider`
- renamed (1): `_id -> id`
- quarantine `*_json` (8): `completion_tokens`, `duration_ms`, `error_type`, `gte`, `operation`, `prompt_tokens`, `request_id`, `status`

## `analytics_events` -> analytics_events (sampled, pruned; D1 budget) (phase 5)

Target table columns: `analytics_events`(id, country_code, user_id, event_name, props_json, created_at)

- columns (3): `country_code`, `created_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (36): `addToSet`, `browser`, `category`, `count`, `date`, `device_type`, `duration_ms`, `event`, `event_count`, `events`, `first`, `first_seen`, `group`, `gte`, `key`, `last`, `last_path`, `last_seen`, `limit`, `listing_id`, `match`, `max`, `ne`, `nin`, `os`, `project`, `session_id`, `sessions`, `size`, `sort`, `source`, `substr`, `sum`, `views`, `visitor_id`, `visitors`

## `appeal_rate` -> appeal rate-limit counters (DO) (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `inc`, `set`, `stamps`, `version`

## `apple_native_token_replays` -> ephemeral DO/KV replay guard with TTL, not D1 (phase 1)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (2): `apple_sub`, `token_hash`

## `apple_oauth_states` -> ephemeral DO/KV TTL state, not D1 (phase 1)

- columns (0): —
- renamed (2): `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (2): `mobile_redirect`, `state`

## `auction_room_messages` -> messages (auction room conversation) / DO state (phase 4)

Target table columns: `messages`(id, conversation_id, country_code, sender_id, client_msg_id, seq, kind, body, media_id, reply_to_id, forwarded_from_id, payload_json, edited_at, deleted_for_all_at, created_at, safety_warnings_json)

- columns (3): `country_code`, `created_at`, `id`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `author_id`, `author_name`, `is_seller`, `listing_id`, `text`

## `auction_room_presence` -> DO presence state, not D1 (phase 4)

- columns (0): —
- renamed (2): `expires_at (ISO -> epoch ms)`, `last_seen_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `country_code`, `gt`, `listing_id`, `set`, `user_id`

## `auth_sessions` -> sessions (phase 0)

Target table columns: `sessions`(id, user_id, token_hash, refresh_hash, device_label, platform, ip_hash, created_at, last_used_at, expires_at, revoked_at)

- columns (5): `created_at`, `expires_at`, `id`, `revoked_at`, `user_id`
- renamed (2): `_id -> id`, `last_seen_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `gt`, `ip`, `mfa_verified`, `ne`, `refresh_jti`, `revoked_reason`, `set`

## `auto_replies` -> seller_auto_replies (phase 2)

Target table columns: `seller_auto_replies`(user_id, country_code, enabled, template, created_at, updated_at)

- columns (4): `country_code`, `enabled`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `set`

## `banned_words` -> banned_words (guard config) (phase 4/5)

Target table columns: `banned_words`(country_code, word, word_norm, created_by, created_at)

- columns (1): `word`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (4): `match_key`, `or`, `set`, `source`

## `bids` -> bids + auctions (phase 0)

Target table columns: `auctions`(id, listing_id, country_code, seller_id, start_price_minor, min_increment_minor, buy_now_price_minor, currency_code, current_price_minor, current_winner_id, bid_count, status, starts_at, ends_at, extended_until, created_at, updated_at, reserve_price_minor, extension_count, room_live, last_room_seq); `bids`(id, auction_id, country_code, bidder_id, client_bid_id, seq, amount_minor, created_at, kind)

- columns (2): `id`, `listing_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (0): —

## `blocks` -> blocks (phase 0)

Target table columns: `blocks`(blocker_id, blocked_id, country_code, reason, created_at)

- columns (2): `blocked_id`, `blocker_id`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (3): `in`, `or`, `set`

## `bundle_offers` -> bundle_offers (phase 4)

Target table columns: `bundle_offers`(id, country_code, buyer_id, seller_id, listing_ids_json, items_json, currency_code, subtotal_minor, discount_percent, counter_discount_percent, discount_amount_minor, total_minor, agreed_total_minor, message, status, client_bundle_id, open_key, history_json, accepted_at, expires_at, created_at, updated_at)

- columns (8): `buyer_id`, `client_bundle_id`, `country_code`, `created_at`, `id`, `seller_id`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (6): `all`, `gte`, `in`, `listing_ids`, `set`, `size`

## `bundle_presets` -> bundle_presets (phase 4)

Target table columns: `bundle_presets`(user_id, country_code, tiers_json, created_at, updated_at)

- columns (3): `country_code`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `set`, `tiers`

## `buy_request_matches` -> buy_request_matches (phase 4)

Target table columns: `buy_request_matches`(id, country_code, request_id, owner_id, listing_id, listing_title, price_minor, score, keyword_hits_json, status, created_at)

- columns (2): `id`, `request_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `responder_id`

## `buy_requests` -> buy_requests (phase 4)

Target table columns: `buy_requests`(id, country_code, user_id, title, category_slug, subcategory_slug, keywords_json, condition, description, budget_min_minor, budget_max_minor, currency_code, city_name, region_id, city_id, district_id, location_id, alerts_enabled, status, client_request_id, expires_at, created_at, updated_at)

- columns (9): `alerts_enabled`, `city_id`, `country_code`, `created_at`, `expires_at`, `id`, `status`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (7): `category`, `city`, `gt`, `gte`, `in`, `ne`, `set`

## `call_sessions` -> call_sessions (signaling metadata only; media is WebRTC P2P) (phase 4)

- columns (0): —
- renamed (6): `_id -> id`, `accepted_at (ISO -> epoch ms)`, `created_at (ISO -> epoch ms)`, `ended_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (15): `callee_id`, `caller_id`, `convo_id`, `country_code`, `each`, `end_reason`, `id`, `in`, `lte`, `nin`, `pending_signals`, `push`, `set`, `slice`, `status`

## `car_timelines` -> car_timelines (phase 1/2)

Target table columns: `car_timelines`(listing_id, country_code, seller_id, entries_json, fingerprint, created_at, updated_at)

- columns (5): `country_code`, `fingerprint`, `listing_id`, `seller_id`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `entries`, `set`

## `category_follows` -> follows target_type=category (phase 0)

Target table columns: `follows`(follower_id, target_type, target_id, country_code, created_at)

- columns (1): `country_code`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (6): `category`, `exists`, `in`, `or`, `set`, `user_id`

## `chat_block_allowlist` -> chat_guard_allowlist (phase 4)

- columns (0): —
- renamed (2): `_id -> id`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (6): `appeal_id`, `gt`, `id`, `set`, `text_hash`, `user_id`

## `chat_block_appeals` -> chat_guard_appeals (phase 4/5)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `decided_at (ISO -> epoch ms)`
- quarantine `*_json` (9): `codes`, `day`, `decided_by`, `decision_reason`, `id`, `note`, `set`, `status`, `user_id`

## `chat_block_events` -> audit_log action=chat.guard.* (phase 4)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (2): `country_code`, `id`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (5): `codes`, `gte`, `receiver_id`, `sender_id`, `text_hash`

## `coins_cap_counters` -> coins_cap_counters (DO counters flushed to D1) (phase 5)

- columns (0): —
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `gte`, `id`, `inc`, `kind`, `period`, `scope`, `used`

## `coins_community_pool` -> coins_community_pool (phase 5)

Target table columns: `coins_community_pool`(country_code, burned_total, created_at, updated_at)

- columns (4): `burned_total`, `country_code`, `created_at`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `id`, `inc`, `set`, `setOnInsert`

## `coins_community_pool_ledger` -> coins_ledger reason=community_pool (folded) (phase 5)

Target table columns: `coins_ledger`(id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at)

- columns (5): `country_code`, `created_at`, `id`, `idempotency_key`, `user_id`
- renamed (2): `_id -> id`, `amount -> amount_minor/delta`
- quarantine `*_json` (1): `viewing_id`

## `coins_earn_caps` -> economy_config (phase 5)

Target table columns: `economy_config`(country_code, key, value_json, updated_by, updated_at)

- columns (0): —
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (6): `earned`, `gte`, `id`, `inc`, `month`, `user_id`

## `coins_expiry_warnings` -> notifications kind=coins_expiry (phase 5/6)

Target table columns: `notifications`(id, user_id, country_code, kind, title_key, body_key, params_json, deep_link, dedupe_key, read_at, created_at, expires_at, category, priority)

- columns (4): `created_at`, `expires_at`, `id`, `user_id`
- renamed (2): `_id -> id`, `amount -> amount_minor/delta`
- quarantine `*_json` (1): `lot_id`

## `coins_ledger` -> coins_ledger (phase 0)

Target table columns: `coins_ledger`(id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at)

- columns (4): `created_at`, `id`, `idempotency_key`, `user_id`
- renamed (2): `_id -> id`, `amount -> amount_minor/delta`
- quarantine `*_json` (14): `abs`, `cond`, `group`, `gt`, `gte`, `issued`, `lt`, `lte`, `match`, `metadata`, `purpose`, `spent`, `sum`, `type`

## `coins_listing_fingerprints` -> listing_fingerprints (anti-farm) (phase 5)

- columns (0): —
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (4): `fingerprint`, `id`, `listing_id`, `user_id`

## `coins_milestone_claims` -> mission_claims (folded) (phase 5)

Target table columns: `mission_claims`(user_id, mission_key, country_code, coins, ledger_id, claimed_at)

- columns (2): `coins`, `user_id`
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (4): `id`, `kind`, `listing_id`, `threshold`

## `coins_pending_awards` -> coins_pending_awards (phase 5)

- columns (0): —
- renamed (5): `_id -> id`, `amount -> amount_minor/delta`, `claimed_at (ISO -> epoch ms)`, `release_at (ISO -> epoch ms)`, `released_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `award_key`, `id`, `in`, `kind`, `set`, `status`, `user_id`

## `coins_publish_events` -> audit_log / coins_ledger ref (folded) (phase 5)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at); `coins_ledger`(id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at)

- columns (1): `user_id`
- renamed (6): `_id -> id`, `amount -> amount_minor/delta`, `claimed_at (ISO -> epoch ms)`, `clawed_at (ISO -> epoch ms)`, `release_at (ISO -> epoch ms)`, `released_at (ISO -> epoch ms)`
- quarantine `*_json` (12): `approved_count`, `awarded_total`, `awards`, `clawback_reason`, `defer_reason`, `fingerprint`, `in`, `listing_id`, `milestone_amount`, `milestone_thresholds`, `set`, `status`

## `contact_messages` -> support_tickets (folded) (phase 4/5)

Target table columns: `support_tickets`(id, country_code, user_id, listing_id, subject, category, priority, status, client_id, created_at, updated_at)

- columns (6): `country_code`, `created_at`, `id`, `status`, `subject`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `author_email`, `author_name`, `message`, `set`

## `counter_flushes` -> outbox kind=counter_flush (phase 0)

Target table columns: `outbox`(id, country_code, kind, payload_json, dedupe_key, attempts, available_at, processed_at, last_error, created_at)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `daily_digest_sends` -> digest_sends log (pruned) (phase 6)

- columns (0): —
- renamed (4): `_id -> id`, `claimed_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`, `sent_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `claim_token`, `day`, `set`, `status`, `user_id`

## `data_integrity_repairs` -> audit_log action=data_integrity.* (phase 5)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (2): `created_at`, `id`
- renamed (2): `_id -> id`, `rolled_back_at (ISO -> epoch ms)`
- quarantine `*_json` (8): `changes`, `created_by`, `exists`, `kind`, `push`, `rolled_back_by`, `set`, `status`

## `deal_confirmations` -> deal_confirmations (phase 4)

Target table columns: `deal_confirmations`(id, country_code, listing_id, listing_title, category_id, city_id, seller_id, buyer_id, initiator_id, asking_price_minor, final_price_minor, currency_code, status, consent_json, source, receipt_id, condition, client_deal_id, history_json, confirmed_at, expires_at, delivery_pin_hash, delivery_pin_salt, delivery_pin_created_by, delivery_pin_expires_at, delivery_attempts, delivered_at, delivered_by, created_at, updated_at)

- columns (10): `buyer_id`, `confirmed_at`, `country_code`, `currency_code`, `id`, `listing_id`, `listing_title`, `seller_id`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (9): `asking_price`, `consent_public`, `delivery`, `exists`, `final_price`, `gte`, `inc`, `or`, `set`

## `deal_ratings` -> deal_ratings (phase 4)

Target table columns: `deal_ratings`(id, country_code, deal_id, listing_id, listing_title, author_id, subject_id, role, stars, comment, would_deal_again, status, window_closes_at, revealed_at, created_at, updated_at)

- columns (9): `author_id`, `country_code`, `deal_id`, `id`, `revealed_at`, `status`, `subject_id`, `updated_at`, `window_closes_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (9): `avg`, `count`, `group`, `gte`, `lte`, `match`, `or`, `set`, `sum`

## `deal_receipts` -> deal_receipts (no money held) (phase 4)

Target table columns: `deal_receipts`(id, country_code, listing_id, listing_title, category_id, city_id, seller_id, buyer_id, initiator_id, asking_price_minor, final_price_minor, condition, currency_code, status, code_hash, code_attempts, code_locked, confirmations_json, consent_json, client_receipt_id, history_json, version, confirmed_at, deal_confirmation_id, expires_at, created_at, updated_at)

- columns (11): `buyer_id`, `code_attempts`, `code_locked`, `country_code`, `deal_confirmation_id`, `expires_at`, `id`, `seller_id`, `status`, `updated_at`, `version`
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `gt`, `inc`, `or`, `set`

## `deal_stories` -> deal_stories (phase 4)

Target table columns: `deal_stories`(id, country_code, listing_id, category_id, city_id, final_price_minor, asking_price_minor, currency_code, days_to_sell, note, created_at, updated_at)

- columns (1): `id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `set`

## `dialect_candidates` -> dialect_synonyms (taxonomy data) (phase 2)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (6): `country_code`, `empty_searches`, `id`, `inc`, `setOnInsert`, `term`

## `draft_listings` -> RETIRED legacy snapshot (writer route removed; verify empty in prod Mongo at migration, then drop) (phase 0/9)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `economy_config` -> economy_config (phase 5)

Target table columns: `economy_config`(country_code, key, value_json, updated_by, updated_at)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `id`, `set`

## `email_verify_tokens` -> otp_challenges purpose=verify_contact (phase 0)

Target table columns: `otp_challenges`(id, channel, destination, code_hash, purpose, attempts, max_attempts, expires_at, consumed_at, ip_hash, created_at)

- columns (2): `created_at`, `expires_at`
- renamed (2): `_id -> id`, `token -> token_hash (hash only, raw never migrated)`
- quarantine `*_json` (2): `email`, `user_id`

## `favorites` -> favorites (phase 0)

Target table columns: `favorites`(user_id, listing_id, country_code, created_at)

- columns (3): `created_at`, `listing_id`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `gte`, `in`

## `follower_offers` -> follower_offers (phase 4)

Target table columns: `follower_offers`(id, country_code, listing_id, seller_id, discount_pct, hours, client_offer_id, expires_at, created_at)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `follows` -> follows target_type=seller (phase 0)

Target table columns: `follows`(follower_id, target_type, target_id, country_code, created_at)

- columns (3): `country_code`, `created_at`, `follower_id`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (5): `exists`, `gte`, `id`, `or`, `seller_id`

## `google_oauth_states` -> ephemeral DO/KV TTL state, not D1 (phase 1)

- columns (0): —
- renamed (1): `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (2): `mobile_redirect`, `state`

## `guardian_acks` -> chat_guard_acks (phase 4)

- columns (0): —
- renamed (1): `created_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `action`, `codes`, `country_code`, `id`, `user_id`

## `haggle_events` -> haggle_events (phase 4)

Target table columns: `haggle_events`(id, country_code, listing_id, buyer_id, seller_id, outcome, offer_amount_minor, counter_amount_minor, created_at)

- columns (7): `buyer_id`, `country_code`, `created_at`, `id`, `listing_id`, `outcome`, `seller_id`
- renamed (0): —
- quarantine `*_json` (3): `counter_amount`, `gte`, `offer_amount`

## `haggle_rules` -> haggle_rules (phase 4)

Target table columns: `haggle_rules`(id, country_code, listing_id, seller_id, mode, max_discount_pct, floor_price_minor, auto_counter, active, created_at, updated_at)

- columns (6): `active`, `country_code`, `created_at`, `id`, `listing_id`, `seller_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `set`

## `hidden_listings` -> hidden_listings (phase 2)

Target table columns: `hidden_listings`(user_id, listing_id, country_code, created_at)

- columns (4): `country_code`, `created_at`, `listing_id`, `user_id`
- renamed (2): `_id -> id`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `id`, `in`, `seller_id`, `set`, `setOnInsert`

## `indexnow_outbox` -> outbox kind=indexnow (phase 0)

Target table columns: `outbox`(id, country_code, kind, payload_json, dedupe_key, attempts, available_at, processed_at, last_error, created_at)

- columns (3): `attempts`, `created_at`, `id`
- renamed (5): `_id -> id`, `delivered_at (ISO -> epoch ms)`, `next_attempt_at (ISO -> epoch ms)`, `processing_started_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (10): `gte`, `host`, `inc`, `lte`, `result`, `set`, `status`, `trigger`, `unset`, `urls`

## `inspection_checklists` -> inspections (phase 4)

- columns (0): —
- renamed (3): `_id -> id`, `expires_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (10): `buyer_id`, `country_code`, `gt`, `id`, `inc`, `or`, `seller_id`, `set`, `status`, `version`

## `job_applications` -> job_applications (phase 2)

Target table columns: `job_applications`(id, country_code, listing_id, applicant_id, owner_id, resume_url, resume_file_name, cover_note, screening_questions_json, screening_answers_json, status, status_history_json, created_at, updated_at)

- columns (7): `applicant_id`, `country_code`, `id`, `listing_id`, `owner_id`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `at`, `push`, `set`, `status_history`

## `kyc_audit` -> audit_log action=kyc.* (phase 1)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (3): `action`, `actor_id`, `id`
- renamed (1): `ts -> created_at`
- quarantine `*_json` (3): `meta`, `submission_id`, `user_id`

## `kyc_submissions` -> kyc_submissions (flag-gated, as today) (phase 1)

Target table columns: `kyc_submissions`(id, user_id, country_code, document_type, front_key, back_key, selfie_key, status, consent_version, reviewer_id, decision_reason, badge_expires_at, decided_at, purged_at, created_at, updated_at)

- columns (5): `created_at`, `decided_at`, `id`, `status`, `user_id`
- renamed (2): `_id -> id`, `docs_purged_at (ISO -> epoch ms)`
- quarantine `*_json` (12): `back_cipher`, `decided_by`, `document_number_hash`, `front_cipher`, `gte`, `in`, `lte`, `ne`, `purge_after`, `purge_reason`, `reject_reason`, `set`

## `listing_appeals` -> listing_appeals (phase 5)

Target table columns: `listing_appeals`(id, country_code, listing_id, user_id, reason, status, decided_by, decided_at, created_at, updated_at)

- columns (8): `country_code`, `created_at`, `decided_at`, `decided_by`, `id`, `listing_id`, `status`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `decision_note`, `decision_reason_code`, `gte`, `rejection_key`, `set`

## `listing_comments` -> listing_comments (phase 0)

Target table columns: `listing_comments`(id, listing_id, country_code, author_id, parent_id, body, status, created_at, updated_at, deleted_at, client_id, moderation_state, moderated_by, moderated_at, moderation_reason, edited_at)

- columns (5): `country_code`, `created_at`, `deleted_at`, `id`, `listing_id`
- renamed (2): `_id -> id`, `deleted -> deleted_at (epoch ms)`
- quarantine `*_json` (6): `client_comment_id`, `deleted_by`, `gte`, `ne`, `set`, `user_id`

## `listing_drafts` -> listings status=draft (phase 0)

Target table columns: `listings`(id, country_code, seller_id, category_id, city_id, slug, title, description, title_norm, desc_norm, price_minor, currency_code, price_type, condition, status, attrs_json, lat, lng, view_count, favorite_count, comment_count, boosted_until, renewed_at, expires_at, published_at, sold_at, version, created_at, updated_at, deleted_at, contact_hidden, show_phone, sort_at, moderation_reason, moderated_at, moderated_by, click_count, screening_questions_json, possession_badge_expires_at, possession_verified_at, vacation_paused, availability_confirmed_at, reconfirm_prompted_at, bulk_external_id, showcase_until, client_id, is_demo)

- columns (5): `expires_at`, `id`, `status`, `updated_at`, `version`
- renamed (3): `_id -> id`, `abandoned_reminded_at (ISO -> epoch ms)`, `publishing_started_at (ISO -> epoch ms)`
- quarantine `*_json` (13): `custom_fields`, `gt`, `images`, `in`, `kind`, `last_publish_error`, `lt`, `lte`, `media`, `ne`, `or`, `set`, `videos`

## `listing_likes` -> listing_likes (phase 2)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `listing_offers` -> listing_offers (phase 4)

Target table columns: `listing_offers`(id, country_code, listing_id, seller_id, buyer_id, amount_minor, original_amount_minor, counter_amount_minor, accepted_amount_minor, currency_code, message, status, auto_reject_reason, countered_by, haggle_auto, client_offer_id, client_action_id, decision_message, decision_at, decision_by, history_json, expires_at, created_at, updated_at)

- columns (13): `buyer_id`, `client_offer_id`, `country_code`, `created_at`, `decision_at`, `decision_by`, `expires_at`, `id`, `listing_id`, `message`, `seller_id`, `status`, `updated_at`
- renamed (2): `_id -> id`, `amount -> amount_minor/delta`
- quarantine `*_json` (22): `accepted_amount`, `action`, `action_history`, `actionable`, `and`, `at`, `by`, `cond`, `count`, `currency`, `eq`, `group`, `gt`, `gte`, `ifNull`, `in`, `match`, `or`, `original_amount`, `set`, `source`, `sum`

## `listing_questions` -> listing_questions (phase 0)

Target table columns: `listing_questions`(id, listing_id, country_code, asker_id, question, answer, answered_at, status, created_at, updated_at, client_id, moderation_state, moderated_by, moderated_at, moderation_reason)

- columns (8): `answer`, `asker_id`, `country_code`, `created_at`, `id`, `listing_id`, `status`, `updated_at`
- renamed (3): `_id -> id`, `deleted_at (ISO -> epoch ms)`, `hidden_at (ISO -> epoch ms)`
- quarantine `*_json` (9): `answer_edit_timestamps`, `author_id`, `client_question_id`, `deleted_by`, `gte`, `hidden_by`, `moderation_flags`, `set`, `text`

## `listing_reservations` -> listing_reservations (phase 4)

Target table columns: `listing_reservations`(id, country_code, listing_id, buyer_id, seller_id, hold_hours, message, status, expires_at, created_at, updated_at, listing_title, history_json, responded_at)

- columns (8): `buyer_id`, `country_code`, `created_at`, `expires_at`, `id`, `seller_id`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `gte`, `in`, `lte`, `or`, `set`

## `listing_shares` -> listing_shares (phase 2/7)

Target table columns: `listing_shares`(id, country_code, listing_id, sharer_id, channel, client_share_id, status, created_at)

- columns (4): `client_share_id`, `id`, `sharer_id`, `status`
- renamed (2): `_id -> id`, `rewarded_at (ISO -> epoch ms)`
- quarantine `*_json` (1): `set`

## `listings_archive` -> listings status expired/deleted + retention job (phase 0/5)

Target table columns: `listings`(id, country_code, seller_id, category_id, city_id, slug, title, description, title_norm, desc_norm, price_minor, currency_code, price_type, condition, status, attrs_json, lat, lng, view_count, favorite_count, comment_count, boosted_until, renewed_at, expires_at, published_at, sold_at, version, created_at, updated_at, deleted_at, contact_hidden, show_phone, sort_at, moderation_reason, moderated_at, moderated_by, click_count, screening_questions_json, possession_badge_expires_at, possession_verified_at, vacation_paused, availability_confirmed_at, reconfirm_prompted_at, bulk_external_id, showcase_until, client_id, is_demo)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `location_shares` -> messages kind=location + payload_json (phase 0)

Target table columns: `messages`(id, conversation_id, country_code, sender_id, client_msg_id, seq, kind, body, media_id, reply_to_id, forwarded_from_id, payload_json, edited_at, deleted_for_all_at, created_at, safety_warnings_json)

- columns (2): `id`, `sender_id`
- renamed (3): `_id -> id`, `expires_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (8): `active`, `gt`, `in`, `lat`, `lng`, `or`, `receiver_id`, `set`

## `login_attempts` -> login_attempts (rate-limit table) (phase 1)

- columns (0): —
- renamed (1): `ts -> created_at`
- quarantine `*_json` (2): `gt`, `identifier`

## `media_assets` -> media_assets (bytes in R2) (phase 0)

Target table columns: `media_assets`(id, country_code, owner_id, listing_id, kind, r2_key, thumb_r2_key, mime_type, size_bytes, width, height, duration_ms, sort_order, status, created_at, deleted_at, scope, thumb_mime_type, thumb_size_bytes, thumb_width, thumb_height, etag, thumb_etag, idempotency_key, intent_fingerprint, intent_expires_at, completed_at)

- columns (5): `created_at`, `deleted_at`, `id`, `owner_id`, `status`
- renamed (1): `_id -> id`
- quarantine `*_json` (15): `bytes`, `degraded`, `delete_context`, `elemMatch`, `folder`, `key`, `ne`, `or`, `primary_provider`, `primary_url`, `quota_released`, `replicas`, `resource_type`, `route_reason`, `set`

## `media_cleanup_failed` -> outbox kind=media_cleanup retry (phase 3)

Target table columns: `outbox`(id, country_code, kind, payload_json, dedupe_key, attempts, available_at, processed_at, last_error, created_at)

- columns (4): `attempts`, `created_at`, `id`, `last_error`
- renamed (2): `next_retry_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (15): `asset_id`, `bytes`, `context`, `context_id`, `inc`, `key`, `last_status`, `listing_id`, `lte`, `provider`, `public_id`, `resource_type`, `set`, `setOnInsert`, `url`

## `media_cleanup_log` -> audit_log action=media.cleanup (phase 3)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (1): `id`
- renamed (1): `_id -> id`
- quarantine `*_json` (7): `asset_id`, `at`, `context`, `context_id`, `details`, `listing_id`, `summary`

## `media_storage_usage` -> derived aggregate over media_assets (cron) (phase 3/5)

Target table columns: `media_assets`(id, country_code, owner_id, listing_id, kind, r2_key, thumb_r2_key, mime_type, size_bytes, width, height, duration_ms, sort_order, status, created_at, deleted_at, scope, thumb_mime_type, thumb_size_bytes, thumb_width, thumb_height, etag, thumb_etag, idempotency_key, intent_fingerprint, intent_expires_at, completed_at)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `bytes_used`, `inc`, `objects`, `setOnInsert`

## `mfa_attempts` -> mfa_attempts (phase 1)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (4): `at`, `challenge_id`, `gt`, `user_id`

## `mfa_failure_counters` -> mfa_failure_counters (phase 1)

- columns (0): —
- renamed (2): `_id -> id`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `count`, `gt`, `inc`, `lte`, `set`, `user_id`, `window_start`

## `mfa_login_challenges` -> mfa_login_challenges (phase 1)

- columns (0): —
- renamed (4): `_id -> id`, `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`, `used_at (ISO -> epoch ms)`
- quarantine `*_json` (4): `gt`, `id`, `set`, `user_id`

## `mfa_pending_enrollments` -> mfa_pending_enrollments (phase 1)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `gt`, `id`, `secret`, `set`, `user_id`

## `mission_claims` -> mission_claims (phase 5)

Target table columns: `mission_claims`(user_id, mission_key, country_code, coins, ledger_id, claimed_at)

- columns (3): `coins`, `country_code`, `user_id`
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `evidence_ref`, `gte`, `id`, `idempotency_key`, `key`

## `monitoring_runs` -> monitoring_runs (pruned) (phase 5)

- columns (0): —
- renamed (2): `_id -> id`, `checked_at (ISO -> epoch ms)`
- quarantine `*_json` (4): `checks`, `id`, `lt`, `status`

## `moving_modes` -> listings.attrs_json / moving_modes (phase 2)

Target table columns: `listings`(id, country_code, seller_id, category_id, city_id, slug, title, description, title_norm, desc_norm, price_minor, currency_code, price_type, condition, status, attrs_json, lat, lng, view_count, favorite_count, comment_count, boosted_until, renewed_at, expires_at, published_at, sold_at, version, created_at, updated_at, deleted_at, contact_hidden, show_phone, sort_at, moderation_reason, moderated_at, moderated_by, click_count, screening_questions_json, possession_badge_expires_at, possession_verified_at, vacation_paused, availability_confirmed_at, reconfirm_prompted_at, bulk_external_id, showcase_until, client_id, is_demo); `moving_modes`(listing_id, country_code, seller_id, deadline, started_at, max_discount_pct, created_at, updated_at)

- columns (3): `country_code`, `listing_id`, `seller_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `set`

## `notification_mutes` -> notification_mutes (phase 6)

Target table columns: `notification_mutes`(user_id, country_code, scope, target_id, created_at)

- columns (5): `country_code`, `created_at`, `scope`, `target_id`, `user_id`
- renamed (2): `_id -> id`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `id`, `in`, `or`, `set`, `setOnInsert`

## `notification_templates` -> notification_templates (phase 6)

Target table columns: `notification_templates`(id, country_code, key, locale, category, title, body, active, created_by, created_at, updated_at)

- columns (1): `id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `set`

## `notifications` -> notifications (phase 0)

Target table columns: `notifications`(id, user_id, country_code, kind, title_key, body_key, params_json, deep_link, dedupe_key, read_at, created_at, expires_at, category, priority)

- columns (5): `country_code`, `created_at`, `dedupe_key`, `id`, `user_id`
- renamed (3): `_id -> id`, `read -> read_at`, `ts -> created_at`
- quarantine `*_json` (16): `body`, `data`, `entity_id`, `entity_type`, `gte`, `image`, `in`, `language`, `ne`, `regex`, `schema_version`, `set`, `template`, `title`, `type`, `url`

## `password_reset_tokens` -> otp_challenges purpose=reset_password (phase 0)

Target table columns: `otp_challenges`(id, channel, destination, code_hash, purpose, attempts, max_attempts, expires_at, consumed_at, ip_hash, created_at)

- columns (2): `created_at`, `expires_at`
- renamed (2): `token -> token_hash (hash only, raw never migrated)`, `used_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `or`, `set`, `token_hash`, `used`, `user_id`

## `phone_verification_attempts` -> otp_challenges + attempts (telegram/email channel) (phase 0)

Target table columns: `otp_challenges`(id, channel, destination, code_hash, purpose, attempts, max_attempts, expires_at, consumed_at, ip_hash, created_at)

- columns (3): `created_at`, `expires_at`, `id`
- renamed (1): `phone_full -> phone_e164`
- quarantine `*_json` (3): `country_code`, `gte`, `user_id`

## `possession_challenges` -> possession_challenges (phase 2)

Target table columns: `possession_challenges`(id, country_code, listing_id, user_id, created_at)

- columns (5): `country_code`, `created_at`, `id`, `listing_id`, `user_id`
- renamed (0): —
- quarantine `*_json` (1): `gte`

## `price_alerts` -> price_alerts (phase 2/6)

- columns (0): —
- renamed (2): `_id -> id`, `created_at (ISO -> epoch ms)`
- quarantine `*_json` (8): `country_code`, `gte`, `id`, `listing_id`, `set`, `setOnInsert`, `target_price`, `user_id`

## `price_drop_schedules` -> price_drop_schedules (phase 2)

Target table columns: `price_drop_schedules`(id, country_code, listing_id, user_id, pct, interval_days, floor_price_minor, status, pause_reason, next_drop_at, drops_json, created_at, updated_at)

- columns (8): `country_code`, `id`, `listing_id`, `next_drop_at`, `pause_reason`, `status`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (6): `drops`, `in`, `lte`, `pull`, `push`, `set`

## `price_votes` -> price_votes (phase 2)

Target table columns: `price_votes`(id, country_code, listing_id, user_id, seller_id, vote, weight, price_at_vote_minor, created_at, updated_at)

- columns (8): `country_code`, `created_at`, `id`, `listing_id`, `seller_id`, `user_id`, `vote`, `weight`
- renamed (1): `_id -> id`
- quarantine `*_json` (3): `gte`, `price_at_vote`, `set`

## `public_replies` -> listing_comments (folded) (phase 0)

Target table columns: `listing_comments`(id, listing_id, country_code, author_id, parent_id, body, status, created_at, updated_at, deleted_at, client_id, moderation_state, moderated_by, moderated_at, moderation_reason, edited_at)

- columns (1): `id`
- renamed (1): `_id -> id`
- quarantine `*_json` (1): `user_id`

## `push_tokens` -> push_tokens (phase 1/6)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (6): `expo_token`, `in`, `kind`, `set`, `user_id`, `web_subscription`

## `pushes` -> test-fake only, no production collection; delivery log is notification_deliveries (phase 6)

Target table columns: `notification_deliveries`(id, notification_id, user_id, country_code, channel, status, provider, error, attempts, created_at, sent_at)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `ratings` -> seller_ratings (phase 2)

Target table columns: `seller_ratings`(id, country_code, seller_id, buyer_id, listing_id, stars, body, status, client_id, moderated_by, moderated_at, created_at, updated_at)

- columns (6): `country_code`, `created_at`, `id`, `seller_id`, `stars`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (15): `author_id`, `avg`, `comment`, `count`, `exists`, `group`, `in`, `match`, `ne`, `or`, `set`, `setOnInsert`, `source`, `sum`, `would_deal_again`

## `recently_viewed` -> recently_viewed (capped, pruned) (phase 2)

- columns (0): —
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (9): `country_code`, `gte`, `in`, `listing_id`, `lte`, `ne`, `reminded`, `set`, `user_id`

## `referral_config` -> economy_config (folded) (phase 5)

Target table columns: `economy_config`(country_code, key, value_json, updated_by, updated_at)

- columns (1): `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `enabled`, `id`, `qualification`, `reward_points`, `set`

## `referral_events` -> referral_events (phase 5)

Target table columns: `referral_events`(id, country_code, referrer_id, invitee_id, code, status, created_at, qualified_at)

- columns (6): `country_code`, `created_at`, `id`, `invitee_id`, `qualified_at`, `status`
- renamed (2): `_id -> id`, `rewarded_at (ISO -> epoch ms)`
- quarantine `*_json` (11): `in`, `invitee_reward_coins`, `inviter_code`, `milestone_amount`, `milestone_thresholds`, `qualification`, `reward_coins`, `reward_points`, `reward_queued`, `set`, `setOnInsert`

## `referral_opens` -> referral_opens (sampled) (phase 5)

Target table columns: `referral_opens`(id, country_code, code, referrer_id, visitor_hash, user_id, created_at)

- columns (4): `code`, `created_at`, `id`, `referrer_id`
- renamed (0): —
- quarantine `*_json` (5): `idempotency_key`, `platform`, `session_id`, `setOnInsert`, `visitor_id`

## `rental_accept_locks` -> DO lock / unique constraint, not D1 (phase 4)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (3): `at`, `id`, `listing_id`

## `rental_requests` -> rental_requests (phase 4)

Target table columns: `rental_requests`(id, country_code, listing_id, listing_title, renter_id, owner_id, start_date, end_date, days, price_per_day_minor, total_estimate_minor, currency_code, deposit_amount_declared_minor, terms_json, message, status, handover_confirmations_json, return_confirmations_json, client_rental_id, history_json, created_at, updated_at)

- columns (10): `country_code`, `created_at`, `end_date`, `id`, `listing_id`, `owner_id`, `renter_id`, `start_date`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `gte`, `in`, `lt`, `or`, `set`

## `reports` -> reports (phase 0)

Target table columns: `reports`(id, country_code, reporter_id, target_type, target_id, reason, details, status, resolved_by, resolved_at, created_at, severity, sla_due_at, updated_at)

- columns (9): `country_code`, `created_at`, `id`, `reason`, `reporter_id`, `status`, `target_id`, `target_type`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (14): `count`, `group`, `gte`, `ifNull`, `in`, `listing_id`, `match`, `ne`, `or`, `reported_user_id`, `review`, `review_status`, `set`, `sum`

## `saved_searches` -> saved_searches (phase 2)

Target table columns: `saved_searches`(id, user_id, country_code, name, q, q_norm, category_id, city_id, min_price_minor, max_price_minor, signature, created_at, updated_at)

- columns (6): `city_id`, `country_code`, `id`, `q`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `category`, `city`, `gte`, `in`, `set`

## `scheduled_broadcasts` -> scheduled_broadcasts (phase 6)

- columns (0): —
- renamed (7): `_id -> id`, `cancelled_at (ISO -> epoch ms)`, `created_at (ISO -> epoch ms)`, `failed_at (ISO -> epoch ms)`, `processing_at (ISO -> epoch ms)`, `send_at (ISO -> epoch ms)`, `sent_at (ISO -> epoch ms)`
- quarantine `*_json` (26): `attempts`, `body`, `category`, `claim_token`, `country_code`, `created_by`, `error`, `exists`, `id`, `idempotency_scope`, `image`, `inactive_days`, `inc`, `lease_until`, `lte`, `or`, `parent_id`, `recipients`, `recurrence`, `set`, `status`, `target`, `title`, `unset`, `url`, `user_id`

## `scheduled_renews` -> scheduled_renews (Cron Trigger driven) (phase 2/5)

Target table columns: `scheduled_renews`(id, user_id, country_code, listing_id, run_at, status, error, created_at, done_at)

- columns (5): `done_at`, `error`, `id`, `run_at`, `status`
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `lte`, `set`

## `search_events` -> analytics_events kind=search (sampled) (phase 2/5)

Target table columns: `analytics_events`(id, country_code, user_id, event_name, props_json, created_at)

- columns (2): `created_at`, `user_id`
- renamed (3): `_id -> id`, `reminded_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (4): `lt`, `reminded`, `set`, `setOnInsert`

## `search_history` -> search_history (capped, pruned) (phase 2)

Target table columns: `search_history`(id, user_id, country_code, q, q_norm, search_count, last_searched_at, created_at)

- columns (3): `country_code`, `q`, `user_id`
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (3): `in`, `q_lower`, `set`

## `search_term_votes` -> search_term_votes (phase 2)

Target table columns: `search_term_votes`(identity_hash, country_code, q_norm, day, created_at)

- columns (3): `country_code`, `created_at`, `day`
- renamed (0): —
- quarantine `*_json` (3): `id`, `identity`, `q_lower`

## `search_terms` -> search_terms aggregate (cron-built) (phase 2/7)

Target table columns: `search_terms`(country_code, q_norm, q, count, zero_count, hit_count, last_results, last_seen_at)

- columns (4): `count`, `country_code`, `last_results`, `q`
- renamed (2): `_id -> id`, `last_seen -> last_seen_at (epoch ms)`
- quarantine `*_json` (12): `distinct`, `group`, `gte`, `hit`, `inc`, `lt`, `match`, `q_lower`, `set`, `sum`, `total`, `zero`

## `security_events` -> audit_log (phase 0)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `seller_events` -> audit_log / analytics (folded) (phase 5)

Target table columns: `audit_log`(id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, ip_hash, created_at)

- columns (2): `country_code`, `created_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `count`, `gte`, `kind`, `listing_id`, `seller_id`

## `seller_offers` -> seller_offers (phase 4)

Target table columns: `seller_offers`(id, country_code, listing_id, listing_title, seller_id, buyer_id, amount_minor, asking_price_minor, discount_percent, currency_code, message, status, source, client_request_id, history_json, expires_at, created_at, updated_at)

- columns (7): `created_at`, `expires_at`, `id`, `listing_id`, `seller_id`, `status`, `updated_at`
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `lte`, `set`

## `sent_notifications` -> test-fake only, no production collection; delivery log is notification_deliveries (pruned) (phase 6)

Target table columns: `notification_deliveries`(id, notification_id, user_id, country_code, channel, status, provider, error, attempts, created_at, sent_at)

- columns (0): —
- renamed (0): —
- quarantine `*_json` (0): —
- legacy keys: none seen in code (seed/config/test-only); loader rule 4 applies.

## `seriousness_appeals` -> seriousness_appeals (phase 5)

- columns (0): —
- renamed (3): `_id -> id`, `decided_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `country_code`, `decided_by`, `decision_note`, `id`, `set`, `status`, `user_id`

## `settings` -> site_config key/value (phase 5)

- columns (0): —
- renamed (2): `_id -> id`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (5): `_key`, `set`, `setOnInsert`, `updated_by`, `value`

## `share_opens` -> share_opens (sampled) (phase 7)

- columns (0): —
- renamed (1): `created_at (ISO -> epoch ms)`
- quarantine `*_json` (7): `id`, `idempotency_key`, `platform`, `session_id`, `setOnInsert`, `share_id`, `visitor_id`

## `share_reward_caps` -> coins caps config (Phase 5 economy) (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (7): `count`, `day`, `gte`, `id`, `inc`, `lt`, `sharer_id`

## `shared_collections` -> collections + collection_items (phase 2)

Target table columns: `collection_items`(collection_id, country_code, listing_id, added_by, added_at)

- columns (1): `country_code`
- renamed (1): `_id -> id`
- quarantine `*_json` (4): `addToSet`, `id`, `listing_ids`, `member_ids`

## `site_config` -> site_config key/value (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `id`, `windows`

## `snap_oauth_states` -> ephemeral DO/KV TTL state, not D1 (phase 1)

- columns (0): —
- renamed (2): `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (3): `code_verifier`, `mobile_redirect`, `state`

## `support_tickets` -> support_tickets + replies (phase 5)

Target table columns: `support_tickets`(id, country_code, user_id, listing_id, subject, category, priority, status, client_id, created_at, updated_at)

- columns (5): `country_code`, `id`, `status`, `updated_at`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `exists`, `in`, `messages`, `push`, `set`

## `system` -> site_config key/value (folded) (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (2): `key`, `setOnInsert`

## `trade_ins` -> trade_ins (phase 4)

Target table columns: `trade_ins`(id, country_code, listing_id, seller_id, buyer_id, trade_in_title, message, listing_price_minor, trade_in_value_minor, estimated_difference_minor, status, created_at, updated_at)

- columns (2): `country_code`, `seller_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (0): —

## `translation_cache` -> R2/KV cache, not D1 (regenerable) (phase 2/7)

- columns (0): —
- renamed (2): `_id -> id`, `ts -> created_at`
- quarantine `*_json` (4): `key`, `source`, `target`, `translated`

## `trust_vouches` -> trust_vouches (phase 5)

Target table columns: `trust_vouches`(voucher_id, vouched_id, country_code, created_at)

- columns (4): `country_code`, `created_at`, `vouched_id`, `voucher_id`
- renamed (0): —
- quarantine `*_json` (2): `id`, `setOnInsert`

## `user_cars` -> user_cars + car records (phase 1)

Target table columns: `user_cars`(id, country_code, user_id, client_id, brand, model, trim, year, color, nickname, photo_url, plate, vin, mileage_km, transmission, fuel_type, documents_json, next_service_date, next_service_mileage_km, share_enabled, share_token_hash, deleted_at, listing_id, created_at, updated_at)

- columns (2): `id`, `photo_url`
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `document_reminders_sent`, `or`, `payload`, `records`, `set`

## `viewing_appointments` -> viewings (phase 4)

- columns (0): —
- renamed (4): `_id -> id`, `created_at (ISO -> epoch ms)`, `proposed_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (27): `addToSet`, `at`, `buyer_id`, `by`, `country_code`, `exists`, `gte`, `history`, `id`, `in`, `inc`, `listing_id`, `lte`, `ne`, `no_show_reported_by`, `or`, `proposer_id`, `pull`, `push`, `reason`, `reminders_sent`, `role`, `seller_id`, `set`, `stake`, `status`, `unset`

## `waitlist` -> waitlist (phase 5)

- columns (0): —
- renamed (1): `_id -> id`
- quarantine `*_json` (5): `country_code`, `id`, `max_price`, `status`, `user_id`

## `wallet_transactions` -> coins_ledger (folded; no money wallet) (phase 0)

Target table columns: `coins_ledger`(id, user_id, country_code, delta, balance_after, reason, ref_type, ref_id, idempotency_key, created_at)

- columns (2): `idempotency_key`, `user_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (0): —

## `wanted_listing_matches` -> buy_request_matches (folded) (phase 4)

Target table columns: `buy_request_matches`(id, country_code, request_id, owner_id, listing_id, listing_title, price_minor, score, keyword_hits_json, status, created_at)

- columns (4): `country_code`, `id`, `listing_id`, `request_id`
- renamed (1): `_id -> id`
- quarantine `*_json` (0): —

## `watches` -> watches (phase 2)

- columns (0): —
- renamed (3): `_id -> id`, `created_at (ISO -> epoch ms)`, `updated_at (ISO -> epoch ms)`
- quarantine `*_json` (9): `active`, `country_code`, `id`, `last_price`, `listing_id`, `set`, `setOnInsert`, `target_price`, `user_id`

## `x_oauth_states` -> ephemeral DO/KV TTL state, not D1 (phase 1)

- columns (0): —
- renamed (2): `created_at (ISO -> epoch ms)`, `expires_at (ISO -> epoch ms)`
- quarantine `*_json` (3): `code_verifier`, `mobile_redirect`, `state`

## Coverage counts

- Collections dispositioned here: 138 (+5 core collections in field-map-core.md;
  categories has no legacy collection)
  = 143 schema-map rows.
- Legacy keys classified: 1330 = columns 356 +
  renamed 218 + quarantine 756. Zero unclassified.
- Verified by `scripts/check-field-map.mjs` (schema-map rows vs both
  field maps; migration tables vs docs).


## Satellite tables (no direct legacy collection)

Created by phase migrations as satellites/folds of the collections above; 
columns are the field map. Country-scoped where a country_code column exists.

- `ad_events`(ad_id, kind, dedupe_key, country_code, user_id, counted, created_at)
- `admin_appeals`(id, country_code, kind, user_id, listing_id, status, reason, decision_reason, decided_by, decided_at, created_at, updated_at)
- `admin_controls`(country_code, key, value_json, updated_by, updated_at)
- `ai_assistant_messages`(id, country_code, session_id, user_id, role, text, seq, created_at, expires_at)
- `apple_native_replays`(token_hash, subject, expires_at, created_at)
- `buy_request_responses`(id, country_code, request_id, responder_id, listing_id, message, status, client_response_id, created_at)
- `call_signals`(id, call_id, country_code, from_user_id, client_signal_id, seq, type, payload_json, created_at)
- `collection_members`(collection_id, country_code, user_id, joined_at)
- `data_integrity_runs`(id, country_code, kind, dry_run, findings_json, applied_json, rollback_of, actor_id, created_at)
- `employer_profiles`(user_id, country_code, company_name, about, employer_type, company_size, sector, logo_url, city_id, created_at, updated_at)
- `fraud_alerts`(id, country_code, user_id, kind, severity, score, threshold, level, details_json, reasons_json, signals_json, status, occurrences, first_seen_at, last_seen_at, decided_by, decided_at, created_at, updated_at)
- `inbox_intents`(id, user_id, country_code, kind, title_key, body_key, params_json, deep_link, status, dedupe_key, created_at, expires_at)
- `listing_contact_reveals`(id, country_code, listing_id, viewer_id, created_at)
- `listing_counter_events`(id, country_code, listing_id, kind, actor_hash, window_bucket, created_at)
- `listing_possession`(listing_id, country_code, seller_id, code_hash, code_salt, challenge_expires_at, attempts, photo_url, completed_at, badge_expires_at, basis, created_at, updated_at)
- `message_hidden`(message_id, user_id, country_code, created_at)
- `message_stars`(message_id, user_id, country_code, created_at)
- `mfa_challenges`(jti_hash, user_id, expires_at, consumed_at, created_at)
- `mfa_recovery_codes`(id, user_id, code_hash, used_at, created_at)
- `monitoring_snapshots`(id, country_code, ok, metrics_json, checked_at)
- `notification_broadcast_jobs`(id, country_code, dedupe_prefix, kind, template_key, category, title, body, segment_json, schedule_id, status, audience_cap, audience_capped, processed, recipients, skipped, cursor_created_at, cursor_user_id, claimed_at, created_by, created_at, updated_at, completed_at)
- `notification_preferences`(user_id, country_code, categories_json, channels_json, digest_enabled, quiet_start, quiet_end, locale, updated_at)
- `notification_schedules`(id, country_code, template_key, category, title, body, segment_json, send_at, status, job_id, created_by, sent_at, recipients, skipped, created_at, updated_at)
- `phase5_visitor_events`(id, country_code, visitor_hash, event, path, created_at)
- `push_subscriptions`(id, user_id, country_code, platform, endpoint, keys_json, user_agent, created_at, last_seen_at, revoked_at)
- `referral_profiles`(user_id, country_code, code, created_at)
- `search_synonyms`(country_code, term_norm, expansion_norm, source)
- `support_ticket_messages`(id, country_code, ticket_id, author_id, author_role, message, created_at)
- `trust_identity_verifications`(id, country_code, user_id, kind, status, verified_at, expires_at, created_at, updated_at)
- `user_car_records`(id, country_code, car_id, user_id, client_id, kind, record_date, title, notes, mileage_km, cost, currency, receipt_url, severity, created_at)
- `user_last_search`(user_id, country_code, query, category, city, results_count, reminded, created_at, updated_at)
- `user_mfa`(user_id, secret_encrypted, enabled_at, last_counter, failed_attempts, locked_until, created_at, updated_at)
- `user_presence`(user_id, country_code, online_until, last_seen_at, updated_at)
- `user_resumes`(user_id, country_code, url, file_name, mime_type, created_at, updated_at)
- `user_storefronts`(user_id, country_code, store_name, store_slug, store_description, store_logo, store_cover, business_hours_json, created_at, updated_at)
- `user_vacation_modes`(user_id, country_code, active, starts_at, ends_at, message, pause_notifications, paused_count, ended_at, created_at, updated_at)
- `verification_reviews`(id, country_code, user_id, kind, status, badge_visible, reviewer_id, reason, created_at, updated_at)
- `viewing_stakes`(viewing_id, role, country_code, user_id, amount, status, code_hash, placed_at, checkin_at, mutual_confirmed, settled_at)
- `waitlist_entries`(id, country_code, user_id, email_hash, delete_token_hash, category, city, keywords_json, keywords_key, max_price_minor, status, ip_hash, created_at, updated_at)

## Satellite tables, SEO (no direct legacy collection)

Created by phase migrations as satellites/folds of the collections above;
columns are the field map. Country-scoped where a country_code column exists.

- `indexnow_submissions`(id, country_code, url, url_hash, status, attempts, last_error, created_at, submitted_at)
- `seo_guides`(country_code, slug, category_key, title, body, updated_at)
- `seo_settings`(country_code, settings_json, updated_by, updated_at)
- `seo_snapshots`(country_code, path, r2_key, etag, bytes, generated_at)
- `seo_static_pages`(country_code, slug, title, body, updated_at)

## Post-Phase-0 tables (0028-0077) — dispositioned 2026-12-31

Every table created after the Phase 0 map above, classified so the
field-map guard is green with zero unclassified tables. Classes:
**satellite** (born in D1, no legacy collection to migrate),
**ephemeral** (TTL/retention-swept signal or queue; loader rule 6,
no documents migrate), **renamed** (creation name only). No data is
deleted or moved by this documentation; columns are read from the
migrations, country-scoped wherever a `country_code` column exists.

### `message_pins` (satellite, 0028_message_pins.sql)

- purpose: Pinned messages inside a conversation.
- scope: country-scoped.
- legacy disposition: no legacy collection; new in Workers, nothing to migrate.
- columns (5): `message_id`, `conversation_id`, `country_code`, `pinned_by`, `created_at`.

### `licence_declarations` (satellite, 0029_gap_routes.sql)

- purpose: Seller licence self-declarations awaiting human review (identity badge stays legally blocked).
- scope: country-scoped.
- legacy disposition: no legacy collection; declarations are born in D1.
- columns (11): `user_id`, `country_code`, `licence_type`, `number_masked`, `number_hash`, `declared_expires_at`, `declared_at`, `verified_at`, `verified_by`, `review_status`, `updated_at`.

### `demand_events` (ephemeral, 0032_demand_events.sql)

- purpose: Buyer demand signals (search/view intent) feeding demand matching; retention-swept.
- scope: country-scoped.
- legacy disposition: legacy demand docs, if any, are not migrated (ephemeral signal, loader rule 6).
- columns (7): `id`, `country_code`, `category`, `city`, `term`, `searcher_hash`, `created_at`.

### `demand_signal_sent` (ephemeral, 0032_demand_events.sql)

- purpose: Dedupe ledger for demand-signal notifications already sent.
- scope: country-scoped.
- legacy disposition: ephemeral; no migration.
- columns (4): `user_id`, `signal_key`, `country_code`, `created_at`.

### `listing_media_url_hashes` (satellite, 0043_listing_media_url_hashes.sql)

- purpose: Server-computed hash of listing media URLs for duplicate-photo observation.
- scope: country-scoped.
- legacy disposition: derived data; recomputed from media, never migrated.
- columns (4): `country_code`, `url_hash`, `listing_id`, `created_at`.

### `media_dhash_bands` (satellite, 0044_media_dhash.sql)

- purpose: LSH bands (8x8-bit) of media dHash for near-duplicate candidate lookup.
- scope: country-scoped.
- legacy disposition: derived from media_dhash; rebuilt, never migrated.
- columns (3): `country_code`, `band`, `media_id`.

### `telegram_login_nonces` (ephemeral, 0046_telegram_login_nonces.sql)

- purpose: Single-use Telegram login nonces bound to a poll token.
- scope: country-scoped.
- legacy disposition: ephemeral auth state; never migrated, expires by TTL.
- columns (10): `id`, `nonce_hash`, `country_code`, `chat_id`, `status`, `ip_hash`, `expires_at`, `approved_at`, `consumed_at`, `created_at`.

### `safe_meeting_checklists` (satellite, 0055_phone_trust_truth.sql)

- purpose: Per-deal safe-meeting checklist state.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (10): `id`, `country_code`, `user_id`, `listing_id`, `items_json`, `meeting_place`, `meeting_at`, `shared_with_name`, `created_at`, `updated_at`.

### `auth_tokens_s10` (renamed, 0056_s10_account_tokens.sql)

- purpose: Created in 0056 then renamed to auth_tokens in the same migration; the live table is auth_tokens (account tokens: deletion-cancel/confirm, email-change).
- scope: not country-scoped (keyed by parent/user/token hash).
- legacy disposition: name only; rows live in auth_tokens, token hashes only, raw tokens never migrated.
- columns (7): `id`, `user_id`, `purpose`, `token_hash`, `expires_at`, `consumed_at`, `created_at`.

### `support_ticket_attachments` (satellite, 0058_s13_notifications_support.sql)

- purpose: Attachments on support tickets.
- scope: country-scoped.
- legacy disposition: legacy ticket attachment keys quarantine into the ticket payload if found; files re-upload, never guessed.
- columns (8): `id`, `country_code`, `ticket_id`, `message_id`, `uploader_id`, `media_id`, `file_name`, `created_at`.

### `account_ban_appeals` (satellite, 0058_s13_notifications_support.sql)

- purpose: Ban appeals decided by a human (no auto-ban, no auto-unban).
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (9): `id`, `country_code`, `user_id`, `reason`, `status`, `decided_by`, `decision_note`, `created_at`, `decided_at`.

### `location_follows` (satellite, 0060_s15_buy_follow_compare.sql)

- purpose: User follows a location for new-listing alerts.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (4): `follower_id`, `location_id`, `country_code`, `created_at`.

### `favorite_folders` (satellite, 0060_s15_buy_follow_compare.sql)

- purpose: User favorite folders.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (6): `id`, `user_id`, `country_code`, `name`, `created_at`, `updated_at`.

### `favorite_folder_items` (satellite, 0060_s15_buy_follow_compare.sql)

- purpose: Listings inside favorite folders.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (4): `folder_id`, `listing_id`, `country_code`, `added_at`.

### `recent_views` (ephemeral, 0060_s15_buy_follow_compare.sql)

- purpose: Recently viewed listings per user; retention-swept.
- scope: country-scoped.
- legacy disposition: ephemeral; legacy view history is not migrated.
- columns (4): `user_id`, `listing_id`, `country_code`, `viewed_at`.

### `recent_view_prefs` (satellite, 0060_s15_buy_follow_compare.sql)

- purpose: Opt-out/preferences for recent-view tracking.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (4): `user_id`, `country_code`, `enabled`, `updated_at`.

### `compare_sets` (satellite, 0060_s15_buy_follow_compare.sql)

- purpose: Saved listing comparison sets.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (4): `user_id`, `country_code`, `listing_ids_json`, `updated_at`.

### `s15_alert_queue` (ephemeral, 0060_s15_buy_follow_compare.sql)

- purpose: Queued follow/compare alerts awaiting dispatch.
- scope: country-scoped.
- legacy disposition: ephemeral queue; drained, never migrated.
- columns (13): `id`, `country_code`, `kind`, `recipient_id`, `listing_id`, `ref_id`, `dedupe_key`, `deep_link`, `title`, `status`, `attempts`, `created_at`, `sent_at`.

### `reel_views` (ephemeral, 0064_s19_reels_map.sql)

- purpose: Reel view dedupe/counting rows; retention-swept.
- scope: country-scoped.
- legacy disposition: ephemeral; no migration.
- columns (8): `id`, `listing_id`, `media_id`, `country_code`, `viewer_id`, `viewer_key_hash`, `view_day`, `viewed_at`.

### `listing_impressions` (ephemeral, 0065_s20_seller_dashboard.sql)

- purpose: Listing impression counting for seller dashboard; aggregated then swept.
- scope: country-scoped.
- legacy disposition: ephemeral counters; legacy counts land on listings counters only.
- columns (7): `id`, `country_code`, `listing_id`, `seller_id`, `viewer_key`, `day`, `created_at`.

### `seller_lead_states` (satellite, 0065_s20_seller_dashboard.sql)

- purpose: Seller CRM state per lead/conversation.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (7): `country_code`, `seller_id`, `lead_key`, `listing_id`, `status`, `note`, `updated_at`.

### `seller_team_members` (satellite, 0065_s20_seller_dashboard.sql)

- purpose: Seller team membership with roles.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (9): `id`, `country_code`, `owner_id`, `member_id`, `role`, `status`, `invited_by`, `created_at`, `updated_at`.

### `seller_team_audit` (satellite, 0065_s20_seller_dashboard.sql)

- purpose: Audit trail for seller-team changes.
- scope: country-scoped.
- legacy disposition: append-only audit; born in D1.
- columns (8): `id`, `country_code`, `owner_id`, `actor_id`, `member_id`, `action`, `detail_json`, `created_at`.

### `seller_import_runs` (satellite, 0065_s20_seller_dashboard.sql)

- purpose: Bulk listing import run records.
- scope: country-scoped.
- legacy disposition: operational log; born in D1.
- columns (13): `id`, `country_code`, `seller_id`, `mode`, `total`, `valid`, `invalid`, `created_n`, `updated_n`, `deleted_n`, `rejected_n`, `report_json`, `created_at`.

### `store_slug_history` (satellite, 0065_s20_seller_dashboard.sql)

- purpose: Previous storefront slugs for redirects.
- scope: country-scoped.
- legacy disposition: born in D1; old slugs redirect, never reused silently.
- columns (4): `country_code`, `slug`, `user_id`, `created_at`.

### `seller_entities` (satellite, 0067_s32b_free_entities_giveaway.sql)

- purpose: Free seller entities (companies/shops) — no paid tier.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (12): `id`, `country_code`, `owner_id`, `kind`, `name`, `slug`, `description`, `city`, `categories_json`, `status`, `created_at`, `updated_at`.

### `seller_entity_members` (satellite, 0067_s32b_free_entities_giveaway.sql)

- purpose: Membership of users in seller entities.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (10): `id`, `entity_id`, `country_code`, `user_id`, `role`, `status`, `invited_by`, `created_at`, `updated_at`, `joined_at`.

### `seller_entity_audit` (satellite, 0067_s32b_free_entities_giveaway.sql)

- purpose: Audit trail for seller-entity changes.
- scope: not country-scoped (keyed by parent/user/token hash).
- legacy disposition: append-only audit; born in D1.
- columns (6): `id`, `entity_id`, `actor_id`, `action`, `meta_json`, `created_at`.

### `giveaway_claims` (satellite, 0068_s32b_giveaway_claim_decide.sql)

- purpose: Giveaway claims and human claim decisions (rebuilt by 0068; columns below are the 0068 shape).
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (11): `id`, `country_code`, `listing_id`, `listing_title`, `giver_id`, `claimer_id`, `status`, `pledge_no_resale`, `message`, `created_at`, `decided_at`.

### `fraud_link_reviews` (satellite, 0073_fraud_link_reviews.sql)

- purpose: Human review queue for fraud account-linking signals (0073); signals never auto-ban.
- scope: country-scoped.
- legacy disposition: no legacy collection; born in D1.
- columns (16): `id`, `country_code`, `pair_key`, `user_id`, `linked_user_id`, `score`, `level`, `signals_json`, `listing_pairs_json`, `status`, `created_by`, `decided_by`, `decision_reason`, `decided_at`, `created_at`, `updated_at`.


### `oauth_state_nonces` (ephemeral, 0075_coins_clawback_oauth_nonce.sql)

- purpose: Single-use OAuth state nonce claims (SHA-256 hash only) so a signed state token cannot be replayed inside its TTL.
- scope: not country-scoped (keyed by nonce hash, like native_token_replays).
- legacy disposition: ephemeral auth state; never migrated, retention-swept after expiry.
- columns (4): `nonce_hash`, `provider`, `expires_at`, `created_at`.

### `listing_price_history` (satellite, 0074_listing_price_history.sql)

- purpose: Per-listing asking-price timeline; trigger-recorded `initial`/`change` points plus a declared `backfill` starting point for listings already active+priced at migration time (never a claim about the original asking price).
- scope: country-scoped; insert/update triggers reject a point whose country differs from its listing's country.
- legacy disposition: no legacy collection (legacy `sold_price_history` was a category aggregate, not per-listing); born in D1, nothing to migrate.
- columns (7): `id`, `listing_id`, `country_code`, `price_minor`, `currency_code`, `source`, `recorded_at`.

### `user_interests` (satellite, 0077_interests_stale_alerts.sql)

- purpose: Onboarding interest-picker categories feeding recommendation ranking only; deliberately not follows, so picking an interest never subscribes the user to new-listing alerts.
- scope: country-scoped; insert/update triggers require the row country to match both the account home country and the category's country.
- legacy disposition: no legacy collection; born in D1, nothing to migrate.
- columns (4): `user_id`, `country_code`, `category_id`, `created_at`.
