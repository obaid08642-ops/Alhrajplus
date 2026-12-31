# Screen-by-screen / field-by-field audit — 2027-01-01

Base: `origin/main` 9daee3a1 (PR #732). Branch
`slice/screen-field-audit-20270101`. No push/PR/merge by the agent.

## Coverage denominators (static inventory, then manual journey walk)

- Web: 43/43 page files in `frontend/src/pages` inventoried
  (414 `<button>`, 176 fields, 176 `<Link>` in pages alone;
  875 buttons / 433 fields across all of `frontend/src`).
  82 routes in `App.js`; 52/52 static link targets resolve
  (6 template prefixes excluded).
- Mobile: 32/32 screen files in `mobile/src/screens` inventoried
  (104 `TextInput` in screens, 179 across `mobile/src`;
  63 stack/tab screens registered in `mobile/App.js`).
- Manual field-by-field walk focused on what the user touches:
  post, search/filters, listing detail, account/settings,
  messages, login/register — web and mobile. Remaining screens
  were inventoried and pattern-scanned (dead buttons, no-op
  handlers, autofocus/focus-steal, scrollIntoView, early red
  errors, tiny touch targets, duplicate CTAs, back/bottom-bar
  presence). This is code-level proof, not device proof.

## Defects fixed

1. Register "hide optional details" was a dead button when an
   invite link carried a referral code (derived open state) —
   web `Auth.js` + mobile `AuthScreens.js`. Now auto-opens once,
   then toggles for real.
2. Taxonomy "other" free-text stole focus on every re-render
   (inline ref callback) — now focuses once on mount. Small
   documented overlap with the parallel posting-lists branch;
   no list/option logic touched.
3. Web search had no clear-query button (mobile had one) —
   added, with `type="search"`/`enterKeyHint`. Inverted price
   filter (min > max) silently returned zero results — web now
   warns inline and swaps on apply; mobile swaps on apply.
4. Web chat composer packed 7×44px controls in one row, crushing
   the textarea on phones — attachments (image/video/document/
   location/live-location, now with visible labels) fold behind
   one attach toggle, matching mobile. Mic/textarea/send stay.
5. Listing detail had three back affordances, one labelled
   "back" but going home — removed. The 3D-viewer button
   overlapped the back/category row — moved clear.
6. Auth card duplicated the global BackBar with a home link —
   removed (login + register).
7. Post-listing media error hid inside the collapsed media
   `<details>` — now renders above it.
8. Sub-44px touch targets: AI-suggestion reject (20px), chat
   edit/reply banner cancel (24px), and 19 small-padding
   buttons/links across detail/profile/search/etc. raised to
   `min-h-11`.
9. Owner directive 2027-01-01 (bigger type, tuned icons/buttons):
   type scale 11/13/15/19/24 → 12/14/16/20/26 on web
   (tailwind + CSS tokens, both themes) and mobile
   (`typeScale`/`font`), arbitrary `text-[11/13/15/19/24px]`
   stepped up, hand-rolled mobile `fontSize` 11/13/15/19/24
   stepped up, chat.css 11/12 → 12/13. Icons: web `w-3→3.5`,
   `w-3.5→4`; mobile `size≤14→16, 15–16→18, 17–18→20, 20→22`;
   icon tokens 16/20/24 → 18/22/26. Buttons were already
   44/48/52px; their font follows the new scale.
   `tools/check_design_consistency.py` ratchet moved to the new
   scale with measured, lower baselines (mobile off-scale
   fontSize 434→46, icon 138→54).

## Verified clean (no change)

- Early red errors: post flow gates errors behind
  touched/attempted on web and mobile; taxonomy errors follow.
- Classified fields render chips/selects from `options_detail`;
  free text only when options genuinely absent (by design,
  server still validates) — list work left to the parallel
  branch.
- Back/bottom bar: global BackBar on every non-home web route,
  BottomNav hidden only where a surface carries its own bar
  (chat thread, listing, reels, auction) or keyboard is open;
  mobile tab bar + per-screen back headers present.
- Auto-advance in posting is limited to required/identity
  fields; OTP auto-submit and chat auto-scroll are intentional.
- Account/settings fields carry visible labels/placeholders,
  correct `autoComplete`/keyboard types on both platforms.

## Remaining (explicit, not done here)

- City is still free text in web Entities create/edit, web
  FreeSection filter, mobile register and mobile market-report;
  needs location-list wiring (parallel posting-lists territory /
  data plumbing), not done in this slice.
- Web profile menu is a flat ~25-row list; grouping it is a
  design change needing owner approval of the grouping.
- Live filters on web search apply per keystroke behind the
  drawer while the button says "show results"; making them
  draft-then-apply is a behaviour change to confirm.
- No device/visual proof: type/icon step-up is verified by
  tests and token guards only; owner should eyeball density
  (chips/badges) on a real phone after merge.
- Liquid/motion surfaces untouched (parallel branch).

## Tests

- Web: 125/125 suites, 1017/1017 tests (incl. new
  `screenFieldAudit20270101.test.js`, 9 tests; i18n sync for the
  one new string in canonical + en/ur/hi/bn/fr).
- Mobile contracts: 59/59 pass (owner E2E gate red as expected,
  excluded by the runner).
- `tools/check_design_consistency.py`: 0 problems.
  `tools/check_design_tokens.py`: 0 problems.
- ESLint clean on the hand-edited web files; JSX parse clean on
  all hand-edited files.
