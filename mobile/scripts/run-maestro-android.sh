#!/usr/bin/env bash
# Maestro Android guest/full flows (guest = 01+02+03+04+08+09+13+15+16+17+18+19+20+21+22+23+24+25+26+27+28+29+30+31+32+33+34+35+36+37+38+39+40+41+42+43+44+45+46+47+48+49+50+51+52+53+54+55+56+57+58+59+60+61+62+63+64+65+66+67+68+69+70+71+72+73+74+75+76+77+78+79+80+81+82+83+84+85+86, no secrets;
# 03 opens the first home card so it needs >=1 live listing in the feed,
# 11/14 need E2E_SELLER_ID, the rest need login), run INSIDE the emulator step.
#
# Why this file exists: reactivecircus/android-emulator-runner splits
# its `script:` input by newlines and runs each line as a separate
# `sh -c` invocation. A multi-line if/else/fi in `script:` therefore
# dies with `Syntax error: end of file unexpected (expecting "fi")`
# (exit code 2) BEFORE Maestro ever starts — that is exactly how
# e2e-mobile runs 49073046877, 49077702640, 49100590264 and
# 49231076120 failed: APK built, emulator booted, adb install ran,
# then the `if ...; then` line failed as its own shell command and
# no Maestro artifact was ever produced. Keeping the logic in this
# repo file lets the workflow use a one-line script:
#   script: bash mobile/scripts/run-maestro-android.sh
set -u
mkdir -p maestro-output
if ! adb install -r mobile/android/app/build/outputs/apk/release/app-release.apk > maestro-output/adb-install.txt 2>&1; then
  cat maestro-output/adb-install.txt
  echo "::error title=Maestro APK install failed::$(tail -n 5 maestro-output/adb-install.txt | tr '\n' ' ')"
  exit 1
fi
cat maestro-output/adb-install.txt
if [ "${SUITE:-guest}" = "full" ] && [ -n "${E2E_EMAIL:-}" ]; then
  maestro test --debug-output maestro-output \
    -e E2E_EMAIL="$E2E_EMAIL" -e E2E_PASSWORD="${E2E_PASSWORD:-}" \
    -e E2E_LISTING_ID="${E2E_LISTING_ID:-}" -e E2E_SELLER_ID="${E2E_SELLER_ID:-}" \
    mobile/.maestro/flows 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
else
  maestro test --debug-output maestro-output \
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
  # Surface the failing flow/step in the public check annotation so the
  # failure is diagnosable without admin-only job logs or artifact auth
  # (first real Maestro run 49239873363 failed exit 1 with only
  # "process '/usr/bin/sh' failed" visible publicly).
  # Emit EVERY [Failed] line in chunked annotations: the old single
  # tail-8/900-char summary truncated #160's 14 failures to 6 named
  # flows, leaving 8 unidentifiable from the public annotation.
  grep -a '\[Failed\]' maestro-output/maestro-console.txt 2>/dev/null | sed 's/^[[:space:]]*//' > maestro-output/failed-flows.txt || true
  if [ -s maestro-output/failed-flows.txt ]; then
    split -l 3 maestro-output/failed-flows.txt maestro-output/failed-chunk- 2>/dev/null || cp maestro-output/failed-flows.txt maestro-output/failed-chunk-aa
    for chunk in maestro-output/failed-chunk-*; do
      echo "::error title=Maestro failed flows::$(tr '\n' ' ' < "$chunk" | cut -c1-900)"
    done
  fi
  summary=$(grep -aiE 'Flows Failed|FAILED|Assertion|Element|not found|timed out|Timeout' maestro-output/maestro-console.txt 2>/dev/null | tail -n 4 | tr '\n' ' ' | cut -c1-900)
  [ -z "$summary" ] && summary=$(tail -n 8 maestro-output/maestro-console.txt 2>/dev/null | tr '\n' ' ' | cut -c1-900)
  # Capture logcat BEFORE annotating: if the app crashed on launch
  # (home-search-box never appears), the FATAL/AndroidRuntime lines are
  # the root cause and must be in the public annotation too — the full
  # logcat artifact needs auth. Runs 49239873363 + 49245025441 both
  # failed this step in ~4m15s with nothing diagnosable publicly.
  adb logcat -d > maestro-output/logcat.txt 2>/dev/null || true
  crash=$(grep -aE 'FATAL EXCEPTION|AndroidRuntime|ReactNativeJS.*(Error|error)|Process: com\.harajplus' maestro-output/logcat.txt 2>/dev/null | tail -n 6 | tr '\n' ' ' | cut -c1-700)
  [ -n "$crash" ] && summary="$summary | LOGCAT: $crash"
  echo "::error title=Maestro flows failed (exit $status)::$summary"
  # Diagnose from the uploaded artifact, not the admin-only job log.
  adb exec-out screencap -p > maestro-output/failure-screen.png 2>/dev/null || true
  adb shell dumpsys activity top > maestro-output/activity-top.txt 2>/dev/null || true
fi
exit "$status"
