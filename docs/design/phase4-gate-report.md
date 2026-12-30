# Phase 4 gate report — Shaary identity (batches 1–5)

Local simulation only. Chain: batch 1 tokens/components `8950563b`
→ batch 2 home/header/bottom-bar `9e89dcdd` → batch 3
search/category/deals/listing `d09f54ef` → batch 4
post/auth/account/chat/notifications `48a83867` → batch 5
rest + admin (this commit, branch `slice/p4-b5-rest-admin`).
No push, no PR, no merge at any step. Owner asleep throughout;
owner merges alone.

## Verdict
**Ready to move on locally. NOT live-closed.**
The identity is implemented and gated locally across every screen;
the phase cannot be called live/device-proven until the owner
merges, deploys, and the blocked visual/device checks below are
done. Merged ≠ green ≠ live ≠ device-proven — currently: green
locally only (0/5 batches merged, 0 live, 0 device-proven).

## Coverage proof (denominators)
- Web pages: **40/40** inside the identity (batch 2 home, batch 3
  search/category/deals/listing, batch 4 post/auth/profile/chat/
  notifications, batch 5 the remaining 28 incl. auctions, coins,
  compare, jobs/company, my-cars, reports, seller dashboard/
  storefront, stories/reels, static, trust, admin).
- Mobile screens: **31/31** (same split; batch 5 converted the
  remaining static light-only stylesheets to live-palette
  `makeStyles_*(palette)` so dark mode actually flips).
- Admin: `AdminPage` + **35/35** panels, tokens/fonts only, no
  re-layout (per brief).
- Whole-project census (`designSystemBatch5` test walks all of
  `frontend/src` + `mobile/src`): zero manual hex, zero gradients,
  zero rgba, zero Tailwind palette classes, zero legacy
  brand-token/logo names in use, zero UI emoji — outside the 8
  documented exceptions (token files, legacy-rejection guards,
  Google "G", chat reactions/protocol, i18n-key emoji stripped at
  render, share-text glyphs, chat-pattern SVG token values,
  internal legacy identifiers).
- Brief rules: orange fill/black text (never white on orange, no
  small orange text — `primary-text` instead), lime = add-listing,
  notify = counters only with black text, stories black, floating
  bottom bar with vertical lime add button, Readex Pro headings +
  IBM Plex Sans Arabic body, min font 11, touch ≥ 44 (checker: 0
  violations), safe-area on bars/sheets/stories/chat, skeleton/
  empty/error states distinct on the batch 3–5 surfaces, RTL/LTR
  via logical properties + `textAlign: auto` where touched.
- No payments anywhere: no wallet/paid surface in any batch;
  earned-only referral coins preserved (inviter 20, packages
  10/15/30) and asserted wallet-free on coins screens.

## Gate numbers (batch 5 head, cumulative)
- Web tests **85/85 suites, 669/669**; production build exit 0.
- Design tokens 0 problems (identity 55, shadcn 18×2, mobile
  40×2, contrast 30/30 ≥ floors).
- i18n guard pass; mobile sync PASS 1993/1993 keys × 5 languages.
- Mobile parse 465/465; contract tests 22/25 (3 pre-existing
  failures identical on batch-4 base: maestro parity, mobile
  audit, no-payments maestro flows).
- Workers relevant (admin/theme) 14/14; typecheck blocked (no deps).
- Secrets 0/2096 files; touch 0 violations; a11y 13 pre-existing
  (unchanged); `git diff --check` clean.
- Screenshots: specimen sheets for batches 1–5 under
  `docs/design/screenshots/batch-{1..5}/` (before/after, 360px,
  light/dark, RTL; batch 2 also LTR + desktop 1280 specimen).

## Blocked — owner / device / live (exact blockers)
1. **Merge + deploy (owner):** 5 local batch commits held in order;
   nothing is merged or live. Live still serves the pre-identity
   build (Phase 1 deploy blocker also still open upstream).
2. **Real captures (environment):** browser 360/390/1280 light/dark
   RTL/LTR and mobile device/emulator shots blocked in this
   environment (Chromium headless policy, Playwright download
   blocked, no emulator). Specimen sheets are rendered evidence,
   not captures. Capture on CI/device before merge.
3. **Device proof:** two-real-device visual check, keyboard/
   bottom-bar behaviour, mobile fonts on device, Metro/Expo export
   (mobile deps not installed in worktrees) — none claimed.
4. **Owner design decisions:** final premium category-icon set
   approval; Phosphor vs premium-vector (Lucide behind the unified
   wrapper is the recorded interim); featured-badge free/fair/
   declared criterion; desktop-web derivation (batch 2); mobile
   blur dependency (`expo-blur` vs solid fallback); mobile Google
   official multicolor asset.
5. **Production data:** stored `admin_controls` legacy theme values
   are rejected at read/write by guards, but physical cleanup needs
   production access (owner).
6. **Pre-existing failures carried, not introduced:** mobile
   contract 3/25, a11y labels 13, workers typecheck unrun here.

## Recommendation
Owner reviews batch specimens + this gate, decides items 4, then
merges batches 1–5 in order (each on current main, no stacking —
rebase/merge-simulate per slice as per workflow), deploys, and
runs the capture/device checks (items 2–3) before Phase 4 is
declared live-closed. Locally, Phase 5 work may proceed on top of
this chain without waiting for the live gate, per the owner's
deferred-blocker rule.
