#!/usr/bin/env bash
# Maestro Android guest/full flows (guest = 147 flows listed in
# GUEST_FLOWS below, no secrets; 03 opens the first home card so it
# needs >=1 live listing in the feed, 11/14 need E2E_SELLER_ID, the
# rest need login), run INSIDE the emulator step.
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
# Suppress Android error dialogs (ANR "isn't responding" / crash) for
# this CI emulator only. Evidence (#177 android, check-run
# 153801460751): preflight hierarchy contained ONLY
# android:id/aerr_close + aerr_wait + alertTitle while the app
# process was still running (pid=5100) — a cold-start ANR dialog on
# the 2-core / 4096M swiftshader emulator. That dialog never
# auto-dismisses, so it covers the hierarchy for the full 60 s
# preflight budget even if the app recovers behind it, and every
# clearState flow re-triggers it. Hiding the dialog does NOT hide a
# real hang: preflight still requires home-search-box visible
# within 60 s, and a crash still fails the pid/logcat checks in
# annotate_failure below. Read the value back so the log proves the
# setting actually landed on this image.
adb shell settings put global hide_error_dialogs 1 > /dev/null 2>&1 || true
echo "hide_error_dialogs=$(adb shell settings get global hide_error_dialogs 2>/dev/null | tr -d '\r')"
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
# the SUMMARY (total failed + logcat crash lines) is emitted FIRST and
# the per-flow [Failed] chunks after it, capped so summary + chunks +
# overflow note stay within the cap. The old order (chunks first,
# summary last) is exactly why #174/#175 showed only the first
# 30 failed flows (10 chunks x 3 lines) and the logcat summary
# annotation never appeared publicly at all.
annotate_failure() {
  local fail_status="$1" console_file="$2" context="$3"
  grep -a '\[Failed\]' "$console_file" 2>/dev/null | sed 's/^[[:space:]]*//' > maestro-output/failed-flows.txt || true
  local failed_count=0
  [ -s maestro-output/failed-flows.txt ] && failed_count=$(wc -l < maestro-output/failed-flows.txt | tr -d ' ')
  local summary
  summary=$(grep -aiE 'Flows Failed|FAILED|Assertion|Element|not found|timed out|Timeout' "$console_file" 2>/dev/null | tail -n 4 | tr '\n' ' ' | cut -c1-600)
  [ -z "$summary" ] && summary=$(tail -n 8 "$console_file" 2>/dev/null | tr '\n' ' ' | cut -c1-600)
  # Capture logcat BEFORE annotating: if the app crashed on launch
  # (home-search-box never appears), the FATAL/AndroidRuntime lines are
  # the root cause and must be in the public annotation too — the full
  # logcat artifact needs auth.
  adb logcat -d > maestro-output/logcat.txt 2>/dev/null || true
  local crash
  crash=$(grep -aE 'FATAL EXCEPTION|AndroidRuntime|APP_RUNTIME_ERROR|ErrorBoundary|ReactNativeJS.*(Error|error)|Process: com\.shaary' maestro-output/logcat.txt 2>/dev/null | tail -n 6 | tr '\n' ' ' | cut -c1-700)
  [ -z "$crash" ] && crash="no FATAL/AndroidRuntime/APP_RUNTIME_ERROR lines in logcat"
  # ANR evidence (#177: aerr_wait/aerr_close dialog, process alive):
  # the ActivityManager ANR block names the reason (input dispatch /
  # broadcast / service) and the CPU usage window — that is what
  # distinguishes a main-thread hang from emulator starvation, and
  # it was absent from every annotation before this. Full dumps go
  # to the artifact; only the ANR headline rides the annotation.
  local anr
  anr=$(grep -aE 'ANR in com\.shaary|Reason: (Input dispatching|Broadcast of Intent|executing service|ContentProvider)|CPU usage from' maestro-output/logcat.txt 2>/dev/null | tail -n 4 | tr '\n' ' ' | cut -c1-500)
  [ -z "$anr" ] && anr="no ANR lines in logcat"
  adb shell dumpsys activity processes > maestro-output/activity-processes.txt 2>/dev/null || true
  adb shell dumpsys meminfo com.harajplus.app > maestro-output/meminfo.txt 2>/dev/null || true
  adb shell dumpsys cpuinfo > maestro-output/cpuinfo.txt 2>/dev/null || true
  local pid
  pid=$(adb shell pidof com.harajplus.app 2>/dev/null | tr -d '\r')
  [ -z "$pid" ] && pid="NOT RUNNING (crashed or never launched)" || pid="running pid=$pid"
  echo "::error title=Maestro $context failed (exit $fail_status)::failed_flows=$failed_count app_process=$pid | $summary | ANR: $anr | LOGCAT: $crash" | sed 's/%/%25/g'
  # 2026-12-25: annotations alone left 14 consecutive Android failures
  # (#525-#544) unnamed for anyone without Actions-log access (the
  # GitHub read tools expose neither logs nor check annotations).
  # Write the same evidence as a plain file and append it to the job
  # summary directly from here: GITHUB_STEP_SUMMARY is a plain file
  # path in the job environment, so no workflow edit or extra
  # permission is needed for the run page to name the failed flows
  # (verified 2026-12-29: #634/#635 failed with 7 error annotations
  # whose text no read tool exposes, and zero PR comments because
  # the owner-apply summary step is still not in the workflow).
  # The PR-comment step remains owner-apply. No assertion is
  # changed -- this only surfaces which flow(s) already failed.
  {
    echo "## Maestro Android $context failed (exit $fail_status)"
    echo ""
    echo "- failed_flows=$failed_count"
    echo "- app_process=$pid"
    echo "- summary: $summary"
    echo "- ANR: $anr"
    echo "- LOGCAT: $crash"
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
  # Diagnose from the uploaded artifact, not the admin-only job log.
  adb exec-out screencap -p > maestro-output/failure-screen.png 2>/dev/null || true
  adb shell dumpsys activity top > maestro-output/activity-top.txt 2>/dev/null || true
}

# Fail-fast preflight (guest suite): prove the app launches and home
# renders BEFORE burning ~62 s x 96 flows (~90 min emulator time on
# #174/#175) on the identical 'home-search-box is visible' timeout.
# A tiny dedicated flow (not flow 01) so a flow-01-only defect (dark
# toggle, scroll) cannot abort the whole suite; when preflight passes
# the guest list below runs unchanged, flow 01 included, exactly once.
# One preflight attempt; returns Maestro's exit status.
preflight_attempt() {
  mkdir -p maestro-output/preflight
  maestro test --debug-output maestro-output/preflight \
    mobile/.maestro/subflows/preflight-home.yaml 2>&1 | tee maestro-output/preflight-console.txt
  return "${PIPESTATUS[0]}"
}

# If an ANR dialog is covering the screen (aerr_wait in the window
# dump — seen on #177 despite the app process staying alive), tap
# its "Wait" button at the centre of its bounds so a recovered app
# can render. Returns 0 only when a tap was actually sent. This is
# the fallback for images that ignore hide_error_dialogs above;
# it cannot mask a real hang, because the retried preflight still
# requires home-search-box within the same 60 s budget.
dismiss_anr_dialog() {
  adb shell uiautomator dump /sdcard/window_dump.xml > /dev/null 2>&1 || true
  adb exec-out cat /sdcard/window_dump.xml > maestro-output/preflight-window-dump.xml 2>/dev/null || true
  local bounds
  bounds=$(grep -ao 'resource-id="android:id/aerr_wait"[^>]*' maestro-output/preflight-window-dump.xml 2>/dev/null \
    | grep -ao 'bounds="\[[0-9]*,[0-9]*\]\[[0-9]*,[0-9]*\]"' | head -n 1 \
    | sed 's/bounds="//; s/"$//')
  [ -z "$bounds" ] && return 1
  local x1 y1 x2 y2
  x1=$(echo "$bounds" | sed 's/^\[\([0-9]*\),.*/\1/')
  y1=$(echo "$bounds" | sed 's/^\[[0-9]*,\([0-9]*\)\].*/\1/')
  x2=$(echo "$bounds" | sed 's/.*\]\[\([0-9]*\),.*/\1/')
  y2=$(echo "$bounds" | sed 's/.*,\([0-9]*\)\]$/\1/')
  case "$x1$y1$x2$y2" in *[!0-9]*|"") return 1 ;; esac
  echo "ANR dialog detected (aerr_wait bounds=$bounds): tapping Wait and retrying preflight once"
  adb shell input tap $(( (x1 + x2) / 2 )) $(( (y1 + y2) / 2 )) > /dev/null 2>&1 || return 1
  sleep 5
  return 0
}

run_preflight() {
  echo "Preflight: launch + home-search-box (60 s budget) before ${#GUEST_FLOWS[@]} guest flows"
  preflight_attempt
  local preflight_status=$?
  if [ "$preflight_status" -ne 0 ] && dismiss_anr_dialog; then
    preflight_attempt
    preflight_status=$?
  fi
  if [ "$preflight_status" -ne 0 ]; then
    # What is actually on screen? Maestro hierarchy first, raw
    # uiautomator dump as fallback; full dumps go to the artifact,
    # the visible ids + text excerpt goes into the annotation below.
    maestro hierarchy > maestro-output/preflight-hierarchy.txt 2>&1 || true
    adb shell uiautomator dump /sdcard/window_dump.xml > /dev/null 2>&1 || true
    adb exec-out cat /sdcard/window_dump.xml > maestro-output/preflight-window-dump.xml 2>/dev/null || true
    local visible_ids visible_text
    visible_ids=$(grep -aoE 'resource-id="[^"]+"' maestro-output/preflight-window-dump.xml 2>/dev/null | sort -u | head -n 20 | tr '\n' ' ' | cut -c1-500)
    [ -z "$visible_ids" ] && visible_ids=$(grep -aoiE '(identifier|testID|resource-id)[^,"]{0,60}' maestro-output/preflight-hierarchy.txt 2>/dev/null | head -n 20 | tr '\n' ' ' | cut -c1-500)
    [ -z "$visible_ids" ] && visible_ids="hierarchy dump empty/unavailable (see preflight-hierarchy.txt artifact)"
    visible_text=$(grep -aoE 'text="[^"]+"' maestro-output/preflight-window-dump.xml 2>/dev/null | sort -u | head -n 10 | tr '\n' ' ' | cut -c1-300)
    [ -z "$visible_text" ] && visible_text="no visible text in window dump"
    echo "::error title=Maestro preflight abort::home-search-box not visible within 60 s; skipping remaining ${#GUEST_FLOWS[@]} guest flows instead of timing out on each. Visible ids: $visible_ids | Visible text: $visible_text" | sed 's/%/%25/g'
    annotate_failure "$preflight_status" maestro-output/preflight-console.txt "preflight"
    exit "$preflight_status"
  fi
  echo "Preflight passed: home renders, running full guest list"
}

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
# SUITE=full is fail-closed (mirrors run-maestro-ios.sh): missing
# staging env is an error, never a silent guest-suite fallback, and
# every var the auth flows interpolate is passed through.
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
  maestro test --debug-output maestro-output \
    -e E2E_EMAIL="$E2E_EMAIL" -e E2E_PASSWORD="$E2E_PASSWORD" \
    -e E2E_LISTING_ID="${E2E_LISTING_ID:-}" -e E2E_PHONE_LISTING_ID="$E2E_PHONE_LISTING_ID" -e E2E_SELLER_ID="$E2E_SELLER_ID" \
    -e E2E_SEED_MSG_TEXT="$E2E_SEED_MSG_TEXT" \
    mobile/.maestro/flows 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
else
  run_preflight
  maestro test --debug-output maestro-output \
    -e E2E_PHONE_LISTING_ID="$E2E_PHONE_LISTING_ID" \
    "${GUEST_FLOWS[@]}" 2>&1 | tee maestro-output/maestro-console.txt
  status=${PIPESTATUS[0]}
fi
if [ "$status" -ne 0 ]; then
  annotate_failure "$status" maestro-output/maestro-console.txt "flows"
elif [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  # Name a green run on the run page too, so "no summary" can never
  # be mistaken for "suite did not run" (same no-workflow-edit path).
  {
    echo "## Maestro Android flows passed (exit 0)"
    echo ""
    echo "- suite=${SUITE:-guest}"
    echo "- guest_flows=${#GUEST_FLOWS[@]}"
  } >> "$GITHUB_STEP_SUMMARY" 2>/dev/null || true
fi
exit "$status"
