# Batch 3 screenshots

- `before/search-detail-360-light-rtl.png` — pre-batch-3 specimen:
  emerald gradient deals hero, inline filter panel, spinner loading,
  title/place before price, amber featured badge, WhatsApp brand
  green and blue chat button.
- `after/search-360-light-rtl.png`, `after/search-360-dark-rtl.png` —
  identity search at 360px: sticky pill search + primary filter
  button, removable active chips (44), honest result count,
  grid/list toggle, listing cards (radius 20, price/title/place,
  black featured badge, 44 favorite target).
- `after/filters-bottomsheet-360-light-rtl.png` — filters BottomSheet:
  handle, sort/seller chips (44), pill price inputs (52), clear +
  apply footer above the safe area.
- `after/listing-detail-360-light-rtl.png`,
  `after/listing-detail-360-dark-rtl.png` — full-bleed 4:3 gallery
  with `1 / 6` counter and dots, price/title/place order, specs card,
  seller card with verification, safety card, sticky
  favorite/call/chat bar replacing the bottom bar.
- `generate_specimens.py` — renders the sheets above locally from the
  exact token/geometry values in code.

BLOCKED (browser/device): real browser captures at 360/390/1280
light/dark RTL/LTR and mobile device/emulator shots could not be
captured in this environment (same blocker as batches 1–2: system
Chromium refuses headless launch under the Hatch WebGL policy,
Playwright Chromium download blocked, no Android/iOS emulator).
The specimen sheets are rendered evidence, not browser/device
captures; capture on CI or a device before merge. Category icon
shapes remain the batch-1 replaceable sample — final set still needs
owner image approval.
