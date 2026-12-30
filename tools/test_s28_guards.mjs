// S28/S29 static guards: analytics consent, load-script prod refusal,
// IndexNow honesty. Run: node --test tools/test_s28_guards.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('GA/PostHog load only after analytics consent, no session recording', () => {
  const html = read('frontend/public/index.html');
  assert.match(html, /hp_analytics_consent/);
  assert.match(html, /disable_session_recording: true/);
  assert.doesNotMatch(html, /session_recording: \{/);
  // PostHog init must sit inside the consent-gated loader, not top level.
  const loader = html.indexOf('function loadPostHog()');
  const init = html.indexOf('posthog.init(');
  assert.ok(loader !== -1 && init > loader);
  assert.match(html, /opt_out_capturing/);
});

test('load scripts refuse production with no override', () => {
  for (const f of [
    'workers/loadtest/k6-twice-peak.js',
    'workers/loadtest/k6-staging-tiers.js',
    'workers/scale-paid/load/k6-2x-peak.js',
    'workers/scale-paid/load/k6-ws-chat.js',
  ]) {
    const src = read(f);
    assert.doesNotMatch(src, /ALLOW_PROD|ALLOW_NON_STAGING/, f);
    assert.match(src, /never run on production/, f);
    assert.match(src, /staging/, f);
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
