// Core Web Vitals budgets (S28 U-076). Thresholds are the acceptance
// bar from 08 S28: LCP<=2.5s, INP<=200ms, CLS<=0.1, TTFB<=800ms at
// p75 for key pages. This module only *evaluates* measurements fed to
// it (Lighthouse lab JSON or a field/CrUX-style summary); it invents
// no numbers. Missing metric = named failure, never a silent pass.
export const CWV_BUDGETS = Object.freeze({
  lcp_ms: 2500,
  inp_ms: 200,
  cls: 0.1,
  ttfb_ms: 800,
});

const sane = (v) =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/** Normalize Lighthouse JSON or {lcp_ms,inp_ms,cls,ttfb_ms} p75s. */
export function extractMetrics(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const audits = input.audits && typeof input.audits === 'object' ? input.audits : null;
  if (audits) {
    const val = (id) => sane(audits[id]?.numericValue);
    return {
      lcp_ms: val('largest-contentful-paint'),
      // Lab proxy only: total-blocking-time is NOT INP; leave inp unset
      // so a lab run can never claim the field INP budget.
      inp_ms: null,
      cls: val('cumulative-layout-shift'),
      ttfb_ms: val('server-response-time'),
    };
  }
  return {
    lcp_ms: sane(input.lcp_ms),
    inp_ms: sane(input.inp_ms),
    cls: sane(input.cls),
    ttfb_ms: sane(input.ttfb_ms),
  };
}

export function evaluateCwv(input, { requireInp = true } = {}) {
  const metrics = extractMetrics(input);
  const failures = [];
  for (const [key, budget] of Object.entries(CWV_BUDGETS)) {
    const value = metrics[key];
    if (value === null || value === undefined) {
      if (key === 'inp_ms' && !requireInp) continue;
      failures.push({ metric: key, detail: 'missing measurement (not a pass)' });
    } else if (value > budget) {
      failures.push({ metric: key, detail: `${value} > budget ${budget}` });
    }
  }
  return { ok: failures.length === 0, metrics, budgets: CWV_BUDGETS, failures };
}
