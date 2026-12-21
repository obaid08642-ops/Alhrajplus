# Phase 8 Maestro slice (staged locally, NOT run)

New flows `flows/154`–`flows/160`, mirroring `mobile/.maestro/flows/`.
Numbering: task premise is existing flows 01–153 (guest 142/142 green
Android, iOS skipped/unproven), so new flows start at 154 to avoid
collisions. The local checkout inspected for testIDs
(`~/workspace/alhraj-audit/repo`, detached, dirty) only contains flows
01–78 on disk — re-check numbering against fresh `origin/main` before
raising; if 154–160 are taken there, renumber, do not overwrite.

Status: **written + YAML-validated only. Not executed on any device.**
Auth flows need staging + disposable peer env (`E2E_EMAIL`,
`E2E_PASSWORD`, `E2E_SELLER_ID`, `E2E_SEED_MSG_TEXT`); they perform real
writes/calls and must never run against production accounts.

| Flow | Covers | Hard asserts today | Expected state |
|---|---|---|---|
| 154-country-switch-eg-sa-residue | EG→SA switch, home/search residue | settings switch, home/search reload | residue text asserts optional |
| 155-guest-publish-gate-returns | guest publish gate → login → back to publish | gate + login | **expected-red** until return-to-action proven |
| 156-guest-reveal-number-gate | guest show-number → login gate | listing + button | **expected-red**: source reveals with no user check |
| 157-chat-offline-queue | airplane queue → flush | message survives offline/online | state glyphs untestable (no testID) |
| 158-chat-reply-seen-typing | reply quote send; typing/seen optional | `msg-action-reply`, send | typing/seen need testIDs + 2nd client |
| 159-call-states | outgoing → end → history; incoming optional | `chat-call-btn`, history | incoming/missed need 2nd client + testIDs |
| 160-notifications-mute-archive | bell, chat archive toggle | bell/archive toggle | notif row mute/archive actions don't exist yet |

## Needed testIDs (do not invent selectors until these land in source)

- `home-price-currency` (or per-card `listing-card-currency-${id}`) — 154 residue hard assert.
- `chat-msg-queued`, `chat-msg-sending`, `chat-msg-failed`, `chat-msg-retry-btn` — 157 (today: bare `!` glyph / check icons in ChatScreen.js).
- `chat-composer-input`, `chat-reply-box`, `chat-typing-indicator`, `chat-msg-seen`, `chat-msg-delivered` — 158 (today: placeholder text + icons).
- `call-incoming`, `call-accept-btn`, `call-reject-btn`, `call-outgoing`, `call-end-btn`, `call-status`, `call-history-missed-${id}` — 159 (today: Arabic text/accessibility labels only in NativeVoiceCall.native.js).
- `notif-mute-${id}`, `notif-archive-${id}`, `notif-archived-toggle`, `notifications-list` — 160 (today: rows are `notif-${id}` with no row actions; mute exists only as `mobile-mute-${scope}-btn` for listing/search scopes).
- `post-resumed-action` (or equivalent) — 155, to prove return-to-action rather than inferring from the publish surface.

## Verified testIDs used (from inspected source)

`home-search-box`, `settings-screen`, `mobile-country-switcher-settings`,
`country-opt-EG/SA`, `tab-HomeTab/ChatTab`, `tab-fab-post`,
`post-guest-login-btn`, `mobile-login-email/password/submit`,
`post-title-input`, `post-stage1-gallery`, `listing-card`,
`listing-back-btn`, `mobile-show-number-btn`, `chat-send-btn`,
`msg-action-reply`, `chat-call-btn`, `chat-call-history-btn`,
`call-history`, `notification-bell-btn`, `chat-archived-toggle`.
Subflow `../subflows/login.yaml` is referenced, not copied (exists in repo).
