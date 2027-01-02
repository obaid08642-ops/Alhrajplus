// AI provider key resolution (2026-12-28): single law for every
// Workers Gemini call site (ai_moderation, assistant, translate)
// and for /api/ai/providers/status, which previously hardcoded
// configured:false / ai_provider_not_wired even with a key set.
//
// Sources, in AI_PROVIDER_ORDER order (default gemini,emergent):
// - GEMINI_API_KEY: a real Google AI Studio key.
// - EMERGENT_LLM_KEY: backend llm_shim law -- either an
//   sk-emergent- proxy key (needs the private
//   emergentintegrations package; Workers cannot call it and it
//   must never be sent to Google) or a real Gemini key, which
//   the shim itself uses through google-genai. Only the second
//   form is usable here; the proxy form is reported as present
//   but unusable, never silently treated as configured.
// Fail-closed: malformed values (oversized, whitespace/control
// laden, non-string) resolve to no key, exactly like the
// per-site checks this replaces. Status output is booleans and
// source names only -- never key material.
const MAX_KEY_LEN = 512;
const BAD_KEY_RE = /[\s\u0000-\u001f\u007f]/;

function usableKey(value) {
  if (typeof value !== 'string') return null;
  const key = value.trim();
  if (key.length === 0 || key.length > MAX_KEY_LEN) return null;
  if (key !== value || BAD_KEY_RE.test(key)) return null;
  return key;
}

function providerOrder(env) {
  const raw = typeof env?.AI_PROVIDER_ORDER === 'string'
    ? env.AI_PROVIDER_ORDER : '';
  const out = [];
  for (const token of raw.split(',')) {
    const name = token.trim().toLowerCase();
    if ((name === 'gemini' || name === 'emergent') &&
        !out.includes(name)) out.push(name);
  }
  return out.length > 0 ? out : ['gemini', 'emergent'];
}

// Returns { key, source } for the first usable provider in
// order, or null when nothing usable is configured.
export function resolveAiProviderKey(env) {
  for (const source of providerOrder(env)) {
    if (source === 'gemini') {
      const key = usableKey(env?.GEMINI_API_KEY);
      if (key) return { key, source: 'gemini' };
    } else {
      const key = usableKey(env?.EMERGENT_LLM_KEY);
      if (key && !key.startsWith('sk-emergent-')) {
        return { key, source: 'emergent' };
      }
    }
  }
  return null;
}

// Boolean-only status for /api/ai/providers/status and admin
// surfaces. emergent_proxy_key_present tells the owner their
// sk-emergent- key is seen but cannot run on Workers, so the
// fix is a real GEMINI_API_KEY -- not a silent no-op.
export function aiProviderStatus(env) {
  const resolved = resolveAiProviderKey(env);
  const emergent = usableKey(env?.EMERGENT_LLM_KEY);
  return {
    configured: resolved !== null,
    source: resolved ? resolved.source : null,
    providers: resolved ? [resolved.source] : [],
    rotation: providerOrder(env).join(','),
    gemini_key_present: usableKey(env?.GEMINI_API_KEY) !== null,
    emergent_key_present: emergent !== null,
    emergent_proxy_key_present:
      emergent !== null && emergent.startsWith('sk-emergent-'),
  };
}

// --- Stored admin ai_config reader (post-766 audit) -----------------
// The AI providers panel saved ai_config (enabled/order/primary/
// mode/rotation/fallback/per-provider enabled) into admin_controls
// and NO call site ever read it: every AI feature resolved keys
// from env alone, so disabling AI or reordering providers in the
// panel silently did nothing (same dead-control class as the
// site controls fixed in #766). Resolution now consults the
// stored per-country config first, env order as the fallback.
// Only gemini/emergent exist on Workers; unknown names in a
// stored order are ignored here and rejected at write time.
// max_attempts/quota/cooldown/daily_limit/weight have no retry or
// quota machinery behind them, so the panel no longer offers
// them; legacy stored values stay inert.
const KNOWN_PROVIDERS = ['gemini', 'emergent'];

function configOrder(config) {
  const raw = Array.isArray(config?.order) ? config.order
    : Array.isArray(config?.provider_order) ? config.provider_order : [];
  const out = [];
  for (const item of raw) {
    const name = typeof item === 'string'
      ? item.trim().toLowerCase() : '';
    if (KNOWN_PROVIDERS.includes(name) && !out.includes(name)) {
      out.push(name);
    }
  }
  return out;
}

// Ordered candidate sources after applying the stored config.
export function aiCandidateOrder(env, config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return providerOrder(env);
  }
  if (config.enabled === false) return [];
  let order = configOrder(config);
  if (order.length === 0) order = providerOrder(env);
  const mode = typeof config.mode === 'string'
    ? config.mode.toLowerCase() : 'automatic';
  const primary = typeof config.primary === 'string'
    ? config.primary.trim().toLowerCase() : '';
  if ((mode === 'manual' || mode === 'priority') &&
      KNOWN_PROVIDERS.includes(primary)) {
    order = [primary, ...order.filter((n) => n !== primary)];
  }
  const providers = config.providers &&
      typeof config.providers === 'object' &&
      !Array.isArray(config.providers) ? config.providers : {};
  order = order.filter((name) => providers[name]?.enabled !== false);
  // Rotation off pins resolution to the head candidate; fallback
  // off forbids falling through to the next key source when the
  // head has no usable key. At key-resolution layer both truncate
  // to the head (documented convergence, not two mechanisms).
  if (config.rotation_enabled === false ||
      config.fallback_enabled === false) {
    order = order.slice(0, 1);
  }
  return order;
}

export function resolveAiProviderKeyWithConfig(env, config) {
  for (const source of aiCandidateOrder(env, config)) {
    if (source === 'gemini') {
      const key = usableKey(env?.GEMINI_API_KEY);
      if (key) return { key, source: 'gemini' };
    } else {
      const key = usableKey(env?.EMERGENT_LLM_KEY);
      if (key && !key.startsWith('sk-emergent-')) {
        return { key, source: 'emergent' };
      }
    }
  }
  return null;
}

export function aiProviderStatusWithConfig(env, config) {
  const base = aiProviderStatus(env);
  const disabled = Boolean(config) && typeof config === 'object' &&
    !Array.isArray(config) && config.enabled === false;
  const resolved = resolveAiProviderKeyWithConfig(env, config);
  return {
    ...base,
    configured: resolved !== null,
    source: resolved ? resolved.source : null,
    providers: resolved ? [resolved.source] : [],
    rotation: aiCandidateOrder(env, config).join(','),
    admin_disabled: disabled,
  };
}

// One indexed admin_controls row for the country; any storage
// failure or malformed document fails open to env-only behavior
// (the pre-reader behavior), never bricks AI features.
export async function loadAiConfig(db, country) {
  try {
    if (!db || typeof db.prepare !== 'function' ||
        typeof country !== 'string' || !/^[A-Z]{2}$/.test(country)) {
      return null;
    }
    const row = await db.prepare(
      'SELECT value_json FROM admin_controls ' +
      'WHERE country_code = ? AND key = ?',
    ).bind(country, 'ai_config').first();
    if (!row || typeof row.value_json !== 'string' ||
        row.value_json.length > 16384) return null;
    const parsed = JSON.parse(row.value_json);
    return parsed && typeof parsed === 'object' &&
      !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

export async function resolveAiProviderForCountry(env, db, country) {
  return resolveAiProviderKeyWithConfig(
    env, await loadAiConfig(db, country));
}
