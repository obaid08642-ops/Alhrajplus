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
