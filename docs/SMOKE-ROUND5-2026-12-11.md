# Smoke round 5 — 2026-12-11 (128 → 163 checks)

`tools/smoke_local.py` boots the real FastAPI app in-process
(TestClient + mongomock-motor). Run:
`~/workspace/.tools/alhraj-venv/bin/python tools/smoke_local.py`

- Before: **128/128 passed**. After: **163/163 passed** (+35 checks).
- Scope: points earn/grant flows, offers, chat/messages, reels,
  stories, verification tiers.
- **Defects found: 8 real ones, all fixed root-cause** in
  `backend/server.py`, with regressions in
  `backend/tests/test_smoke_round5_regressions.py` (7 tests).
- First run of the new checks: 154/163 — the 9 failures were the
  8 defects below (cross-country referral cascaded into 2 checks).
- Harness note: rounds 4–5 register ~25 users from one IP inside a
  minute, so the harness raises `RATE_LIMIT_AUTH`/`RATE_LIMIT_LISTINGS`
  locally via env (production defaults unchanged).

## Defects found and fixed

1. **Cross-country referral minted coins across the market wall.**
   Register validated only that the referral code exists, so an EG
   signup with an SA inviter's code paid the SA inviter 25 coins on
   email verification — while the leaderboard already refused to mix
   markets. Fix: attribution only when inviter and invitee share a
   country; a foreign code attributes nobody (registration itself
   still succeeds).
2. **Share-open rewards minted without bound.** `POST
   /shares/{id}/open` is anonymous and `visitor_id` is client-chosen,
   so rotating it paid the sharer 2 coins per request forever (31
   rotated opens = 62 coins in the harness, still counting; the
   self-open guard only fires for a logged-in sharer). Fix: an
   atomic per-sharer daily cap (`SHARE_REWARD_DAILY_CAP = 20`
   rewarded opens/UTC day, counter collection + unique index,
   guarded `$inc` claim); past the cap the open is recorded but
   `qualified: false, reason: "daily_cap"`.
3. **Grant/spend idempotency-key mismatch silently succeeded.**
   Replaying an admin grant key with amount 5,000 instead of 50
   returned `duplicate: true` — the admin believed 5,000 was
   granted. Same for `/coins/spend`. Fix mirrors the round-4 boost
   rule: same key + different amount/purpose → 409.
4. **Offers bypassed blocks.** A blocked buyer could still create
   (and notify) an offer to the seller who blocked them, revise it,
   and the seller could accept mid-block. Fix: `_block_between`
   check on offer create (after the idempotent-replay read) and on
   decide (after closed-offer refusal) → 403 both ways; unblocking
   restores the negotiation.
5. **Chat send key reuse + conversation phone leak.** Reusing a
   `client_message_id` for a different text/receiver silently
   returned the original message (sender believes it delivered);
   now 409 like offers. Separately, `GET /chat/conversations`
   projected `phone_full`, handing every chat partner the other's
   account number even for `show_phone=False` listings; the field
   is no longer projected (no client read it).
6. **Mobile message reports always 422ed, and were abusable.**
   Mobile sends only `{reason}` (target is in the path) but
   `ReportIn` required `target_type`/`target_id`, so every mobile
   message report failed validation. The endpoint also accepted
   self-reports, empty reasons, and unlimited duplicates — each
   duplicate inflated the sender's open-report trust penalty via
   `reported_user_id`. Fix: target fields optional in `ReportIn`
   (`POST /reports` still validates them), and the message endpoint
   mirrors round 4: reason 2–500, self-report 400, one open report
   per reporter/message (idempotent duplicate), `country_code`
   stamped.
7. **Story feed ignored blocks.** `GET /listings/stories` showed a
   blocked seller's stories to the signed-in viewer who blocked
   them (search/detail hide them since round 4) and marked the
   response shared-cacheable. Fix: viewer block list excludes
   `user_id` and the response becomes `private, no-cache`;
   anonymous feed unchanged.

(Defect 5 is two fixes in one check, hence 8 defects / 7 items.)

## Coverage added (35 checks)

- **Earn/grant (10):** referral code → pending (no pay) → invitee
  email-verify pays 25 once, token replay 400; bogus and
  cross-country codes earn nothing; referral link open tracked,
  bogus 404; share create idempotent + EG user cannot share an SA
  listing; share open pays 2 once, duplicate/self pay 0;
  visitor-rotation daily cap; grant once/mismatch 409/unknown
  404/negative 422; spend mismatch 409.
- **Offers (6):** setup; create pending, client-id replay,
  mismatch 409, seller-only list, `mine` by role, third party
  empty; revise in place, self/zero/negative/nonexistent/
  cross-country refused; counter flow with role gates, accept
  counter at counter amount, closed immutable, action replay
  idempotent; reject closes, expired decide 409 + shown expired;
  block freezes create+decide, unblock restores.
- **Chat (8):** setup; send + replay one message, key mismatch
  409, unread=1, no phone leak; self/empty/too-long/unknown/
  bad-listing/cross-country refused; receiver read marks
  read/unread 0, third party 403; reply snapshot + foreign reply
  404; reaction replace/toggle-off, third party 403; message
  report `{reason}` dedupe + self/empty/third-party refusal;
  delete-for-me self-only, delete-own tombstone.
- **Stories/reels (6):** story create with video; feed SA-only +
  category filter + format normalized; no-video and
  general-category stories refused; reel (standard + video) in the
  SA reels source (`GET /listings`, videos kept — what ReelsPage
  reads), absent from story feed and EG; explicit standard +
  legacy `is_story` never resurrects; blocked seller hidden
  authed, anonymous unaffected.
- **Verification tiers (5):** fresh account tier `none`, trust
  `new`/no badge, `/verify/phone` coarse with no identity leak;
  phone code wrong 400 → correct (Twilio stubbed) → `contact`
  tier, cross-country start 409; admin identity → `identity`
  tier, trust earned criteria, welcome bonus +10 once (non-admin
  403, replay 409); expired identity drops to `contact` on
  verification block, phone lookup, and trust; revoke clears
  identity, unknown user 404.

## Verification

- `tools/smoke_local.py`: **163/163 passed**.
- `pytest backend/tests/test_smoke_round5_regressions.py
  test_smoke_round4_regressions.py test_phase7_economy_logic.py`:
  **18 passed** (phase-7 fake DB gained the new
  `share_reward_caps` collection).
- Related suites (admin reports, verify-phone, chat hub, trust
  lifecycle, re-verification, reports centre): 40 passed,
  9 skipped; `test_iter20_chat_ws.py` 4 failures are live-server
  tests against an external `BASE_URL` (404), unrelated to this
  change.
