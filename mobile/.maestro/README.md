# Shaary Mobile E2E (Maestro)

Free/open-source (Maestro CLI). Flows cover every screen reachable by tab,
profile menu, or the deep-link map in `mobile/App.js`:
home/browse, search/categories/city/map, listing detail, auth
(login/register/forgot/social), post (pre-publish), profile/account
collections, seller dashboard, auctions/deals, reels/story,
chat, seller/company/jobs, settings/security, static + AI.

## Prerequisites (owner/device side)
1. A device or emulator with a **development or release build** installed
   (`appId: com.harajplus.app`). Expo Go is not enough: the app uses native
   modules (react-native-webrtc, callkeep, maplibre, filament).
2. Maestro CLI: `curl -Ls "https://get.maestro.mobile.dev" | bash`
   (needs a JDK on PATH).
3. A disposable staging account + seed listing/seller for authed/data flows.
   Seed them with `mobile/scripts/seed-e2e-staging.mjs` (refuses
   production hosts; prints the exact E2E_* secret values for the owner).
   Auth (full) suite prerequisites, all required — the runners fail
   closed with the missing names instead of silently running guest:
   `E2E_EMAIL` + `E2E_PASSWORD` (disposable staging account, email
   verified, MFA off — an MFA challenge never reaches the home tab),
   `E2E_SELLER_ID` (disposable peer with a chat thread), and
   `E2E_SEED_MSG_TEXT` (exact text of a message already seeded in
   that thread; flows 158/161 assert/pin it). Backend must be
   staging, never production: auth flows perform real writes
   (chat reply/pin, call, notifications).

## Run
```bash
maestro test mobile/.maestro/flows/01-home-browse.yaml          # guest, no creds
SUITE=full E2E_EMAIL=... E2E_PASSWORD=... E2E_SELLER_ID=... \
  E2E_SEED_MSG_TEXT=... bash mobile/scripts/run-maestro-android.sh
# (or run-maestro-ios.sh <UDID>; direct `maestro test flows/` also
#  needs every -e var above, incl. E2E_SEED_MSG_TEXT)
maestro studio   # inspect the live hierarchy / record selectors
```
Screenshots: Maestro captures on failure automatically; flows also take
named `takeScreenshot` checkpoints.

## Safety
Flows stop before irreversible writes (publish listing, send chat, place
bid). Enable those only against staging with disposable
accounts — the chat flow shows the commented send steps.

## Suite shape (S27, measured)
168 flows: 147 guest (identical Android/iOS lists, same order),
19 auth (login subflow), 2 full-only (11/14, need E2E_SELLER_ID).
Zero unwired flows: `python3 mobile/scripts/check-maestro-static.py`
fails on any flow outside a runner, any missing testID, ungated
Android Back, or missing auth env. Owner workflow steps and the
device acceptance matrix: `docs/S27-E2E-MOBILE-OWNER-WORKFLOW-AR.md`
and `docs/S27-E2E-ACCEPTANCE-MATRIX-AR.md`.

## Known coverage gaps
Screens with no deep link and no stable testID entry (Watchlist, Offers,
SellerTools, PhoneVerification, BuyRequests, Support list, MyCars,
AdminDashboard) are reached only via profile menus; add deep links or
menu testIDs to make them first-class flows. AuctionsScreen exposes no
testIDs at all (text-only selectors) — see docs/E2E-PLAYWRIGHT-MAESTRO-AR.md.
