#!/usr/bin/env bash
# Maestro iOS guest/full flows — parity mirror of run-maestro-android.sh.
# Guest list below is the same 147 flows, same order, as the
# Android runner's GUEST_FLOWS; keep the two lists in sync whenever
# the Android guest list changes. Full suite = all flows in
# mobile/.maestro/flows and needs E2E_* secrets (disposable staging
# account only), exactly like the Android runner.
#
# Usage (from repo root, after simulator boot + app install):
#   bash mobile/scripts/run-maestro-ios.sh "$DEVICE"
# $1 = simulator UDID passed to `maestro test --device`.
# Env: SUITE=guest|full (default guest); full requires E2E_EMAIL,
#      E2E_PASSWORD, E2E_SELLER_ID, E2E_SEED_MSG_TEXT (fail-closed).
set -u
DEVICE="${1:-}"
if [ -z "$DEVICE" ]; then
  echo "::error title=Maestro iOS runner::missing simulator UDID argument ($1)"
  exit 1
fi
mkdir -p maestro-output
GUEST_FLOWS=(
  mobile/.maestro/flows/01-home-browse.yaml
  mobile/.maestro/flows/02-search-category.yaml
  mobile/.maestro/flows/03-listing-detail.yaml
  mobile/.maestro/flows/04-auth.yaml
  mobile/.maestro/flows/08-auction-deals.yaml
  mobile/.maestro/flows/09-reels-story.yaml
  mobile/.maestro/flows/13-static-ai.yaml
  mobile/.maestro/flows/15-guest-gates.yaml
  mobile/.maestro/flows/16-guest-public.yaml
  mobile/.maestro/flows/17-guest-deeplinks.yaml
  mobile/.maestro/flows/18-guest-reset-sellertools.yaml
  mobile/.maestro/flows/19-guest-account-gates.yaml
  mobile/.maestro/flows/20-guest-auth-map.yaml
  mobile/.maestro/flows/21-guest-post-profile.yaml
  mobile/.maestro/flows/22-guest-compare-market-verify.yaml
  mobile/.maestro/flows/23-guest-buy-support-carreport.yaml
  mobile/.maestro/flows/24-guest-interactions.yaml
  mobile/.maestro/flows/25-guest-ai-market-interactions.yaml
  mobile/.maestro/flows/26-guest-home-ai.yaml
  mobile/.maestro/flows/27-guest-bell-settings.yaml
  mobile/.maestro/flows/28-guest-home-search-auth-fields.yaml
  mobile/.maestro/flows/29-guest-listing-panels.yaml
  mobile/.maestro/flows/30-guest-guides-search-filters.yaml
  mobile/.maestro/flows/31-guest-listing-sticky-decision.yaml
  mobile/.maestro/flows/32-guest-adjacent-hubs.yaml
  mobile/.maestro/flows/33-guest-listing-deep-panels.yaml
  mobile/.maestro/flows/34-guest-listing-actions-render.yaml
  mobile/.maestro/flows/35-guest-auth-header-lang.yaml
  mobile/.maestro/flows/36-guest-search-filters-modal.yaml
  mobile/.maestro/flows/37-guest-ai-fab-hide-restore.yaml
  mobile/.maestro/flows/38-guest-location-picker-sheet.yaml
  mobile/.maestro/flows/39-guest-static-body-ai-history-settings-switchers.yaml
  mobile/.maestro/flows/40-guest-support-detail-following.yaml
  mobile/.maestro/flows/41-guest-map-fab-post-gate.yaml
  mobile/.maestro/flows/42-guest-auctions-create-viewings-empty.yaml
  mobile/.maestro/flows/43-guest-verify-seller-phone.yaml
  mobile/.maestro/flows/44-guest-home-lang-quick.yaml
  mobile/.maestro/flows/45-guest-location-city-results.yaml
  mobile/.maestro/flows/46-guest-reels-empty-guides-empty.yaml
  mobile/.maestro/flows/47-guest-phone-verification-validation.yaml
  mobile/.maestro/flows/48-guest-social-buttons.yaml
  mobile/.maestro/flows/49-guest-filters-category-clear.yaml
  mobile/.maestro/flows/50-guest-search-trending-history.yaml
  mobile/.maestro/flows/51-guest-trust-tabs.yaml
  mobile/.maestro/flows/52-guest-settings-theme.yaml
  mobile/.maestro/flows/53-guest-filters-trust-chips.yaml
  mobile/.maestro/flows/54-guest-filters-brand-picker.yaml
  mobile/.maestro/flows/55-guest-filters-active-chip-clear-all.yaml
  mobile/.maestro/flows/56-guest-seller-tools-sections.yaml
  mobile/.maestro/flows/58-guest-favorites-mylistings-gates.yaml
  mobile/.maestro/flows/59-guest-applications-savedsearches-gates.yaml
  mobile/.maestro/flows/60-guest-notifications-mfa-gates.yaml
  mobile/.maestro/flows/61-guest-following-notifsettings-gates.yaml
  mobile/.maestro/flows/62-guest-sellerdashboard-myreports-redirect.yaml
  mobile/.maestro/flows/63-guest-seller-tools-no-authed-sections.yaml
  mobile/.maestro/flows/64-guest-search-no-history.yaml
  mobile/.maestro/flows/65-guest-settings-menu-safety.yaml
  mobile/.maestro/flows/66-guest-adjacent-gate.yaml
  mobile/.maestro/flows/67-guest-adjacent-barter-deals.yaml
  mobile/.maestro/flows/68-guest-profile-register.yaml
  mobile/.maestro/flows/69-guest-buy-requests-gate.yaml
  mobile/.maestro/flows/70-guest-support-gate.yaml
  mobile/.maestro/flows/71-guest-seller-tools-no-picker.yaml
  mobile/.maestro/flows/72-guest-profile-support-no-authed.yaml
  mobile/.maestro/flows/73-guest-seller-dashboard-reports-gates.yaml
  mobile/.maestro/flows/74-guest-trust-gate.yaml
  mobile/.maestro/flows/75-guest-viewings-gate.yaml
  mobile/.maestro/flows/76-guest-admin-gate.yaml
  mobile/.maestro/flows/77-guest-ai-input-suggestions.yaml
  mobile/.maestro/flows/78-guest-chat-deeplink-gate.yaml
  mobile/.maestro/flows/79-guest-ai-empty-history.yaml
  mobile/.maestro/flows/80-guest-login-fields.yaml
  mobile/.maestro/flows/81-guest-register-referral.yaml
  mobile/.maestro/flows/82-guest-phone-verification-gate.yaml
  mobile/.maestro/flows/83-guest-forgot-fields.yaml
  mobile/.maestro/flows/84-guest-reset-fields.yaml
  mobile/.maestro/flows/85-guest-journey-gates-login-btn.yaml
  mobile/.maestro/flows/87-guest-static-screen-novel3-guest.yaml
  mobile/.maestro/flows/88-guest-seller-notfound-carreport-error.yaml
  mobile/.maestro/flows/89-guest-listing-uncovered-panels.yaml
  mobile/.maestro/flows/90-guest-seller-profile-actions.yaml
  mobile/.maestro/flows/91-guest-offer-pricealert-gate.yaml
  mobile/.maestro/flows/92-guest-city-category-deeplink.yaml
  mobile/.maestro/flows/93-guest-company-notfound.yaml
  mobile/.maestro/flows/94-guest-listing-notfound-retry.yaml
  mobile/.maestro/flows/96-guest-adjacent-tabs-gates.yaml
  mobile/.maestro/flows/97-guest-filters-location-subcategory.yaml
  mobile/.maestro/flows/98-guest-settings-menu-rows.yaml
  mobile/.maestro/flows/99-guest-filters-sort-trust-chips.yaml
  mobile/.maestro/flows/100-guest-map-standalone-tabs.yaml
  mobile/.maestro/flows/101-guest-categories-card-tap.yaml
  mobile/.maestro/flows/102-guest-settings-language-sheet.yaml
  mobile/.maestro/flows/103-guest-static-about-contact-refunds.yaml
  mobile/.maestro/flows/104-guest-static-safety-unknown.yaml
  mobile/.maestro/flows/105-guest-invalid-category-city.yaml
  mobile/.maestro/flows/106-guest-home-quick-ai.yaml
  mobile/.maestro/flows/107-guest-invalid-tab-fallback.yaml
  mobile/.maestro/flows/108-guest-chat-thread-viewing-id-gates.yaml
  mobile/.maestro/flows/109-guest-search-query-params.yaml
  mobile/.maestro/flows/110-guest-non-numeric-ids.yaml
  mobile/.maestro/flows/111-guest-unknown-deeplink-path.yaml
  mobile/.maestro/flows/112-guest-filters-price-range.yaml
  mobile/.maestro/flows/113-guest-search-special-query.yaml
  mobile/.maestro/flows/114-guest-city-unknown-category.yaml
  mobile/.maestro/flows/115-guest-register-deeplink.yaml
  mobile/.maestro/flows/116-guest-ai-history-empty-input.yaml
  mobile/.maestro/flows/117-guest-market-report-run.yaml
  mobile/.maestro/flows/119-guest-tab-cycle.yaml
  mobile/.maestro/flows/120-guest-search-type-erase.yaml
  mobile/.maestro/flows/121-guest-home-scroll.yaml
  mobile/.maestro/flows/122-guest-settings-country-sheet.yaml
  mobile/.maestro/flows/123-guest-ai-suggestions.yaml
  mobile/.maestro/flows/124-guest-profile-auth-nav.yaml
  mobile/.maestro/flows/125-guest-settings-language-sheet.yaml
  mobile/.maestro/flows/126-guest-trust-transparency-tab.yaml
  mobile/.maestro/flows/127-guest-login-language-sheet.yaml
  mobile/.maestro/flows/128-guest-market-report-city-field.yaml
  mobile/.maestro/flows/129-guest-register-header-home.yaml
  mobile/.maestro/flows/130-guest-location-picker-sheet-search.yaml
  mobile/.maestro/flows/131-guest-trust-viewings-login-btn.yaml
  mobile/.maestro/flows/132-guest-notifications-following-login-btn.yaml
  mobile/.maestro/flows/133-guest-favorites-watchlist-login-btn.yaml
  mobile/.maestro/flows/134-guest-offers-hidden-listings-login-btn.yaml
  mobile/.maestro/flows/135-guest-seller-dashboard-admin-login-btn.yaml
  mobile/.maestro/flows/136-guest-my-applications-login-btn.yaml
  mobile/.maestro/flows/137-guest-home-tab-icons-discovery-states.yaml
  mobile/.maestro/flows/138-guest-guides-cards.yaml
  mobile/.maestro/flows/139-guest-location-picker-pick-clear.yaml
  mobile/.maestro/flows/140-guest-listing-detail-data-panels.yaml
  mobile/.maestro/flows/141-guest-listing-job-auction-price-vote.yaml
  mobile/.maestro/flows/142-guest-home-reels-card-dynamics.yaml
  mobile/.maestro/flows/143-guest-dealtools-receipt-inspection-heat.yaml
  mobile/.maestro/flows/144-guest-listing-mute-auction-bid-controls.yaml
  mobile/.maestro/flows/145-guest-location-picker-adm2-cascade.yaml
  mobile/.maestro/flows/146-guest-filters-electronics-taxonomy.yaml
  mobile/.maestro/flows/147-guest-filters-realestate-jobs-taxonomy.yaml
  mobile/.maestro/flows/148-guest-listing-percentile-question-gate.yaml
  mobile/.maestro/flows/149-guest-home-negatives-later-tab-chips.yaml
  mobile/.maestro/flows/162-guest-ai-reset.yaml
  mobile/.maestro/flows/163-guest-verify-seller-empty-disabled.yaml
  mobile/.maestro/flows/164-guest-deeplink-aliases.yaml
  mobile/.maestro/flows/165-guest-auth-fields.yaml
  mobile/.maestro/flows/166-guest-tabbar-search.yaml
  mobile/.maestro/flows/169-guest-country-deeplink-offers-login.yaml
  mobile/.maestro/flows/86-guest-journey-gates-login-btn-2.yaml
  mobile/.maestro/flows/154-country-switch-eg-sa-residue.yaml
  mobile/.maestro/flows/156-guest-reveal-number-gate.yaml
)

# Failure surfacing, shared by the preflight abort and the main run.
# ORDER MATTERS: GitHub shows at most 10 error annotations per step, so
# the SUMMARY (total failed) is emitted FIRST and the per-flow
# [Failed] chunks after it, capped so summary + chunks + overflow
# note stay within the cap (Android #174/#175 lost their summary +
# logcat annotation entirely to the old chunks-first order).
annotate_failure() {
  local fail_status="$1" console_file="$2" context="$3"
  grep -a '\[Failed\]' "$console_file" 2>/dev/null | sed 's/^[[:space:]]*//' > maestro-output/failed-flows.txt || true
  local failed_count=0
  [ -s maestro-output/failed-flows.txt ] && failed_count=$(wc -l < maestro-output/failed-flows.txt | tr -d ' ')
  local summary
  summary=$(grep -aiE 'Flows Failed|FAILED|Assertion|Element|not found|timed out|Timeout' "$console_file" 2>/dev/null | tail -n 4 | tr '\n' ' ' | cut -c1-900)
  [ -z "$summary" ] && summary=$(tail -n 8 "$console_file" 2>/dev/null | tr '\n' ' ' | cut -c1-900)
  echo "::error title=Maestro $context failed (exit $fail_status)::failed_flows=$failed_count | $summary" | sed 's/%/%25/g'
  # Parity with the Android runner (#639): annotations alone leave
  # failures unnamed for anyone without Actions-log access (the
  # GitHub read tools expose neither logs nor check annotations).
  # Write the same evidence as a plain file and append it to the
  # job summary directly from here: GITHUB_STEP_SUMMARY is a plain
  # file path in the job environment, so no workflow edit or extra
  # permission is needed for the run page to name the failed flows
  # once the owner enables the (currently manual/skipped) iOS job.
  # The PR-comment step remains owner-apply. No assertion is
  # changed -- this only surfaces which flow(s) already failed.
  {
    echo "## Maestro iOS $context failed (exit $fail_status)"
    echo ""
    echo "- failed_flows=$failed_count"
    echo "- summary: $summary"
    echo ""
    echo '```'
    if [ -s maestro-output/failed-flows.txt ]; then
      cat maestro-output/failed-flows.txt
    else
      echo "(no [Failed] lines in console; see maestro-output artifact)"
    fi
    echo '```'
  } > maestro-output/failure-summary.md 2>/dev/null || true
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -s maestro-output/failure-summary.md ]; then
    cat maestro-output/failure-summary.md >> "$GITHUB_STEP_SUMMARY" 2>/dev/null || true
  fi
  if [ -s maestro-output/failed-flows.txt ]; then
    rm -f maestro-output/failed-chunk-*
    split -l 3 maestro-output/failed-flows.txt maestro-output/failed-chunk- 2>/dev/null || cp maestro-output/failed-flows.txt maestro-output/failed-chunk-aa
    local shown=0
    for chunk in maestro-output/failed-chunk-*; do
      [ "$shown" -ge 8 ] && break
      echo "::error title=Maestro failed flows::$(tr '\n' ' ' < "$chunk" | cut -c1-900)" | sed 's/%/%25/g'
      shown=$((shown + 1))
    done
    if [ "$failed_count" -gt 24 ]; then
      echo "::error title=Maestro failed flows (overflow)::$((failed_count - 24)) more failed flows not annotated (10-annotation cap); full list in maestro-output/failed-flows.txt artifact"
    fi
  fi
  xcrun simctl io "$DEVICE" screenshot maestro-output/failure-screen.png 2>/dev/null || true
}

# Fail-fast preflight (guest suite): prove the app launches and home
# renders BEFORE burning ~62 s x 96 flows on the identical
# 'home-search-box is visible' timeout (Android #174/#175 burned
# ~84-94 min of emulator time that way). A tiny dedicated flow (not
# flow 01) so a flow-01-only defect cannot abort the whole suite;
# when preflight passes the guest list runs unchanged, flow 01
# included, exactly once.
run_preflight() {
  echo "Preflight: launch + home-search-box (60 s budget) before ${#GUEST_FLOWS[@]} guest flows"
  mkdir -p maestro-output/preflight
  maestro test --debug-output maestro-output/preflight --device "$DEVICE" \
    mobile/.maestro/subflows/preflight-home.yaml 2>&1 | tee maestro-output/preflight-console.txt
  # (expansion must ride on the `local` line itself: a separate
  # `local` statement first would reset PIPESTATUS to 0)
  local preflight_status=${PIPESTATUS[0]}
  if [ "$preflight_status" -ne 0 ]; then
    maestro hierarchy --device "$DEVICE" > maestro-output/preflight-hierarchy.txt 2>&1 || true
    local visible_ids
    visible_ids=$(grep -aoiE '(identifier|testID|resource-id)[^,"]{0,60}' maestro-output/preflight-hierarchy.txt 2>/dev/null | head -n 20 | tr '\n' ' ' | cut -c1-700)
    [ -z "$visible_ids" ] && visible_ids="hierarchy dump empty/unavailable (see preflight-hierarchy.txt artifact)"
    echo "::error title=Maestro preflight abort::home-search-box not visible within 60 s; skipping remaining ${#GUEST_FLOWS[@]} guest flows instead of timing out on each. Visible ids: $visible_ids" | sed 's/%/%25/g'
    annotate_failure "$preflight_status" maestro-output/preflight-console.txt "preflight"
    exit "$preflight_status"
  fi
  echo "Preflight passed: home renders, running full guest list"
}

# Full suite is fail-closed: SUITE=full with any required staging
# var missing must FAIL here, never silently fall back to the guest
# list (a green guest run labelled "full" proves nothing about the
# auth flows) and never run auth flows with empty seller/seed ids
# (60 s timeouts per flow, or chat-thread/ with no peer). Names
# only in the error, never values. E2E_SEED_MSG_TEXT is required by
# flows 158/161 (seeded peer message); it was previously not passed
# to Maestro at all, so those flows could never pass in full mode.
# Flow 156 needs a phone-bearing listing; resolve it live instead of
# pinning one UUID (deleted listing/phone = systemic guest failure).
# Fallback is the last known pinned id, with a loud warning; the
# flow's non-optional show-number assertion is unchanged either way.
E2E_PHONE_LISTING_ID="${E2E_PHONE_LISTING_ID:-}"
if [ -z "$E2E_PHONE_LISTING_ID" ]; then
  # Resolve against the SAME backend the app was built with
  # (EXPO_PUBLIC_BACKEND_URL from the workflow = staging). Without
  # this the resolver defaulted to production api.shaary.net and
  # returned a listing id that does not exist in staging. A retired
  # Render URL is rejected by mobile/src/api.js and falls through
  # to production there, so mirror that here.
  E2E_API_BASE="${E2E_API_BASE:-${EXPO_PUBLIC_BACKEND_URL:-https://api.shaary.net}}"
  case "$E2E_API_BASE" in *onrender.com*) E2E_API_BASE="https://api.shaary.net" ;; esac
  E2E_PHONE_LISTING_ID="$(E2E_API_BASE="$E2E_API_BASE" node mobile/scripts/resolve-phone-listing.mjs 2>maestro-output/resolve-phone-listing.log || true)"
  cat maestro-output/resolve-phone-listing.log || true
fi
if [ -z "$E2E_PHONE_LISTING_ID" ]; then
  E2E_PHONE_LISTING_ID="fa06374e-e908-4edc-8df4-bf8251d17f6b"
  echo "::warning title=Flow 156 listing resolution::live resolution failed, falling back to pinned listing $E2E_PHONE_LISTING_ID"
else
  echo "Flow 156 phone listing: $E2E_PHONE_LISTING_ID"
fi
if [ "${SUITE:-guest}" = "full" ]; then
  missing=""
  for v in E2E_EMAIL E2E_PASSWORD E2E_SELLER_ID E2E_SEED_MSG_TEXT; do
    eval "val=\${$v:-}"
    [ -z "$val" ] && missing="$missing $v"
  done
  if [ -n "$missing" ]; then
    echo "::error title=Maestro full suite prerequisites::SUITE=full but missing staging env:$missing (disposable staging account/peer only; see mobile/.maestro/README.md)"
    exit 1
  fi
fi
if [ "${SUITE:-guest}" = "full" ]; then
  maestro test --debug-output maestro-output --device "$DEVICE" \
    -e E2E_EMAIL="$E2E_EMAIL" -e E2E_PASSWORD="${E2E_PASSWORD:-}" \
    -e E2E_LISTING_ID="${E2E_LISTING_ID:-}" -e E2E_PHONE_LISTING_ID="$E2E_PHONE_LISTING_ID" -e E2E_SELLER_ID="$E2E_SELLER_ID" \
    -e E2E_SEED_MSG_TEXT="$E2E_SEED_MSG_TEXT" \
    mobile/.maestro/flows 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
else
  run_preflight
  maestro test --debug-output maestro-output --device "$DEVICE" \
    -e E2E_PHONE_LISTING_ID="$E2E_PHONE_LISTING_ID" \
    "${GUEST_FLOWS[@]}" 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
fi
if [ "$status" -ne 0 ]; then
  annotate_failure "$status" maestro-output/maestro-console.txt "flows"
fi
exit "$status"
