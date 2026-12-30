# Batch 3 identity report — search, category, deals, listing detail (web + mobile)

- Worktree: `~/workspace/projects/Alhrajplus-p4-b3`
- Branch: `slice/p4-b3-search-listing`, base `9e89dcdd` (batch 2)
- Local only: **no push, no PR, no merge** (owner asleep; owner merges alone).
- Scope: `SearchAndMap` / `CategoryPage` / `ListingDetail` / `DealsPage` /
  `components/listings/*` / `TaxonomyFilters` / `LocationPicker` / map surface
  (web) and `SearchScreen` / `ListingDetailScreen` / `MapScreen` (native+web) /
  `TaxonomyFiltersMobile` (mobile), plus the directly-rendered supporting
  surfaces `ListingSpecs`, mobile `ListingCard` / `Skeleton` / `LocationPicker`
  / `PriceDisplay`.
- Note: there is no `MapLeaflet` file in the repo; the actual web map surface
  is `frontend/src/components/MapCanvas.jsx` (MapLibre/OpenFreeMap) and was
  treated as the intended surface.

## What was implemented

1. **Tokens**: added `on-danger/on-success/on-warning/on-media/media-overlay`
   (web CSS vars + mobile palette, light+dark) with contrast checks in
   `tools/check_design_tokens.py` (on-warning light corrected to white:
   5.02 vs black 3.60 on `#B45309`). Batch-1 shared components now use these
   instead of residual hex.
2. **Web color sweep**: all manual hex / gradients / Tailwind palette colors /
   emoji in scope converted semantically to identity tokens; filled semantic
   surfaces use the matching `on-*`; price is heading-font text color (no
   low-contrast orange small text); minimum font 11px; filter fields pill
   48–52 with strong border.
3. **Web search**: sticky search bar, removable active-filter chips, filters
   in a BottomSheet (all existing fields/testIDs/URL persistence kept), sort,
   grid/list toggle persisted in `localStorage["shaary_view_mode"]`, honest
   result count (`total` when the API returns it, otherwise loaded count with
   `+` while more pages exist), card-shaped skeleton, explicit `ErrorState`
   with retry (never rendered as empty), `EmptyState` zero-result recovery.
4. **Web category**: sticky in-category search (routes to
   `/search?category&sub&q`), subcategory chips 44, BottomSheet filters
   (taxonomy + price/sort/period/location), grid/list persisted, skeleton,
   error/empty states.
5. **Web deals**: gradients/emerald removed, solid primary hero, result
   count, client-side sort over loaded deals only (discount/savings/price —
   no invented API), grid/list persisted, skeleton, error with real retry,
   empty state.
6. **Web listing detail**: full-bleed gallery (mobile) with `n / total`
   counter and 44 prev/next, price → title → place order, specs card,
   seller/verification, safety, similar, sticky chat/call/WhatsApp bar
   replacing the bottom bar (safe-area, hides above keyboard via
   `visualViewport`), optimistic favorite with rollback + error toast,
   content-shaped skeleton, explicit error with retry. Emoji removed from
   toast strings (new keys translated).
7. **Web listing card**: `layout="grid"|"list"`, price/title/place order,
   black/white featured badge, optimistic favorite with rollback, guest
   routed to login instead of a dead button.
8. **Mobile search**: real light/dark palette styles (legacy light-only
   `safeColors` removed), filters as bottom sheet (handle, radius 28,
   safe-area, keyboard-avoiding), grid/list persisted in AsyncStorage
   (`shaary_view_mode`), honest count (loaded + `+` while more), card
   skeleton, explicit error state separate from empty, chips/fields 44+.
9. **Mobile listing detail**: all hex → palette, image counter, price →
   title → place, skeleton/error states, black/white featured badge, notify
   heart, WhatsApp on `success` token, sticky CTA with safe-area (tab bar
   already hidden on this screen), badge icon is a vector shield (data icon
   could be emoji).
10. **Mobile maps**: palette-driven styles and pins/clusters (primary /
    on-primary / surface halo), search pill, chips/price 44+, error visually
    distinct from empty, web-export list keeps skeleton/error/empty states.
11. **Mobile taxonomy/location/skeleton/card/price**: palette light/dark,
    44+ chips/fields, pill inputs, sheet handle + safe-area, optimistic
    favorite with rollback + failure alert on the card, `layout="list"`,
    price heading-font text color.
12. **Featured badge**: rendered black/white from the existing
    `featuredState(listing)` data (earned-coins). **No criterion was
    invented**; the free/fair/declared criterion remains an owner decision
    (blocked, below). This does not approve the current criterion as final.
13. **i18n**: 15 new keys added with en/ur/hi/bn/fr translations
    (4332 → 4347 keys); mobile tables synced, 0 drift × 5 languages.

## Recorded deviations

- WhatsApp buttons use the `success` token instead of the WhatsApp brand
  green `#25D366` (no off-identity hex rule).
- Deals sort is client-side over already-loaded deals; no sort API exists.
- Search count shows the API `total` only when returned; otherwise loaded
  count + `+` while more pages exist (never a fabricated total).
- Valuation price-position bar: solid success/primary/warning segments
  instead of a gradient.

## Gates (numbers)

- Design tokens: **pass** — identity 49 exact, shadcn 18×2, mobile 37×2,
  contrast 24 checks, 0 problems (warn only: 7 hardcoded identity brand-hex
  outside token files, pre-existing).
- Scope sweep: **0** manual hex / gradient / emoji in the batch-3 surfaces
  (asserted by `designSystemBatch3.test.js`, 11/11 tests).
- Web tests: **83/83 suites, 654/654 tests** (batch 2 was 82/82, 643/643;
  +1 suite / +11 tests). One pre-existing contract (`s14Search`) initially
  failed on the empty-state condition wording; the branch now literally
  gates empty on `!searchError` and passes.
- Web production build: **pass** (`craco build`).
- Mobile parse: **44/44** touched JS/JSX files parse (Babel parser).
  `expo config` / Metro export: **blocked** — mobile dependencies are not
  installed in this worktree (same environment blocker as batch 2).
- i18n: guard **pass** (no new untranslated Arabic literals vs `9e89dcdd`);
  mobile sync **0 drift × 5**; source check still reports the **9
  pre-existing** whitespace-key problems present on the base (4332 keys
  there, 4347 here) — not introduced by this batch.
- Secrets: **0 findings** across the 51 changed files scanned.
- Touch targets: 5 violations, all pre-existing in untouched files
  (`OfflineBanner`, `SellerS20PanelsMobile`), identical on the base.
- `git diff --check`: clean.
- Web dependencies were reused from the batch-2 worktree via a local
  `node_modules` symlink (not committed); this was not a clean install.

## Screenshots

`docs/design/screenshots/batch-3/` — before/after specimen sheets rendered
locally from the exact token/geometry values in code (search light/dark,
filters BottomSheet, listing detail light/dark, pre-batch-3 composite).
These are **specimens, not browser/device captures** (see README there).

## Blocked — owner / device (not claimed done)

1. Featured-badge criterion (free/fair/declared): owner decision open; only
   the existing earned-coins data state is rendered, black/white.
2. Category icon set: batch-1 replaceable sample, needs owner image approval.
3. Phosphor vs premium-vector requirement: package not installed; unified
   icon wrapper remains the swap point over existing Lucide.
4. Derived desktop web layout: owner approval pending (batch 2).
5. Mobile blur: `expo-blur` is not a dependency; solid-surface fallback per
   brief; adding the dependency is a later decision.
6. Real browser captures (360/390/1280, light/dark, RTL/LTR) and two-device
   checks: environment-blocked (Chromium headless policy, Playwright
   download blocked, no emulator). Capture on CI/device before merge.
7. `admin_controls` production values cleanup needs owner access.
8. Mobile Metro/`expo config` proof blocked until dependencies are installed.
9. Nothing here is live or device-proven; merged ≠ green ≠ live ≠
   device-proven.
