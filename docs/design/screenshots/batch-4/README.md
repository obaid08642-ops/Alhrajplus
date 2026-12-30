# Batch 4 screenshots

- `before/post-chat-360-light-rtl.png` — pre-batch-4 specimen: two-dot
  posting progress, emerald/teal surfaces, sky own-bubble with white
  text, white-on-orange unread counter, spinner loading, green
  publish button with white text.
- `after/post-360-light-rtl.png`, `after/post-360-dark-rtl.png` —
  identity posting at 360px: six progress segments
  (category/photos/details/price/location/review), instant title
  validation, saved-draft card, sticky Next + publish (primary,
  black text) above the safe area.
- `after/auth-360-light-rtl.png` — one card, one primary button,
  Apple (black) and Google (surface, strong border) provider
  buttons at 48px pill.
- `after/chat-360-light-rtl.png`, `after/chat-360-dark-rtl.png` —
  safety notice, other bubble on surface, own bubble primary-tint
  (off-white text in dark), notify unread counter with black text,
  list skeleton rows, pill composer with primary send.
- `after/account-360-light-rtl.png`, `after/account-360-dark-rtl.png`
  — black hero, iOS grouped list card (radius 20, 52px rows, tint
  icon squares, chevrons), earned-coins row (no wallet), notify
  badge, unread notification row on primary-tint.
- `generate_specimens.py` — renders the sheets above locally from the
  exact token/geometry values in code.

BLOCKED (browser/device): real browser captures at 360/390/1280
light/dark RTL/LTR and mobile device/emulator shots could not be
captured in this environment (same blocker as batches 1–3: system
Chromium refuses headless launch under the Hatch WebGL policy,
Playwright Chromium download blocked, no Android/iOS emulator).
The specimen sheets are rendered evidence, not browser/device
captures; capture on CI or a device before merge.
