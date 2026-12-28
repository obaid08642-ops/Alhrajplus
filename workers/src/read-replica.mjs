// D1 read-replica session layer (load-capacity 2026-12-29, layer 4).
//
// Pure, dependency-free, ASCII-only like public-cache.mjs so it is
// unit-testable with plain node. The router (index.ts) is the only
// caller, and only for anonymous, explicit-country, cacheable public
// GETs (the same gate as the shared cache): auth/admin/personalized
// reads and every mutation keep the primary binding untouched, so
// read-your-writes and session/revocation checks never see replica lag.
//
// Why: without the Sessions API every D1 query runs on the single
// primary instance (single-threaded; ~167 req/s at the audit's 6ms
// service assumption). withSession('first-unconstrained') lets the
// first query land on the nearest read replica once read replication
// is enabled on the database, spreading public-read load across
// regions. Writes issued through a session are forwarded to the
// primary by D1, so a public GET that also bumps a counter stays
// correct. Freshness: a replica may lag the primary briefly; public
// browse already tolerates the 60s listings cache TTL, and mutation
// cache-tag purge still applies. The one new window is purge-then-
// lagging-replica re-caching a stale list for up to that TTL.
//
// Safety: OFF unless env D1_READ_REPLICA === 'on' exactly. The owner
// enables read replication on the D1 database first (dashboard or
// REST read_replication.mode=auto), then flips the var; until both
// happen this module is inert. Any binding without a working
// withSession (local tests, older runtime) fails open to the primary.

const DB_BINDINGS = Object.freeze([
  'DB', 'DB_EG', 'DB_SA', 'DB_AE', 'DB_KW', 'DB_QA', 'DB_BH', 'DB_OM',
]);

export function readReplicaEnabled(env) {
  try {
    return !!env && typeof env === 'object' && env.D1_READ_REPLICA === 'on';
  } catch { return false; }
}

/**
 * Wrap one D1 binding so prepare/batch run in a replica session while
 * exec/dump/withSession (and anything else) stay on the primary.
 * Returns the original binding unchanged when sessions are unavailable.
 */
export function sessionDb(binding) {
  if (!binding || (typeof binding !== 'object' && typeof binding !== 'function')) {
    return binding;
  }
  let session;
  try {
    if (typeof binding.withSession !== 'function') return binding;
    session = binding.withSession('first-unconstrained');
  } catch { return binding; }
  if (!session || typeof session.prepare !== 'function'
      || typeof session.batch !== 'function') return binding;
  return new Proxy(binding, {
    get(target, prop) {
      if (prop === 'prepare' || prop === 'batch') {
        return session[prop].bind(session);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/**
 * Shallow env clone with every present D1 binding session-wrapped.
 * Returns the original env object when disabled, so the hot path
 * allocates nothing until the owner turns the layer on.
 */
export function replicaEnv(env, enabled) {
  if (!enabled || !env || typeof env !== 'object') return env;
  let clone = null;
  for (const name of DB_BINDINGS) {
    let binding;
    try { binding = env[name]; } catch { continue; }
    if (!binding) continue;
    const wrapped = sessionDb(binding);
    if (wrapped !== binding) {
      if (!clone) clone = { ...env };
      clone[name] = wrapped;
    }
  }
  return clone ?? env;
}
