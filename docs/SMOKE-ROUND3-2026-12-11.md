# Smoke round 3 — 2026-12-11 (74 → 97 checks)

`tools/smoke_local.py` boots the real FastAPI app in-process
(TestClient + mongomock-motor). Run:
`~/workspace/.tools/alhraj-venv/bin/python tools/smoke_local.py`

- Before: **74/74 passed** (~25 s).
- After: **97/97 passed** (~40 s; +23 checks, three extra bcrypt
  registrations and notification polling account for the delta).
- **Defects found: none.** No backend code was changed
  (`backend/server.py` untouched), so
  `backend/tests/test_smoke_local_regressions.py` gained no new
  regression test this round.
- Harness determinism: the harness now sets
  `BACKGROUND_WORKER_MODE=off` and a local `CRON_SECRET`, so the
  in-process digest scheduler / smart-notification worker cannot
  race the claim assertions. The scheduler and sweeps are exercised
  directly instead (below).

## Checks added per area

### 1. Notifications language (+4)
Real flow each time: moderation hold on → create listing (pending)
→ hold off → admin approve (awaited templated notification) →
`GET /api/notifications`.

- Default Arabic approval notification (`language: ar`, Arabic title).
- `PUT /api/users/me {language:"en"}` accepted; `{language:"xx"}`
  rejected 422.
- After the switch, the next approval notification is English
  (`language: en`, "Your listing was approved").
- After a second switch to Urdu, the next is Urdu
  (`language: ur`). The in-app record carries the same title/body
  handed to the push path.

### 2. Saved-search alerts (+6)
- Save the same unique-token search as: SA saver (alerts on), EG
  saver, SA user with `alerts_enabled:false`, and the SA seller.
- Seller publishes a matching listing → SA saver gets exactly one
  `saved_search_match` alert naming the query (publish hook,
  polled).
- Country isolation: EG saver gets no alert for the SA listing.
- Preference/ownership: alerts-off user and the listing owner get
  no alert.
- Duplicate safety: admin re-approve returns `updated: 0`, and a
  direct re-dispatch (hook/sweep retry) reports
  `sent: 0, duplicates: 1`; the saver still has exactly one alert
  (unique `(user_id, dedupe_key)` index).
- Non-matching publish: dispatch matches 0, alerts nobody.

### 3. Car file — ملف سيارتي (+8)
- Create car with distinctive plate/VIN, registration expiring in
  10 d, insurance expired 5 d ago, inspection valid, next service
  in 5 d → owner view shows plate/VIN, document reminders
  (expiring/expired) and inspection `valid`.
- Add service record (cost + receipt URL, 81,000 km) and a minor
  accident record → summary counts (2 records / 1 service /
  1 accident), odometer advances to 81,000 and never backwards.
- Expiry sweep (`sweep_car_document_reminders` with the real
  `_send_user_notification`): sends exactly 2 Arabic notifications
  (استمارة + تأمين labels localized).
- Second sweep sends 0; still exactly 2 notifications.
- Share enabled → public report (no auth, token) contains the
  service record and `owner_reported: true`, and strips plate,
  VIN, record cost and receipt URL from the payload text.
- Wrong token → 404; disabling share revokes the old token → 404.
- Sell-in-one-tap: `sell-draft` returns a prefilled draft
  (brand/model/year title, `car_file_id` in custom fields, no
  plate/VIN anywhere in the response) and the draft resumes via
  the listing-drafts API.
- Country isolation: an EG user gets 404; the owner after
  switching account country to EG gets 404; switching back to SA
  restores 200.

### 4. Daily digest claim (+5)
- Secret: missing header, wrong header, and correct secret passed
  as `?secret=` query param all → 403 (header-only).
- Correct `X-Cron-Secret` run: claim taken, sends once per seller
  with an active listing (3/3, 0 failed). Only the mail transport
  (`resend.Emails.send`) is stubbed to capture payloads; claim,
  seller selection, localization and the send loop are real.
  Captured subjects prove per-seller language (Arabic
  «ملخصك اليومي» and Urdu «روزانہ خلاصہ» for the ur-preference
  seller from area 1).
- Second cron run same day: `already_sent_today: true`, `sent: 0`,
  captured mail count unchanged — no double-send.
- Scheduler (`daily_digest_scheduler`, injected clock/runner, due
  hour reached): claims and runs exactly once across 3 ticks; a
  direct second claim for that day returns False; release +
  re-claim works.
- Scheduler before the due hour: no run and no claim taken
  (a direct claim for that day still succeeds afterwards).

## Verification besides the harness

- `pytest backend/tests/test_smoke_local_regressions.py
  backend/tests/test_car_files.py backend/tests/test_alert_dispatch.py
  backend/tests/test_security_ops.py
  backend/tests/test_phase5_communication_notifications.py`
  → **53 passed**.
- `tools/check_wiring.py` → passed (0 broken client calls).
- `tools/check_i18n_guard.py` → passed (no UI strings touched).

## Honest limits

- mongomock-motor, not real Mongo: unique/partial index and
  upsert-race semantics are exercised only as far as mongomock
  models them; the digest claim and notification dedupe rely on
  those indexes in production. Claims are tested sequentially,
  not as a true parallel race.
- No real push: no device tokens exist in-process, so push
  delivery is unproven; the persisted in-app notification (same
  title/body passed to push) is what is asserted. Notification
  preference (`watchlist`) gating of push specifically is
  therefore not observable here; `alerts_enabled:false` is.
- No real email: the Resend transport is stubbed to capture
  payloads (disclosed above); subject/body construction,
  localization and per-seller fan-out are real, delivery is not.
- Saved-search fan-out cap (200/listing) is not exercised —
  it would need 201 accounts; the alerts-off preference is.
- Background workers are off in the harness, so the periodic
  smart-worker invocation itself is not covered; the sweep
  functions it calls are invoked directly with the real notify
  path, and the digest scheduler is driven with an injected
  clock/runner on future dates (2099) to avoid colliding with
  today's real claim.
