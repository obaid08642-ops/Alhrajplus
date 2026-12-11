# Competitor-gap batch 4 — Slice A backend contract (for Slice B web / Slice C mobile)

Backend trust core: pre-publish risk score, duplicate-photo detection,
mandatory defect disclosure + identifier fields, safe-meeting viewings.
Pure logic: `backend/trust_core.py`; endpoints/integration:
`backend/server.py` (batch4 section). Owner rules hold throughout:
no payments/escrow/cash wallet, free unlimited listings, declared
signals are labelled **declared, never verified**, and no number is
shown below its sample gate.

## 1. Risk score

### `POST /api/listings/risk-preview` (auth, `private, no-store`, bucket `risk_preview` 60/min)

Request (all optional except as noted; mirrors quality-score input):

```json
{
  "title": "…", "description": "…", "price": 40000,
  "category": "cars", "subcategory": "cars_used", "city": "الرياض",
  "images": ["https://res.cloudinary.com/…"],
  "post_type": "offer", "country_code": "SA",
  "defects_declaration": {"status": "none_declared", "items": []},
  "imei": "490154203237518", "vin": "1HGCM82633A004352",
  "listing_id": null
}
```

- `country_code` must equal the account's active country (409 otherwise).
- `listing_id`: pass when previewing an edit of an own listing (excluded
  from duplicate/repeat signals); foreign/unknown id → 404.
- Unknown category/subcategory, invalid IMEI/VIN, invalid declaration → 422.

Response:

```json
{
  "score": 50, "level": "medium",
  "reasons": [{"code": "price_far_below_market"},
              {"code": "missing_defect_disclosure"}],
  "routes_to_review": false,
  "same_seller_photo_reuse": false,
  "price_percentile": { … } ,
  "disclosure": {"required": true, "answered": false, "status": null},
  "country_code": "SA", "category": "cars", "subcategory": "cars_used"
}
```

- `level`: `low` (<35) · `medium` (35–59) · `high` (≥60).
- `routes_to_review: true` ⇔ level high ⇔ publishing now will land in
  moderation `pending` with flags `risk_high`, `risk:<code>`. It is
  **never** a rejection or ban; the seller can fix signals and republish,
  or wait for admin review (existing approve/reject/appeal flow).
- Reason codes only — **no per-signal weights are ever returned**.
  Slice B/C must not invent point values per reason in copy.

Reason codes (stable enum):

| code | meaning (Arabic source) |
|---|---|
| `price_far_below_market` | السعر أقل بكثير من أسعار مشابهات السوق |
| `price_below_market` | السعر أقل من أسعار مشابهات السوق |
| `duplicate_photo_other_seller` | صورة مستخدمة في إعلان بائع آخر |
| `duplicate_identifier_other_seller` | رقم IMEI/هيكل مُعلن في إعلان بائع آخر |
| `new_account_high_value` | حساب جديد في فئة عالية القيمة |
| `contact_in_description` | بيانات تواصل داخل الوصف |
| `repeated_identical_listings` | إعلانات متطابقة مكررة |
| `missing_defect_disclosure` | لم تُجب عن سؤال العيوب |
| `reused_photo_within_listing` | نفس الصورة مكررة داخل الإعلان |

Signals (server-observed only): price vs comparable median (only when
the 8-sample gate below is met), duplicate/reused photos (§2),
brand-new account (<7 days or zero prior approved listings in-market)
in a high-value category (`cars, realestate, phones, electronics,
equipment, business`), phone/WhatsApp patterns in the description,
≥2 own live listings with the same normalized title in-market,
missing mandatory disclosure (§3), IMEI/VIN hash already declared by
another seller in-market.

### Create / edit integration

- `POST /api/listings` response adds `risk_summary`
  (`{score, level, reasons[], routes_to_review, same_seller_photo_reuse}`)
  and `price_percentile` (block or `null`).
- Risk is recomputed on content edits (title/description/price/images/
  category/subcategory/custom_fields/declaration/identifiers). A newly
  high score holds the listing `pending`; a falling score never
  auto-approves a held listing.
- Owner card (`GET /api/listings/me/mine`) adds `risk_score`,
  `risk_level`, `risk_reasons` (`[{code}]`), `defects_declaration`,
  `disclosure_incomplete`, `identifiers` (masked public block).
- Public surfaces never carry `risk_*`, `media_hashes`,
  `media_hash_bands`, identifier hashes, or `duplicate_photo_of`
  (scrubbed in `_strip_auction_secrets` + `_public_feed_scrub`).
- Admin: `GET /api/admin/listings?flag_kind=risk` returns high
  (flagged) **and** medium (`risk_level`) listings; the admin listing
  view carries the stored risk fields. Pending queue unchanged.

### Price percentile block («أقل X% من مشابهات مدينتك»)

Present only when ≥8 comparables (per-seller capped at 3) exist on the
valuation ladder `city_subcategory → country_subcategory →
country_category` (same comparable law + honesty gate as valuation).
Below the gate the block is `null` — Slice B/C must render nothing,
never an estimate.

```json
{
  "percentile": 10.0,          // mid-rank percentile of this price
  "cheaper_than_pct": 90.0,    // share of comparables priced higher
  "below_median_pct": 55.6,    // % under the comparable median (0 if ≥)
  "median": 90000, "samples": 12, "scope": "city_subcategory",
  "warning": true,             // price ≤ 60% of median → warning style
  "computed_at": "2026-12-11T…Z"
}
```

- Detail payload (`GET /api/listings/{id}` and by-slug) carries it as
  `price_percentile` (snapshot from create/edit; label with
  `samples` + `scope` + `computed_at` age in UI copy).
- Suggested Arabic copy: «أقل من {cheaper_than_pct}٪ من مشابهات
  {مدينتك|دولتك}» for `city_*`/`country_*` scopes; when `warning`,
  add «سعر أقل بكثير من السوق — تحقق جيدًا قبل أي تحويل».

## 2. Duplicate-photo detection

- On create/edit/preview, up to 10 photos (6 in preview) are
  fingerprinted: **dHash + aHash via Pillow** (already a pinned
  runtime dependency) over fetched bytes, plus a normalized-URL
  fingerprint.
- Bytes are fetched **only** from `res.cloudinary.com` (https, no
  redirects, image content-type, 3 MB cap, 5 s timeout) — the server
  never fetches an arbitrary seller-supplied URL (SSRF law). Photos on
  other hosts get `status: "url_only"`: exact-URL reuse by another
  seller is still detected; perceptual near-duplicates are not
  (documented limitation).
- Stored on the listing (private): `media_hashes`
  `[{url_hash, dhash, ahash, status}]`, `media_hash_bands` (LSH band
  keys for candidate lookup), `duplicate_photo_of` (other sellers'
  listing ids, admin/owner-internal only — never returned to the
  seller in summaries).
- Near-duplicate = dHash Hamming distance ≤ 6, same market only
  (total country isolation). Same-seller reuse is reported as
  `same_seller_photo_reuse: true` and **not** penalized.
- Backfill for existing listings: `tools/backfill_media_hashes.py`
  (dry-run default; `--apply`, `--limit`, `--country`, `--force`).

## 3. Mandatory defect disclosure + identifiers

### Disclosure

Required before publishing an **offer** in: `cars` vehicle
subcategories (`cars_used, cars_new, motorcycles, boats, trucks,
tuk_tuk, damaged_scrap, classic_cars, caravans_trailers` — not
parts/accessories/plates/rental/services), `phones` device
subcategories (`smartphones, tablets, smart_watches`), and all
`electronics`. Request posts never owe it.

Create/edit field:

```json
"defects_declaration": {
  "status": "none_declared" | "has_defects",
  "items": [{"code": "body_damage", "note": "خدش بسيط في الباب"}]
}
```

- Missing on create → **422** `defects_declaration: يجب الإجابة عن
  سؤال العيوب قبل النشر…`. `has_defects` needs ≥1 item;
  `none_declared` must have none; max 10 items; note ≤300 chars,
  required for `other`; contact details in notes are masked at
  storage (notes are public on detail).
- Defect codes: `accident_damage, engine_issue, gearbox_issue,
  mechanical_issue, electrical_issue, body_damage, screen_damage,
  battery_issue, water_damage, repaired_before, missing_parts,
  not_working, other`.
- Legacy listings are grandfathered: unrelated edits pass, flagged
  `disclosure_incomplete: true`. Moving **into** a required
  category/subcategory without answering → 422. Clearing an answered
  declaration (explicit `null`) → 422.
- Detail payload `disclosure` block:
  `{required, status: none_declared|has_defects|not_declared|
  not_required, items[], declared_by_seller, verified: false,
  declared_at}`. UI must label it seller-declared («إفصاح البائع —
  غير موثّق من المنصة»); `not_declared` = legacy, show «لم يُفصح
  البائع عن العيوب» rather than hiding the section.

### Identifiers (all seller-declared, `verified: false` always)

- `imei` (top-level, phones): optional; if supplied must be 15 digits
  with valid Luhn check digit (Arabic-Indic digits accepted) else 422.
- `vin` (top-level, or legacy `custom_fields.vin` for cars): optional;
  if supplied must be 17 chars from the VIN alphabet (no I/O/Q) else
  422. Check digit not enforced (not mandatory on Gulf/Egypt chassis).
- **The full value is never stored.** Stored record is
  `{masked, hash, source: "seller_declared", verified: false}`;
  `custom_fields.vin` is rewritten to the masked form so spec rows /
  search blobs can never leak it. Legacy full VINs are masked on
  detail read and rewritten masked on next edit.
- Detail/owner `identifiers` block:
  `{"imei": {"masked": "49•••••••••••18", "source":
  "seller_declared", "verified": false}, "vin": {…}}` — only kinds
  actually declared. UI copy: «رقم IMEI (مُدخل من البائع)» /
  «رقم الهيكل (مُدخل من البائع)».
- Edit: sending a new `imei`/`vin` replaces; explicit `null` clears.
- Drafts: `defects_declaration` autosaves with the draft payload;
  `imei`/`vin` are **publish-time only** (never persisted in a draft)
  — send them (and optionally a declaration override) in the
  `POST /api/users/me/listing-drafts/{id}/publish` body.
- Permit/licence: existing SA FAL rule unchanged
  (`agent_license` required for SA real-estate agents/developers).
  `agent_license` (other markets) and AE `trakheesi_permit` are now
  format-validated when supplied (4–30 alphanumerics) and displayed
  via the existing `re_license` block as advertiser-declared,
  unverified. No registry verification exists for any permit type.

## 4. Safe-meeting viewings

All endpoints auth + `private, no-store`, active-country isolated,
bucket `viewings` 30/min (GETs `private_read`). No payments anywhere.
Blocks refuse outright (403 on propose; the other party's viewings
disappear from `mine`/detail). Notification mutes are honoured by the
existing notification gate.

| endpoint | who | notes |
|---|---|---|
| `POST /api/viewings` | buyer | propose (below) |
| `GET /api/viewings/mine?status=&country_code=&limit=` | either | active market only |
| `GET /api/viewings/{id}` | party | third party / cross-country → 404 |
| `POST /api/viewings/{id}/respond` `{action: accept\|decline}` | seller (counterparty) | only while `proposed`, before the time |
| `POST /api/viewings/{id}/cancel` | either | `proposed`/`accepted`, before the time |
| `POST /api/viewings/{id}/complete` | either | `accepted`, after the time |
| `POST /api/viewings/{id}/report-no-show` `{note?}` | either | `accepted`, after the time, ≤7 days; once per party |
| `GET /api/viewings/safety-tips?country_code=` | auth | tips payload (below) |

Propose body:

```json
{
  "listing_id": "…", "proposed_at": "2026-12-12T15:00:00Z",
  "place_name": "مواقف مول الرياض بارك", "note": "…",
  "conversation_id": null, "country_code": "SA"
}
```

- Listing must be public in the buyer's active market (404 otherwise);
  own listing → 422. `proposed_at` must be ≥30 min and ≤30 days ahead.
- `place_name` is a **public-place name only** (3–120 chars); contact
  details in it → 422; contact details in `note` are masked. No home
  address is required or stored. `conversation_id`, if sent, must be
  the pair conversation id (`<id1>_<id2>` sorted) else 422; the stored
  row always carries the derived pair id.
- Anti-spam: ≤10 proposals/day/proposer/market (429), ≤1 pending
  proposal per buyer+listing (409).
- Statuses: `proposed, accepted, declined, cancelled, expired,
  completed, no_show_reported`. Illegal transitions → 409
  `viewing_<code>` (`proposer_cannot_respond, not_proposed,
  not_cancellable, not_accepted, not_yet_due, already_passed,
  report_window_closed, state_changed`).
- Viewing view: `{id, listing_id, listing_title, conversation_id,
  country_code, buyer_id, seller_id, proposer_id, is_proposer, role,
  proposed_at, place_name, note, status, history[{action,by,at}],
  no_show_reported_by[], created_at, updated_at,
  safety: {safety_url: "/safety", tip_codes[]}}`.
- Notifications (existing system, templates `viewing_proposed /
  accepted / declined / cancelled / completed / reminder`, all six
  languages): counterparty on propose/respond/cancel/complete; both
  parties reminded at T-24h and T-2h by the smart-notifications
  worker (once each, dedupe-keyed); stale proposals expire in the
  same sweep.
- No-show: creates a report in the **existing closed report loop**
  (`target_type: "user"`, category `safety`, reporter sees
  timeline/SLA via `GET /api/reports/mine`); response adds
  `report: {id, status: "received", severity, sla_due_at}`. No public
  score is created or shown.
- Safety tips: `{country_code, safety_url: "/safety", tips:
  [{code, text_ar}]}` with codes `meet_public_place,
  bring_companion, inspect_before_paying, no_advance_transfer,
  keep_chat_in_app, verify_documents, share_meeting_details,
  trust_your_instinct`.

## 5. i18n keys Slice B/C will need (Arabic source)

Risk: `risk_title` «فحص الثقة قبل النشر», `risk_level_low` «منخفضة»,
`risk_level_medium` «متوسطة», `risk_level_high` «عالية — سيُراجع
إعلانك قبل النشر», one key per reason code from the table in §1
(`risk_reason_<code>`), `risk_review_note` «الإعلانات عالية
المخاطر تُراجع يدويًا قبل النشر — عدّل النقاط أعلاه لتسريع النشر».

Disclosure: `disclosure_title` «الإفصاح عن العيوب»,
`disclosure_none` «لا عيوب مُعلنة», `disclosure_has` «يوجد عيوب
مُعلنة», `disclosure_required_error` «يجب الإجابة عن سؤال العيوب
قبل النشر», `disclosure_declared_note` «إفصاح البائع — غير موثّق
من المنصة», `disclosure_not_declared` «لم يُفصح البائع عن العيوب»,
one key per defect code (`defect_<code>`): حادث سابق / مشكلة في
المحرك / مشكلة في القير / عطل ميكانيكي / عطل كهربائي / ضرر في
الهيكل / كسر أو خدش في الشاشة / مشكلة في البطارية / ضرر ماء /
سبق إصلاحه / قطع مفقودة / لا يعمل / عيب آخر.

Identifiers: `imei_label` «رقم IMEI (مُدخل من البائع)»,
`vin_label` «رقم الهيكل/الشاسيه (مُدخل من البائع)»,
`identifier_unverified` «غير موثّق من المنصة».

Percentile: `price_percentile_badge` «أقل من {pct}٪ من مشابهات
{scope}», `price_percentile_warning` «سعر أقل بكثير من السوق —
تحقق جيدًا قبل أي تحويل», `price_percentile_samples` «بناءً على
{samples} إعلانًا مشابهًا».

Viewings: `viewing_title` «موعد معاينة آمن», `viewing_propose`
«اقترح موعد معاينة», `viewing_place` «مكان عام للمقابلة»,
`viewing_place_hint` «اسم مكان عام فقط — لا تكتب عنوان منزلك»,
`viewing_accept` «قبول», `viewing_decline` «رفض», `viewing_cancel`
«إلغاء الموعد», `viewing_complete` «تمت المعاينة»,
`viewing_no_show` «لم يحضر الطرف الآخر», status labels
`viewing_status_<status>`, one key per safety tip code
(`safety_tip_<code>`, Arabic source in `trust_core.safety_tips_payload`).

## 6. Indexes / storage

- `listings`: `dup_photo_url (country_code, media_hashes.url_hash)`,
  `dup_photo_dhash (country_code, media_hashes.dhash)`,
  `dup_photo_bands (country_code, media_hash_bands)`,
  `dup_imei / dup_vin (country_code, identifiers.<kind>.hash)` sparse,
  `admin_risk_queue (risk_level, created_at)`.
- `viewing_appointments` (new collection): unique `id`,
  `(buyer_id, country_code, proposed_at)`,
  `(seller_id, country_code, proposed_at)`,
  `(status, proposed_at)` reminder sweep,
  `(proposer_id, country_code, created_at)` daily cap.
