# Field map (core): Mongo → D1 — Phase 0 gate fix (2026-12-21)

Field-level map for the core tables in `migrations/0001_core.sql`, closing
the item `schema-map.md` admitted was owed. Mongo field inventory was
extracted programmatically from production backend code (dict keys in
`db.<collection>` insert/update/filter calls across `backend/*.py`, tests
excluded) and cross-read against the pydantic input models
(`RegisterIn`, `ListingIn`, `ChatMessageIn`) and `locations.py` node shape.
Counts below are distinct keys seen in code, not a production data census —
a field present only in old production documents will not appear; the
migration loader must therefore log-and-quarantine unknown keys into the
row's `*_json` column instead of dropping them silently.

**Scope honesty:** this file covers `users`, `listings`, `conversations`,
`messages`, `categories`, `locations` (plus their 0001 satellite tables
where fields land there). Every other collection's field map is
**explicitly deferred to its owning phase** per `schema-map.md`
(e.g. coins caps/pool → phase 5, push tokens → phase 6, KYC submissions →
phase 1/5, auctions/bids detail → phase 4) and must be written before that
phase's data migration, not assumed from this file.

## Global transforms

| Mongo convention | D1 convention |
|---|---|
| `_id` (ObjectId) + app `id` (uuid string) | `id` TEXT: keep app `id` when present, else ObjectId hex; `_id` dropped after mapping |
| ISO-8601 string timestamps (`created_at`, `last_seen`, …) | INTEGER epoch **milliseconds** `*_at` |
| float major-unit money (`price`, `min_offer_amount`) | INTEGER minor units (`price_minor`) + `currency_code`; rounding rule (half-up ×100) fixed in phase 2 loader |
| embedded arrays (`participants`, `images`, `reactions`) | satellite tables (`conversation_participants`, `media_assets`, `message_reactions`) |
| embedded dicts (`custom_fields`, `moderation`, `possession`) | `attrs_json` / `profile_json` / `payload_json` unless a column exists |
| booleans (`banned`, `verified`, `active`) | INTEGER 0/1 or status enum (see per-table) |
| derived counters (`views`, `favorites`, `comment_count`) | counter columns, recomputed/verified at migration, then maintained by outbox flushes |

## users (64 keys seen) → `users` + `identities` (+ phase tables)

| Mongo field | D1 target | Note |
|---|---|---|
| `id` / `_id` | `users.id` | |
| `name` | `users.display_name` | |
| `email` | `users.email` (+ `identities` email_otp/password row) | lower-cased; partial-unique index |
| `phone`, `phone_full` | `users.phone_e164` | normalize to E.164; raw national form dropped |
| `country_code`, `city` | `users.country_code`; city → `profile_json.city` | home country; city is display text, not FK |
| `avatar_url` | `users.avatar_media_id` after R2 import (phase 3); URL kept in `profile_json.avatar_url_legacy` until then | |
| `language` | `users.locale` | |
| `role` | `users.role` | admin/moderator/user; `admin_canonical` → `profile_json` |
| `banned` | `users.status='banned'` | `verified`/`trust_score` → phase 5 trust (see gaps) |
| `password_hash` | `identities.password_hash` (provider='password') | algo recorded in `password_algo`; see 0001 header CPU note |
| `google_sub`, `apple_id` | `identities.provider_subject` (google/apple) | |
| `email_verified`, `email_verified_at` | `users.email_verified_at` | bool → timestamp (migration time if only bool) |
| `phone_verified`, `phone_verified_at` | `users.phone_verified_at` | |
| `last_seen` | `users.last_seen_at`; `chat_privacy` → `users.presence_visibility` | |
| `created_at`, `updated_at` | same names, epoch ms | `deleted` accounts → `status='deleted'` + `deleted_at` |
| `mfa_enabled`, `mfa_secret`, `mfa_recovery_hashes`, `mfa_last_totp_counter`, `mfa_enabled_at`, `mfa_reencrypted_at` | **deferred: phase 1 MFA table** (0001 header) | secret stays encrypted with `MFA_ENCRYPTION_KEY` |
| `identity_method`, `identity_verified_at/by`, `identity_expires_at`, `licence_declared`, `licence_verified_at/by`, `licence_expires_at`, `licence_review` | **deferred: phase 1/5 KYC/licence tables** | interim: `profile_json.kyc_legacy` so nothing is lost |
| `coins_balance`, `balance`, `coins_level`, `coins_network_hash`, `referral_code`, `referral_points` | **deferred: phase 5** (`coins_ledger` opening balance `reason='migration_opening'`; referral tables) | no balance column in 0001 by design — ledger is truth |
| `store_name`, `store_description`, `store_logo`, `store_cover`, `store_slug`, `business_hours`, `vacation_modes`, `seller_type`, `account_type`, `type`, `bio`, `resume`, `resume_url`, `response_rate` | `users.profile_json` (storefront/seller profile; phase 2 may promote `store_slug` to a column+unique index) | |
| `notifications_enabled`, `notification_prefs` | **deferred: phase 6** prefs table; interim `profile_json` | |

## listings (119 keys seen) → `listings` + `media_assets` + `auctions`

| Mongo field | D1 target | Note |
|---|---|---|
| `id` / `_id` | `listings.id` | `slug` → `listings.slug` |
| `user_id` | `listings.seller_id` | |
| `country_code` | `listings.country_code` | mandatory; rows missing it quarantined, never guessed |
| `category`, `subcategory` (slugs) | `listings.category_id` via categories seed lookup (country+slug); subcategory is the leaf category row | unresolvable slug → quarantine report |
| `city`, `district` (names), `city_id`, `location_id`, `region_id`/`district_id` (input) | `listings.city_id` via locations lookup; name-only legacy resolved by alias, else quarantine | composite FK enforces same country |
| `title`, `description` | same + `title_norm`/`desc_norm` computed by `normalizeArabic` | `search_blob`/`search_tokens`/`search_prefixes` dropped (FTS5 replaces) |
| `price`, `currency`/`currency_code`, `custom_fields.price_mode/negotiable` | `price_minor`, `currency_code`, `price_type` | float→minor; free/negotiable/on_request from price_mode |
| `status`, `previous_status`, `delete_prev_status` | `listings.status` (enum-mapped); previous → `attrs_json` | `is_demo` → `attrs_json` + excluded from browse |
| `images[]`, `videos[]`, `image_count`, `media_hashes` | `media_assets` rows (phase 3 R2 import; `sort_order` = array index) | URLs interim in `attrs_json.media_legacy` |
| `custom_fields{}` (incl. `is_360`, `model_3d_url`, `post_type`, `seller_type`, `listed_by`, `employer_type`, `company_name`, `agent_license`, `trakheesi_permit`) | `listings.attrs_json` verbatim | category attr schema validates in phase 2 |
| `models`, `screening_questions`, `barter`, `listing_mode`, `listing_format`, `show_phone`, `contact_phone` | `attrs_json` (format/mode may promote to columns in phase 2/4) | contact phone is PII — never in FTS/logs |
| `views`, `favorites`, `comment_count` | `view_count`, `favorite_count`, `comment_count` | verified against satellite tables at migration |
| `is_boosted`, `boost_until`, `boost_product_id`, `boost_claimed_at`, `boost_strength`, `boost_country_code`, `showcase_until` | `boosted_until`; rest `attrs_json` (phase 5 boost ledger) | |
| `created_at`, `updated_at`, `expires_at`, `renewed_at`, `renew_count`, `republish_count`, `last_republished_at`, `published_at`-equivalents, `sold_at`, `paused_at`, `resumed_at`, `ended_at`/`ended_reason`, `expired_reason` | epoch-ms columns where present (`created_at`, `updated_at`, `expires_at`, `renewed_at`, `published_at`, `sold_at`); rest `attrs_json` | |
| `lat`, `lng` | `listings.lat/lng` | |
| `moderation{}`, `moderation_flags`, `appeal_status`, `appeal_submitted_at`, `appeal_decision_reason_code/note`, `rejection_reason_code/note`, `rejected_at/by`, `rejection_id`, `seller_banned`, `delete_claim(_at)`, `possession{}`, `possession_challenge{}`, `reservation{}`, `confirmed_deal_id`, `vacation_paused`, `availability_confirmed_at`, `reconfirmed`-family (`reconfirm_prompted_at/for`), `expiry_reminded_for`, `stale_price_nudged_at`, `price_position`, `price_updated_at`, `auto_price_drop`, `min_offer_amount/visibility`, `bulk_external_id`, `bulk_imported`, `seo_localizations`, `live_room` | `attrs_json` interim; **promoted/deferred**: moderation+appeals → phase 5, possession → phase 2/5, reservation/deals → phase 4, reminders/nudges → phase 6 | nothing dropped; promotion is per-phase work |
| `auction_top_bid_id/amount/bidder_id/at`, `auction_end_at`, `winner_id`, `paid` | `auctions` table (phase 4) | `paid` contradicts no-payments rule — verify disabled before porting (route-map flag) |
| `password_hash` (1 hit, likely filter artifact) | **do not migrate**; investigate in phase 2 loader quarantine | listings must never carry credentials |

## conversations (10 keys) → `conversations` + `conversation_participants`

| Mongo field | D1 target | Note |
|---|---|---|
| `id` / `_id` | `conversations.id` | |
| `participants[]` (user ids) | `conversation_participants` rows; role buyer/seller derived from listing owner | |
| `country_code` | `conversations.country_code` | |
| `last_ts`, `last_message` | `last_message_at`; preview recomputed from `messages`, not stored | `last_seq` = max message seq at migration |
| `hidden_for[]`, `muted_for[]`, `muted_until` | participant `archived_at`/`cleared_before_seq`, `muted_until` | per-user, hence participant columns |
| `safety_warnings` | `audit_log` action=`chat.guard.*` / participant payload in phase 4 | |
| (listing link: on messages as `listing_id`) | `conversations.listing_id` + `dedupe_key='<listing_id>:<buyer_id>'` | derived at migration; support chats `kind='support'` |

## messages (45 keys) → `messages` + `message_reactions`

| Mongo field | D1 target | Note |
|---|---|---|
| `id` / `_id` | `messages.id` | |
| `convo_id` | `messages.conversation_id` | |
| `sender_id`, `receiver_id` | `sender_id`; receiver is the other participant (dropped, derivable) | |
| `country_code` | `messages.country_code` | |
| `text` | `messages.body`, `kind='text'` | `type`/`is_system` → `kind` |
| `image`, `voice` (URLs) | `kind='image'/'audio'` + `media_id` after phase 3 import; URL interim `payload_json.media_legacy` | |
| `location{lat,lng,live_share_id}` | `kind='location'` + `payload_json` | live-share state → DO (phase 4) |
| `client_message_id` | `messages.client_msg_id` | missing on legacy rows → synthesized `legacy:<id>` (unique, dedupe-safe) |
| `ts` / `created_at` | `messages.created_at` epoch ms; `seq` assigned per conversation by (`ts`, `id`) order at migration | DO assigns seq for new messages |
| `reply_to{}` snapshot, `forwarded_from` (input) | `reply_to_id`/`forwarded_from_id` when resolvable; snapshot kept in `payload_json` | |
| `reactions{}` | `message_reactions` rows | |
| `read`, `read_at`, `delivered`, `delivered_at` | participant `last_read_seq`/`last_delivered_seq` watermarks (max seq per user) | per-message flags dropped after watermark derivation |
| `deleted`, `deleted_at` | `deleted_for_all_at` | `hidden_for[]` → participant `cleared_before_seq` |
| `edited_at`, `edit_count` | `edited_at`; count → `payload_json` | |
| `starred_by[]`, `safety_warning_codes`, `safety_warnings`, `auto_reply`, `listing_id` | `payload_json` interim; stars/safety → phase 4 tables if kept | |

## categories (no Mongo collection) → `categories` + `countries`

Categories live in backend code/catalog data, not a Mongo collection
(0 `db.categories` writes; listings store category **slugs**). Phase 2
seeds `categories` per country from that catalog: slug → `slug`,
localized names → `name_ar`/`name_en`, parent slug → `parent_id`,
ordering → `sort_order`, custom-field definitions → `attrs_schema_json`.
`countries` seeds from the country catalog (`code`, names,
`currency_code`, `phone_code`). Listing migration depends on this seed
existing first (slug→id lookup above).

## locations (node docs) → `locations`

| Mongo field | D1 target | Note |
|---|---|---|
| `_id` (slug-like `<cc>-…` or GeoNames id) | `locations.id` | |
| `country` | `locations.country_code` | |
| `parent_id`, `path_ids[]`, `depth` | `parent_id`; path/depth recomputed, not stored | |
| `level` (country/adm1/adm2/adm3/city/district) | `locations.level`; `level='country'` rows → `countries`, not `locations` | 0001 CHECK excludes 'country' |
| `name`, `name_ar`, `name_en`, `name_short_ar`, `names{lang}` | `name_ar`, `name_en`; other languages → phase 2 i18n table or `slug`-keyed JSON (decision at phase 2 gate) | |
| `kind`, `aliases[]`, `population`, `source`, `feature_class/code`, `admin1..4`, `needs_parent`, `admin_edited`, `merged_into` | no 0001 column: aliases/population needed for search/resolve — **phase 2 must add columns or a `location_aliases` table before locations routes exit phase 2**; rest import-provenance, droppable after seed verification | flagged gap, not silently dropped |
| `lat`, `lng` | `locations.lat/lng` | |
| `active` | `is_active` 0/1 | `slug` derived from id/name at seed |

## Known schema gaps this map exposes (for their phase gates)

1. `users`: no `trust_score`/`verified`/`referral_code` columns — phase 5
   (trust/referral) must add them or a satellite table; interim profile_json.
2. `listings`: moderation/appeal state has no columns — phase 5.
3. `locations`: `aliases`/`population`/`names{}` beyond ar/en have no home —
   phase 2 (locations browse is phase 2, so this is the nearest gap).
4. `messages`: `starred_by` has no table — phase 4 decision (keep or drop
   feature explicitly).
