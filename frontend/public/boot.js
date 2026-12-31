// Boot guards, loaded synchronously in <head> (same timing as the
// inline scripts they replaced for CSP, 2026-12-31). One file, not
// two: each extra sync head script is render-blocking (speed budget
// allows 1), so the error guard and the analytics-consent gate ship
// together. Order matters only in that both must exist before the
// GA/PostHog loaders run.
window.addEventListener("error",function(e){if(e.error instanceof DOMException&&e.error.name==="DataCloneError"&&e.message&&e.message.includes("PerformanceServerTiming")){e.stopImmediatePropagation();e.preventDefault()}},true);
// Analytics consent gate (S28): GA/PostHog load ONLY after the
// visitor grants hp_analytics_consent; nothing third-party is
// fetched before consent, and withdrawal opts out.
window.__shaaryAnalyticsConsent = function(){
            try { return localStorage.getItem("hp_analytics_consent") === "granted"; }
            catch(e){ return false; }
          };
