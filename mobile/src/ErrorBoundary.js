// Minimal ErrorBoundary — catches render errors so a single broken screen
// doesn't kill the whole app. Mounted at the root in App.js.
import { Component } from "react";
import { View, Text, TouchableOpacity, StyleSheet } from "react-native";
import { tr } from "./I18nContext";
import { colors } from "./theme";

// The boundary is the last line of defence: whatever was thrown may be
// malformed (non-Error values, object messages, throwing getters, null-
// prototype objects whose String() throws). Only a real, capped string
// may reach <Text> — an object child would crash the boundary itself
// and take the whole app down with the original error.
function cappedText(value, max) {
    return typeof value === "string" && value ? value.slice(0, max) : "";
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

export default class ErrorBoundary extends Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, message: "" };
    }
    static getDerivedStateFromError(err) {
        return { hasError: true, message: errorMessageText(err) };
    }
    componentDidCatch(err, info) {
        // Log to console — Sentry/Bugsnag can be plugged in here later.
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
        const runtimeErr = typeof global !== "undefined" && global.__APP_RUNTIME_ERROR__;
        if (!this.state.hasError && !runtimeErr) return this.props.children;
        const msg = cappedText(this.state.message, 500) || errorMessageText(runtimeErr);
        const stack = errorStackText(runtimeErr);
        return (
            <View style={s.wrap} testID="error-boundary">
                <Text style={s.title}>{tr("حدث خطأ غير متوقع")}</Text>
                {!!msg && <Text style={s.body} numberOfLines={4}>{msg}</Text>}
                {!!stack && <Text style={[s.body, { fontSize: 10, opacity: 0.7 }]} numberOfLines={12}>{stack}</Text>}
                <TouchableOpacity onPress={() => { if (typeof global !== "undefined") global.__APP_RUNTIME_ERROR__ = null; this.reset(); }} style={s.btn} testID="error-boundary-retry">
                    <Text style={s.btnText}>{tr("إعادة المحاولة")}</Text>
                </TouchableOpacity>
            </View>
        );
    }
}

const s = StyleSheet.create({
    wrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 32, backgroundColor: colors.bg },
    title: { fontSize: 18, fontWeight: "900", color: colors.text, textAlign: "center", marginBottom: 12 },
    body: { fontSize: 12, color: colors.textMuted, textAlign: "center", marginBottom: 24 },
    btn: { backgroundColor: colors.primary, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 999 },
    btnText: { color: "#fff", fontWeight: "900", fontSize: 14 },
});
