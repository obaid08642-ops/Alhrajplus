# Cron / queue inventory — branch by branch (S25, U-102)

Source of truth: `src/index.ts` `handleScheduled`, `src/phase5-admin.ts`
`runPhase5Cron`, `src/phase6-notifications.ts` `runPhase6Cron`,
`src/phase7-seo.ts` `runPhase7Cron`, `src/queue-consumer.ts`,
`src/queue-messages.ts`, `wrangler.toml` `[triggers]`.
Triggers: `* * * * *` (minute), `0 * * * *` (hourly), `0 3 * * *`
(daily 03:00 UTC). Floor = 1,440 + 24 + 1 = 1,465 invocations/day
= 1.465% of the 100,000/day Workers free cap; staging declares
`crons = []` explicitly so it adds zero. The daily tick is
required, not a duplicate: since the 2027-01-02 cadence tiers,
day-scale jobs run only on it and it does not repeat the hourly
set (the 03:00 hourly tick runs the time-sensitive set in the
same minute). Any other cron value fails closed: nothing runs,
`unknown_cron` is recorded and the monitoring alert fires. Every
branch below is bounded, idempotent on re-run, and failure-contained:
one branch throwing logs a named `cron.*_failed` event and never
aborts the tick. The tick summary (`cron.completed` log line) plus
`dispatchMonitoringAlert` (KV-deduped email/Sentry, honest
`not_configured` until the owner plants the settings) is the failure
monitor for all of them. Staging has no cron triggers attached
(`[env.staging]` declares none), so staging proof is the branch test
suite (`test/s25-cron-queue-branches.test.mjs`) plus manual
`handleScheduled` invocation — recorded here as the documented
substitute until the owner attaches staging triggers.

## Minute tick (`* * * * *`) — drain only, no cleanup

| Branch | Input | Output / bound | Idempotency |
|---|---|---|---|
| Phase6 scheduled notifications | `notification_schedules` due | claim → broadcast job, ≤10/tick | status claim `pending→sending` |
| Phase6 missed calls | ringing calls past 45s | missed + notify | state transition guard |
| Phase6 ended auctions | auctions past end | winner/seller notify once | dedupe key per auction |
| Phase6 broadcast jobs | `notification_broadcast_jobs` | one chunk ≤50 recipients | claim-guarded chunk |
| Phase6 deferred pushes | quiet-hours queue due | flush | delivery dedupe rows |
| Monitoring alert | tick summary | alert/recovery email | KV dedupe + cooldown |

## Hourly + daily ticks (cadence tiers since 2027-01-02)

Day-scale branches below (retention deletes, seller-demand sweep,
price-drop digest, listing archive/purge, car-document reminders,
stale nudges, phase5 clawback/coin-expiry/monitoring snapshot,
phase7 snapshot regeneration) run ONLY on the daily tick; they
previously ran 25x/day (every hourly tick + daily). Time-sensitive
branches (expiry flip, erasure, price-drop/saved-search/alert
sweeps, phase5 expiry/boost/referral-qualify/counter-flush, phase6
drain, IndexNow drain) run hourly; the daily tick does not repeat
them (the 03:00 hourly tick runs in the same minute). Digest
enqueue is gated to each country's local midnight hour with a
daily force-fallback, and wakes the queue only for inserted jobs.
Snapshots skip unchanged bodies by etag. Healthy minute ticks
spend no KV read on monitoring recovery (hourly check instead).

| Branch | Input | Output / bound | Idempotency / failure note |
|---|---|---|---|
| Telegram webhook re-register (hourly only) | planted bot token+secret | `setWebhook` self-heal | no-op if unplanted; logs registered/not |
| Listing expiry (`cleanupDb`) | active past `expires_at` | flip to `expired`, ≤20×500, IndexNow ping per country | status+expiry predicate on UPDATE |
| Retention deletes (`cleanupDb`, 28 statements) | aged ledgers (OTP 1d, sessions, MFA, auth tokens 30d, push subs 90d, deliveries 180d, call signals 1h/24h, telegram nonces, token replays, counter/search events 90d, demand 14d/30d, analytics/visitor 180d, auth-rate 7d, ad/referral 180d, IndexNow submitted 90d, contact reveals/share/seller/impressions/ai-usage/translation 180d, haggle/possession 90d) | bounded batches ≤20×500–1000 each | delete-by-age; missing table logs `cron.cleanup_failed`, rest continues |
| Earned-upgrade expiry | elapsed boost/showcase markers | cleared, ≤20×500 | live upgrade never touched |
| Seller-demand sweep | `demand_events` 7d, ≥5 searchers | notify category followers, ≤200 sends | 3-day cooldown rows + dedupe key |
| Price-drop sweep | due seller schedules | execute + notify favoriters, ≤200 | schedule state guard |
| Account erasure sweep | soft-deleted past 48h window | hard erase, ≤20/DB; media bytes deleted before DB batch, fail-closed without MEDIA | `erasures{due,erased,failed}` in summary |
| Price-drop digest | favorited drops | digest notify | per-user/day dedupe |
| Saved-search sweep | new matches 48h | alerts, ≤200 | last-notified cursor |
| S15 alert queue | pending buy-match/follow/search alerts | drain rounds | pending→sent claim |
| Listing retention (S17) | expired 90d / deleted 30d | archive / purge incl. media bytes; no R2 = blocked, counted | `blockedNoR2` surfaced, never fake-purged |
| Car-document reminders | expiring car docs | reminders, ≤1000 | per-doc dedupe |
| Listing expiry notifications | expiring/expired listings | seller notify ≤500+500 | per-cycle dedupe |
| Support SLA escalation | open tickets past SLA, 7 countries | escalate ≤50/country | 24h re-escalation cooldown |
| Offer expiry (S18) | offers past expiry | expire + notify both, ≤500 | state guard |
| Phase5 per country: listing expiry | active past expiry per country | flip + IndexNow, ≤20×500 | same predicate guard |
| Phase5 legacy boost clear | legacy markers per country | cleared | — |
| Phase5 referral coins | qualified referrals, coin expiry/warnings | earned coins only (no payment path) | ledger-guarded qualify/expire |
| Phase5 counter flush | counter outbox | flushed to listings | outbox claim |
| Phase5 monitoring snapshot | per-country health | snapshot row | append-only |
| Phase6 (as minute tick) + daily digest enqueue | per country local day | digest job once/day/country | `digest:<cc>:<day>` dedupe prefix |
| Phase7 snapshots + IndexNow drain | public origin configured | browse snapshots to R2 (≤200/country), IndexNow ≤100/country | url_hash upsert; unconfigured = honest no-op |
| Monitoring alert | whole-tick summary | alert/recovery | KV dedupe + cooldown |

## Queue (`shaary-jobs`, DLQ `shaary-jobs-dlq`)

Wake-up signals only (`{kind, country, v:1}`); durable work stays in
D1, so a lost/duplicated message loses nothing and cron is the
fallback drain. `max_batch_size=10`, `max_retries=3` (was 5 until the
2027-01-02 usage audit; wake-ups are disposable, cron is the
fallback drain, so the DLQ is reached sooner at no work loss).

| Kind | Drain | Requeue rule | Poison/failure |
|---|---|---|---|
| `broadcast_drain` | one broadcast chunk for the country | progress → enqueue next wake-up; no progress → stop chain | malformed body ack+drop; drain throw → retry w/ capped backoff → DLQ after 5 |
| `indexnow_drain` | ≤100 IndexNow rows | never requeue on 0 (would hot-loop a down endpoint); hourly cron retries | same |

DLQ contents are diagnostics, not lost work. Owner step: alert on
DLQ depth > 0 in the Cloudflare dashboard (no code path can see the
DLQ from inside the Worker).
