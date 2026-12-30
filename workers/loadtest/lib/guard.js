// S33A hard production guard for every k6 load script (2026-12-30).
//
// Law: load tests NEVER run against production, and there is no
// override. No ALLOW_* variable is honoured; setting a known one is
// itself an error so a copied seller-e2e command cannot silently
// become a load run. A target is accepted only when it is:
//   1. loopback: localhost, 127.0.0.0/8, or [::1] (http allowed), or
//   2. an explicitly declared staging host: BASE hostname must equal
//      STAGING_HOST exactly, that host must carry a "staging" label
//      segment, and the scheme must be https.
// Everything else is refused, including shaary.net and every
// subdomain of it (www/api/media/staging.* alike), the legacy prod
// domains, and any undeclared third-party host.
//
// Why a hand parser instead of substring/regex host checks: the old
// scripts extracted the host with string splits and accepted any
// host containing "staging", so https://staging@shaary.net passed
// the staging test while really targeting production (userinfo
// trick), and staging.evil.example was accepted as "staging".
// This parser refuses userinfo, percent-encoding, trailing dots,
// underscores, numeric-IP spellings and fragments outright, then
// classifies the exact hostname. It is pure JS with no k6 or Node
// imports so the identical code runs inside k6 and under
// `node --test` (workers/test/loadtest-guard-s33a.test.mjs).

export const PROD_DOMAINS = ['shaary.net', 'alhraj.online', 'alhrajplus.com'];

// Known override spellings from other harnesses. None is honoured
// here; presence is a loud error, never a bypass.
export const FORBIDDEN_OVERRIDES = [
  'ALLOW_PROD', 'ALLOW_PRODUCTION', 'ALLOW_PROD_E2E', 'ALLOW_LOAD',
  'ALLOW_LOADTEST', 'ALLOW_TARGET', 'ALLOW_HOST', 'ALLOW_ANY_HOST',
];

function fail(message) {
  throw new Error('LOADTEST GUARD: ' + message);
}

export function assertNoOverride(env) {
  const source = env || {};
  for (const name of FORBIDDEN_OVERRIDES) {
    const value = source[name];
    if (value !== undefined && value !== '' && value !== '0'
        && value !== 'false') {
      fail(name + ' is set, but load tests have no production '
        + 'override. Unset it; targets are loopback or the declared '
        + 'STAGING_HOST only.');
    }
  }
}

// Strict URL split. Returns { scheme, hostname, port, path } where
// hostname is lowercase, brackets stripped for IPv6. Anything the
// parser does not fully understand is refused, not guessed.
export function parseStrictUrl(raw, label, schemes) {
  const name = label || 'BASE';
  const allowed = schemes || ['http', 'https'];
  if (typeof raw !== 'string' || raw.trim() === '') {
    fail(name + ' is required (no production default)');
  }
  const value = raw.trim();
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) {
    fail(name + ' contains whitespace, control characters or backslashes');
  }
  const schemeMatch = /^([a-z][a-z0-9+.-]*):\/\//i.exec(value);
  if (!schemeMatch || !allowed.includes(schemeMatch[1].toLowerCase())) {
    fail(name + ' must start with '
      + allowed.map((s) => s + '://').join(' or '));
  }
  const scheme = schemeMatch[1].toLowerCase();
  const rest = value.slice(schemeMatch[0].length);
  if (rest === '') fail(name + ' has no host');
  if (rest.indexOf('#') !== -1) fail(name + ' must not contain a fragment');
  const authorityEnd = rest.search(/[/?]/);
  const authority = authorityEnd === -1 ? rest : rest.slice(0, authorityEnd);
  const path = authorityEnd === -1 ? '' : rest.slice(authorityEnd);
  if (authority === '') fail(name + ' has no host');
  if (authority.indexOf('@') !== -1) {
    fail(name + ' must not contain userinfo (@): refusing '
      + 'credential-style host confusion');
  }
  if (authority.indexOf('%') !== -1) {
    fail(name + ' must not contain percent-encoding in the host');
  }

  let hostname;
  let port = null;
  if (authority.charAt(0) === '[') {
    const close = authority.indexOf(']');
    if (close === -1) fail(name + ' has a malformed IPv6 host');
    hostname = authority.slice(1, close).toLowerCase();
    const tail = authority.slice(close + 1);
    if (tail !== '') {
      if (!/^:\d+$/.test(tail)) fail(name + ' has a malformed port');
      port = Number(tail.slice(1));
    }
    if (hostname !== '::1') {
      fail(name + ' IPv6 host ' + hostname + ' refused: only [::1] '
        + 'loopback is allowed');
    }
  } else {
    const colon = authority.lastIndexOf(':');
    let hostPart = authority;
    if (colon !== -1) {
      hostPart = authority.slice(0, colon);
      const portPart = authority.slice(colon + 1);
      if (!/^\d+$/.test(portPart)) fail(name + ' has a malformed port');
      port = Number(portPart);
      if (hostPart.indexOf(':') !== -1) {
        fail(name + ' has a malformed host (unbracketed IPv6?)');
      }
    }
    hostname = hostPart.toLowerCase();
    validateHostname(hostname, name);
  }
  if (port !== null && (port < 1 || port > 65535)) {
    fail(name + ' port out of range');
  }
  return { scheme, hostname, port, path };
}

function validateHostname(hostname, name) {
  if (hostname === '') fail(name + ' has no host');
  if (hostname.charAt(hostname.length - 1) === '.') {
    fail(name + ' host must not end with a dot (trailing-dot hosts '
      + 'resolve to the same production name)');
  }
  if (hostname.indexOf('_') !== -1) {
    fail(name + ' host must not contain underscores');
  }
  // Numeric-only spellings (2130706433, 0x7f000001, 0177.0.0.1) are
  // IP addresses in disguise; refuse every one of them.
  if (/^[0-9.]+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    const parts = hostname.split('.');
    const isDottedQuad = parts.length === 4 && parts.every(
      (p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
    if (!isDottedQuad) {
      fail(name + ' host ' + hostname + ' is a numeric IP spelling; '
        + 'refused');
    }
  }
  const labels = hostname.split('.');
  for (const label of labels) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(label)) {
      fail(name + ' host label "' + label + '" is malformed');
    }
  }
}

export function isProdHost(hostname) {
  return PROD_DOMAINS.some(
    (domain) => hostname === domain
      || hostname.endsWith('.' + domain));
}

export function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '::1'
    || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname);
}

export function hasStagingLabel(hostname) {
  return hostname.split('.').some(
    (label) => /(^|-)staging(-|$)/.test(label));
}

// Validate one declared staging hostname (STAGING_HOST /
// STAGING_MEDIA_HOST). A declaration can never launder production:
// prod domains and non-staging names are refused even when declared.
export function validateDeclaredStagingHost(raw, label) {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const host = raw.trim().toLowerCase();
  if (/[\s/:@%#?\\]/.test(host)) {
    fail(label + ' must be a bare hostname, not a URL');
  }
  validateHostname(host, label);
  if (isProdHost(host)) {
    fail(label + ' ' + host + ' is a production host; declaring it '
      + 'does not make it staging. Load tests never run on production.');
  }
  if (isLoopbackHost(host)) return host;
  if (!hasStagingLabel(host)) {
    fail(label + ' ' + host + ' has no "staging" label segment; '
      + 'only an explicitly staging-named host may be declared');
  }
  return host;
}

// The one entry point every load script calls before any request.
// env is __ENV under k6, process.env-shaped object under Node tests.
// Returns { base, scheme, hostname, port, kind } with base
// normalised (no trailing slash, no path).
export function assertLoadTarget(rawBase, env) {
  const source = env || {};
  assertNoOverride(source);
  const parsed = parseStrictUrl(rawBase, 'BASE');
  if (parsed.path !== '' && parsed.path !== '/') {
    fail('BASE must be an origin only (scheme://host[:port]), '
      + 'no path or query');
  }
  const { scheme, hostname, port } = parsed;
  if (isProdHost(hostname)) {
    fail('refusing production host ' + hostname
      + ': load tests never run on production (no override exists)');
  }
  const declared = validateDeclaredStagingHost(
    source.STAGING_HOST, 'STAGING_HOST');
  let kind;
  if (isLoopbackHost(hostname)) {
    kind = 'loopback';
  } else {
    if (scheme !== 'https') {
      fail('refusing non-https staging target ' + hostname);
    }
    if (!declared) {
      fail('refusing undeclared host ' + hostname + ': pass '
        + '-e STAGING_HOST=<exact staging hostname> to declare the '
        + 'one staging target, or use localhost');
    }
    if (hostname !== declared) {
      fail('refusing host ' + hostname + ': it does not equal the '
        + 'declared STAGING_HOST ' + declared);
    }
    if (!hasStagingLabel(hostname)) {
      fail('refusing host ' + hostname + ': no "staging" label segment');
    }
    kind = 'staging';
  }
  const authority = hostname === '::1' ? '[::1]' : hostname;
  const base = scheme + '://' + authority
    + (port === null ? '' : ':' + port);
  return { base, scheme, hostname, port, kind };
}

// Signed media-upload URLs come from the server, so they are not
// trusted just because BASE was: the PUT may only go to the target
// host itself or to an explicitly declared STAGING_MEDIA_HOST.
// Returns true when the PUT is allowed; callers count a skip (never
// a silent pass) when it returns false. Production media hosts are
// refused by throwing, so a mispointed staging config stops loudly.
export function assertUploadUrl(rawUrl, target, env) {
  const source = env || {};
  assertNoOverride(source);
  const parsed = parseStrictUrl(rawUrl, 'upload URL');
  if (isProdHost(parsed.hostname)) {
    fail('refusing media upload to production host '
      + parsed.hostname + ': the target is misconfigured');
  }
  if (parsed.hostname === target.hostname) return true;
  const declaredMedia = validateDeclaredStagingHost(
    source.STAGING_MEDIA_HOST, 'STAGING_MEDIA_HOST');
  if (declaredMedia && parsed.hostname === declaredMedia) {
    if (parsed.scheme !== 'https' && !isLoopbackHost(parsed.hostname)) {
      fail('refusing non-https media upload host ' + parsed.hostname);
    }
    return true;
  }
  return false;
}

// Validate an operator-supplied WebSocket load URL (WS_URL) with
// the same rules as assertLoadTarget: loopback (ws allowed) or the
// exact declared STAGING_HOST over wss with a staging label.
// Production and host-confusion tricks are refused identically.
// The path is preserved; a query string is refused because callers
// append their own parameters (a second '?' would corrupt them).
// Returns the normalised URL string.
export function assertLoadWsUrl(rawUrl, env) {
  const source = env || {};
  assertNoOverride(source);
  const parsed = parseStrictUrl(rawUrl, 'WS_URL', ['ws', 'wss']);
  if (parsed.path.indexOf('?') !== -1) {
    fail('WS_URL must not contain a query string; parameters are '
      + 'appended by the script');
  }
  const { scheme, hostname, port, path } = parsed;
  if (isProdHost(hostname)) {
    fail('refusing production host ' + hostname
      + ': load tests never run on production (no override exists)');
  }
  const declared = validateDeclaredStagingHost(
    source.STAGING_HOST, 'STAGING_HOST');
  if (!isLoopbackHost(hostname)) {
    if (scheme !== 'wss') {
      fail('refusing non-wss staging target ' + hostname);
    }
    if (!declared) {
      fail('refusing undeclared host ' + hostname + ': pass '
        + '-e STAGING_HOST=<exact staging hostname> to declare the '
        + 'one staging target, or use localhost');
    }
    if (hostname !== declared) {
      fail('refusing host ' + hostname + ': it does not equal the '
        + 'declared STAGING_HOST ' + declared);
    }
    if (!hasStagingLabel(hostname)) {
      fail('refusing host ' + hostname + ': no "staging" label segment');
    }
  }
  const authority = hostname === '::1' ? '[::1]' : hostname;
  return scheme + '://' + authority
    + (port === null ? '' : ':' + port) + path;
}

// WebSocket URL derived only from the already-validated target.
export function wsUrl(target, path) {
  const scheme = target.scheme === 'https' ? 'wss' : 'ws';
  const authority = target.hostname === '::1'
    ? '[::1]' : target.hostname;
  return scheme + '://' + authority
    + (target.port === null ? '' : ':' + target.port) + path;
}
