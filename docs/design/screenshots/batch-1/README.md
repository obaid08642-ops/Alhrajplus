# Batch 1 screenshots

- `before/specimen-light-rtl.png` — legacy sky/navy/gold specimen
  (same layout as after, legacy token values).
- `after/specimen-light-rtl.png`, `after/specimen-dark-rtl.png` —
  identity component specimen rendered locally from the batch-1
  tokens/shapes (buttons, chips, notify badge, focus ring, category
  icons, listing card, skeleton, chat bubbles).
- `after/brand-assets.png` — generated brand assets sheet (app icon,
  maskable, apple, favicons incl. simplified 32, adaptive, OG,
  splash).

BLOCKED (browser/device): real browser screenshots of the internal
preview route (`/__design-preview`, build with
`REACT_APP_DESIGN_PREVIEW=1`) at 360/390/1280 light/dark RTL/LTR and
mobile device/emulator shots could not be captured in this
environment: the system Chromium requires the Hatch sandbox WebGL
policy and refuses headless launch, Playwright's Chromium download
is blocked, and no Android/iOS emulator is available. The preview
route/screen are ready; capture on CI or a device before merge.
Specimen sheets above are rendered evidence, not browser captures.
