// Operational monitoring / health alert wiring (2026-12-29).
//
// The settings existed but nothing consumed them: MONITORING_ALERT_EMAIL
// and SENTRY_DSN were declared in env.ts only, so a failing cron tick
// (phase5/6/7 errors, malformed DB bindings, unknown cron) was visible
// only in Worker logs nobody watches before ads/users arrive. This
// module wires those settings to the scheduled-tick summary:
//
//   - Issues are derived ONLY from the sanitized cron summary codes
//     (allowlisted [a-z0-9_:-] tokens). No request data, user data,
//     secrets, DSNs or email addresses ever enter an alert body or a
//     log line produced here.
//   - Email channel: Resend, same contract as email OTP
//     (from EMAIL_OTP_FROM, key RESEND_API_KEY or EMAIL_API_KEY,
//     to MONITORING_ALERT_EMAIL). Unconfigured or malformed settings
//     report not_configured honestly; no address is ever invented.
//   - Sentry channel: a bounded error envelope POSTed to the DSN's
//     project when SENTRY_DSN parses strictly (https, public key,
//     numeric project, no embedded password). The DSN itself is never
//     echoed in the envelope body or returned to callers.
//   - Dedupe: the same issue fingerprint alerts at most once per
//     cooldown window (KV CACHE binding when present). The minute
//     tick never alerts without KV dedupe, so a persistent failure
//     cannot become an email-per-minute flood; hourly/daily ticks
//     alert even without KV (bounded by the tick cadence itself).
//   - Recovery: when a tick is healthy again after an alerted
//     failure, one recovery email is sent and the marker cleared,
//     so silence after an alert means "still broken or suppressed",
//     never an ambiguous maybe-fixed.
//
// Everything here is fail-soft: dispatchMonitoringAlert never throws,
// so alerting can never break the cron tick it observes. Direct
// classifieds only -- this is operations plumbing, no payments,
// escrow, shipping or guarantee surface.

export const MONITORING_COOLDOWN_SECONDS = 6 * 60 * 60;
const ACTIVE_MARKER_TTL_SECONDS = 7 * 24 * 60 * 60;
const ACTIVE_KEY = 'monitoring:alert:active';
// Healthy-tick KV probe cache (quota audit 2027-01-02): the
// minute tick read ACTIVE_KEY from KV every minute (1,440
// reads/day) just to learn nothing was outstanding. After a
// healthy probe this isolate skips re-probing for 5 minutes;
// a recovery email can lag by that much at most, and any
// alert this isolate sends clears the cache immediately.
let healthyProbeAt = 0;
const HEALTHY_PROBE_CACHE_MS = 5 * 60 * 1000;
const ISSUE_CODE = /^[a-z0-9][a-z0-9_:-]{0,127}$/i;
const MAX_ISSUES = 50;

function isRecord(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function envStr(env, key) {
  try {
    const v = isRecord(env) ? env[key] : undefined;
    return typeof v === 'string' && v.length <= 4096 ? v : '';
  } catch {
    return '';
  }
}

function cleanSecret(v) {
  return v.length >= 8 && !/[\s\u0000-\u001f\u007f]/.test(v);
}

function validEmail(v) {
  const s = v.trim();
  return s.length >= 3 && s.length <= 254 &&
    !/[\s\u0000-\u001f\u007f<>]/.test(s) &&
    /^[^@]+@[^@]+\.[^@]+$/.test(s)
    ? s
    : '';
}

function validFrom(v) {
  const s = v.trim();
  // Resend accepts a bare address or "Name <address>"; reject header
  // injection (CR/LF/controls) and anything without an address part.
  if (!s || s.length > 320 || /[\u0000-\u001f\u007f]/.test(s)) return '';
  const angled = s.match(/<([^<>]+)>$/);
  const addr = angled ? angled[1] : s;
  return validEmail(addr) ? s : '';
}

/** Parse a Sentry DSN strictly; returns null for anything malformed. */
export function parseSentryDsn(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  let u;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.password || u.search || u.hash) {
    return null;
  }
  const publicKey = decodeURIComponent(u.username || '');
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(publicKey)) return null;
  const projectId = u.pathname.replace(/^\/+|\/+$/g, '');
  if (!/^\d{1,20}$/.test(projectId)) return null;
  if (!u.hostname || /[\s]/.test(u.hostname)) return null;
  return { host: u.host, projectId, publicKey };
}

/**
 * Honest configuration view. `configured` means at least one channel
 * can actually deliver; booleans only -- secret values stay internal
 * to the send path and are never returned in a summary.
 */
export function monitoringAlertConfig(env) {
  const email = validEmail(envStr(env, 'MONITORING_ALERT_EMAIL'));
  const from = validFrom(envStr(env, 'EMAIL_OTP_FROM'));
  const resendKey = cleanSecret(envStr(env, 'RESEND_API_KEY'))
    ? envStr(env, 'RESEND_API_KEY')
    : cleanSecret(envStr(env, 'EMAIL_API_KEY'))
      ? envStr(env, 'EMAIL_API_KEY')
      : '';
  const sentry = parseSentryDsn(envStr(env, 'SENTRY_DSN'));
  return {
    emailConfigured: Boolean(email && from && resendKey),
    sentryConfigured: Boolean(sentry),
    configured: Boolean((email && from && resendKey) || sentry),
    email,
    from,
    resendKey,
    sentry,
  };
}

function collectCodes(out, list, prefix) {
  if (!Array.isArray(list)) return;
  for (const item of list.slice(0, MAX_ISSUES)) {
    if (typeof item !== 'string') continue;
    const code = item.trim().toLowerCase();
    if (!ISSUE_CODE.test(code)) continue;
    const tagged = prefix ? `${prefix}:${code}` : code;
    if (!out.includes(tagged)) out.push(tagged);
    if (out.length >= MAX_ISSUES) return;
  }
}

/**
 * Derive alertable issues from a scheduled-tick summary. Only the
 * already-sanitized error-code arrays (and a phase7 error object)
 * count; a summary with no codes is healthy. A non-minute tick that
 * saw zero databases is itself an operational failure (bindings
 * lost), so it alerts as no_databases.
 */
export function evaluateCronIssues(summary) {
  const issues = [];
  if (!isRecord(summary)) return ['cron_summary_malformed'];
  collectCodes(issues, summary.errors, '');
  collectCodes(issues, summary.phase5_errors, 'phase5');
  collectCodes(issues, summary.phase6_errors, 'phase6');
  if (isRecord(summary.phase7) &&
      typeof summary.phase7.error === 'string') {
    collectCodes(issues, [summary.phase7.error], 'phase7');
  }
  if (summary.minute_tick !== true &&
      typeof summary.dbs === 'number' && summary.dbs === 0 &&
      !issues.includes('unknown_cron')) {
    issues.push('no_databases');
  }
  return issues.slice(0, MAX_ISSUES);
}

/** Stable short fingerprint of an issue set (order-insensitive). */
export function fingerprintIssues(issues) {
  const joined = [...new Set(issues)].sort().join('|');
  let hash = 0x811c9dc5;
  for (let i = 0; i < joined.length; i += 1) {
    hash ^= joined.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function sanitizeBuildSha(raw) {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return /^[0-9a-f]{7,40}$/.test(v) ? v : 'unknown';
}

function alertText(env, summary, issues, now, recovery) {
  const cron = typeof summary?.cron === 'string' &&
    /^[0-9*,/ -]{1,32}$/.test(summary.cron) ? summary.cron : 'unknown';
  const dbs = Number.isSafeInteger(summary?.dbs) ? summary.dbs : 0;
  const lines = [
    recovery
      ? 'Shaary monitoring: the scheduled tick is healthy again.'
      : 'Shaary monitoring: the scheduled tick reported failures.',
    '',
    `time: ${new Date(now).toISOString()}`,
    `cron: ${cron}`,
    `databases_seen: ${dbs}`,
    `build: ${sanitizeBuildSha(envStr(env, 'BUILD_SHA'))}`,
  ];
  if (!recovery) {
    lines.push('', 'issues (sanitized codes only):');
    for (const issue of issues) lines.push(`- ${issue}`);
    lines.push(
      '',
      'Same-fingerprint repeats are suppressed for ' +
        `${MONITORING_COOLDOWN_SECONDS / 3600}h; a recovery email ` +
        'follows when a tick is healthy again.',
    );
  }
  return lines.join('\n');
}

async function sendEmail(cfg, subject, text, fetchImpl) {
  try {
    const res = await fetchImpl('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${cfg.resendKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [cfg.email],
        subject,
        text,
      }),
    });
    if (!res || !res.ok) return { ok: false, id: null };
    // Provider message id (not a secret): lets an admin verify the
    // exact send in the Resend dashboard -- 'sent' alone only proves
    // the API accepted it. Reflect only a strict id shape.
    let id = null;
    try {
      const body = await res.json();
      if (typeof body?.id === 'string' &&
          /^[A-Za-z0-9_-]{1,128}$/.test(body.id)) id = body.id;
    } catch { /* accepted without a readable id */ }
    return { ok: true, id };
  } catch {
    return { ok: false, id: null };
  }
}

async function sendSentry(cfg, summary, issues, now, fetchImpl) {
  try {
    const eventId = Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 16).toString(16)).join('');
    const payload = {
      event_id: eventId,
      timestamp: new Date(now).toISOString(),
      platform: 'javascript',
      level: 'error',
      logger: 'shaary-monitoring',
      message: {
        formatted:
          `Shaary cron tick failures: ${issues.join(', ')}`,
      },
      tags: {
        cron: typeof summary?.cron === 'string' ? summary.cron : 'unknown',
        fingerprint: fingerprintIssues(issues),
      },
      extra: { issues, dbs: Number.isSafeInteger(summary?.dbs)
        ? summary.dbs : 0 },
    };
    const envelope = [
      JSON.stringify({ event_id: eventId, sent_at: payload.timestamp }),
      JSON.stringify({ type: 'event' }),
      JSON.stringify(payload),
    ].join('\n');
    const res = await fetchImpl(
      `https://${cfg.sentry.host}/api/${cfg.sentry.projectId}/envelope/`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth':
            'Sentry sentry_version=7, ' +
            `sentry_key=${cfg.sentry.publicKey}, ` +
            'sentry_client=shaary-workers/1.0',
        },
        body: envelope,
      },
    );
    return res && res.ok
      ? { ok: true, id: eventId }
      : { ok: false, id: null };
  } catch {
    return { ok: false, id: null };
  }
}

function kvOf(env, deps) {
  const kv = deps.kv !== undefined ? deps.kv : (isRecord(env) ? env.CACHE : undefined);
  return kv && typeof kv.get === 'function' &&
    typeof kv.put === 'function' && typeof kv.delete === 'function'
    ? kv
    : null;
}

/**
 * Observe one scheduled-tick summary and alert/recover as needed.
 * Never throws. Returns a log-safe result (codes and booleans only).
 */
export async function dispatchMonitoringAlert(env, summary, deps = {}) {
  const now = Number.isFinite(deps.now) ? deps.now : Date.now();
  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : globalThis.fetch;
  const issues = evaluateCronIssues(summary);
  const fingerprint = fingerprintIssues(issues);
  const base = {
    issues,
    fingerprint,
    channels: { email: false, sentry: false },
  };
  try {
    const cfg = monitoringAlertConfig(env);
    const kv = kvOf(env, deps);

    if (issues.length === 0) {
      // Healthy: only speak up if a previous alert is outstanding.
      // The minute tick skips the KV probe entirely (1,440 KV
      // reads/day to learn nothing): a recovery email is not
      // minute-urgent, and the next hourly/daily tick performs the
      // same check and sends it then.
      if (isRecord(summary) && summary.minute_tick === true) {
        return { ...base, status: 'healthy' };
      }
      if (!kv) return { ...base, status: 'healthy' };
      if (deps.now === undefined
          && now - healthyProbeAt < HEALTHY_PROBE_CACHE_MS
          && healthyProbeAt > 0) {
        return { ...base, status: 'healthy' };
      }
      let active = null;
      try {
        active = await kv.get(ACTIVE_KEY);
      } catch {
        return { ...base, status: 'healthy' };
      }
      if (!active) {
        healthyProbeAt = now;
        return { ...base, status: 'healthy' };
      }
      let emailed = false;
      let emailId = null;
      if (cfg.emailConfigured) {
        const sent = await sendEmail(
          cfg,
          '[Shaary] monitoring recovered: cron tick healthy',
          alertText(env, summary, [], now, true),
          fetchImpl,
        );
        emailed = sent.ok;
        emailId = sent.id;
      }
      healthyProbeAt = now;
      try {
        await kv.delete(ACTIVE_KEY);
      } catch { /* marker TTL clears it eventually */ }
      return {
        ...base,
        status: emailed ? 'recovery_sent' : 'recovery_cleared',
        channels: { email: emailed, sentry: false },
        provider_ids: { email: emailId, sentry: null },
      };
    }

    if (!cfg.configured) {
      return { ...base, status: 'not_configured' };
    }

    // Minute ticks and unknown-cron triggers can fire every minute;
    // without KV dedupe they must not alert (flood guard). Known
    // hourly/daily ticks are cadence-bounded and alert regardless.
    const minuteTick = isRecord(summary) &&
      (summary.minute_tick === true || issues.includes('unknown_cron'));
    if (minuteTick && !kv) {
      return { ...base, status: 'skipped_minute_tick' };
    }

    if (kv) {
      let seen = null;
      try {
        seen = await kv.get(`monitoring:alert:${fingerprint}`);
      } catch {
        seen = null; // dedupe store down: hourly cadence still bounds us
      }
      if (seen) return { ...base, status: 'suppressed_cooldown' };
    }

    const [emailResult, sentryResult] = await Promise.all([
      cfg.emailConfigured
        ? sendEmail(
            cfg,
            `[Shaary] monitoring alert: ${issues.length} cron issue(s)`,
            alertText(env, summary, issues, now, false),
            fetchImpl,
          )
        : Promise.resolve({ ok: false, id: null }),
      cfg.sentryConfigured
        ? sendSentry(cfg, summary, issues, now, fetchImpl)
        : Promise.resolve({ ok: false, id: null }),
    ]);
    const emailed = emailResult.ok;
    const sentried = sentryResult.ok;
    const delivered = emailed || sentried;
    if (delivered) healthyProbeAt = 0;
    if (delivered && kv) {
      try {
        await kv.put(`monitoring:alert:${fingerprint}`, String(now), {
          expirationTtl: MONITORING_COOLDOWN_SECONDS,
        });
        await kv.put(ACTIVE_KEY, fingerprint, {
          expirationTtl: ACTIVE_MARKER_TTL_SECONDS,
        });
      } catch { /* alert already delivered; dedupe is best-effort */ }
    }
    return {
      ...base,
      status: delivered ? 'sent' : 'send_failed',
      channels: { email: emailed, sentry: sentried },
      provider_ids: { email: emailResult.id, sentry: sentryResult.id },
    };
  } catch {
    return { ...base, status: 'send_failed' };
  }
}

/** Booleans-only configuration view for the admin ops endpoint. */
export function monitoringAlertStatus(env) {
  const cfg = monitoringAlertConfig(env);
  return {
    email_configured: cfg.emailConfigured,
    sentry_configured: cfg.sentryConfigured,
    configured: cfg.configured,
  };
}

/**
 * Manual delivery proof: send one clearly-labelled test alert through
 * the exact channels a real cron failure would use, bypassing the
 * cooldown dedupe (an admin explicitly asked). Never throws; the
 * result carries booleans only -- no address, key or DSN.
 */
export async function sendMonitoringTestAlert(env, deps = {}) {
  const now = Number.isFinite(deps.now) ? deps.now : Date.now();
  const fetchImpl = typeof deps.fetchImpl === 'function'
    ? deps.fetchImpl
    : globalThis.fetch;
  const base = {
    channels: { email: false, sentry: false },
    provider_ids: { email: null, sentry: null },
  };
  try {
    const cfg = monitoringAlertConfig(env);
    if (!cfg.configured) return { ...base, status: 'not_configured' };
    const summary = { cron: 'manual-test', dbs: 0 };
    const issues = ['manual_test_alert'];
    const [emailResult, sentryResult] = await Promise.all([
      cfg.emailConfigured
        ? sendEmail(
            cfg,
            '[Shaary] monitoring TEST alert (manual delivery proof)',
            'Shaary monitoring: this is a manual TEST alert sent by an ' +
              'admin to prove the alert channel delivers. No failure ' +
              `occurred.\n\ntime: ${new Date(now).toISOString()}\n` +
              `build: ${sanitizeBuildSha(envStr(env, 'BUILD_SHA'))}`,
            fetchImpl,
          )
        : Promise.resolve({ ok: false, id: null }),
      cfg.sentryConfigured
        ? sendSentry(cfg, summary, issues, now, fetchImpl)
        : Promise.resolve({ ok: false, id: null }),
    ]);
    return {
      status: emailResult.ok || sentryResult.ok ? 'sent' : 'send_failed',
      channels: { email: emailResult.ok, sentry: sentryResult.ok },
      // Provider ids let the admin verify this exact send in the
      // Resend/Sentry dashboard; never the address, key or DSN.
      provider_ids: { email: emailResult.id, sentry: sentryResult.id },
    };
  } catch {
    return { ...base, status: 'send_failed' };
  }
}
