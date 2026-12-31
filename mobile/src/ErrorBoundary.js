// Minimal ErrorBoundary — catches render errors so a single broken screen
// doesn't kill the whole app. Mounted at the root in App.js.
import { Component } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { tr } from "./I18nContext";
import { colors } from "./theme";
import { captureException } from "./crashReporting";

// The boundary is the last line of defence: whatever was thrown may be
// malformed (non-Error values, object messages, throwing getters, null-
// prototype objects whose String() throws). Only a real, capped string
// may reach <Text> — an object child would crash the boundary itself
// and take the whole app down with the original error.
const CTRL_RE = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const CTRL_TEST = /[\u0000-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;
function cappedText(value, max) {
    if (typeof value !== "string" || !value) return "";
    const cap = Number.isSafeInteger(max) && max > 0 ? max : 500;
    // Strip control/bidi spoofing; never split a surrogate pair.
    let out = value.slice(0, cap).replace(CTRL_RE, "").slice(0, cap);
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xD800 && last <= 0xDBFF) out = out.slice(0, -1);
    return out;
}
// tr() itself may throw or return a non-string/control-bearing
// value; the boundary must still render. Thunk form keeps the
// literal inside tr() for the i18n guard.
function safeTr(thunk) {
    try {
        const v = thunk();
        return typeof v === "string" && v
            && !CTRL_TEST.test(v.slice(0, 1000)) ? v.slice(0, 500) : "";
    } catch (_) {
        return "";
    }
}
function runtimeError() {
    try {
        return typeof global !== "undefined"
            ? global.__APP_RUNTIME_ERROR__ : null;
    } catch (_) {
        return null;
    }
}
function clearRuntimeError() {
    try {
        if (typeof global !== "undefined") global.__APP_RUNTIME_ERROR__ = null;
    } catch (_) {}
}
function colorOf(key, fallback) {
    try {
        const v = colors && typeof colors === "object" ? colors[key] : null;
        return typeof v === "string" && v && v.length <= 64 ? v : fallback;
    } catch (_) {
        return fallback;
    }
}
function errorMessageText(err) {
    try {
        if (typeof err === "string") return cappedText(err, 500);
        return cappedText(err?.message, 500);
    } catch (_) {
        return "";
    }
}
function errorStackText(err) {
    try {
        return cappedText(err?.stack, 4000);
    } catch (_) {
        return "";
    }
}

// Static styles only: the boundary must render even when theme/context
// state is what broke, so no palette argument and no hook/theme lookup
// at render time. colorOf() falls back to literals if `colors` is
// malformed; every value below is a plain string/number.
const s = StyleSheet.create({
    wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: colorOf("bg", "whitesmoke") },
    title: { fontSize: 18, fontWeight: "900", color: colorOf("text", "black"), textAlign: "center", marginBottom: 12 },
    body: { fontSize: 12, color: colorOf("textMuted", "dimgray"), textAlign: "center", marginBottom: 24 },
    btn: { backgroundColor: colorOf("primary", "darkorange"), paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999, minHeight: 48, justifyContent: "center" },
    btnText: { color: colorOf("primaryFg", "black"), fontWeight: "700", fontSize: 14 },
});

export default class ErrorBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, message: "" };
    }
    static getDerivedStateFromError(err) {
        return { hasError: true, message: errorMessageText(err) };
    }
    componentDidCatch(err, info) {
        // S26 crash seam: reports only when the owner has configured
        // a real DSN + SDK; otherwise counts as dropped, never faked.
        try { captureException(err, { source: "error_boundary" }); } catch (_) {}
        try {
            if (typeof console !== "undefined") {
                console.warn("[ErrorBoundary]", errorMessageText(err), cappedText(info?.componentStack, 4000));
            }
        } catch (_) {}
    }
    reset = () => this.setState({ hasError: false, message: "" });
    render() {
        // Surface any runtime error captured by the global crash trap in App.js
        // even if React's render path itself didn't throw (e.g. an import-time
        // throw caught by ErrorUtils.setGlobalHandler).
        const runtimeErr = runtimeError();
        if (!this.state.hasError && !runtimeErr) return this.props.children;
        const msg = cappedText(this.state.message, 500) || errorMessageText(runtimeErr);
        const stack = errorStackText(runtimeErr);
        return (
            <View style={s.wrap} testID="error-boundary">
                <Text style={s.title} accessibilityRole="header">{safeTr(() => tr("حدث خطأ غير متوقع"))}</Text>
                {!!msg && <Text style={s.body} numberOfLines={4}>{msg}</Text>}
                {!!stack && <Text style={[s.body, { fontSize: 12, opacity: 0.7 }]} numberOfLines={12}>{stack}</Text>}
                <TouchableOpacity onPress={() => { clearRuntimeError(); this.reset(); }} style={s.btn} testID="error-boundary-retry" accessibilityRole="button">
                    <Text style={s.btnText}>{safeTr(() => tr("إعادة المحاولة"))}</Text>
                </TouchableOpacity>
            </View>
        );
    }
}
