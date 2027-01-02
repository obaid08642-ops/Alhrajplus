// Boot guards, loaded synchronously in <head> (same timing as the
// inline scripts they replaced for CSP, 2026-12-31). One file, not
// two: each extra sync head script is render-blocking (speed budget
// allows 1), so the error guard and the analytics-consent gate ship
// together. Order matters only in that both must exist before the
// GA/PostHog loaders run.
window.addEventListener("error",function(e){if(e.error instanceof DOMException&&e.error.name==="DataCloneError"&&e.message&&e.message.includes("PerformanceServerTiming")){e.stopImmediatePropagation();e.preventDefault()}},true);
// Language/direction before first paint: index.html ships ar/rtl as
// the no-JS default, but a visitor whose manual choice or browser
// language is English/Urdu/etc. otherwise gets an Arabic RTL flash
// (and the browser offers to translate a page already in their
// language) until React boots and I18nContext corrects <html>.
// Same rule as I18nContext: manual stored choice wins, else first
// supported browser language, unsupported-but-valid => en, detection
// failure => ar. Only allowlisted codes ever reach the attributes.
(function(){try{var S={ar:1,en:1,ur:1,hi:1,bn:1,fr:1};var norm=function(v){if(typeof v!=="string"||v.length>35)return"";var c=v.trim().toLowerCase().replace(/_/g,"-");if(!/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/.test(c))return"";var b=c.split("-")[0];return S[b]?b:""};var lang="";try{if(localStorage.getItem("hp_lang_manual")==="1")lang=norm(localStorage.getItem("hp_lang"))}catch(e){}if(!lang){var list=[];try{list=(navigator.languages||[]).slice(0,32);list.push(navigator.language)}catch(e){}var saw=false;for(var i=0;i<list.length;i++){var raw=list[i];if(typeof raw!=="string"||raw.length>35)continue;if(!/^[a-z]{2,3}(-[a-z0-9]{1,8})*$/i.test(raw.trim().replace(/_/g,"-")))continue;saw=true;lang=norm(raw);if(lang)break}if(!lang)lang=saw?"en":"ar"}document.documentElement.lang=lang;document.documentElement.dir=(lang==="ar"||lang==="ur")?"rtl":"ltr"}catch(e){}})();
// Analytics consent gate (S28): GA/PostHog load ONLY after the
// visitor grants hp_analytics_consent; nothing third-party is
// fetched before consent, and withdrawal opts out.
window.__shaaryAnalyticsConsent = function(){
            try { return localStorage.getItem("hp_analytics_consent") === "granted"; }
            catch(e){ return false; }
          };
