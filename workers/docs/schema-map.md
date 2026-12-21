# Schema map: Mongo collections -> D1 tables (Phase 0 slice B, 2026-12-21)

Legacy collections extracted mechanically from production backend code (`db.<name>`, `get_collection`, `db[...]`): **140** production-referenced collections. The raw 145-name scan also hits `_colls`/`_cols` (fake-DB attributes in `backend/tests/`, verified by grep — not collections) plus 3 names kept as documented rows below: `draft_listings` (retired legacy snapshot, writer route removed), `pushes` and `sent_notifications` (test fakes only). Total rows: **143**. Every name is dispositioned: core table in `migrations/0001_core.sql`, a named later-phase table, an ephemeral DO/KV/cache home, a fold into an existing table, or a documented retirement. Zero unmapped.

## Core tables created now (migration 0001)

`countries, categories, locations, users, identities, otp_challenges, sessions, listings, listings_fts (+3 sync triggers), media_assets, favorites, follows, listing_comments, listing_questions, conversations, conversation_participants, messages, message_reactions, auctions, bids, coins_ledger, notifications, reports, blocks, audit_log, outbox` (25 tables + 1 FTS5 virtual table).

Conventions: TEXT ids (ULID new, ObjectId hex preserved), INTEGER epoch-ms timestamps, INTEGER minor-unit money, `country_code` on every country-scoped table leading its indexes (listings also composite-FK enforced), `*_json` + `json_valid()` for rare legacy fields, Arabic-normalized `title_norm/desc_norm` mirrored into FTS5 by triggers.

## Full collection disposition

| Mongo collection | D1 target | Phase |
|---|---|---|
| `account_deletion_requests` | account_deletion_requests | 1 |
| `admin_logs` | audit_log | 0 |
| `ads` | ads (house/admin ads) | 5 |
| `agreement_cards` | deal_agreements | 4 |
| `ai_chats` | ai_chats (pruned) | 2/5 |
| `ai_config` | site_config ai.* (folded) | 5 |
| `ai_provider_daily` | ai_usage aggregate (cron) | 5 |
| `ai_provider_monthly` | ai_usage aggregate (cron) | 5 |
| `ai_provider_state` | DO/KV provider state, not D1 | 5 |
| `ai_usage_events` | ai_usage_events (sampled) | 5 |
| `analytics_events` | analytics_events (sampled, pruned; D1 budget) | 5 |
| `appeal_rate` | appeal rate-limit counters (DO) | 5 |
| `apple_native_token_replays` | ephemeral DO/KV replay guard with TTL, not D1 | 1 |
| `apple_oauth_states` | ephemeral DO/KV TTL state, not D1 | 1 |
| `auction_room_messages` | messages (auction room conversation) / DO state | 4 |
| `auction_room_presence` | DO presence state, not D1 | 4 |
| `auth_sessions` | sessions | 0 |
| `auto_replies` | seller_auto_replies | 2 |
| `banned_words` | banned_words (guard config) | 4/5 |
| `bids` | bids + auctions | 0 |
| `blocks` | blocks | 0 |
| `bundle_offers` | bundle_offers | 4 |
| `bundle_presets` | bundle_presets | 4 |
| `buy_request_matches` | buy_request_matches | 4 |
| `buy_requests` | buy_requests | 4 |
| `call_sessions` | call_sessions (signaling metadata only; media is WebRTC P2P) | 4 |
| `car_timelines` | car_timelines | 1/2 |
| `category_follows` | follows target_type=category | 0 |
| `chat_block_allowlist` | chat_guard_allowlist | 4 |
| `chat_block_appeals` | chat_guard_appeals | 4/5 |
| `chat_block_events` | audit_log action=chat.guard.* | 4 |
| `coins_cap_counters` | coins_cap_counters (DO counters flushed to D1) | 5 |
| `coins_community_pool` | coins_community_pool | 5 |
| `coins_community_pool_ledger` | coins_ledger reason=community_pool (folded) | 5 |
| `coins_earn_caps` | economy_config | 5 |
| `coins_expiry_warnings` | notifications kind=coins_expiry | 5/6 |
| `coins_ledger` | coins_ledger | 0 |
| `coins_listing_fingerprints` | listing_fingerprints (anti-farm) | 5 |
| `coins_milestone_claims` | mission_claims (folded) | 5 |
| `coins_pending_awards` | coins_pending_awards | 5 |
| `coins_publish_events` | audit_log / coins_ledger ref (folded) | 5 |
| `contact_messages` | support_tickets (folded) | 4/5 |
| `conversations` | conversations + conversation_participants | 0 |
| `counter_flushes` | outbox kind=counter_flush | 0 |
| `daily_digest_sends` | digest_sends log (pruned) | 6 |
| `data_integrity_repairs` | audit_log action=data_integrity.* | 5 |
| `deal_confirmations` | deal_confirmations | 4 |
| `deal_ratings` | deal_ratings | 4 |
| `deal_receipts` | deal_receipts (no money held) | 4 |
| `deal_stories` | deal_stories | 4 |
| `dialect_candidates` | dialect_synonyms (taxonomy data) | 2 |
| `draft_listings` | RETIRED legacy snapshot (writer route removed; verify empty in prod Mongo at migration, then drop) | 0/9 |
| `economy_config` | economy_config | 5 |
| `email_verify_tokens` | otp_challenges purpose=verify_contact | 0 |
| `favorites` | favorites | 0 |
| `follower_offers` | follower_offers | 4 |
| `follows` | follows target_type=seller | 0 |
| `google_oauth_states` | ephemeral DO/KV TTL state, not D1 | 1 |
| `guardian_acks` | chat_guard_acks | 4 |
| `haggle_events` | haggle_events | 4 |
| `haggle_rules` | haggle_rules | 4 |
| `hidden_listings` | hidden_listings | 2 |
| `indexnow_outbox` | outbox kind=indexnow | 0 |
| `inspection_checklists` | inspections | 4 |
| `job_applications` | job_applications | 2 |
| `kyc_audit` | audit_log action=kyc.* | 1 |
| `kyc_submissions` | kyc_submissions (flag-gated, as today) | 1 |
| `listing_appeals` | listing_appeals | 5 |
| `listing_comments` | listing_comments | 0 |
| `listing_drafts` | listings status=draft | 0 |
| `listing_likes` | listing_likes | 2 |
| `listing_offers` | listing_offers | 4 |
| `listing_questions` | listing_questions | 0 |
| `listing_reservations` | listing_reservations | 4 |
| `listing_shares` | listing_shares | 2/7 |
| `listings` | listings + listings_fts | 0 |
| `listings_archive` | listings status expired/deleted + retention job | 0/5 |
| `location_shares` | messages kind=location + payload_json | 0 |
| `locations` | locations + countries (seed) | 0 |
| `login_attempts` | login_attempts (rate-limit table) | 1 |
| `media_assets` | media_assets (bytes in R2) | 0 |
| `media_cleanup_failed` | outbox kind=media_cleanup retry | 3 |
| `media_cleanup_log` | audit_log action=media.cleanup | 3 |
| `media_storage_usage` | derived aggregate over media_assets (cron) | 3/5 |
| `messages` | messages | 0 |
| `mfa_attempts` | mfa_attempts | 1 |
| `mfa_failure_counters` | mfa_failure_counters | 1 |
| `mfa_login_challenges` | mfa_login_challenges | 1 |
| `mfa_pending_enrollments` | mfa_pending_enrollments | 1 |
| `mission_claims` | mission_claims | 5 |
| `monitoring_runs` | monitoring_runs (pruned) | 5 |
| `moving_modes` | listings.attrs_json / moving_modes | 2 |
| `notification_mutes` | notification_mutes | 6 |
| `notification_templates` | notification_templates | 6 |
| `notifications` | notifications | 0 |
| `password_reset_tokens` | otp_challenges purpose=reset_password | 0 |
| `phone_verification_attempts` | otp_challenges + attempts (telegram/email channel) | 0 |
| `possession_challenges` | possession_challenges | 2 |
| `price_alerts` | price_alerts | 2/6 |
| `price_drop_schedules` | price_drop_schedules | 2 |
| `price_votes` | price_votes | 2 |
| `public_replies` | listing_comments (folded) | 0 |
| `push_tokens` | push_tokens | 1/6 |
| `pushes` | test-fake only, no production collection; delivery log is notification_deliveries | 6 |
| `ratings` | seller_ratings | 2 |
| `recently_viewed` | recently_viewed (capped, pruned) | 2 |
| `referral_config` | economy_config (folded) | 5 |
| `referral_events` | referral_events | 5 |
| `referral_opens` | referral_opens (sampled) | 5 |
| `rental_accept_locks` | DO lock / unique constraint, not D1 | 4 |
| `rental_requests` | rental_requests | 4 |
| `reports` | reports | 0 |
| `saved_searches` | saved_searches | 2 |
| `scheduled_broadcasts` | scheduled_broadcasts | 6 |
| `scheduled_renews` | scheduled_renews (Cron Trigger driven) | 2/5 |
| `search_events` | analytics_events kind=search (sampled) | 2/5 |
| `search_history` | search_history (capped, pruned) | 2 |
| `search_term_votes` | search_term_votes | 2 |
| `search_terms` | search_terms aggregate (cron-built) | 2/7 |
| `security_events` | audit_log | 0 |
| `seller_events` | audit_log / analytics (folded) | 5 |
| `seller_offers` | seller_offers | 4 |
| `sent_notifications` | test-fake only, no production collection; delivery log is notification_deliveries (pruned) | 6 |
| `seriousness_appeals` | seriousness_appeals | 5 |
| `settings` | site_config key/value | 5 |
| `share_opens` | share_opens (sampled) | 7 |
| `share_reward_caps` | coins caps config (Phase 5 economy) | 5 |
| `shared_collections` | collections + collection_items | 2 |
| `site_config` | site_config key/value | 5 |
| `snap_oauth_states` | ephemeral DO/KV TTL state, not D1 | 1 |
| `support_tickets` | support_tickets + replies | 5 |
| `system` | site_config key/value (folded) | 5 |
| `trade_ins` | trade_ins | 4 |
| `translation_cache` | R2/KV cache, not D1 (regenerable) | 2/7 |
| `trust_vouches` | trust_vouches | 5 |
| `user_cars` | user_cars + car records | 1 |
| `users` | users + identities | 0 |
| `viewing_appointments` | viewings | 4 |
| `waitlist` | waitlist | 5 |
| `wallet_transactions` | coins_ledger (folded; no money wallet) | 0 |
| `wanted_listing_matches` | buy_request_matches (folded) | 4 |
| `watches` | watches | 2 |
| `x_oauth_states` | ephemeral DO/KV TTL state, not D1 | 1 |

## Notes

- Ephemeral state (OAuth states, replay guards, presence, locks) deliberately does NOT go to D1: Durable Object / KV with TTL, per free-tier write budget.
- Analytics/search-event collections are sampled + pruned by design: D1 free tier is 5M reads / 100k writes per day and 500MB per database, so unbounded event logs are the first thing that would break it.
- Coins have no purchase/topup path anywhere in this schema (earned-only CHECK list); `wallet_transactions` folds into `coins_ledger`. No payments, escrow, or shipping tables exist, by product rule.
- Categories have no legacy collection (taxonomy lives in code/seed today); `categories` is seeded in Phase 2, same for `countries`.
- Field-level Mongo->D1 mapping for core tables (users/listings/conversations/messages/categories/locations) is in `field-map-core.md` (gate fix 2026-12-21); remaining collections' field maps are deferred to their owning phases per that file. This file is the collection-level contract.
