# Retention, erasure, analytics consent, data licenses (S25)

## Retention (enforced by cron `cleanupDb`, hourly/daily)

| Data | Window | Mechanism |
|---|---|---|
| OTP challenges / telegram nonces | expiry + 1d | bounded delete |
| Sessions | expiry / revoked + 30d | bounded delete |
| MFA challenges, token replays | expiry | bounded delete |
| Auth tokens (reset/verify) | expiry/consumed + 30d | bounded delete |
| Push subscriptions (revoked) | 90d | bounded delete |
| Notification deliveries | 180d | bounded delete |
| Call signals (SDP/ICE, IPs) | terminal + 1h, any + 24h | bounded delete |
| Analytics + visitor events | 180d | bounded delete |
| Search / counter events | 90d | bounded delete |
| Demand events / cooldowns | 14d / 30d | bounded delete |
| Auth rate events | 7d | bounded delete |
| Ad / referral / share / seller / impression / AI-usage / translation / contact-reveal ledgers | 180d | bounded delete |
| Haggle / possession challenges | 90d | bounded delete |
| IndexNow submitted rows | 90d | bounded delete |
| Expired listings | archive 90d | S17 retention sweep |
| Deleted listings | purge incl. media bytes after 30d restore window; blocked (counted) without R2 | S17 retention sweep |
| Account deletion | 48h admin-review grace, then hard erase: media bytes deleted first (fail-closed without MEDIA), PII gone, counterpart threads/ledger/audit integrity kept | `account-erasure.mjs` sweep, ≤20/DB/tick |
| Backups | 14 daily / 8 weekly / 12 monthly (owner schedule) | backup runbook |

Erasure byte proof: `workers/test/account-erasure-20261229.test.mjs`
(bytes-first, fail-closed) + R2 manifest diff naming exactly the
deleted keys (`restore-drill.mjs` step 5). Privacy page wording
matches this table; store-listing promises must not exceed it.

## Analytics consent (U-068)

First-party only. There is no PostHog, Google Analytics or session
replay code in web or mobile, and the privacy page no longer claims
otherwise. Web: consent banner, no ids/events before grant, deny or
withdraw deletes minted ids (`frontend/src/lib/analytics.js`).
Mobile: same gate in `mobile/src/analytics.js`
(`get/setAnalyticsConsent`); a settings toggle surface is still to
wire, so mobile analytics stays off until then — honest default.
Server keeps `analytics_events` 180d; funnels read first-party rows
only, no bulk export path exists.

## Location-data licenses (U-106)

| Source | License | Obligation | Where satisfied |
|---|---|---|---|
| OpenStreetMap data/tiles (via OpenFreeMap style) | ODbL 1.0 | attribution "© OpenStreetMap contributors"; share-alike for derivative databases | MapLibre attribution control on web map + mobile map (`attribution` prop); footer attribution line; this doc |
| GeoNames names/coordinates | CC BY 4.0 | attribution | footer attribution line; `docs/GEONAMES-ATTRIBUTION-AR.md` provenance |
| OpenFreeMap basemap | free public instance, OSM-derived | attribution via style | `MAP_STYLE_URL`/`MAP_TILE_PROVIDER` vars; never tile.openstreetmap.org (code rejects it) |

Open legal point (OWNER/lawyer): whether the merged locations
database (OSM + GeoNames + manual overlays, ~27MB) is a derivative
database under ODbL share-alike, and whether publishing it is
required. Attribution is done; the share-alike opinion is not
something code can settle. Coordinate-quality sampling and overlay
dedupe evidence live in `docs/GEONAMES-ATTRIBUTION-AR.md` and
`docs/OSM-ATTRIBUTION-AR.md`.
