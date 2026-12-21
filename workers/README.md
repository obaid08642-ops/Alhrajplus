# Alhrajplus Workers (Cloudflare free stack) — Phase 0 skeleton

Merged to main via #308 (contracts) and #310 (skeleton), 2026-12-21.
Not deployed: OWNER_STEP ids below are still placeholders.

Stack: Pages (frontend) + Workers (this) + D1 + R2 + Durable Objects, all
free tier. Direct classifieds only — no payments, escrow, shipping, or money
wallet anywhere in schema or code. Guest-first browsing; account required
only to publish, message, comment, reveal seller contact, or touch personal
data. Auth: Google/Apple/Snapchat/X + email/Telegram OTP, password optional.

## Layout

- `docs/country-isolation-scale.md` — country partition key everywhere,
  total isolation (EG never sees SA), per-country D1 routing/split path,
  scoped cache/R2/DO keys, heavy-op offload, honest free-tier caps.
- `migrations/0002_country_isolation.sql` — isolation triggers (child rows
  carry parent country, seeded-country check, media `<cc>/` R2 prefix) +
  browse/outbox scale indexes.
- `migrations/0001_core.sql` — D1 core schema (25 tables + FTS5 + triggers):
  users/identities/otp/sessions, listings + Arabic FTS5, categories,
  locations, favorites, follows, comments, questions, conversations,
  messages (client_msg_id dedupe + server seq), auctions/bids, earned-only
  coins ledger, notifications, reports/blocks, media assets, audit, outbox.
  Country isolation columns + indexes throughout; listings enforce country
  by composite FK into categories/locations.
- `docs/schema-map.md` — all 140 production Mongo collections (+3 documented
  legacy/test names) mapped to a table, a later phase, an ephemeral DO/KV
  home, or a fold. Zero unmapped.
- `src/index.ts` — router: `/health`, `/api/health`, `/api/auth/providers`
  (legacy shape, all false until configured), guest `GET /api/listings`,
  guest-first 401 gate, honest 501 for unbuilt phases.
- `src/logic.mjs` — pure logic shared with tests (Arabic normalization,
  FTS query building, guest gate, provider flags, envelope, country/limit).
- `src/env.ts` — binding types (DB D1, MEDIA R2, CHAT_DO) + optional secrets.
- `src/http.ts` — legacy-style JSON envelope helpers.
- `src/chat-do.ts` — ChatDO skeleton so the DO binding/migration tag is real;
  the WhatsApp-grade chat + calls spec is the Phase 4 checklist.
- `wrangler.toml` — OWNER_STEP placeholders for account/D1/R2 ids; cron
  triggers present but commented per phase. No secrets, no domain (deferred).

## Run

```sh
yarn install --frozen-lockfile # devDependencies only (typescript + workers-types)
yarn test                      # node --test, zero runtime dependencies (incl. country-isolation gate)
yarn typecheck                 # tsc --noEmit, strict + exactOptionalPropertyTypes
```

## Owner steps before first deploy (in order)

1. Cloudflare account; enable R2 (payment method required even for free).
2. `wrangler d1 create alhrajplus` -> paste `database_id` into wrangler.toml.
3. `wrangler r2 bucket create alhrajplus-media`.
4. `wrangler d1 migrations apply alhrajplus`.
5. Provider credentials via `wrangler secret put` / secure vault only,
   phase by phase (OAuth four, Telegram bot, email OTP sender, push keys).
