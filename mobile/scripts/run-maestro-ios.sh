#!/usr/bin/env bash
# Maestro iOS guest/full flows — parity mirror of run-maestro-android.sh.
# Guest list below is extracted verbatim (same 79 flows, same order) from
# the Android runner's guest branch; keep the two lists in sync whenever
# the Android guest list changes. Full suite = all flows in
# mobile/.maestro/flows and needs E2E_* secrets (disposable staging
# account only), exactly like the Android runner and the previous inline
# iOS step in .github/workflows/e2e-mobile.yml.
#
# Usage (from repo root, after simulator boot + app install):
#   bash mobile/scripts/run-maestro-ios.sh "$DEVICE"
# $1 = simulator UDID passed to `maestro test --device`.
# Env: SUITE=guest|full (default guest), E2E_EMAIL, E2E_PASSWORD,
#      E2E_LISTING_ID, E2E_SELLER_ID (full suite only).
set -u
DEVICE="${1:-}"
if [ -z "$DEVICE" ]; then
  echo "::error title=Maestro iOS runner::missing simulator UDID argument ($1)"
  exit 1
fi
mkdir -p maestro-output
if [ "${SUITE:-guest}" = "full" ] && [ -n "${E2E_EMAIL:-}" ]; then
  maestro test --debug-output maestro-output --device "$DEVICE" \
    -e E2E_EMAIL="$E2E_EMAIL" -e E2E_PASSWORD="${E2E_PASSWORD:-}" \
    -e E2E_LISTING_ID="${E2E_LISTING_ID:-}" -e E2E_SELLER_ID="${E2E_SELLER_ID:-}" \
    mobile/.maestro/flows 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
else
  maestro test --debug-output maestro-output --device "$DEVICE" \
    mobile/.maestro/flows/01-home-browse.yaml \
    mobile/.maestro/flows/02-search-category.yaml \
    mobile/.maestro/flows/03-listing-detail.yaml \
    mobile/.maestro/flows/04-auth.yaml \
    mobile/.maestro/flows/08-auction-deals-flights.yaml \
    mobile/.maestro/flows/09-reels-story.yaml \
    mobile/.maestro/flows/13-static-ai.yaml \
    mobile/.maestro/flows/15-guest-gates.yaml \
    mobile/.maestro/flows/16-guest-public.yaml \
    mobile/.maestro/flows/17-guest-deeplinks.yaml \
    mobile/.maestro/flows/18-guest-reset-sellertools.yaml \
    mobile/.maestro/flows/19-guest-account-gates.yaml \
    mobile/.maestro/flows/20-guest-auth-map.yaml \
    mobile/.maestro/flows/21-guest-post-profile.yaml \
    mobile/.maestro/flows/22-guest-compare-market-verify.yaml \
    mobile/.maestro/flows/23-guest-buy-support-carreport.yaml \
    mobile/.maestro/flows/24-guest-interactions.yaml \
    mobile/.maestro/flows/25-guest-ai-market-interactions.yaml \
    mobile/.maestro/flows/26-guest-home-flights-ai.yaml \
    mobile/.maestro/flows/27-guest-bell-settings-flights.yaml \
    mobile/.maestro/flows/28-guest-home-search-auth-fields.yaml \
    mobile/.maestro/flows/29-guest-listing-panels.yaml \
    mobile/.maestro/flows/30-guest-guides-search-filters.yaml \
    mobile/.maestro/flows/31-guest-listing-sticky-decision.yaml \
    mobile/.maestro/flows/32-guest-adjacent-hubs.yaml \
    mobile/.maestro/flows/33-guest-listing-deep-panels.yaml \
    mobile/.maestro/flows/34-guest-listing-actions-render.yaml \
    mobile/.maestro/flows/35-guest-auth-header-lang.yaml \
    mobile/.maestro/flows/36-guest-search-filters-modal.yaml \
    mobile/.maestro/flows/37-guest-ai-fab-hide-restore.yaml \
    mobile/.maestro/flows/38-guest-location-picker-sheet.yaml \
    mobile/.maestro/flows/39-guest-static-body-ai-history-settings-switchers.yaml \
    mobile/.maestro/flows/40-guest-support-detail-following-leaderboard.yaml \
    mobile/.maestro/flows/41-guest-map-fab-post-gate.yaml \
    mobile/.maestro/flows/42-guest-auctions-create-viewings-empty.yaml \
    mobile/.maestro/flows/43-guest-verify-seller-phone.yaml \
    mobile/.maestro/flows/44-guest-home-lang-quick.yaml \
    mobile/.maestro/flows/45-guest-location-city-results.yaml \
    mobile/.maestro/flows/46-guest-reels-empty-guides-empty.yaml \
    mobile/.maestro/flows/47-guest-phone-verification-validation.yaml \
    mobile/.maestro/flows/48-guest-social-buttons.yaml \
    mobile/.maestro/flows/49-guest-filters-category-clear.yaml \
    mobile/.maestro/flows/50-guest-search-trending-history.yaml \
    mobile/.maestro/flows/51-guest-trust-tabs.yaml \
    mobile/.maestro/flows/52-guest-settings-theme.yaml \
    mobile/.maestro/flows/53-guest-filters-trust-chips.yaml \
    mobile/.maestro/flows/54-guest-filters-brand-picker.yaml \
    mobile/.maestro/flows/55-guest-filters-active-chip-clear-all.yaml \
    mobile/.maestro/flows/56-guest-seller-tools-sections.yaml \
    mobile/.maestro/flows/57-guest-wallet-gate.yaml \
    mobile/.maestro/flows/58-guest-favorites-mylistings-gates.yaml \
    mobile/.maestro/flows/59-guest-applications-savedsearches-gates.yaml \
    mobile/.maestro/flows/60-guest-notifications-mfa-gates.yaml \
    mobile/.maestro/flows/61-guest-following-notifsettings-gates.yaml \
    mobile/.maestro/flows/62-guest-sellerdashboard-myreports-redirect.yaml \
    mobile/.maestro/flows/63-guest-seller-tools-no-authed-sections.yaml \
    mobile/.maestro/flows/64-guest-search-no-history.yaml \
    mobile/.maestro/flows/65-guest-settings-menu-safety.yaml \
    mobile/.maestro/flows/66-guest-adjacent-gate.yaml \
    mobile/.maestro/flows/67-guest-adjacent-barter-deals.yaml \
    mobile/.maestro/flows/68-guest-profile-register.yaml \
    mobile/.maestro/flows/69-guest-buy-requests-gate.yaml \
    mobile/.maestro/flows/70-guest-support-gate.yaml \
    mobile/.maestro/flows/71-guest-seller-tools-no-picker.yaml \
    mobile/.maestro/flows/72-guest-profile-support-no-authed.yaml \
    mobile/.maestro/flows/73-guest-seller-dashboard-reports-gates.yaml \
    mobile/.maestro/flows/74-guest-trust-gate.yaml \
    mobile/.maestro/flows/75-guest-viewings-gate.yaml \
    mobile/.maestro/flows/76-guest-admin-gate.yaml \
    mobile/.maestro/flows/77-guest-ai-input-suggestions.yaml \
    mobile/.maestro/flows/78-guest-chat-deeplink-gate.yaml \
    mobile/.maestro/flows/79-guest-ai-empty-history.yaml \
    mobile/.maestro/flows/80-guest-login-fields.yaml \
    mobile/.maestro/flows/81-guest-register-referral.yaml \
    mobile/.maestro/flows/82-guest-phone-verification-gate.yaml \
    mobile/.maestro/flows/83-guest-forgot-fields.yaml \
    mobile/.maestro/flows/84-guest-reset-fields.yaml \
    mobile/.maestro/flows/85-guest-journey-gates-login-btn.yaml \
    mobile/.maestro/flows/87-guest-static-screen-novel3-guest.yaml \
    mobile/.maestro/flows/88-guest-seller-notfound-carreport-error.yaml \
    mobile/.maestro/flows/89-guest-listing-uncovered-panels.yaml \
    mobile/.maestro/flows/90-guest-seller-profile-actions.yaml \
    mobile/.maestro/flows/91-guest-offer-pricealert-gate.yaml \
    mobile/.maestro/flows/86-guest-journey-gates-login-btn-2.yaml 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
fi
if [ "$status" -ne 0 ]; then
  # Same failure surfacing as the Android runner: every [Failed] line in
  # chunked annotations so failures are diagnosable from the public
  # check annotation without admin-only job logs / artifact auth.
  grep -a '\[Failed\]' maestro-output/maestro-console.txt 2>/dev/null | sed 's/^[[:space:]]*//' > maestro-output/failed-flows.txt || true
  if [ -s maestro-output/failed-flows.txt ]; then
    split -l 3 maestro-output/failed-flows.txt maestro-output/failed-chunk- 2>/dev/null || cp maestro-output/failed-flows.txt maestro-output/failed-chunk-aa
    for chunk in maestro-output/failed-chunk-*; do
      echo "::error title=Maestro failed flows::$(tr '\n' ' ' < "$chunk" | cut -c1-900)"
    done
  fi
  summary=$(grep -aiE 'Flows Failed|FAILED|Assertion|Element|not found|timed out|Timeout' maestro-output/maestro-console.txt 2>/dev/null | tail -n 4 | tr '\n' ' ' | cut -c1-900)
  [ -z "$summary" ] && summary=$(tail -n 8 maestro-output/maestro-console.txt 2>/dev/null | tr '\n' ' ' | cut -c1-900)
  echo "::error title=Maestro flows failed (exit $status)::$summary"
  xcrun simctl io "$DEVICE" screenshot maestro-output/failure-screen.png 2>/dev/null || true
fi
exit "$status"
