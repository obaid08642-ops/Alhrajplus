#!/usr/bin/env node
// Seller end-to-end proof harness (2026-12-29).
//
// Why: listings/users are still zero and no real seller has ever run
// login -> publish -> search -> detail -> moderation on this stack.
// This script makes that proof repeatable against STAGING (default)
// or, only with explicit owner go-ahead, production with a throwaway
// test seller whose listing is deleted at the end.
//
// It never invents credentials: tokens come from the environment and
// are never printed. Steps whose inputs are missing are reported as
// SKIPPED with the exact env var needed, never as passed.
//
// Usage:
//   BASE=https://<staging-host> node workers/scripts/seller-e2e.mjs --dry-run
//   BASE=https://<staging-host> SELLER_TOKEN=... ADMIN_TOKEN=... \
//     E2E_COUNTRY=EG E2E_CATEGORY_ID=... E2E_CITY_ID=... \
//     node workers/scripts/seller-e2e.mjs
// Production additionally requires ALLOW_PROD_E2E=1 (owner go-ahead).
// EXPECT_BUILD=<sha> makes the health step fail unless /health reports
// that exact build (merged != live proof).
// Exit codes: 0 all run steps passed, 1 a step failed,
//             2 required inputs missing (proof incomplete).

export const PROD_HOSTS = [
  'api.shaary.net', 'www.shaary.net', 'shaary.net', 'media.shaary.net',
];

export function assertSafeBase(rawBase, allowProd) {
  const base = String(rawBase || '').replace(/\/+$/, '');
  if (!base) throw new Error('BASE is required (no production default)');
  let url;
  try { url = new URL(base); } catch { throw new Error('BASE is not a valid URL'); }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost'
      && url.hostname !== '127.0.0.1') {
    throw new Error('BASE must be https (localhost excepted)');
  }
  if (PROD_HOSTS.includes(url.hostname.toLowerCase()) && allowProd !== '1') {
    throw new Error(
      'Refusing production host ' + url.hostname
      + ': use staging, or set ALLOW_PROD_E2E=1 with owner go-ahead');
  }
  return base;
}

// The ordered proof. `needs` names env vars; a step with unmet needs
// is SKIPPED (proof incomplete), never silently passed.
export function planSteps(env) {
  const has = (k) => typeof env[k] === 'string' && env[k].length > 0;
  return [
    { id: 'health-build', needs: [] },
    { id: 'auth-providers', needs: [] },
    { id: 'meta-countries', needs: [] },
    { id: 'browse-empty-or-seeded', needs: [] },
    { id: 'seller-me', needs: ['SELLER_TOKEN'] },
    { id: 'create-listing', needs: ['SELLER_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
    { id: 'listing-in-mine', needs: ['SELLER_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
    { id: 'listing-detail', needs: ['SELLER_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
    { id: 'moderate-reject', needs: ['ADMIN_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
    { id: 'seller-sees-rejection', needs: ['SELLER_TOKEN', 'ADMIN_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
    { id: 'cleanup-delete', needs: ['SELLER_TOKEN', 'E2E_CATEGORY_ID', 'E2E_CITY_ID'] },
  ].map((s) => ({ ...s, missing: s.needs.filter((k) => !has(k)) }));
}

export function redact(value) {
  // Report lines must never carry a token, even inside an error body.
  return String(value).replace(/Bearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/(token|secret|password)["']?\s*[:=]\s*["']?[^"',\s}]+/gi, '$1=<redacted>');
}

async function call(base, method, path, token, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json };
}

export async function runSellerE2e(env, fetchImpl) {
  const base = assertSafeBase(env.BASE, env.ALLOW_PROD_E2E);
  const country = (env.E2E_COUNTRY || 'EG').toUpperCase();
  const steps = planSteps(env);
  const results = [];
  let listingId = null;
  const doCall = fetchImpl
    ? (m, p, t, b) => fetchImpl(base, m, p, t, b)
    : (m, p, t, b) => call(base, m, p, t, b);
  const record = (id, ok, detail) =>
    results.push({ id, status: ok === null ? 'skipped' : ok ? 'pass' : 'fail', detail: redact(detail || '') });

  for (const step of steps) {
    if (step.missing.length) {
      record(step.id, null, 'missing env: ' + step.missing.join(', '));
      continue;
    }
    try {
      if (step.id === 'health-build') {
        const r = await doCall('GET', '/health');
        const build = r.json && r.json.build;
        const expect = env.EXPECT_BUILD;
        record(step.id, r.status === 200 && r.json?.status === 'ok'
          && (!expect || build === expect),
          'build=' + String(build) + (expect ? ' expect=' + expect : ''));
      } else if (step.id === 'auth-providers') {
        const r = await doCall('GET', '/api/auth/providers');
        record(step.id, r.status === 200 && r.json?.email_otp === true,
          'email_otp=' + String(r.json?.email_otp)
          + ' telegram_otp=' + String(r.json?.telegram_otp));
      } else if (step.id === 'meta-countries') {
        const r = await doCall('GET', '/api/meta/countries');
        record(step.id, r.status === 200, 'status=' + r.status);
      } else if (step.id === 'browse-empty-or-seeded') {
        const r = await doCall('GET', '/api/listings?country=' + country + '&limit=5');
        const items = r.json?.items;
        record(step.id, r.status === 200 && Array.isArray(items),
          'items=' + (Array.isArray(items) ? items.length : 'n/a'));
      } else if (step.id === 'seller-me') {
        const r = await doCall('GET', '/api/auth/me', env.SELLER_TOKEN);
        record(step.id, r.status === 200, 'status=' + r.status);
      } else if (step.id === 'create-listing') {
        const r = await doCall('POST', '/api/listings', env.SELLER_TOKEN, {
          title: 'E2E proof listing ' + new Date().toISOString(),
          description: 'Automated seller proof; deleted by cleanup step.',
          category_id: env.E2E_CATEGORY_ID,
          city_id: env.E2E_CITY_ID,
          price_type: 'fixed',
          price_minor: 10000,
          client_id: 'seller-e2e-' + Date.now(),
        });
        listingId = r.json?.id || null;
        record(step.id, (r.status === 200 || r.status === 201) && Boolean(listingId),
          'status=' + r.status + ' listing_status=' + String(r.json?.status));
      } else if (step.id === 'listing-in-mine') {
        const r = await doCall('GET', '/api/listings/me/mine', env.SELLER_TOKEN);
        const items = r.json?.items || r.json?.listings || [];
        record(step.id, r.status === 200
          && items.some((i) => i && i.id === listingId),
          'mine=' + items.length);
      } else if (step.id === 'listing-detail') {
        const r = await doCall('GET', '/api/listings/' + listingId, env.SELLER_TOKEN);
        record(step.id, r.status === 200 && r.json?.id === listingId,
          'status=' + r.status + ' listing_status=' + String(r.json?.status));
      } else if (step.id === 'moderate-reject') {
        const r = await doCall('POST', '/api/listings/' + listingId + '/moderate',
          env.ADMIN_TOKEN, { decision: 'reject', reason: 'seller-e2e proof' });
        record(step.id, r.status === 200, 'status=' + r.status
          + ' listing_status=' + String(r.json?.status));
      } else if (step.id === 'seller-sees-rejection') {
        const r = await doCall('GET', '/api/listings/' + listingId, env.SELLER_TOKEN);
        const st = String(r.json?.status || '');
        record(step.id, r.status === 200 && st !== 'active' && st !== '',
          'seller_visible_status=' + st);
      } else if (step.id === 'cleanup-delete') {
        const r = await doCall('DELETE', '/api/listings/' + listingId, env.SELLER_TOKEN);
        record(step.id, r.status === 200 || r.status === 204, 'status=' + r.status);
      }
    } catch (err) {
      record(step.id, false, String(err && err.message || err));
    }
  }
  const failed = results.filter((r) => r.status === 'fail').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  return { base, country, results, failed, skipped,
    exitCode: failed ? 1 : skipped ? 2 : 0 };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const dry = process.argv.includes('--dry-run');
  try {
    const base = assertSafeBase(process.env.BASE, process.env.ALLOW_PROD_E2E);
    if (dry) {
      console.log('dry-run base=' + base);
      for (const s of planSteps(process.env)) {
        console.log((s.missing.length ? 'SKIP ' : 'RUN  ') + s.id
          + (s.missing.length ? ' (missing ' + s.missing.join(', ') + ')' : ''));
      }
      process.exit(0);
    }
    const report = await runSellerE2e(process.env);
    for (const r of report.results) {
      console.log(r.status.toUpperCase().padEnd(7) + r.id + ' ' + r.detail);
    }
    console.log('failed=' + report.failed + ' skipped=' + report.skipped);
    process.exit(report.exitCode);
  } catch (err) {
    console.error(redact(String(err && err.message || err)));
    process.exit(2);
  }
}
