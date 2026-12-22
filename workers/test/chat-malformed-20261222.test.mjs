// Malformed-input regression tests for workers/src/chat.mjs
// (2026-12-22 audit). Every test fails on the pre-fix module and
// passes after; valid-input behaviour is asserted alongside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  nextRetryDelayMs, shouldRetrySend, detectSafetyWarnings,
  mergeSafetyWarnings, checkChatBlock, blockErrorDetail, guardianCheck,
  validateClientMsgId, validateSend, validateReaction, canEditMessage,
  canDeleteForAll, advanceWatermark, messageStatus, syncPlan, isTyping,
  presenceView, nextCallState, validateSignal, parseIceServers,
  validateBid, extendedEndsAt, auctionViewState,
} from '../src/chat.mjs';

const NOW = 1_000_000_000_000;
const ZW = '\u200b';
const getter = (key) => ({ get [key]() { throw new Error('g'); } });

test('retry/safety basics never throw or coerce', () => {
  assert.equal(nextRetryDelayMs(1, () => 0.5), 500);
  assert.equal(nextRetryDelayMs(1, 42), 0);
  assert.equal(nextRetryDelayMs(1, () => Symbol()), 0);
  assert.equal(nextRetryDelayMs(1, () => { throw new Error('x'); }), 0);
  assert.equal(shouldRetrySend(429), true);
  assert.equal(shouldRetrySend(422), false);
  // Malformed prior count = early conversation (warn, fail-safe).
  assert.deepEqual(detectSafetyWarnings('whatsapp me', '999').map((w) => w.code),
    ['off_platform_early']);
  assert.deepEqual(detectSafetyWarnings('whatsapp me', Symbol()).map((w) => w.code),
    ['off_platform_early']);
  assert.deepEqual(detectSafetyWarnings(Object.create(null)), []);
  // Cyrillic homoglyph must not bypass the off-platform scan.
  assert.deepEqual(detectSafetyWarnings('wh\u0430tsapp me').map((w) => w.code),
    ['off_platform_early']);
  assert.deepEqual(mergeSafetyWarnings([getter('code')], null), []);
  assert.deepEqual(
    mergeSafetyWarnings([{ code: 'constructor' }, { code: '__proto__' }], []), []);
});

test('phone guard: separator/digit-script/digit-word bypasses blocked', () => {
  for (const text of [
    'call 050/123/4567', 'call 050_123_4567', 'call 050,123,4567',
    'call 050:123:4567', 'call 050|123|4567', 'call 050*123*4567',
    'call \u0966\u096b\u0966\u0967\u0968\u0969\u096a\u096b\u096c\u096d',
    'call \u09e6\u09eb\u09e6\u09e7\u09e8\u09e9\u09ea\u09eb\u09ec\u09ed',
    'zero/five/zero/one/two/three/four/five/six/seven',
    '\u0635\u0641\u0631 \u0648\u062e\u0645\u0633\u0647 \u0648\u0635\u0641\u0631'
      + ' \u0648\u0648\u0627\u062d\u062f \u0648\u0627\u062b\u0646\u064a\u0646'
      + ' \u0648\u062b\u0644\u0627\u062b\u0647 \u0648\u0627\u0631\u0628\u0639\u0647'
      + ' \u0648\u062e\u0645\u0633\u0647 \u0648\u0633\u062a\u0647 \u0648\u0633\u0628\u0639\u0647',
  ]) {
    assert.ok(checkChatBlock(text).codes.includes('phone_number'), text);
  }
  // Prototype words are not digit words.
  assert.deepEqual(
    checkChatBlock('constructor '.repeat(9)).codes, []);
  // Appeal-safe valid text still passes.
  assert.deepEqual(checkChatBlock('price 1500 riyals, year 2026').codes, []);
  assert.deepEqual(checkChatBlock('meet 2026-12-22 at 10:30').codes, []);
});

test('OTP guard: separated-digit codes blocked', () => {
  for (const text of [
    '\u0627\u0644\u0631\u0645\u0632 1 2 3 4 5 6',
    'code is 1.2.3.4.5.6',
    'code is 1-2-3-4-5-6',
  ]) {
    assert.ok(checkChatBlock(text).codes.includes('otp_code'), text);
  }
});

test('link guard: unicode-dot/homoglyph/IP/scheme bypasses blocked', () => {
  for (const text of [
    'go evil\u3002com/pay',
    'go evil.c\u043em/pay',
    'go 185.220.1.5/pay',
    'go 185.220.1.5:8080/pay',
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==',
    'mail user@evil\u3002com',
  ]) {
    assert.ok(checkChatBlock(text).codes.includes('external_link'), text);
  }
  assert.deepEqual(checkChatBlock('see photo.jpg and report.pdf').codes, []);
  assert.deepEqual(
    checkChatBlock('listing https://example.com/item/1', ['example.com']).codes,
    []);
});

test('allowedHosts sanitisation + block detail safety', () => {
  // Non-array / malformed entries never allowlist a literal host.
  assert.equal(checkChatBlock('go evil.com', 'evil.com').blocked, true);
  assert.equal(checkChatBlock('go https://null/pay', [null]).blocked, true);
  assert.equal(checkChatBlock('go https://123/pay', [123]).blocked, true);
  assert.equal(
    checkChatBlock('go evil.com', [{ get toString() { throw new Error('g'); } }])
      .blocked, true);
  assert.deepEqual(checkChatBlock(Object.create(null)).codes, []);
  assert.deepEqual(blockErrorDetail({ codes: 123 }).blocked_codes, []);
  assert.deepEqual(blockErrorDetail({ codes: 'otp_code' }).blocked_codes, []);
  assert.deepEqual(blockErrorDetail(getter('codes')).blocked_codes, []);
  assert.deepEqual(
    blockErrorDetail({ codes: ['otp_code', 'bogus'] }).blocked_codes,
    ['otp_code']);
});

test('guardian: obfuscated link/OTP/IBAN patterns warn', () => {
  for (const text of [
    'hxxps://evil.com', 'wa . me/123', 'bit . ly/abc',
    'evil\u3002com', 'evil.com/pay', 'send me the code', 'i b a n please',
  ]) {
    assert.equal(guardianCheck(text).risk, true, text);
  }
  assert.equal(guardianCheck('hello, is it available?').risk, false);
  assert.equal(guardianCheck(Object.create(null)).risk, false);
});

test('send validation: no silent defaults or numeric coercion', () => {
  const base = { client_msg_id: 'abcdefgh' };
  assert.equal(validateSend({ ...base, kind: null, text: 'hi' }).error,
    'kind_invalid');
  assert.equal(validateSend({ ...base, kind: 123, text: 'hi' }).error,
    'kind_invalid');
  assert.equal(validateSend({ ...base, kind: 'text', text: 123 }).error,
    'text_invalid');
  assert.equal(
    validateSend({ ...base, kind: 'text', text: ZW.repeat(3) }).error,
    'text_required');
  assert.equal(validateSend(getter('client_msg_id')).error, 'body_invalid');
  for (const loc of [
    { lat: '', lng: '' }, { lat: '0x10', lng: true },
    { lat: null, lng: [30] }, { lat: [], lng: 30 },
  ]) {
    assert.equal(
      validateSend({ ...base, kind: 'location', location: loc }).error,
      'location_invalid');
  }
  assert.deepEqual(
    validateSend({ ...base, kind: 'location', location: { lat: '24.7', lng: 46.6 } })
      .value.payload, { lat: 24.7, lng: 46.6 });
  assert.equal(validateSend({
    ...base, kind: 'audio', media_id: 'm1', duration_ms: '0x10',
  }).error, 'voice_duration_invalid');
  assert.deepEqual(validateSend({
    ...base, kind: 'audio', media_id: 'm1', duration_ms: 5000,
    waveform: [true, null, '0.5', 0.25],
  }).value.payload, { duration_ms: 5000, waveform: [0.25] });
  assert.equal(
    validateSend({ ...base, kind: 'image', media_id: '\x01\x02' }).error,
    'media_id_invalid');
  assert.equal(validateSend({ ...base, text: 'hi' }).value.kind, 'text');
});

test('ids and reactions reject control/invisible/non-emoji', () => {
  assert.equal(validateClientMsgId('\x01\x02\x03\x04\x05\x06\x07\x08'), null);
  assert.equal(validateClientMsgId(ZW.repeat(8)), null);
  assert.equal(validateClientMsgId('abcd/efgh'), null);
  assert.equal(validateClientMsgId('abc12345'), 'abc12345');
  assert.equal(validateReaction('\u0645\u0631\u062d\u0628\u0627').error,
    'reaction_invalid');
  assert.equal(validateReaction('\x01\x02').error, 'reaction_invalid');
  assert.equal(validateReaction('<<<').error, 'reaction_invalid');
  assert.equal(validateReaction(ZW).error, 'reaction_invalid');
  assert.deepEqual(validateReaction('\u{1F525}'), { value: '\u{1F525}' });
  assert.deepEqual(validateReaction(null), { value: null });
});

test('time/watermark/status/sync/typing strict numbers', () => {
  assert.equal(canEditMessage(NOW - 1000, NOW), true);
  assert.equal(canEditMessage(NOW + 10 * 365 * 864e5, NOW), false);
  assert.equal(canDeleteForAll(Infinity, NOW), false);
  assert.equal(canEditMessage(String(NOW), NOW), false);
  assert.equal(canEditMessage(1n, NOW), false);
  assert.equal(advanceWatermark(5, 8, 10), 8);
  assert.equal(advanceWatermark(0, 1e20, 1e20), 0);
  assert.equal(messageStatus(5, 5, 5), 'seen');
  assert.equal(messageStatus(null, 0, 0), 'sent');
  assert.equal(messageStatus('5', 0, '10'), 'sent');
  assert.equal(messageStatus(-5, 0, 0), 'sent');
  assert.equal(messageStatus(Symbol(), 0, 0), 'sent');
  assert.deepEqual(syncPlan(0, 100, 10.5),
    { from: 0, to: 100, hasMore: false, missing: 100 });
  assert.deepEqual(syncPlan(0, 100, 10n),
    { from: 0, to: 100, hasMore: false, missing: 100 });
  assert.equal(isTyping(NOW + 1000, NOW), true);
  assert.equal(isTyping(Infinity, NOW), false);
  assert.equal(isTyping(NOW + 1000, String(NOW)), false);
});

test('presence/call: type confusion grants nothing', () => {
  const hidden = { online: false, last_seen_at: null, visible: false };
  assert.deepEqual(presenceView(null, false), hidden);
  assert.deepEqual(
    presenceView({ visibility: 'nobody', online: true, lastSeenAt: 123 }, 'false'),
    hidden);
  assert.deepEqual(presenceView(
    { visibility: 'contacts', isContact: 'false', online: true, lastSeenAt: 123 },
    false), hidden);
  assert.deepEqual(presenceView(
    { visibility: 'everyone', online: 'false', lastSeenAt: { x: 1 } }, false),
    { online: false, last_seen_at: null, visible: true });
  assert.deepEqual(presenceView(getter('visibility'), false), hidden);
  assert.deepEqual(presenceView(
    { visibility: 'everyone', online: true, lastSeenAt: 123 }, false),
    { online: true, last_seen_at: 123, visible: true });
  assert.equal(nextCallState('ringing', 'accept', 'callee'), 'accepted');
  assert.equal(nextCallState('ringing', 'fail', 'attacker'), null);
  assert.equal(nextCallState('accepted', 'fail', undefined), null);
  assert.equal(nextCallState('accepted', 'fail', 'system'), 'failed');
});

test('signal + ICE parsing reject malformed payloads/urls', () => {
  const circ = {}; circ.self = circ;
  assert.equal(validateSignal(
    { type: 'mute', client_signal_id: 'abcdefgh', payload: circ }).error,
    'signal_payload_invalid');
  assert.equal(validateSignal(
    { type: 'mute', client_signal_id: 'abcdefgh', payload: { n: 1n } }).error,
    'signal_payload_invalid');
  assert.equal(validateSignal(
    { type: 'mute', client_signal_id: 'abcdefgh', payload: [1, 2] }).error,
    'signal_payload_invalid');
  assert.equal(validateSignal(
    { type: 'offer', client_signal_id: 'abcdefgh', payload: { sdp: '   ' } })
    .error, 'sdp_required');
  assert.equal(validateSignal(
    { type: 'ice', client_signal_id: 'abcdefgh', payload: { candidate: {} } })
    .error, 'candidate_invalid');
  assert.equal(validateSignal(getter('type')).error, 'body_invalid');
  assert.ok(validateSignal({
    type: 'ice', client_signal_id: 'abcdefgh',
    payload: { candidate: { candidate: 'candidate:1 1 udp 1 1.2.3.4 9 typ host' } },
  }).value);
  const stunOnly = {
    iceServers: [{ urls: 'stun:stun.cloudflare.com:3478' }],
    turn_configured: false,
  };
  for (const bad of [
    '[{"urls":"turn:"}]',
    '[{"urls":"turn:evil.com\\r\\nX: y"}]',
    '[{"urls":"turn: evil.com"}]',
    '[{"urls":"stun:evil.com:99999"}]',
    '[{"urls":"turn:evil.com#x"}]',
    '[{"urls":"turn:user:pass@evil.com"}]',
    '[{"urls":"turn:evil.com","username":"u","credential":"a\\r\\nb"}]',
    JSON.stringify([{
      urls: 'turn:evil.com',
      username: 'u'.repeat(5000), credential: 'c'.repeat(5000),
    }]),
  ]) {
    assert.deepEqual(parseIceServers(bad), stunOnly, bad.slice(0, 60));
  }
  assert.deepEqual(parseIceServers(
    '[{"urls":["turn:turn.example.com:3478?transport=udp"],'
    + '"username":"u","credential":"c"}]'),
  {
    iceServers: [{
      urls: 'turn:turn.example.com:3478?transport=udp',
      username: 'u', credential: 'c',
    }],
    turn_configured: true,
  });
});

test('auctions: malformed money/time never accepts or resurrects', () => {
  const bid = {
    amountMinor: 200, currentPriceMinor: 100, startPriceMinor: 50,
    minIncrementMinor: 50, endsAt: NOW + 1000, nowMs: NOW, status: 'live',
  };
  assert.ok(validateBid(bid).value);
  assert.equal(validateBid(null).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, amountMinor: 1, currentPriceMinor: null, startPriceMinor: NaN }).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, amountMinor: 1, minIncrementMinor: NaN }).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, currentPriceMinor: '100' }).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, endsAt: NaN }).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, currentPriceMinor: null, startPriceMinor: -500 }).error, 'auction_invalid');
  assert.equal(validateBid({ ...bid, currentPriceMinor: 100.5 }).error, 'auction_invalid');
  assert.equal(validateBid(getter('amountMinor')).error, 'auction_invalid');
  assert.equal(extendedEndsAt(NOW + 60000, NOW, 0), NOW + 120000);
  assert.equal(extendedEndsAt(NOW - 100000, NOW, 0), NOW - 100000);
  assert.equal(extendedEndsAt(NaN, NOW, 0), 0);
  assert.equal(extendedEndsAt(NOW + 1000, Infinity, 0), NOW + 1000);
  assert.equal(extendedEndsAt(NOW + 1000, NOW, NaN), NOW + 1000);
  assert.equal(extendedEndsAt(NOW + 1000, NOW, '99'), NOW + 1000);
  assert.equal(auctionViewState({}, NOW), null);
  assert.deepEqual(
    auctionViewState({
      status: 'live', ends_at: NaN,
      reserve_price_minor: null, current_price_minor: 5,
    }, NOW),
    { status: 'ended', ended: true, reserve_met: true, seconds_left: 0 });
  assert.equal(auctionViewState({
    status: 'live', ends_at: NOW + 60000,
    reserve_price_minor: '100', current_price_minor: '50',
  }, NOW).reserve_met, false);
  assert.equal(auctionViewState(getter('status'), NOW), null);
});
