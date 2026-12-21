# Response contracts of the old backend (for old-vs-new contract tests)

Documented 2026-12-21 from source only (no live calls, no secrets):
`backend/server.py` in `~/workspace/alhraj-audit/repo` (43,352 lines at
inspection; the plan cites origin/main `013a416`, the task cites
`7a5bb91` — line numbers below are from the inspected working copy and
may drift; handler names are the stable reference). This is the shape
inventory a Workers reimplementation must match route by route, or
explicitly change with a client update. It is **not** a per-route
snapshot set — capturing live JSON snapshots per route is still owed
in Phase 0 (needs a seeded old backend).

## 1. There is no global success envelope

Handlers return bare dicts/lists; FastAPI serializes them as-is.
Observed families (counts = literal occurrences in `server.py`):

| Shape | Count | Typical use |
|---|---|---|
| `{"ok": true, ...}` | 85 | mutations, tracking, cron, coins |
| `{"success": true, ...}` | 59 | chat delete/state, push prefs, some admin |
| `{"items": [...], "total": N, ...}` | 61 | paginated lists |
| bare `[...]` list | 64 `return [` | conversations, messages (legacy), meta lists |
| bare resource dict | — | listing detail, user, seller, settings |
| `HTMLResponse` | 58 | SEO/landing/agent pages (phase 7) |
| `RedirectResponse` | 25 | OAuth starts/callbacks, canonical redirects |
| `PlainTextResponse` | 7 | robots/llms/key files |
| `304` + `ETag` | listings list | `If-None-Match` on cached list/search |

Contract-test implication: assert per route, never assume
`{ok|success|data}`. The `ok` vs `success` split is historical and
must be preserved per route unless clients change in the same phase.

## 2. Errors: `{"detail": ...}` everywhere, three sub-shapes

1. **HTTPException (dominant):** `raise HTTPException(status, "msg")`
   → `{"detail": "msg"}`. 982 raises in `server.py`. Status mix:
   422×270, 409×211, 404×188, 400×107, 403×93, 401×39, 503×25,
   429×24, 502×8, 410×7, 500×5, 402×3, 413×2. Messages are mixed
   Arabic (user-facing, e.g. login/MFA/phone) and English (internal,
   e.g. `"Not authenticated"`, `"Listing not found"`). Clients may
   display `detail` directly — preserve text per route.
2. **Validation (422):** no custom `RequestValidationError` handler
   exists, so FastAPI's default applies:
   `{"detail": [{"type","loc","msg","input",...}, ...]}` — `detail`
   is an **array**, not a string. Any client parsing `detail` as a
   string already special-cases this; the new backend must either
   reproduce the array shape or the phase must ship a client change.
3. **Unhandled (500):** `_global_exception_handler`
   (`server.py:649`) → `{"detail": "حدث خطأ داخلي، حاول مرة أخرى لاحقًا"}`,
   never a stack trace. HTTPException bypasses it.
4. **Exceptions to the rule:**
   - MCP (`POST /api/mcp`, ~`server.py:35824`): JSON-RPC 2.0
     `{"jsonrpc":"2.0","id":...,"error":{"code":-32700|-32600|-32602|-32601,"message":...}}`
     with HTTP 400/404.
   - Some handlers return 200 with an embedded error field, e.g.
     push send `{"sent": 0, "error": ...}`, admin/spec probes
     `{"error": "<stable code>"}`. Contract tests must not treat
     HTTP 200 as success for these routes.
   - Structured conflict payloads exist, e.g. featuring/coins return
     `{"code": "already_featured" | "concurrent_featured_limit" |
     "featured_inventory_cap" | "feature_price_changed" |
     "coins_spend_locked", ...}` (~`server.py:16729`, `39852`).
     These `code` values are a client contract; enumerate them per
     route during that route's phase.
   - Rate limiting: `429 {"detail": "Too Many Requests"}` +
     `Retry-After` header (e.g. push test, `server.py:6015`);
     login lockout is `429` with Arabic detail after 5 failures/15min
     (`login`, `server.py:4339`).

## 3. Auth shapes (phase 1)

- Register `POST /api/auth/register` (`register`, `server.py:4235`)
  and login `POST /api/auth/login` (`login`, `server.py:4339`) return
  `{"user": {...}, "access_token": ..., "refresh_token": ...}`;
  login adds `"mfa_enrollment_required": bool`. No `token_type`,
  no `expires_in` on the password path.
- MFA-enrolled login/OAuth instead returns **200**
  `{"mfa_required": true, "challenge_id": ..., "expires_in": 300}`
  with **no tokens** (`_oauth_issue_tokens`, `server.py:2940`;
  challenge TTL 5 min). MFA verify returns the token shape plus
  `"mfa_verified": true, "recovery_codes_remaining": N`
  (`server.py:4797`).
- Refresh `POST /api/auth/refresh` → `{"access_token", "refresh_token"}`
  only, rotated (`_rotate_auth_session`, `server.py:2847`); invalid
  session → `401` Arabic detail.
- Tokens also set as cookies (`set_auth_cookies`, `server.py:2963`):
  `access_token` (1h) and `refresh_token` (30d), `HttpOnly; Secure;
  SameSite=None; Path=/`. Auth accepts `Authorization: Bearer` first,
  cookie fallback (`get_current_user`, `server.py:3303`).
- Access JWT claims: `sub, email, role, exp (60min), type="access",
  mfa, sid`. Session-less tokens are refused
  (`401 "Session revoked or expired"`); banned → `403 "Account banned"`;
  expired → `401 "Token expired"`; bad type → `401 "Invalid token type"`.
- `user` object = full user document minus secret fields
  (`_public_user`, `server.py:2872`; stripped: `_id, password_hash,
  mfa_secret, mfa_recovery_hashes, mfa_last_totp_counter,
  coins_network_hash, coins_device_hash`, plus licence
  `number_hash`). It is **not** a fixed schema — whatever fields the
  document has leak through. The D1 schema phase must freeze an
  explicit user field list; contract tests should assert absence of
  the secret fields, not exact key equality, until then.
- Admin gate: `403 "Admin access required"`, and with admin MFA on,
  `403 "Admin MFA enrollment and verification required"`
  (`require_admin`, `server.py:3353`).
- OAuth start routes redirect; callbacks set cookies and redirect
  (mobile deep link `harajplus://auth/callback` allowlisted,
  `_validated_mobile_redirect`, `server.py:2917`). Error paths on
  callbacks are redirects/410s, not JSON — snapshot them separately.

## 4. Listings / search shapes (phase 2)

- `GET /api/listings` (`list_listings`, `server.py:15459`):
  `limit` hard-capped at 20, `page` (1-based) or `skip`, `cursor`
  (ISO `created_at`), `fields=slim|full`.
  - Search (`q`) body: `{"total", "total_approx", "items", "fuzzy",
    "next_cursor", "page", "limit"}` (`server.py:15712`).
  - Geo sort body: `{"total", "items", "page", "limit"}` — **no**
    `next_cursor`/`total_approx`/`fuzzy` (`server.py:15764`).
  - Plain body: same core keys; `total` is `null` under cursor
    paging (count skipped). Contract tests must cover all three
    branches — the envelope is branch-dependent.
  - Cached responses carry `ETag`, `Cache-Control: public,
    s-maxage=60..120, stale-while-revalidate=300`,
    `Vary: Accept-Encoding, X-Haraj-Language`, `X-Cache-Ready`;
    matching `If-None-Match` → `304` empty.
  - Invalid cursor / coordinates → `422` English detail.
- `GET /api/listings/{listing_id}` (`get_listing`,
  `server.py:17692`): bare listing document (id **or slug** accepted)
  enriched in place: `seller` (subset: `id,name,phone,phone_full,
  country_code,verified,identity_expires_at,avatar_url,created_at`
  + optional `seller_trust`, `seller_type[_basis]`; phones nulled
  when `contact_hidden` or `show_phone=false`), `car_file`,
  `re_license`, `comment_count`, `contact_hidden`,
  `seo_available_languages`, optional localized `title/description`
  + `seo_content_language`. Missing/blocked → `404 "Listing not found"`
  (blocked is indistinguishable from missing — preserve that).
- Country isolation errors: `422` Arabic detail from
  `_country_policy_http_error` (`server.py:269`), `409` when the
  action needs switching the active country first (`server.py:289`).
  Some meta routes instead `400 "Unsupported country_code"`.

## 5. Chat shapes (phase 4)

- `POST /api/chat/send` (`send_message`, `server.py:22007`) returns
  the message payload itself: message document + nested
  `sender: {id, name, avatar_url}`. Idempotency: resending the same
  `client_message_id` returns the original message instead of a
  duplicate. Errors: `400 "Cannot message yourself"`,
  `400 "Message content required"`, `413 "Message is too long"`,
  `403 "Messaging is unavailable for this user"`, `404` Arabic for
  listing/reply/forward targets outside scope.
- WebSocket push envelope: `{"type": "message", "data": <same
  payload>}` to receiver **and** sender's other devices;
  `{"type": "read", "convo_id", "by", "ts"}` on read. Sending via
  websocket is refused with a `use_rest_send` code payload
  (`server.py:21827`) — REST send + WS receive is the contract.
- `GET /api/chat/conversations` (`server.py:22262`) returns a bare
  list; each conversation carries nested `other: {id,name,avatar_url,
  verified,...}` and per-user unread counters keyed
  `unread_<user_id>` in storage (shape to freeze in phase 4).
- `GET /api/chat/messages/{convo_id}` (`server.py:22362`) is
  dual-shape: with `before` → `{"messages", "has_more",
  "next_before"}`; without → bare list, and it marks messages read
  as a side effect. Non-participant → `403` (empty detail in one
  branch — reproduce or fix explicitly).
- Delete-for-me / delete conversation:
  `{"success": true, "message_id"|"convo_id", "scope": "self"}`.

## 6. Headers / caching contract (all phases)

- Baseline security headers on every response
  (`_baseline_security_headers`, `server.py:688`): `nosniff`,
  `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`,
  `Permissions-Policy` (camera/mic/geolocation self; payment/usb off),
  HSTS 1y on HTTPS.
- Sensitive surfaces forced `Cache-Control: private, no-store` even
  on errors (`_is_sensitive_no_store_path`, `server.py:704`):
  `/api/auth/*`, `/api/cron/*`, `/api/chat/*`, `/api/support/*`,
  `/api/users/me/*`, buy-requests, job-applications, push
  unregister/web-unsubscribe, seller dashboard, reports/mine, etc.
  A Workers port that caches any of these is a contract break.
- JSON is UTF-8 (Arabic-safe); gzip for bodies ≥1KB
  (`GZipMiddleware`, `server.py:562`).
- SEO canonical: trailing-slash GET/HEAD on `/city/ /model/ /jobs/
  /category/ /listing/` → `301` to slash-less (`server.py:667`),
  not FastAPI's default 307.

## 7. What contract tests must therefore assert, per route

1. Status code (incl. 200-with-error-field and 304/301/redirects).
2. Envelope family and exact top-level keys for that branch.
3. Error shape: `detail` string vs validation array vs JSON-RPC,
   and the exact message/`code` where clients branch on it.
4. Auth side effects: cookies set/cleared, `mfa_required` branch.
5. Cache headers: public+ETag vs `private, no-store`.
6. Absence of secret fields (`_USER_SECRET_FIELDS`, auction secrets,
   phone masking rules) — negative assertions, not just shape.
