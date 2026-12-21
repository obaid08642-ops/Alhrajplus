# Mobile speed budget (Phase 8) — targets, NOT measurements

Honest status: **nothing here is measured.** No device/emulator run was
performed for this slice; Android guest 142/142 and iOS-unproven are the
parent-reported suite states, not timings. Every number below is a
budget to enforce once measured, with the method to measure it.

## Per-screen budget (p75, mid-tier Android, release build, warm cache unless stated)

| Screen / action | Budget | Anchor (real testID) |
|---|---|---|
| Cold start → home interactive | ≤ 2500 ms | `home-search-box` visible |
| Home tab re-entry (warm) | ≤ 600 ms | `home-search-box` |
| Search open → input ready | ≤ 800 ms | `search-input` |
| Listing card → detail | ≤ 1000 ms | `listing-back-btn` |
| Country switch EG→SA → home re-scoped | ≤ 2000 ms | `home-search-box` after `country-opt-SA` |
| Post FAB (guest) → gate | ≤ 600 ms | `post-guest-login-btn` |
| Login submit → returned surface | ≤ 3000 ms | `post-title-input` (flow 155) |
| Chat tab → inbox | ≤ 1000 ms | `chat-archived-toggle` |
| Chat thread open → composer | ≤ 1200 ms | `chat-send-btn` after input |
| Send tap → optimistic bubble | ≤ 300 ms | bubble text visible (flow 157) |
| Offline queue flush after reconnect | ≤ 5000 ms | queued text settled (flow 157) |
| Call tap → outgoing UI | ≤ 800 ms | call status text (flow 159) |
| Notifications bell → list | ≤ 1000 ms | `notification-bell-btn` tap → list |
| Settings open | ≤ 800 ms | `settings-screen` |

Frame budget: no screen may drop below 50 fps during scroll (home feed,
search results, chat thread); JS thread long tasks > 100 ms during
navigation count as budget failures even if the anchor appears in time.

## Measurement method

1. Maestro timings: run each flow with `maestro test --format junit`
   (or HTML report) on a named device/emulator; per-command durations
   around `extendedWaitUntil` anchors above give tap→anchor latency.
   Record device model, OS, build type (release only for budgets),
   network profile, and cache state with every run — numbers without
   that context are not comparable.
2. Repeat ≥ 10 runs per screen, report p50/p75/max, never a single run.
   Cold start: `launchApp: clearState: true` + force-stop between runs.
3. Complement with on-device traces for regressions Maestro can't see:
   Android `adb shell dumpsys gfxinfo <pkg> framestats` for scroll fps,
   Hermes/Flipper or React DevTools Profiler for JS long tasks, and
   `adb shell am start -W` for cold-start cross-check. iOS: Instruments
   Time Profiler + `xcrun simctl` timings once iOS runs are unblocked
   (currently skipped/unproven — no iOS budget claim until then).
4. Gate: a screen over budget on p75 in two consecutive runs blocks the
   slice; fix root cause, re-measure before/after with the same device
   and profile. Do not lower budgets to pass.
5. Offline/queue and call budgets need the staging peer setup from
   flows 157/159; airplane-mode toggling is part of the timed path only
   for the flush budget, stated explicitly in the run notes.
