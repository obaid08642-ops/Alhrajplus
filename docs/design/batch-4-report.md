# Batch 4 identity report — post / auth / account / chat / notifications

Local only: branch `slice/p4-b4-post-account-chat`, worktree
`Alhrajplus-p4-b4`, base `d09f54ef` (batch 3). No push, no PR, no
merge. Owner asleep; nothing requiring owner/device approval is
claimed approved. Merged ≠ green ≠ live ≠ device-proven: this batch
is locally implemented and locally gated only.

Scope: web `PostListing`, `Auth`, `ProfilePage`, `ChatPage`,
`NotificationsPage`, `components/account/*`, `styles/chat.css`;
mobile `PostScreen`, `AuthScreens`, `ProfileScreen`, `ChatScreen`.
No wallet surface anywhere in scope (asserted by test); earned-only
coins entry preserved.

## Implemented

### Posting (web + mobile)
- Six progress segments — category / photos / details / price /
  location / review — derived from real readiness state over the
  single existing journey. Draft storage (`1/2` stage) unchanged; no
  duplicated screen, field or button. Segment tap scrolls to the
  existing section (44px targets, `aria-current`, reduced-motion
  aware on web, selection haptic on mobile).
- Instant validation while typing: title (≥4), description (≥5),
  price (positive strict price), on both platforms.
- Sticky Next + publish bar: safe-area bottom padding, rises above
  the keyboard (web `visualViewport`; mobile `KeyboardAvoidingView`
  + insets), publish is primary orange with black text (was green /
  gradient). Draft saving/conflict/readiness/AI review/media jobs
  preserved from earlier phases.
- Mobile haptics: selection on segment/Next, error on validation
  failure, success on publish.

### Auth (web + mobile)
- One card, one primary action per form (existing structure kept,
  no duplicate journey). Provider + primary buttons 48px pill;
  Apple black/on-media, Google surface with strong border,
  Snapchat/Telegram converted from brand fills to identity
  secondary buttons. Inputs pill, `textAlign: auto` (RTL/LTR).
- Deviation: web Google "G" keeps its four official brand fills
  (provider guidance) — the only hex left in web scope, documented
  in code. Mobile Google renders a text "G" in primary-text;
  official multicolor asset not bundled (limitation below).

### Account / profile / notifications
- iOS grouped list cards (radius 20, 14px margins, 52px rows,
  chevrons flip in LTR), black hero with white text, tint icon
  squares, offer actions ≥44px pill, delete overlay 44×44 logical.
- Explicit states: profile skeleton (web + mobile stats), account
  panel/settings/blocked skeletons, notifications skeleton + shared
  empty state, error stays distinct from empty.
- Notifications: unread dot + row on notify/primary-tint;
  mark-all-read optimistic with rollback (mark-one already was).

### Chat (web + mobile)
- Unread counter `notify` background with black `on-notify` text
  (5.35:1), capped `99+`. Own bubbles `bubble-own` (primary-tint
  light, `#7A3D12` dark) with black light text (10.75:1) and
  off-white dark text (7.70:1); other bubbles surface. Safety
  notice present. Opaque light chat pattern hidden in dark mode.
- Explicit conversation-list states both platforms: skeleton,
  error with retry (never rendered as empty), empty with action;
  failed refresh keeps the populated list.
- Optimistic with rollback: send/outbox (existing, preserved),
  read receipts (web refetch-reconcile; mobile parent badge clear +
  rollback), pin/mute/archive (both platforms), notifications
  mark-all.
- Mobile: swipe-to-reply spring (damping 18 / stiffness 220) and
  typing dots respect reduced motion; send/selection/error
  haptics; pinned/muted emoji replaced by Pin/BellOff icons;
  preview labels plain text.

### Sweep (whole scope)
- 269 Tailwind palette tokens → identity variables; mobile static
  styles → `makeStyles(palette)` with live dark palette (4/4
  files). Zero manual hex, zero gradients, zero rgba in scope
  except the documented Google "G" fills. Zero UI emoji except
  chat reactions (user content), legacy stored-message protocol
  prefixes (parsing/sending compatibility), and ✓/✗ text symbols.
  Font sizes below 11px raised to 11 (web + mobile). Filled-surface
  text uses `on-*` tokens (no white on orange).
- 12 new i18n keys added to canonical table + 5 web chunks with
  en/ur/hi/bn/fr; mobile tables re-synced.

## Gates (numbers with denominators)

- Web tests: **84/84 suites, 662/662 tests** (baseline 83/83,
  654/654; +1 suite / +8 tests `designSystemBatch4`).
- Web production build: exit 0 (pre-existing exhaustive-deps
  warnings only). Dependencies via local symlink to batch-2
  worktree `node_modules`, not a clean install.
- Design tokens: 0 problems; identity 49 exact, shadcn 18×2,
  mobile 37×2, contrast 24/24 checks; warning only for 7
  pre-existing hardcoded brand-hex occurrences outside token files.
- i18n: guard passed; mobile check 0 drifted / 0 conflicts /
  0 duplicates × 5 languages; web i18n sync test green.
- Secrets: 25 changed files scanned, 0 findings.
- Touch targets: 5 violations, all pre-existing in untouched files
  (`OfflineBanner.js` 3×36px, `SellerS20PanelsMobile.js` 2×40px);
  0 new in batch-4 scope.
- Parse: Babel JSX parse 14/14 touched JS files.
- `git diff --check`: clean.
- Mobile Metro/Expo export: **blocked** — mobile dependencies not
  installed in this worktree (same as batches 1–3). No mobile
  build or device proof claimed.

## Screenshots

`docs/design/screenshots/batch-4/` — 1 before + 7 after specimen
sheets at 360px (post light/dark, auth, chat light/dark, account
light/dark) rendered locally from exact token/geometry values,
with `generate_specimens.py` and README. Real browser captures
(360/390/1280, light/dark, RTL/LTR) and device/emulator captures
remain environment-blocked (Chromium headless policy, Playwright
download blocked, no emulator) — capture on CI/device before merge.

## Blocked / owner decisions (unchanged, not claimed)

- Final premium category-icon set approval; Phosphor vs
  premium-vector decision/package.
- Featured-badge free/fair/declared criterion.
- Desktop web derivation approval (batch 2); mobile blur
  dependency decision.
- Mobile Google official multicolor asset bundling.
- Real browser/device captures + two-real-device visual check.
- Production `admin_controls` cleanup; mobile Metro proof.
- Nothing in this batch is merged, live, or device-proven. Owner
  merges alone when he returns.
