# Batch 5 screenshots

- `before/rest-360-light-rtl.png` — pre-batch-5 specimen: legacy
  navy/sky/gold gradient header, teal price, emerald bid button with
  white text, amber coins/wallet card.
- `after/auctions-360-light-rtl.png`, `after/auctions-360-dark-rtl.png`
  — identity auctions at 360px: primary-tint hero, lime icon square,
  filter chips (primary active, black text), price in primary-text,
  primary bid button, card-shaped skeleton row.
- `after/stories-360-black-rtl.png` — stories stay black: progress
  segments below the safe area, primary avatar, media-overlay info
  card, primary CTA with black text.
- `after/coins-seller-360-light-rtl.png`,
  `after/coins-seller-360-dark-rtl.png` — earned-only coins (black
  hero, lime balance, no wallet, no purchase), semantic tint chips
  (danger/success/warning-bg), seller stats, distinct error state
  with retry.
- `after/admin-360-light-rtl.png` — admin tokens/fonts only, no
  re-layout: black sidebar, lime active tab with black text, primary
  filter chip, skeleton rows.
- `generate_specimens.py` — renders the sheets above locally from the
  exact token/geometry values in code.

BLOCKED (browser/device): real browser captures at 360/390/1280
light/dark RTL/LTR and mobile device/emulator shots could not be
captured in this environment (same blocker as batches 1–4: system
Chromium refuses headless launch under the Hatch WebGL policy,
Playwright Chromium download blocked, no Android/iOS emulator).
The specimen sheets are rendered evidence, not browser/device
captures; capture on CI or a device before merge.
