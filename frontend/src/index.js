import React from "react";
import ReactDOM from "react-dom/client";
import "@/index.css";
import App from "@/App";
import { installLatinDigitsPolicy } from "@/lib/latinDigits";
import { stripStaticPageMeta } from "@/lib/staticMeta";

installLatinDigitsPolicy();
// Helmet owns per-page meta from here on; the static home tags in
// index.html would otherwise duplicate/conflict with it (see lib).
stripStaticPageMeta();

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    window.__shaaryPwaInstallPrompt = event;
    window.dispatchEvent(new Event("shaarypwa:installable"));
  });
  window.addEventListener("appinstalled", () => {
    window.__shaaryPwaInstallPrompt = null;
    window.dispatchEvent(new Event("shaarypwa:installed"));
  });
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("/sw.js").catch(() => {}), { once: true });
  }
}

class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, info) {
    // Keep the production page usable even when a lazy chunk or provider fails.
    console.error("[AppErrorBoundary] render failed", error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    const message = this.state.error?.message || "Unknown runtime error";
    // This boundary renders OUTSIDE the i18n provider (it wraps the whole
    // app), so it reads the persisted language itself. Strings mirror the
    // canonical translation table.
    const CRASH_STRINGS = {
      ar: { title: "حدث خطأ غير متوقع", body: "تعذر تحميل هذه الصفحة. حاول إعادة المحاولة، وإذا استمرت المشكلة تواصل مع الدعم.", retry: "إعادة المحاولة" },
      en: { title: "Something went wrong", body: "This page could not be loaded. Please try again, and if the problem persists, contact support.", retry: "Try again" },
      ur: { title: "کچھ غلط ہو گیا", body: "یہ صفحہ لوڈ نہیں ہو سکا۔ دوبارہ کوشش کریں، اور مسئلہ برقرار رہے تو سپورٹ سے رابطہ کریں۔", retry: "دوبارہ کوشش کریں" },
      hi: { title: "कुछ गलत हो गया", body: "यह पेज लोड नहीं हो सका। कृपया फिर कोशिश करें, और समस्या बनी रहे तो सहायता से संपर्क करें।", retry: "फिर कोशिश करें" },
      bn: { title: "কিছু ভুল হয়েছে", body: "এই পেজটি লোড করা যায়নি। আবার চেষ্টা করুন, এবং সমস্যা থাকলে সহায়তায় যোগাযোগ করুন।", retry: "আবার চেষ্টা করুন" },
      fr: { title: "Un problème est survenu", body: "Impossible de charger cette page. Réessayez, et si le problème persiste, contactez l'assistance.", retry: "Réessayer" },
    };
    // boot.js already resolved manual/browser language onto <html>
    // before paint; a raw hp_lang read here ignored the manual flag
    // and browser language, so the crash page could render in a
    // different language/direction than the app it replaced.
    let lang = "ar";
    try {
      const fromDoc = document.documentElement.lang;
      if (CRASH_STRINGS[fromDoc]) lang = fromDoc;
    } catch { /* keep Arabic default */ }
    const s = CRASH_STRINGS[lang] || CRASH_STRINGS.ar;
    const dir = lang === "ar" || lang === "ur" ? "rtl" : "ltr";
    return (
      <main dir={dir} style={{ minHeight: "100vh", display: "grid", placeItems: "center", padding: 24, background: "var(--bg)", color: "var(--text)", fontFamily: "system-ui, sans-serif" }}>
        <section style={{ maxWidth: 520, textAlign: "center", background: "var(--surface)", borderRadius: 20, padding: 28, boxShadow: "0 12px 40px var(--media-overlay)" }}>
          <h1 style={{ margin: "0 0 10px", fontSize: 22 }}>{s.title}</h1>
          <p style={{ margin: "0 0 18px", color: "var(--text-muted)", lineHeight: 1.7 }}>{s.body}</p>
          <button type="button" onClick={() => window.location.reload()} style={{ border: 0, borderRadius: 999, padding: "11px 22px", cursor: "pointer", background: "var(--primary)", color: "var(--on-primary)", fontWeight: 700 }}>{s.retry}</button>
          {process.env.NODE_ENV !== "production" && <pre style={{ marginTop: 18, textAlign: "left", whiteSpace: "pre-wrap", fontSize: 11, color: "var(--danger)" }}>{message}</pre>}
        </section>
      </main>
    );
  }
}

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
);
