#!/usr/bin/env bash
# Maestro Android guest/full flows, run INSIDE the emulator step.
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
adb install -r mobile/android/app/build/outputs/apk/release/app-release.apk || exit 1
if [ "${SUITE:-guest}" = "full" ] && [ -n "${E2E_EMAIL:-}" ]; then
  maestro test --debug-output maestro-output \
    -e E2E_EMAIL="$E2E_EMAIL" -e E2E_PASSWORD="${E2E_PASSWORD:-}" \
    -e E2E_LISTING_ID="${E2E_LISTING_ID:-}" -e E2E_SELLER_ID="${E2E_SELLER_ID:-}" \
    mobile/.maestro/flows
else
  maestro test --debug-output maestro-output \
    mobile/.maestro/flows/01-home-browse.yaml \
    mobile/.maestro/flows/02-search-category.yaml
fi
status=$?
if [ "$status" -ne 0 ]; then
  # Diagnose from the uploaded artifact, not the admin-only job log.
  adb logcat -d > maestro-output/logcat.txt 2>/dev/null || true
  adb exec-out screencap -p > maestro-output/failure-screen.png 2>/dev/null || true
  adb shell dumpsys activity top > maestro-output/activity-top.txt 2>/dev/null || true
fi
exit "$status"
