# Batch 2 screenshots

- `before/home-360-light-rtl.png` — pre-batch-2 home specimen (orange
  header bar with inline search + language/theme buttons, navy hero
  with the removed claim, quick tiles, full-width bottom bar).
- `after/home-360-light-rtl.png`, `after/home-360-dark-rtl.png`,
  `after/home-360-light-ltr.png` — identity home specimen at 360px:
  mark + name + sign-in header, full-width search, lime carousel
  card + dots, 4-per-row categories on the very-light-orange square,
  white chips, honest nearby empty state, floating bar (margin 12,
  height 68, radius 30) with the approved 52x76 lime capsule
  protruding 24 and a black-text notify count.
- `after/home-1280-light-rtl.png` — derived desktop web specimen
  (recorded derivation, owner approval pending): single top header
  with inline search and primary destinations + lime add action,
  wider category/listing grids, no bottom bar.
- `generate_specimens.py` — renders the sheets above locally from the
  exact token/geometry values in code.

BLOCKED (browser/device): real browser captures at 360/390/1280
light/dark RTL/LTR and mobile device/emulator shots could not be
captured in this environment (same blocker as batch 1: system
Chromium refuses headless launch under the Hatch WebGL policy,
Playwright Chromium download blocked, no Android/iOS emulator).
The specimen sheets are rendered evidence, not browser captures;
capture on CI or a device before merge. Category icon shapes shown
are the batch-1 replaceable sample — final set still needs owner
image approval.
