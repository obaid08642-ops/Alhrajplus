// S33A mixed-operations k6 load test (Phase 8, 2026-12-30).
//
// Every operation family in one realistic mix (weights/gates in
// lib/mix.js): browse, search, listing detail, register/login,
// publish, media upload, chat (HTTP send + WebSocket), call
// signaling, notifications, admin, meta/health.
//
// SAFETY — hard production guard (lib/guard.js), no override:
//   * BASE is required; there is no production default.
//   * shaary.net and every subdomain (www/api/media/staging.*),
//     plus the legacy prod domains, are refused unconditionally.
//   * Any other non-loopback host is refused unless it exactly
//     equals the explicitly declared STAGING_HOST and carries a
//     "staging" label segment. Userinfo/percent/trailing-dot host
//     tricks are refused by the strict parser.
//   * No ALLOW_* variable is honoured; setting a known one errors.
//   * Signed media-upload PUTs only go to the target host or the
//     declared STAGING_MEDIA_HOST; a production media host throws.
//
// Usage:
//   k6 run -e BASE=http://localhost:8787 -e PROFILE=smoke \
//     workers/loadtest/k6-mixed-operations.js
//   k6 run -e BASE=https://<staging-host> \
//     -e STAGING_HOST=<staging-host> -e PROFILE=mixed \
//     -e PEAK_VUS=500 -e SEED_FILE=workers/loadtest/seed.local.json \
//     workers/loadtest/k6-mixed-operations.js
//   PROFILE=stress escalates STRESS_STEPS (default
//   100,250,500,1000,2500,5000,10000,25000,50000,100000) holding
//   each step 3m and aborting on the declared gates: the abort
//   step is the measured breaking point. Steps above ~10k VU need
//   distributed k6; one machine measures itself past that.
//   PROFILE=soak holds PEAK_VUS for 60m.
//
// Seed file (see seed.example.json; never commit real tokens):
// seeded staging users/conversations/listings are required for
// mixed/stress/soak — missing seed aborts in init with the exact
// fields needed, never a silently degraded run. Smoke is
// read-only and needs no seed.
import http from 'k6/http';
import ws from 'k6/ws';
import { check, sleep } from 'k6';
import { Counter, Rate } from 'k6/metrics';
import { SharedArray } from 'k6/data';
import encoding from 'k6/encoding';
import { assertLoadTarget, assertUploadUrl, wsUrl } from './lib/guard.js';
import { buildScenarios, buildThresholds } from './lib/mix.js';

const TARGET = assertLoadTarget(__ENV.BASE, __ENV);
const BASE = TARGET.base;
const PROFILE = __ENV.PROFILE || 'mixed';
const COUNTRY = (__ENV.COUNTRY || 'EG').toUpperCase();

export const options = {
  scenarios: buildScenarios(PROFILE, {
    peakVus: __ENV.PEAK_VUS,
    stressSteps: __ENV.STRESS_STEPS,
  }),
  thresholds: buildThresholds(PROFILE),
  // A load generator must not hide server slowness behind its own
  // connection limits; surface dropped iterations instead.
  discardResponseBodies: false,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const throttled = new Counter('shaary_throttled');
const wsErrors = new Rate('shaary_ws_errors');
const wsMessages = new Counter('shaary_ws_messages');
const mediaPutSkipped = new Counter('shaary_media_put_skipped_undeclared_host');
const detailFallback = new Counter('shaary_detail_fallback_no_seeded_ids');

// --- Seed -----------------------------------------------------------------
const seed = new SharedArray('seed', function () {
  if (!__ENV.SEED_FILE) return [null];
  return [JSON.parse(open(__ENV.SEED_FILE))];
})[0];

function requireSeed() {
  if (PROFILE === 'smoke') return;
  const missing = [];
  if (!seed) missing.push('SEED_FILE');
  else {
    if (!Array.isArray(seed.users) || seed.users.length < 2) {
      missing.push('seed.users[>=2]{token,user_id}');
    }
    if (!seed.admin_token) missing.push('seed.admin_token');
    if (!seed.category_id) missing.push('seed.category_id');
    if (!seed.city_id) missing.push('seed.city_id');
    if (!Array.isArray(seed.conversations)
        || seed.conversations.length < 1) {
      missing.push('seed.conversations[>=1]{id,token,peer_id}');
    }
  }
  if (missing.length) {
    throw new Error('PROFILE=' + PROFILE + ' needs seeded staging '
      + 'data; missing: ' + missing.join(', ')
      + ' (see workers/loadtest/seed.example.json)');
  }
}
requireSeed();

const USERS = (seed && seed.users) || [];
const CONVERSATIONS = (seed && seed.conversations) || [];

function pickUser() {
  return USERS[(__VU + __ITER) % USERS.length];
}
function pickConversation() {
  return CONVERSATIONS[(__VU + __ITER) % CONVERSATIONS.length];
}
function authHeaders(token) {
  return { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
}
function uniq(prefix) {
  return prefix + '-' + __VU + '-' + __ITER + '-' + Date.now();
}
function think(min, max) {
  sleep(min + Math.random() * (max - min));
}
function expect(op, res, statuses, label) {
  const ok = check(res, {
    [label || (op + ' status ok')]: (r) => statuses.includes(r.status),
  });
  if (res.status === 429) throttled.add(1, { op });
  return ok;
}
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// setup discovers real listing ids for the detail family when the
// seed does not pin them, so detail load hits real rows.
export function setup() {
  let listingIds = (seed && seed.listing_ids) || [];
  if (!listingIds.length) {
    const res = http.get(
      BASE + '/api/listings?country_code=' + COUNTRY + '&lang=ar&limit=50',
      { tags: { op: 'browse' } });
    try {
      const items = JSON.parse(res.body).items || [];
      listingIds = items.map((i) => i.id).filter(Boolean);
    } catch (e) { /* counted as fallback in detail() */ }
  }
  return { listingIds };
}

// --- Read families ----------------------------------------------------------
const BROWSE_PATHS = [
  '/api/listings?country_code=' + COUNTRY + '&lang=ar&limit=24',
  '/api/listings?country_code=SA&lang=ar&limit=24',
  '/api/listings/recent?country_code=' + COUNTRY + '&lang=ar',
  '/api/listings/trending?country_code=' + COUNTRY + '&lang=ar',
  '/api/meta/categories?country_code=' + COUNTRY + '&lang=ar',
  '/api/discovery/listings?country_code=' + COUNTRY + '&lang=ar',
];
export function browse() {
  const path = BROWSE_PATHS[Math.floor(Math.random() * BROWSE_PATHS.length)];
  const res = http.get(BASE + path, { tags: { op: 'browse' } });
  expect('browse', res, [200]);
  think(2, 6);
}

const SEARCH_TERMS = ['ايفون', 'سيارة', 'شقة', 'لابتوب', 'كنبة', 'هيونداي'];
export function search() {
  const q = encodeURIComponent(
    SEARCH_TERMS[Math.floor(Math.random() * SEARCH_TERMS.length)]);
  const roll = Math.random();
  const path = roll < 0.6
    ? '/api/listings?country_code=' + COUNTRY + '&lang=ar&limit=24&q=' + q
    : roll < 0.85
      ? '/api/search/suggest?country_code=' + COUNTRY + '&q=' + q
      : '/api/search/trending?country_code=' + COUNTRY;
  const res = http.get(BASE + path, { tags: { op: 'search' } });
  expect('search', res, [200]);
  think(2, 5);
}

export function detail(data) {
  const ids = (data && data.listingIds) || [];
  if (!ids.length) {
    // Empty staging: say so in the metrics instead of faking detail
    // load against invented ids.
    detailFallback.add(1);
    const res = http.get(BASE + BROWSE_PATHS[0], { tags: { op: 'detail' } });
    expect('detail', res, [200], 'detail fallback browse 200');
    think(2, 5);
    return;
  }
  const id = ids[Math.floor(Math.random() * ids.length)];
  const res = http.get(BASE + '/api/listings/' + id
    + '?country_code=' + COUNTRY + '&lang=ar', { tags: { op: 'detail' } });
  expect('detail', res, [200]);
  think(3, 8);
}

export function meta() {
  const paths = ['/health', '/api/meta/countries', '/api/auth/providers',
    '/api/meta/feature-flags?country_code=' + COUNTRY];
  const path = paths[Math.floor(Math.random() * paths.length)];
  const res = http.get(BASE + path, { tags: { op: 'meta' } });
  expect('meta', res, [200]);
  think(5, 10);
}

// --- Auth: register + login -------------------------------------------------
// Register is rate-limited per IP (10/hour in phase1-routes) and
// password auth may be gated to OTP-only; 409/422/429 are therefore
// measured outcomes (throttled counter), not hidden failures. The
// gate that matters is latency + no 5xx.
export function auth() {
  const roll = Math.random();
  if (roll < 0.4) {
    const email = 'loadtest-' + uniq('u') + '@example.invalid';
    const res = http.post(BASE + '/api/auth/register', JSON.stringify({
      email, password: 'LoadTest!2026x', name: 'Load Test',
      country_code: COUNTRY,
    }), {
      headers: JSON_HEADERS, tags: { op: 'auth' },
      responseCallback: http.expectedStatuses(200, 201, 409, 422, 429),
    });
    expect('auth', res, [200, 201, 409, 422, 429], 'register answered');
  } else if (roll < 0.8 && seed && seed.login_email) {
    const res = http.post(BASE + '/api/auth/login', JSON.stringify({
      email: seed.login_email, password: seed.login_password,
    }), {
      headers: JSON_HEADERS, tags: { op: 'auth' },
      responseCallback: http.expectedStatuses(200, 401, 422, 429),
    });
    expect('auth', res, [200, 401, 422, 429], 'login answered');
  } else {
    const res = http.post(BASE + '/api/auth/otp/request', JSON.stringify({
      channel: 'email', identifier: 'loadtest-otp@example.invalid',
      country_code: COUNTRY, purpose: 'login',
    }), {
      headers: JSON_HEADERS, tags: { op: 'auth' },
      responseCallback: http.expectedStatuses(200, 202, 400, 429),
    });
    expect('auth', res, [200, 202, 400, 429], 'otp request answered');
  }
  think(3, 8);
}

// --- Publish + media ---------------------------------------------------------
function createListing(user, op) {
  const res = http.post(BASE + '/api/listings', JSON.stringify({
    title: 'Load test listing ' + uniq('lt'),
    description: 'S33A load-test listing; deleted in the same iteration.',
    category_id: seed.category_id, city_id: seed.city_id,
    price_type: 'fixed', price_minor: 10000,
    client_id: uniq('loadtest'),
  }), { headers: authHeaders(user.token), tags: { op } });
  expect(op, res, [200, 201], op + ' create listing');
  try { return JSON.parse(res.body).id || null; } catch (e) { return null; }
}
function deleteListing(user, id, op) {
  if (!id) return;
  const res = http.del(BASE + '/api/listings/' + id, null,
    { headers: authHeaders(user.token), tags: { op } });
  expect(op, res, [200, 204, 404], op + ' cleanup delete');
}

export function publish() {
  const user = pickUser();
  const id = createListing(user, 'publish');
  if (id) {
    const mine = http.get(BASE + '/api/listings/me/mine',
      { headers: authHeaders(user.token), tags: { op: 'publish' } });
    expect('publish', mine, [200], 'publish mine list');
    deleteListing(user, id, 'publish');
  }
  think(5, 12);
}

// 1x1 transparent PNG, same fixture as seller-e2e: real bytes whose
// length/mime match the signed intent.
const PNG = encoding.b64decode(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=');

export function media() {
  const user = pickUser();
  const listingId = createListing(user, 'media');
  if (!listingId) { think(5, 10); return; }
  const intent = http.post(BASE + '/api/media/upload/intent',
    JSON.stringify({
      kind: 'image', scope: 'listing', listing_id: listingId,
      mime_type: 'image/png', size_bytes: PNG.byteLength,
      width: 1, height: 1, sort_order: 0,
      idempotency_key: uniq('loadtest-media'),
    }), { headers: authHeaders(user.token), tags: { op: 'media' } });
  expect('media', intent, [200, 201], 'media intent');
  let mediaId = null;
  let uploadUrl = null;
  try {
    const body = JSON.parse(intent.body);
    mediaId = body.media && body.media.id;
    uploadUrl = body.upload && body.upload.url;
  } catch (e) { /* check above already failed */ }
  if (mediaId && uploadUrl) {
    // The signed URL is server-chosen: PUT only to the target host
    // or the declared STAGING_MEDIA_HOST. Undeclared host = counted
    // skip; production host = guard throws and stops the run.
    if (assertUploadUrl(uploadUrl, TARGET, __ENV)) {
      const put = http.put(uploadUrl, PNG, {
        headers: { 'Content-Type': 'image/png' }, tags: { op: 'media' },
      });
      expect('media', put, [200, 201, 204], 'media PUT bytes');
      const complete = http.post(BASE + '/api/media/upload/complete',
        JSON.stringify({ media_id: mediaId }),
        { headers: authHeaders(user.token), tags: { op: 'media' } });
      expect('media', complete, [200], 'media complete');
    } else {
      mediaPutSkipped.add(1);
    }
    const del = http.del(BASE + '/api/media/' + mediaId, null,
      { headers: authHeaders(user.token), tags: { op: 'media' } });
    expect('media', del, [200, 204, 404], 'media cleanup delete');
  }
  deleteListing(user, listingId, 'media');
  think(5, 12);
}

// --- Chat: HTTP send + WebSocket ---------------------------------------------
export function chat() {
  const convo = pickConversation();
  if (Math.random() < 0.5) {
    const res = http.post(BASE + '/api/chat/send', JSON.stringify({
      conversation_id: convo.id, client_msg_id: uniq('ltmsg'),
      kind: 'text', text: 'S33A load-test message',
    }), { headers: authHeaders(convo.token), tags: { op: 'chat' } });
    expect('chat', res, [200, 201], 'chat http send');
    think(3, 8);
    return;
  }
  // WebSocket session: connect, ping + typing frames, hold, close.
  // WS requires conversation_id and a token query param (chat-routes).
  const url = wsUrl(TARGET, '/api/ws/chat?conversation_id='
    + encodeURIComponent(convo.id)
    + '&token=' + encodeURIComponent(convo.token));
  const res = ws.connect(url, { tags: { op: 'chat' } }, function (socket) {
    socket.on('open', function () {
      socket.send(JSON.stringify({ op: 'ping' }));
      socket.send(JSON.stringify({ op: 'typing', typing: true }));
    });
    socket.on('message', function () { wsMessages.add(1); });
    socket.on('error', function () { wsErrors.add(1); });
    socket.setInterval(function () {
      socket.send(JSON.stringify({ op: 'ping' }));
    }, 5000);
    socket.setTimeout(function () { socket.close(); },
      15000 + Math.random() * 10000);
  });
  const ok = check(res, { 'chat ws upgrade 101': (r) => r && r.status === 101 });
  wsErrors.add(ok ? 0 : 1);
  think(1, 3);
}

// --- Call signaling ------------------------------------------------------------
export function calls() {
  const convo = pickConversation();
  const ice = http.get(BASE + '/api/voice/ice-servers',
    { headers: authHeaders(convo.token), tags: { op: 'calls' } });
  expect('calls', ice, [200], 'calls ice-servers');
  const start = http.post(BASE + '/api/voice/calls', JSON.stringify({
    conversation_id: convo.id, client_call_id: uniq('ltcall'),
    kind: 'audio',
  }), {
    headers: authHeaders(convo.token), tags: { op: 'calls' },
    // 409 = peer busy / already ringing: a real signaling outcome
    // under load, counted via checks, not as transport failure.
    responseCallback: http.expectedStatuses(200, 201, 409),
  });
  expect('calls', start, [200, 201, 409], 'calls start answered');
  let callId = null;
  try {
    const body = JSON.parse(start.body);
    callId = body.call_id || (body.call && body.call.id) || body.id;
  } catch (e) { /* check above already failed */ }
  if (callId && start.status < 300) {
    const signal = http.post(
      BASE + '/api/voice/calls/' + callId + '/signal',
      JSON.stringify({
        type: 'offer', client_signal_id: uniq('ltsig'),
        payload: { data: { sdp: 'v=0\r\no=- loadtest 0 IN IP4 127.0.0.1\r\n' } },
      }), { headers: authHeaders(convo.token), tags: { op: 'calls' } });
    expect('calls', signal, [200, 201], 'calls offer signal');
    const poll = http.get(
      BASE + '/api/voice/calls/' + callId + '/signals?after_seq=0',
      { headers: authHeaders(convo.token), tags: { op: 'calls' } });
    expect('calls', poll, [200], 'calls signals poll');
    const end = http.post(BASE + '/api/voice/calls/' + callId + '/end',
      JSON.stringify({}),
      { headers: authHeaders(convo.token), tags: { op: 'calls' } });
    expect('calls', end, [200, 201, 409], 'calls end');
  }
  think(5, 12);
}

// --- Notifications + admin -------------------------------------------------------
export function notifications() {
  const user = pickUser();
  const roll = Math.random();
  if (roll < 0.5) {
    const res = http.get(BASE + '/api/notifications/unread-count',
      { headers: authHeaders(user.token), tags: { op: 'notifications' } });
    expect('notifications', res, [200], 'notifications unread-count');
  } else if (roll < 0.9) {
    const res = http.get(BASE + '/api/notifications?limit=20',
      { headers: authHeaders(user.token), tags: { op: 'notifications' } });
    expect('notifications', res, [200], 'notifications list');
  } else {
    const res = http.post(BASE + '/api/notifications/read-all',
      JSON.stringify({}),
      { headers: authHeaders(user.token), tags: { op: 'notifications' } });
    expect('notifications', res, [200], 'notifications read-all');
  }
  think(4, 10);
}

export function admin() {
  const paths = [
    '/api/admin/listings?country=' + COUNTRY + '&limit=20',
    '/api/admin/reports?country=' + COUNTRY + '&limit=20',
    '/api/admin/ops/monitoring-status',
  ];
  const path = paths[Math.floor(Math.random() * paths.length)];
  const res = http.get(BASE + path, {
    headers: authHeaders(seed.admin_token), tags: { op: 'admin' },
  });
  expect('admin', res, [200], 'admin read');
  think(5, 12);
}
