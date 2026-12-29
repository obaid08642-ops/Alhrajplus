// Operational monitoring / health alert wiring (2026-12-29):
// MONITORING_ALERT_EMAIL + SENTRY_DSN existed in env.ts but nothing
// consumed them, so cron failures were log-only. These tests prove
// the wiring: sanitized issues, honest not_configured, Resend +
// Sentry delivery, KV cooldown dedupe, minute/unknown-cron flood
// guard, and one recovery email -- with no secret ever reflected.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dispatchMonitoringAlert, evaluateCronIssues, fingerprintIssues,
  monitoringAlertConfig, parseSentryDsn,
  monitoringAlertStatus, sendMonitoringTestAlert,
} from '../src/monitoring-alerts.mjs';
import { handleScheduled } from '../src/index.ts';

const NOW = Date.UTC(2026, 11, 29, 2, 0, 0);
const ENV = {
  MONITORING_ALERT_EMAIL: 'ops@example.com',
  EMAIL_OTP_FROM: 'Shaary <no-reply@shaary.net>',
  RESEND_API_KEY: 're_testkey123456',
  BUILD_SHA: 'edaac7aab310f0427b624f129779db98834efaf7',
};
const FAILING = {
  cron: '0 * * * *', minute_tick: false, dbs: 1,
  errors: [], phase5_errors: ['EG:monitoring_failed'],
  phase6_errors: [], phase7: { error: 'phase7_failed' },
};
const HEALTHY = {
  cron: '0 * * * *', minute_tick: false, dbs: 1,
  errors: [], phase5_errors: [], phase6_errors: [], phase7: { ok: true },
};

function fakeKv() {
  const store = new Map();
  return {
    store,
    async get(k) { return store.has(k) ? store.get(k) : null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
  };
}

function fakeFetch(calls, ok = true) {
  return async (url, init) => {
    calls.push({ url, init });
    return {
      ok, status: ok ? 200 : 500,
      json: async () => ({ id: 'msg_test_123' }),
    };
  };
}

test('issues come only from sanitized summary codes', () => {
  assert.deepEqual(evaluateCronIssues(HEALTHY), []);
  assert.deepEqual(evaluateCronIssues(FAILING),
    ['phase5:eg:monitoring_failed', 'phase7:phase7_failed']);
  // Garbage codes (spaces, markup, oversized) never enter an alert.
  assert.deepEqual(evaluateCronIssues({
    ...HEALTHY,
    errors: ['ok_code', 'bad code!', '<script>', 'x'.repeat(200), 42],
  }), ['ok_code']);
  // Zero databases on a real tick is itself a failure; unknown cron
  // does not double-report it.
  assert.deepEqual(evaluateCronIssues({ ...HEALTHY, dbs: 0 }),
    ['no_databases']);
  assert.deepEqual(evaluateCronIssues({
    cron: '', minute_tick: false, dbs: 0, errors: ['unknown_cron'],
    phase5_errors: [], phase6_errors: [], phase7: null,
  }), ['unknown_cron']);
  assert.deepEqual(evaluateCronIssues(null), ['cron_summary_malformed']);
  assert.equal(fingerprintIssues(['b', 'a']), fingerprintIssues(['a', 'b']));
});

test('config is honest: malformed settings are not configured', () => {
  assert.equal(monitoringAlertConfig({}).configured, false);
  assert.equal(monitoringAlertConfig({
    ...ENV, MONITORING_ALERT_EMAIL: 'not-an-email',
  }).emailConfigured, false);
  assert.equal(monitoringAlertConfig({
    ...ENV, EMAIL_OTP_FROM: 'x@y.z\r\nBcc: evil@example.com',
  }).emailConfigured, false);
  assert.equal(monitoringAlertConfig(ENV).emailConfigured, true);
  // Sentry DSN strictness: https + public key + numeric project only.
  assert.ok(parseSentryDsn('https://abc123def456@o1.ingest.sentry.io/42'));
  assert.equal(parseSentryDsn('http://abc123def456@o1.ingest.sentry.io/42'), null);
  assert.equal(parseSentryDsn('https://abc123def456:secret@o1.ingest.sentry.io/42'), null);
  assert.equal(parseSentryDsn('https://abc123def456@o1.ingest.sentry.io/abc'), null);
  assert.equal(parseSentryDsn('garbage'), null);
});

test('failing tick emails ops once, then KV cooldown suppresses repeats', async () => {
  const kv = fakeKv();
  const calls = [];
  const first = await dispatchMonitoringAlert(ENV, FAILING,
    { now: NOW, kv, fetchImpl: fakeFetch(calls) });
  assert.equal(first.status, 'sent');
  assert.deepEqual(first.channels, { email: true, sentry: false });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.to, ['ops@example.com']);
  assert.match(body.text, /phase5:eg:monitoring_failed/);
  assert.match(body.text, /build: edaac7a/);
  // No secret value in the alert body or the returned result.
  assert.ok(!calls[0].init.body.includes(ENV.RESEND_API_KEY));
  assert.ok(!JSON.stringify(first).includes(ENV.RESEND_API_KEY));
  assert.ok(!JSON.stringify(first).includes('ops@example.com'));

  const second = await dispatchMonitoringAlert(ENV, FAILING,
    { now: NOW + 60_000, kv, fetchImpl: fakeFetch(calls) });
  assert.equal(second.status, 'suppressed_cooldown');
  assert.equal(calls.length, 1);
});

test('healthy tick after an alert sends one recovery email and clears', async () => {
  const kv = fakeKv();
  const calls = [];
  await dispatchMonitoringAlert(ENV, FAILING,
    { now: NOW, kv, fetchImpl: fakeFetch(calls) });
  const recovered = await dispatchMonitoringAlert(ENV, HEALTHY,
    { now: NOW + 3_600_000, kv, fetchImpl: fakeFetch(calls) });
  assert.equal(recovered.status, 'recovery_sent');
  assert.match(JSON.parse(calls[1].init.body).subject, /recovered/);
  const again = await dispatchMonitoringAlert(ENV, HEALTHY,
    { now: NOW + 7_200_000, kv, fetchImpl: fakeFetch(calls) });
  assert.equal(again.status, 'healthy');
  assert.equal(calls.length, 2);
});

test('unconfigured, minute-tick and unknown-cron flood guards', async () => {
  const calls = [];
  const unconfigured = await dispatchMonitoringAlert({}, FAILING,
    { now: NOW, kv: fakeKv(), fetchImpl: fakeFetch(calls) });
  assert.equal(unconfigured.status, 'not_configured');
  // Minute tick without KV dedupe never emails (flood guard)...
  const minute = await dispatchMonitoringAlert(ENV,
    { ...FAILING, cron: '* * * * *', minute_tick: true, phase7: null },
    { now: NOW, kv: null, fetchImpl: fakeFetch(calls) });
  assert.equal(minute.status, 'skipped_minute_tick');
  // ...and neither does a misconfigured unknown cron trigger.
  const unknown = await dispatchMonitoringAlert(ENV, {
    cron: '', minute_tick: false, dbs: 0, errors: ['unknown_cron'],
    phase5_errors: [], phase6_errors: [], phase7: null,
  }, { now: NOW, kv: null, fetchImpl: fakeFetch(calls) });
  assert.equal(unknown.status, 'skipped_minute_tick');
  assert.equal(calls.length, 0);
  // Hourly tick without KV still alerts (cadence-bounded).
  const hourly = await dispatchMonitoringAlert(ENV, FAILING,
    { now: NOW, kv: null, fetchImpl: fakeFetch(calls) });
  assert.equal(hourly.status, 'sent');
  assert.equal(calls.length, 1);
});

test('sentry channel posts a bounded envelope, DSN never in body', async () => {
  const calls = [];
  const env = { SENTRY_DSN: 'https://abc123def456@o1.ingest.sentry.io/42' };
  const result = await dispatchMonitoringAlert(env, FAILING,
    { now: NOW, kv: fakeKv(), fetchImpl: fakeFetch(calls) });
  assert.equal(result.status, 'sent');
  assert.deepEqual(result.channels, { email: false, sentry: true });
  assert.equal(calls[0].url, 'https://o1.ingest.sentry.io/api/42/envelope/');
  assert.ok(!calls[0].init.body.includes('abc123def456'));
  assert.match(calls[0].init.body, /phase7:phase7_failed/);
  // Delivery failure is reported, never thrown.
  const failed = await dispatchMonitoringAlert(env, FAILING,
    { now: NOW, kv: fakeKv(), fetchImpl: fakeFetch([], false) });
  assert.equal(failed.status, 'send_failed');
});

test('handleScheduled wires monitoring_alert into the tick summary', async () => {
  // No DB bindings + no alert settings: honest not_configured, and
  // the tick itself still completes (alerting never breaks cron).
  const summary = await handleScheduled({}, '0 * * * *');
  assert.equal(summary.dbs, 0);
  assert.equal(summary.monitoring_alert, 'not_configured');
  const unknown = await handleScheduled({}, '*/5 * * * *');
  assert.ok(unknown.errors.includes('unknown_cron'));
  assert.equal(unknown.monitoring_alert, 'not_configured');
});

test('manual test alert proves delivery through the real channels', async () => {
  assert.deepEqual(monitoringAlertStatus(ENV),
    { email_configured: true, sentry_configured: false, configured: true });
  assert.deepEqual(monitoringAlertStatus({}),
    { email_configured: false, sentry_configured: false, configured: false });
  const calls = [];
  const sent = await sendMonitoringTestAlert(ENV,
    { now: NOW, fetchImpl: fakeFetch(calls) });
  assert.equal(sent.status, 'sent');
  assert.deepEqual(sent.channels, { email: true, sentry: false });
  // Provider message id is the verifiable delivery proof handle.
  assert.deepEqual(sent.provider_ids, { email: 'msg_test_123', sentry: null });
  assert.equal(calls.length, 1);
  assert.match(calls[0].init.body, /TEST alert/);
  // Result never reflects the address or the key.
  assert.ok(!JSON.stringify(sent).includes('ops@example.com'));
  assert.ok(!JSON.stringify(sent).includes(ENV.RESEND_API_KEY));
  const none = await sendMonitoringTestAlert({}, { now: NOW, fetchImpl: fakeFetch([]) });
  assert.equal(none.status, 'not_configured');
  const failed = await sendMonitoringTestAlert(ENV,
    { now: NOW, fetchImpl: fakeFetch([], false) });
  assert.equal(failed.status, 'send_failed');
  assert.deepEqual(failed.provider_ids, { email: null, sentry: null });
  // A malformed provider id is never reflected.
  const weird = await sendMonitoringTestAlert(ENV, {
    now: NOW,
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ id: 'x'.repeat(500) + ' ops@example.com' }),
    }),
  });
  assert.equal(weird.provider_ids.email, null);
});
