#!/usr/bin/env node
// Seller end-to-end proof harness (2026-12-29, full seller lane).
//
// Why: listings/users are still zero and no real seller has ever run
// account -> publish with photo -> moderation reject -> seller sees
// status -> appeal -> appeal approved -> moderation approve -> seller
// sees active -> cleanup on this stack. This script makes that proof
// repeatable against STAGING (default) or, only with explicit owner
// go-ahead, production with a throwaway test seller whose listing,
// photo and (only when it created the account and E2E_DELETE_ACCOUNT=1)
// account are deleted at the end. It also runs locally against the
// real Worker + real migrations (test/seller-proof-local.test.mjs),
// which is the staging substitute until a staging host exists.
//
// It never invents credentials: tokens/codes come from the
// environment and are never printed. Steps whose inputs are missing
// are reported as SKIPPED with the exact env var needed, never as
// passed, and the exit code stays 2 (proof incomplete).
//
// Seller auth, one of:
//   SELLER_TOKEN=...                       existing throwaway seller
//   E2E_SELLER_EMAIL=... E2E_OTP_CODE=...  email-OTP sign-in; a new
//     email creates the account (that is the account proof). Get the
//     code first with:  BASE=... E2E_SELLER_EMAIL=... \
//       node workers/scripts/seller-e2e.mjs --request-otp
//     then read the code from that inbox and re-run with E2E_OTP_CODE.
// Also required for the full proof: ADMIN_TOKEN (moderator/admin in
// the same country, never the seller), E2E_CATEGORY_ID, E2E_CITY_ID.
// Optional: E2E_COUNTRY (default EG), EXPECT_BUILD=<sha> (health must
// report that exact build; merged != live), E2E_DELETE_ACCOUNT=1
// (only honoured when this run created the account via OTP).
// Production additionally requires ALLOW_PROD_E2E=1 (owner go-ahead).
// Exit codes: 0 all run steps passed, 1 a step failed,
//             2 required inputs missing (proof incomplete).

export const PROD_HOSTS = [
  'api.shaary.net', 'www.shaary.net', 'shaary.net', 'media.shaary.net',
];

// 1x1 transparent PNG; the photo proof needs real bytes whose length
// and mime match the signed intent, not a stock photo.
export const E2E_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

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

function sellerAuthMissing(env) {
  const has = (k) => typeof env[k] === 'string' && env[k].length > 0;
  if (has('SELLER_TOKEN')) return [];
  const missing = [];
  if (!has('E2E_SELLER_EMAIL')) missing.push('SELLER_TOKEN|E2E_SELLER_EMAIL');
  if (!has('E2E_OTP_CODE')) missing.push('E2E_OTP_CODE');
  return missing;
}

// The ordered proof. `needs` names env vars; a step with unmet needs
// is SKIPPED (proof incomplete), never silently passed. Seller-auth
// steps accept SELLER_TOKEN or E2E_SELLER_EMAIL+E2E_OTP_CODE.
export function planSteps(env) {
  const has = (k) => typeof env[k] === 'string' && env[k].length > 0;
  const seller = sellerAuthMissing(env);
  const listing = [...seller,
    ...['E2E_CATEGORY_ID', 'E2E_CITY_ID'].filter((k) => !has(k))];
  const adminListing = [...listing,
    ...(has('ADMIN_TOKEN') ? [] : ['ADMIN_TOKEN'])];
  const steps = [
    ['health-build', []],
    ['auth-providers', []],
    ['meta-countries', []],
    ['browse-before', []],
    ['account', seller],
    ['seller-me', seller],
    ['create-listing', listing],
    ['photo-intent', listing],
    ['photo-put', listing],
    ['photo-complete', listing],
    ['listing-detail-with-photo', listing],
    ['listing-in-mine', listing],
    ['moderate-reject', adminListing],
    ['seller-sees-rejection', adminListing],
    ['appeal', adminListing],
    ['appeal-approve', adminListing],
    ['seller-sees-pending-review', adminListing],
    ['moderate-approve', adminListing],
    ['seller-sees-active', adminListing],
    ['browse-contains-listing', adminListing],
    ['cleanup-delete-listing', listing],
    ['cleanup-delete-media', listing],
    // Account deletion only for an account this run created via OTP
    // and only on explicit opt-in; a supplied-token seller is never
    // deleted by a proof run.
    // S10 deletion re-auth: a fresh verify_contact OTP code
    // (E2E_DELETE_OTP_CODE) proves the inbox again before deletion.
    ['cleanup-delete-account',
      !has('SELLER_TOKEN') && has('E2E_SELLER_EMAIL')
        && env.E2E_DELETE_ACCOUNT === '1'
        ? [...seller,
            ...(has('E2E_DELETE_OTP_CODE') ? [] : ['E2E_DELETE_OTP_CODE'])]
        : ['E2E_DELETE_ACCOUNT=1']],
  ];
  return steps
    // A supplied-token seller is never deleted, so that step is not
    // part of its proof at all (not a skip that blocks exit 0).
    .filter(([id]) => id !== 'cleanup-delete-account' || !has('SELLER_TOKEN'))
    .map(([id, missing]) => ({ id, missing: [...new Set(missing)] }));
}

export function redact(value) {
  // Report lines must never carry a token, even inside an error body.
  return String(value).replace(/Bearer\s+\S+/gi, 'Bearer <redacted>')
    .replace(/(token|secret|password)["']?\s*[:=]\s*["']?[^"',\s}]+/gi, '$1=<redacted>');
}

async function call(base, method, path, token, body, raw) {
  const url = /^https?:\/\//.test(path) ? path : base + path;
  const res = await fetch(url, {
    method,
    headers: {
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...(raw ? raw.headers : body ? { 'content-type': 'application/json' } : {}),
    },
    body: raw ? raw.bytes : body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, json };
}

export async function requestOtp(env, fetchImpl, purpose = 'login') {
  const base = assertSafeBase(env.BASE, env.ALLOW_PROD_E2E);
  if (!env.E2E_SELLER_EMAIL) throw new Error('E2E_SELLER_EMAIL is required');
  const doCall = fetchImpl
    ? (m, p, t, b) => fetchImpl(base, m, p, t, b)
    : (m, p, t, b) => call(base, m, p, t, b);
  return doCall('POST', '/api/auth/otp/request', null, {
    channel: 'email',
    identifier: env.E2E_SELLER_EMAIL,
    country_code: (env.E2E_COUNTRY || 'EG').toUpperCase(),
    purpose,
  });
}

export async function runSellerE2e(env, fetchImpl) {
  const base = assertSafeBase(env.BASE, env.ALLOW_PROD_E2E);
  const country = (env.E2E_COUNTRY || 'EG').toUpperCase();
  const steps = planSteps(env);
  const results = [];
  let sellerToken = env.SELLER_TOKEN || null;
  let listingId = null;
  let mediaId = null;
  let upload = null;
  let appealId = null;
  const png = Buffer.from(E2E_PNG_BASE64, 'base64');
  const doCall = fetchImpl
    ? (m, p, t, b, raw) => fetchImpl(base, m, p, t, b, raw)
    : (m, p, t, b, raw) => call(base, m, p, t, b, raw);
  const record = (id, ok, detail) =>
    results.push({ id, status: ok === null ? 'skipped' : ok ? 'pass' : 'fail', detail: redact(detail || '') });
  const detailStatus = async () => {
    const r = await doCall('GET', '/api/listings/' + listingId, sellerToken);
    return r;
  };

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
      } else if (step.id === 'browse-before') {
        const r = await doCall('GET', '/api/listings?country=' + country + '&limit=5');
        const items = r.json?.items;
        record(step.id, r.status === 200 && Array.isArray(items),
          'items=' + (Array.isArray(items) ? items.length : 'n/a'));
      } else if (step.id === 'account') {
        if (sellerToken) {
          record(step.id, true, 'existing SELLER_TOKEN supplied');
        } else {
          const r = await doCall('POST', '/api/auth/otp/verify', null, {
            channel: 'email',
            identifier: env.E2E_SELLER_EMAIL,
            code: env.E2E_OTP_CODE,
            country_code: country,
            purpose: 'login',
            platform: 'web',
          });
          sellerToken = r.json?.access_token || null;
          record(step.id, r.status === 200 && Boolean(sellerToken)
            && Boolean(r.json?.user?.id),
            'status=' + r.status + ' user_created_or_signed_in='
            + String(Boolean(r.json?.user?.id)));
        }
      } else if (step.id === 'seller-me') {
        const r = await doCall('GET', '/api/auth/me', sellerToken);
        record(step.id, r.status === 200, 'status=' + r.status);
      } else if (step.id === 'create-listing') {
        const r = await doCall('POST', '/api/listings', sellerToken, {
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
      } else if (step.id === 'photo-intent') {
        const r = await doCall('POST', '/api/media/upload/intent', sellerToken, {
          kind: 'image', scope: 'listing', listing_id: listingId,
          mime_type: 'image/png', size_bytes: png.length,
          width: 1, height: 1, sort_order: 0,
          idempotency_key: 'seller-e2e-' + listingId,
        });
        mediaId = r.json?.media?.id || null;
        upload = r.json?.upload || null;
        record(step.id, (r.status === 200 || r.status === 201)
          && Boolean(mediaId) && Boolean(upload?.url),
          'status=' + r.status + ' media_status=' + String(r.json?.media?.status)
          + (r.json?.code ? ' code=' + r.json.code : ''));
      } else if (step.id === 'photo-put') {
        const r = await doCall('PUT', upload.url, null, null, {
          bytes: png,
          headers: { 'content-type': 'image/png', 'content-length': String(png.length) },
        });
        record(step.id, r.status >= 200 && r.status < 300,
          'status=' + r.status + ' bytes=' + png.length);
      } else if (step.id === 'photo-complete') {
        const r = await doCall('POST', '/api/media/upload/complete', sellerToken,
          { media_id: mediaId });
        record(step.id, r.status === 200 && r.json?.media?.status === 'ready'
          && Boolean(r.json?.media?.url),
          'status=' + r.status + ' media_status=' + String(r.json?.media?.status));
      } else if (step.id === 'listing-detail-with-photo') {
        const r = await detailStatus();
        const images = r.json?.images;
        record(step.id, r.status === 200 && r.json?.id === listingId
          && Array.isArray(images) && images.length >= 1,
          'status=' + r.status + ' listing_status=' + String(r.json?.status)
          + ' images=' + (Array.isArray(images) ? images.length : 'n/a'));
      } else if (step.id === 'listing-in-mine') {
        const r = await doCall('GET', '/api/listings/me/mine', sellerToken);
        const items = r.json?.items || r.json?.listings || [];
        record(step.id, r.status === 200
          && items.some((i) => i && i.id === listingId),
          'mine=' + items.length);
      } else if (step.id === 'moderate-reject') {
        const r = await doCall('POST', '/api/listings/' + listingId + '/moderate',
          env.ADMIN_TOKEN, { decision: 'reject', reason: 'seller-e2e proof' });
        record(step.id, r.status === 200 && r.json?.status === 'rejected',
          'status=' + r.status + ' listing_status=' + String(r.json?.status));
      } else if (step.id === 'seller-sees-rejection') {
        const r = await detailStatus();
        record(step.id, r.status === 200 && r.json?.status === 'rejected'
          && r.json?.moderation_reason === 'seller-e2e proof',
          'seller_visible_status=' + String(r.json?.status)
          + ' moderation_reason_visible='
          + String(r.json?.moderation_reason === 'seller-e2e proof'));
      } else if (step.id === 'appeal') {
        const r = await doCall('POST', '/api/listings/' + listingId + '/appeal',
          sellerToken, { reason: 'seller-e2e proof appeal' });
        appealId = r.json?.appeal_id || r.json?.id || null;
        record(step.id, r.status === 200 && Boolean(appealId)
          && r.json?.status === 'pending',
          'status=' + r.status + ' appeal_status=' + String(r.json?.status));
      } else if (step.id === 'appeal-approve') {
        const r = await doCall('POST',
          '/api/admin/listings/appeals/' + appealId + '/decide?country=' + country,
          env.ADMIN_TOKEN, { decision: 'approve', reason: 'seller-e2e proof' });
        record(step.id, r.status === 200 && r.json?.status === 'approved',
          'status=' + r.status + ' appeal_status=' + String(r.json?.status)
          + (r.json?.code ? ' code=' + r.json.code : ''));
      } else if (step.id === 'seller-sees-pending-review') {
        const r = await detailStatus();
        record(step.id, r.status === 200 && r.json?.status === 'pending_review',
          'seller_visible_status=' + String(r.json?.status));
      } else if (step.id === 'moderate-approve') {
        const r = await doCall('POST', '/api/listings/' + listingId + '/moderate',
          env.ADMIN_TOKEN, { decision: 'approve', reason: 'seller-e2e proof' });
        record(step.id, r.status === 200 && r.json?.status === 'active',
          'status=' + r.status + ' listing_status=' + String(r.json?.status));
      } else if (step.id === 'seller-sees-active') {
        const r = await detailStatus();
        record(step.id, r.status === 200 && r.json?.status === 'active',
          'seller_visible_status=' + String(r.json?.status));
      } else if (step.id === 'browse-contains-listing') {
        const r = await doCall('GET',
          '/api/listings?country=' + country + '&limit=50');
        const items = r.json?.items || [];
        record(step.id, r.status === 200
          && items.some((i) => i && i.id === listingId),
          'browse_items=' + items.length);
      } else if (step.id === 'cleanup-delete-listing') {
        const r = await doCall('DELETE', '/api/listings/' + listingId, sellerToken);
        record(step.id, r.status === 200 || r.status === 204, 'status=' + r.status);
      } else if (step.id === 'cleanup-delete-media') {
        const r = await doCall('DELETE', '/api/media/' + mediaId, sellerToken);
        record(step.id, r.status === 200 || r.status === 204, 'status=' + r.status);
      } else if (step.id === 'cleanup-delete-account') {
        const r = await doCall('POST', '/api/auth/request-account-deletion', sellerToken,
          { confirm: true, code: env.E2E_DELETE_OTP_CODE });
        record(step.id, r.status === 200 && r.json?.success === true,
          'status=' + r.status);
      }
    } catch (err) {
      record(step.id, false, String(err && err.message || err));
    }
  }
  const failed = results.filter((r) => r.status === 'fail').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;
  const passed = results.filter((r) => r.status === 'pass').length;
  return { base, country, results, passed, failed, skipped,
    listingId, mediaId, appealId,
    exitCode: failed ? 1 : skipped ? 2 : 0 };
}

if (import.meta.url === 'file://' + process.argv[1]) {
  const dry = process.argv.includes('--dry-run');
  try {
    const base = assertSafeBase(process.env.BASE, process.env.ALLOW_PROD_E2E);
    if (process.argv.includes('--request-otp')) {
      const r = await requestOtp(process.env);
      console.log('otp-request status=' + r.status
        + ' challenge=' + String(Boolean(r.json?.challenge_id))
        + ' expires_in_seconds=' + String(r.json?.expires_in_seconds));
      console.log('Read the code from the E2E_SELLER_EMAIL inbox, then re-run '
        + 'with E2E_OTP_CODE set (never paste the code anywhere else).');
      process.exit(r.status === 200 ? 2 : 1);
    }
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
    console.log('passed=' + report.passed + ' failed=' + report.failed
      + ' skipped=' + report.skipped);
    process.exit(report.exitCode);
  } catch (err) {
    console.error(redact(String(err && err.message || err)));
    process.exit(2);
  }
}
