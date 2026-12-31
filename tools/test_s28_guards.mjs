// S28/S29 static guards: analytics consent, load-script prod refusal,
// IndexNow honesty. Run: node --test tools/test_s28_guards.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('GA/PostHog load only after analytics consent, no session recording', () => {
  const html = read('frontend/public/index.html');
  // Consent gate lives in boot.js; the PostHog loader was moved out
  // of the inline script into posthog-loader.js (CSP hashes).
  const boot = read('frontend/public/boot.js');
  const loaderSrc = read('frontend/public/posthog-loader.js');
  assert.match(html, /posthog-loader\.js/);
  assert.match(boot, /hp_analytics_consent/);
  assert.match(loaderSrc, /disable_session_recording: true/);
  assert.doesNotMatch(loaderSrc, /session_recording: \{/);
  // PostHog init must sit inside the consent-gated loader, not top level.
  const loader = loaderSrc.indexOf('function loadPostHog()');
  const init = loaderSrc.indexOf('posthog.init(');
  assert.ok(loader !== -1 && init > loader);
  assert.match(loaderSrc, /__shaaryAnalyticsConsent/);
  assert.match(loaderSrc, /opt_out_capturing/);
});

test('load scripts refuse production with no override', () => {
  for (const f of [
    'workers/loadtest/k6-twice-peak.js',
    'workers/loadtest/k6-staging-tiers.js',
    'workers/scale-paid/load/k6-2x-peak.js',
    'workers/scale-paid/load/k6-ws-chat.js',
    'workers/loadtest/k6-mixed-operations.js',
  ]) {
    const src = read(f);
    assert.doesNotMatch(src, /ALLOW_PROD|ALLOW_NON_STAGING/, f);
    // Shared hard guard (S33A), not just a warning comment.
    assert.match(src, /assertLoad(Target|WsUrl)/, f);
    assert.match(src, /loadtest\/lib\/guard\.js|\.\/lib\/guard\.js/, f);
    assert.match(src, /production|staging only/i, f);
    assert.match(src, /staging/i, f);
  }
});

test('IndexNow honesty: no instant-Google-indexing claim in SEO code', () => {
  const seo = read('workers/src/phase7-seo.ts');
  assert.match(seo, /Google does not consume/);
  assert.doesNotMatch(seo, /instant(ly)? index(ed|ing)? (on|in) Google/i);
});

test('privacy text matches consent-gated vendors', () => {
  const priv = read('frontend/src/pages/StaticPages.js');
  assert.doesNotMatch(priv, /لا نستخدم PostHog ولا Google Analytics/);
  assert.match(priv, /دون تسجيل جلسات أبداً/);
});
