# Batch 5 identity report — rest of screens + admin (final batch)

Local only: branch `slice/p4-b5-rest-admin`, worktree
`Alhrajplus-p4-b5`, base `48a83867` (batch 4). No push, no PR, no
merge. Owner asleep; nothing requiring owner/device approval is
claimed approved. Merged ≠ green ≠ live ≠ device-proven: this batch
is locally implemented and locally gated only.

Scope: every remaining screen — web `frontend/src/pages/*` (40/40
inventoried), mobile `mobile/src/screens/*` (31/31), admin
`AdminPage` + `components/admin/*` (35/35, tokens/fonts only, no
re-layout) — plus the whole-project sweep over all of
`frontend/src` and `mobile/src` (auctions, offers, stories on black,
stores, seller dashboard/storefront, compare, jobs, my-cars, reports,
coins, trust, workflow, adjacent, static pages, calls, AI assistant,
and every supporting component). Earned-only coins preserved; no
wallet surface anywhere (asserted by test).

## Implemented

### Whole-project sweep (asserted by `designSystemBatch5`, 7 tests)
- Web: 485 Tailwind palette classes + 231 white/black utilities +
  27 arbitrary-hex classes + 16 gradient classes (with their
  from/via/to stops) + quoted hex/rgba converted semantically to
  identity token variables. Solid fills pair with their `on-*`
  token (black on orange/lime/notify, never white on orange);
  small orange text became `primary-text`. Call surfaces
  (voice/video) are solid brand-black with media-overlay scrims —
  no radial/linear gradients anywhere in the project.
- Mobile: 729 hex + 132 rgba literals converted to palette tokens
  by property semantics (white bg → surface, white text/icon →
  onMedia, translucent white → new `onMediaSoft`, dark rgba →
  mediaOverlay, semantic tints → new `dangerBg/successBg/
  warningBg`). 63 files' static `StyleSheet.create` became
  `makeStyles_*(palette)` with the live light/dark palette injected
  into every referencing component (170 injections);
  `safeColors.*`/`colors.*`/`theme.colors.*` inside components now
  read the live palette, so rest screens actually flip in dark mode
  instead of staying light-only. `LinearGradient` removed from
  auctions + AI assistant (solid identity fills).
- New tokens light+dark on both platforms: `danger-bg`,
  `success-bg`, `warning-bg`, `on-media-soft`, with contrast floors
  in `tools/check_design_tokens.py` (danger/success/warning on their
  tint backgrounds ≥ 4.5 in both modes).
- Emoji/glyphs: ★ ratings → Lucide `Star` (filled, warning token)
  web + mobile; ☑/☐ checkboxes → Lucide `SquareCheck`/`Square`
  (icon outside `Text`, parent checkbox keeps label/state).
  Remaining emoji is only the documented exceptions below.
- Legacy names: Splash + StaticPages now use `/logo-shaary.png`;
  the build-time logo-variant generator, `_headers`, `_routes.json`
  and `.gitignore` switched from `logo-haraj*` to `logo-shaary*`
  (verified: generates 72/320/512 from the Shaary mark). Legacy
  token names (`--brand-navy/gold/sky`, `brandNavy/Gold/Sky`) have
  zero usages left; aliases remain defined in token files only for
  stored-theme compatibility. Admin sidebar is brand-black with
  lime active tab (black text).
- Fonts/touch: every `fontSize < 11` (31 mobile) and `text-[<11px]`
  raised to 11; touch targets raised to ≥44 across the sweep —
  the 5 long-standing mobile violations (OfflineBanner 36px ×3,
  SellerS20 chips 40px ×2) are fixed, plus web admin/chat/reels
  chips and icon buttons (24+ lines). `check_touch_targets.py`:
  **0 violations** (was 5 in batches 1–4).
- Stories stay black with safe-area (web env() insets, mobile
  `useSafeAreaInsets`); auctions hero is primary-tint-bg with lime
  icon square; coins black hero + lime balance, earned-only copy,
  no purchase/wallet; compare/jobs/my-cars/reports/seller/storefront
  all on tokens with their existing skeleton/empty/error states
  preserved (inventory heuristic + spot checks in gate report).
- i18n: fixed the pre-existing mobile sync failure — 10 missing
  keys × 5 languages (batch-4 posting/chat/home keys) added from
  the web canonical translations; `test_i18n_sync.cjs` now PASS
  (1993 keys in all 5 dictionaries). No new visible copy added.

### Documented exceptions (the only non-token colors/emoji left)
1. Token definition files (`index.css`, `mobile/src/theme.js`).
2. Legacy-rejection guard lists (web/mobile `ThemeContext`) — they
   must name old hex values to refuse stored legacy themes.
3. Google "G" official brand fills in web Auth (provider guidance).
4. Chat reaction emoji (user content) + legacy stored-message emoji
   prefixes (protocol parsing compatibility).
5. Emoji inside `tr()`/`t()` i18n keys — stripped from rendered
   output by `stripStatusEmoji`; keys stay byte-identical for lookup.
6. Plain-text share payload checkbox glyphs (export text, not UI).
7. Chat pattern SVG assets carry token values as static strings
   (stroke = primary-tint value, ground = bg value; hidden in dark).
8. Internal non-visible identifiers: `harajpwa:` PWA event name,
   `harajplus:` deep-link legacy alias, bundle/package ids
   (unchanged per brief).

## Final inventory verdict
40/40 web pages, 31/31 mobile screens, 35/35 admin panels are inside
the identity; the sweep test walks **all** of `frontend/src` +
`mobile/src` (minus the exceptions above) and asserts zero manual
hex, zero gradients, zero rgba, zero palette classes, zero legacy
token/logo names, zero UI emoji, font ≥ 11, swept touch ≥ 44.
**Zero screens outside the identity** by that census. What the
census cannot prove: pixel-level layout at 360px RTL/LTR light/dark
on a real browser/device (blocked, below) and Phosphor-vs-Lucide
(owner decision, below).

## Gates (numbers with denominators)
- Web tests: **85/85 suites, 669/669 tests** (baseline 84/84,
  662/662; +1 suite / +7 tests `designSystemBatch5`).
- Web production build: exit 0 (pre-existing exhaustive-deps
  warnings only). Dependencies via local symlink to batch-2
  worktree `node_modules`, not a clean install.
- Design tokens: 0 problems; identity 55 exact, shadcn 18×2,
  mobile 40×2, contrast 30/30 checks.
- i18n: guard passed; mobile sync PASS 1993/1993 keys × 5
  languages (was FAIL 50 missing at base — fixed); web i18n
  smoke/sync tests green inside the 669.
- Mobile: Babel parse 465/465 JS/JSX files (web+mobile); contract
  tests **22/25 pass** — the 3 failures (maestro parity, mobile
  audit, no-payments maestro flows) are byte-identical pre-existing
  failures on the batch-4 base, not introduced here.
- Workers (relevant): phase5-admin + meta/theme **14/14 pass**.
  Typecheck blocked: no workers `node_modules`/tsc in this worktree.
- Secrets: 2096 files scanned, 0 findings. Touch targets: 0
  violations. a11y labels: 13 violations, identical to base
  (pre-existing, untouched `ui/primitives.js` etc.).
- `git diff --check`: clean. 206 files changed.
- Mobile Metro/Expo export: **blocked** — mobile dependencies not
  installed in this worktree (same as batches 1–4). No mobile
  build or device proof claimed.

## Screenshots
`docs/design/screenshots/batch-5/` — 1 before + 6 after specimen
sheets at 360px (auctions light/dark, stories black, coins+seller
light/dark, admin) rendered locally from exact token/geometry
values, with `generate_specimens.py` and README. Real browser
captures (360/390/1280, light/dark, RTL/LTR) and device/emulator
captures remain environment-blocked — capture on CI/device before
merge.

## Blocked / owner decisions (unchanged, not claimed)
- Final premium category-icon set approval; Phosphor vs
  premium-vector decision/package (Lucide behind the unified icon
  wrapper remains the interim, per brief deviation already recorded).
- Featured-badge free/fair/declared criterion.
- Desktop web derivation approval (batch 2); mobile blur
  dependency decision.
- Mobile Google official multicolor asset bundling.
- Real browser/device captures + two-real-device visual check.
- Production `admin_controls` cleanup; mobile Metro proof;
  workers typecheck with installed deps.
- Nothing in this batch is merged, live, or device-proven. Owner
  merges alone when he returns.
