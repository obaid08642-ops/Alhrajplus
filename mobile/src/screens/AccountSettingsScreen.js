// Account settings (S10/U-120): one place for identity management —
// edit name/photo, change email (OTP-proven), password, linked
// identities, MFA, biometric, data export, safe deletion, and the
// browse-vs-account country split. Every control either works
// against a real server contract or says honestly that it is not
// available yet; there are no dead buttons.
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import {
    View, Text, TextInput, TouchableOpacity, Pressable, ScrollView, StyleSheet,
    Share, Image,
} from "react-native";
import * as ImagePicker from "expo-image-picker";
import AsyncStorage from "@react-native-async-storage/async-storage";
import api, { formatApiError } from "../api";
import { useAuth } from "../AuthContext";
import { useCountry } from "../CountryContext";
import { useI18n } from "../I18nContext";
import { theme, state as stateTokens } from "../theme";
import { uploadSignedUri } from "../signedUpload";
import {
    isBiometricAvailable, isBiometricEnabled, enableBiometric, disableBiometric,
} from "../biometric";
import {
    SUPPORTED_COUNTRIES, COUNTRY_NAMES_AR, normalizeProviders,
    normalizeDeletionStatus, maskEmail,
} from "../accountJourney";
import { useThemeMode } from "../ThemeContext";
import { HoldToConfirmButton } from "../components/ui/primitives";
import { validateNewPassword, PASSWORD_MAX } from "../passwordPolicy";
import { toLatinDigits } from "../latinDigits";

const PROVIDER_LABELS = {
    google: "Google", apple: "Apple", x: "X", snapchat: "Snapchat",
    telegram_otp: "Telegram", email_otp: "البريد الإلكتروني", // i18n-data: Arabic source key, translated via t()/tr() at render
    password: "كلمة المرور", // i18n-data: Arabic source key, translated via t()/tr() at render
};

function Section({ title, children }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    return (
        <View style={styles.section}>
            <Text style={styles.sectionTitle}>{title}</Text>
            {children}
        </View>
    );
}

export default function AccountSettingsScreen({ navigation, route }) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const { t } = useI18n();
    const auth = useAuth();
    const user = auth.user && typeof auth.user === "object" ? auth.user : null;
    const { country: browseCountry, setCountry, moveAccountCountry } = useCountry();
    const aliveRef = useRef(true);
    const pwNextRef = useRef(null);
    const pwConfirmRef = useRef(null);
    const emailCodeAutoRef = useRef("");
    const confirmEmailRef = useRef(null);
    useEffect(() => () => { aliveRef.current = false; }, []);

    const [name, setName] = useState("");
    const [busy, setBusy] = useState("");
    const [notice, setNotice] = useState("");
    const [error, setError] = useState("");
    const [identities, setIdentities] = useState(null);
    const [newEmail, setNewEmail] = useState("");
    const [emailCode, setEmailCode] = useState("");
    const [emailCodeSent, setEmailCodeSent] = useState(false);
    const [emailCooldown, setEmailCooldown] = useState(0);
    const [passwordAvailable, setPasswordAvailable] = useState(false);
    const [passwordResetAvailable, setPasswordResetAvailable] = useState(false);
    // In-app password change (web parity: POST /auth/me/password).
    const [pwCurrent, setPwCurrent] = useState("");
    const [pwNext, setPwNext] = useState("");
    const [pwConfirm, setPwConfirm] = useState("");
    const [emailOtpAvailable, setEmailOtpAvailable] = useState(false);
    const [bioAvailable, setBioAvailable] = useState(false);
    const [bioEnabled, setBioEnabled] = useState(false);
    const [bioPassword, setBioPassword] = useState("");
    const [deletion, setDeletion] = useState(null);
    // Deletion re-auth proofs (server verifies exactly one):
    // current password / OTP-or-email code / MFA code. Social-only
    // accounts confirm via the verified inbox (202 email_link/code).
    const [deletePassword, setDeletePassword] = useState("");
    const [deleteMfaCode, setDeleteMfaCode] = useState("");
    const [deleteCode, setDeleteCode] = useState("");
    const [deleteAwaiting, setDeleteAwaiting] = useState("");
    const [mfaEnabled, setMfaEnabled] = useState(false);
    // Unlink re-auth (server: 403 reauth_required + methods).
    const [reauth, setReauth] = useState(null);
    const [reauthPw, setReauthPw] = useState("");
    const [reauthCode, setReauthCode] = useState("");
    const [reauthMfa, setReauthMfa] = useState("");
    // P3 web parity: blocked-users list (GET /blocks, DELETE
    // /blocks/{id}) — same contract as the web privacy panel.
    const [blocked, setBlocked] = useState(null);
    // Emailed deletion links (web CancelDeletionPage twin): the
    // token arrives as a route param and is consumed ONLY by an
    // explicit press below, so mail scanners cannot burn it. It
    // works signed-out (the token is the proof), exactly like web.
    const deletionLinkMode = route?.params?.deletionMode === "confirm-delete"
        ? "confirm-delete"
        : route?.params?.deletionMode === "cancel" ? "cancel" : "";
    const deletionLinkToken = typeof route?.params?.deletionToken === "string"
        && route.params.deletionToken.length >= 16
        && route.params.deletionToken.length <= 256
        && !/[\s\u0000-\u001f\u007f]/.test(route.params.deletionToken)
        ? route.params.deletionToken : "";
    const [deletionLinkState, setDeletionLinkState] = useState(
        deletionLinkMode ? (deletionLinkToken ? "confirm" : "err") : "");
    const deletionLinkBusyRef = useRef(false);
    // A second emailed link tapped while this screen is already
    // mounted arrives as new route params, not a remount.
    useEffect(() => {
        if (deletionLinkMode) {
            setDeletionLinkState(deletionLinkToken ? "confirm" : "err");
        }
    }, [deletionLinkMode, deletionLinkToken]);
    const submitDeletionLink = async () => {
        if (!deletionLinkToken || deletionLinkBusyRef.current) return;
        deletionLinkBusyRef.current = true;
        setDeletionLinkState("loading");
        try {
            if (deletionLinkMode === "cancel") {
                await api.post("/auth/me/cancel-deletion",
                    { confirm: true, token: deletionLinkToken });
                try { await AsyncStorage.removeItem("shaary_deletion_cancel_token"); } catch (_) {}
            } else {
                await api.post("/auth/me/delete/confirm",
                    { token: deletionLinkToken });
            }
            if (aliveRef.current) setDeletionLinkState("ok");
        } catch (e) {
            if (aliveRef.current) {
                setDeletionLinkState("err");
                setError(formatApiError(e));
            }
        } finally { deletionLinkBusyRef.current = false; }
    };
    const deletionLinkCard = deletionLinkMode ? (
        <View style={styles.section} testID="deletion-link-card">
            <Text style={styles.sectionTitle}>
                {deletionLinkMode === "cancel"
                    ? t("إلغاء طلب حذف الحساب") : t("تأكيد حذف الحساب")}
            </Text>
            <Text style={styles.body} accessibilityLiveRegion="polite">
                {deletionLinkState === "ok"
                    ? (deletionLinkMode === "cancel"
                        ? t("تم إلغاء طلب حذف الحساب.")
                        : t("تم استلام طلب حذف الحساب. يمكنك إلغاؤه خلال 48 ساعة."))
                    : deletionLinkState === "err"
                        ? (error || t("الرابط غير صالح أو منتهٍ. اطلب رابطًا جديدًا."))
                        : deletionLinkMode === "cancel"
                            ? t("اضغط الزر لإلغاء طلب الحذف واستعادة حسابك.")
                            : t("اضغط الزر لتأكيد حذف حسابك. يمكنك الإلغاء خلال 48 ساعة.")}
            </Text>
            {deletionLinkState === "confirm" && (
                <TouchableOpacity style={styles.btn} onPress={submitDeletionLink}
                    accessibilityRole="button"
                    accessibilityLabel={deletionLinkMode === "cancel"
                        ? t("إلغاء طلب الحذف") : t("تأكيد الحذف")}
                    testID={deletionLinkMode === "cancel"
                        ? "cancel-deletion-confirm" : "delete-confirm-btn"}>
                    <Text style={styles.btnText}>
                        {deletionLinkMode === "cancel"
                            ? t("إلغاء طلب الحذف") : t("تأكيد الحذف")}
                    </Text>
                </TouchableOpacity>
            )}
        </View>
    ) : null;
    const [blockedError, setBlockedError] = useState("");

    useEffect(() => {
        if (user?.name) setName(String(user.name).slice(0, 100));
    }, [user?.name]);

    useEffect(() => {
        if (emailCooldown <= 0) return undefined;
        const timer = setTimeout(() => setEmailCooldown((v) => Math.max(0, v - 1)), 1000);
        return () => clearTimeout(timer);
    }, [emailCooldown]);

    const loadIdentities = useCallback(async () => {
        try {
            const { data } = await api.get("/auth/me/identities");
            if (aliveRef.current) {
                setIdentities(Array.isArray(data?.identities) ? data.identities : []);
            }
        } catch (_) {
            if (aliveRef.current) setIdentities([]);
        }
    }, []);

    const loadBlocked = useCallback(async () => {
        setBlockedError("");
        try {
            const { data } = await api.get("/blocks");
            const rows = Array.isArray(data?.items) ? data.items
                : Array.isArray(data?.blocked) ? data.blocked
                : Array.isArray(data) ? data : [];
            if (aliveRef.current) {
                setBlocked(rows.slice(0, 200).map((r) => ({
                    id: String(r?.user_id || r?.id || r?.blocked_id || "").slice(0, 128),
                    name: String(r?.name || r?.display_name || "").slice(0, 80),
                })).filter((r) => r.id));
            }
        } catch (_) {
            if (aliveRef.current) { setBlocked([]); setBlockedError("load"); }
        }
    }, []);

    useEffect(() => {
        if (!user) return;
        loadIdentities();
        loadBlocked();
        api.get("/auth/providers")
            .then(({ data }) => {
                if (!aliveRef.current) return;
                const cap = normalizeProviders(data);
                setPasswordAvailable(cap.passwordLogin);
                setPasswordResetAvailable(cap.passwordReset);
                setEmailOtpAvailable(cap.emailOtp);
            })
            .catch(() => {});
        api.get("/auth/mfa/status")
            .then(({ data }) => {
                if (aliveRef.current) {
                    setMfaEnabled(data?.enabled === true);
                }
            })
            .catch(() => {});
        // Deletion status/cancel/export are S10 server contracts;
        // the stored cancel token (Workers) or the session (pending
        // model) identifies the window. Absent = honest limited
        // state, never a promise.
        (async () => {
            let token = "";
            try {
                token = await AsyncStorage.getItem(
                    "shaary_deletion_cancel_token") || "";
            } catch (_) { token = ""; }
            const path = token
                ? `/auth/me/deletion-status?token=${encodeURIComponent(token)}`
                : "/auth/me/deletion-status";
            try {
                const { data } = await api.get(path);
                if (aliveRef.current) {
                    setDeletion(normalizeDeletionStatus(data));
                }
            } catch (_) {
                if (aliveRef.current) {
                    setDeletion(normalizeDeletionStatus(null));
                }
            }
        })();
        (async () => {
            const info = await isBiometricAvailable().catch(() => ({ available: false }));
            if (!aliveRef.current) return;
            setBioAvailable(info?.available === true);
            setBioEnabled(await isBiometricEnabled().catch(() => false));
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [!!user]);

    // A complete 6-digit code confirms itself, once per code.
    // Declared before the guest early-return (hooks order).
    useEffect(() => {
        if (!emailCodeSent || busy) return;
        if (!/^\d{6}$/.test(emailCode)) { emailCodeAutoRef.current = ""; return; }
        if (emailCodeAutoRef.current === emailCode) return;
        emailCodeAutoRef.current = emailCode;
        confirmEmailRef.current?.();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [emailCode, emailCodeSent]);

    if (!user) {
        return (
            <View style={styles.guestWrap} testID="account-settings-guest">
                {deletionLinkCard}
                <Text style={styles.sectionTitle}>{t("يجب تسجيل الدخول أولاً")}</Text>
                <TouchableOpacity
                    accessibilityRole="button"
                    accessibilityLabel={t("تسجيل الدخول")}
                    style={styles.btn}
                    testID="account-settings-guest-login"
                    onPress={() => navigation?.navigate?.("Login", { returnTo: "AccountSettings" })}
                >
                    <Text style={styles.btnText}>{t("تسجيل الدخول")}</Text>
                </TouchableOpacity>
            </View>
        );
    }

    const run = async (key, fn, successMsg) => {
        if (busy) return;
        setBusy(key); setError(""); setNotice("");
        try {
            await fn();
            if (aliveRef.current && successMsg) setNotice(successMsg);
        } catch (e) {
            if (aliveRef.current) setError(formatApiError(e));
        } finally {
            if (aliveRef.current) setBusy("");
        }
    };

    const unblock = (row) => run(`unblock-${row.id}`, async () => {
        await api.delete(`/blocks/${encodeURIComponent(row.id)}`);
        if (aliveRef.current) {
            setBlocked((list) => (list || []).filter((x) => x.id !== row.id));
        }
    }, t("تم إلغاء الحظر"));

    const saveName = () => run("name", async () => {
        const clean = name.trim();
        if (clean.length < 2) throw new Error("invalid_display_name");
        await api.put("/users/me", { name: clean });
        await auth.refresh();
    }, t("تم حفظ الاسم."));

    const changePhoto = () => run("photo", async () => {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm?.granted) throw new Error("authorization_denied");
        const result = await ImagePicker.launchImageLibraryAsync({
            mediaTypes: ImagePicker.MediaTypeOptions.Images,
            allowsEditing: true, aspect: [1, 1], quality: 0.85,
        });
        const asset = result?.assets?.[0];
        if (result?.canceled || !asset?.uri) return;
        const uploaded = await uploadSignedUri({
            api, uri: asset.uri, kind: "image", scope: "avatar",
            mimeType: asset.mimeType || "image/jpeg",
            width: asset.width, height: asset.height,
        });
        if (!uploaded?.url) throw new Error("upload_failed");
        await api.put("/users/me", { avatar_url: uploaded.url });
        await auth.refresh();
    }, t("تم تحديث الصورة."));

    const sendEmailCode = () => run("email-code", async () => {
        const target = newEmail.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) throw new Error("invalid_email");
        // Channel + masked destination are disclosed before sending:
        // the code goes to the NEW email, proving control of it.
        await api.post("/auth/otp/request", {
            channel: "email", identifier: target, purpose: "verify_contact",
        });
        setEmailCodeSent(true);
        setEmailCooldown(60);
    }, `${t("أرسلنا رمزًا إلى")} ${maskEmail(newEmail)}`);

    const confirmEmailChange = () => run("email-change", async () => {
        await api.post("/auth/me/link-contact", {
            kind: "email",
            email: newEmail.trim().toLowerCase(),
            code: emailCode.replace(/\D/g, ""),
        });
        setEmailCodeSent(false); setEmailCode(""); setNewEmail("");
        await auth.refresh();
        await loadIdentities();
    }, t("تم تغيير البريد الإلكتروني."));
    confirmEmailRef.current = confirmEmailChange;

    const hasPasswordIdentity = Array.isArray(identities) &&
        identities.some((i) => i && i.provider === "password");

    const changePasswordInApp = () => {
        const pwError = validateNewPassword(pwNext);
        if (pwError) { setError(t(pwError)); return; }
        if (pwNext !== pwConfirm) {
            setError(t("كلمتا المرور غير متطابقتين")); return;
        }
        if (!pwCurrent) {
            setError(t("أدخل كلمة المرور الحالية أولاً.")); return;
        }
        return run("password-change", async () => {
            await api.post("/auth/me/password", {
                current_password: pwCurrent,
                new_password: pwNext,
            });
            setPwCurrent(""); setPwNext(""); setPwConfirm("");
            // Stored biometric credentials hold the old password.
            await disableBiometric().catch(() => {});
            setBioEnabled(false);
        }, t("تم تغيير كلمة المرور"));
    };

    const requestPasswordChange = () => run("password", async () => {
        if (!user.email) throw new Error("invalid_email");
        await api.post("/auth/forgot-password", { email: user.email });
        // Stored biometric credentials may go stale after a reset.
        await disableBiometric().catch(() => {});
        setBioEnabled(false);
    }, t("أرسلنا رابط تغيير كلمة المرور إلى بريدك."));

    const reauthOf = (e) => {
        const data = e?.response?.data;
        if (!data || typeof data !== "object" || Array.isArray(data)) return null;
        const code = typeof (data.code || data.detail) === "string"
            ? (data.code || data.detail) : "";
        if (code !== "reauth_required" && code !== "reauth_failed") return null;
        const methods = Array.isArray(data.methods)
            ? data.methods.filter((m) => ["current_password", "otp_code", "mfa_code"].includes(m))
            : [];
        return {
            methods,
            channel: ["email", "telegram"].includes(data.channel) ? data.channel : "",
            destinationMasked: typeof data.destination_masked === "string"
                ? data.destination_masked.slice(0, 120) : "",
        };
    };
    const unlink = (identity) => {
        if (!identities || identities.length <= 1) {
            setError(t("لا يمكن فك آخر طريقة دخول لحسابك."));
            return;
        }
        showFeedback(
            t("فك طريقة الدخول"),
            t("لن تتمكن من الدخول بهذه الطريقة بعد فكها. هل أنت متأكد؟"),
            [
                { text: t("إلغاء"), style: "cancel" },
                {
                    text: t("فك الارتباط"), style: "destructive",
                    onPress: async () => {
                        if (busy) return;
                        setBusy("unlink"); setError(""); setNotice("");
                        try {
                            await api.post("/auth/me/unlink-identity",
                                { identity_id: identity.id });
                            await loadIdentities();
                            await auth.refresh();
                            if (aliveRef.current) setNotice(t("تم فك طريقة الدخول."));
                        } catch (e) {
                            const gate = reauthOf(e);
                            if (gate && gate.methods.length) {
                                setReauthPw(""); setReauthCode(""); setReauthMfa("");
                                setReauth({ identityId: identity.id, ...gate });
                            } else if (aliveRef.current) {
                                // Includes reauth_no_method (social-only).
                                setError(formatApiError(e));
                            }
                        } finally {
                            if (aliveRef.current) setBusy("");
                        }
                    },
                },
            ],
        );
    };
    const sendReauthCode = () => run("reauth-code", async () => {
        const otpRow = (identities || []).find((i) => reauth?.channel === "telegram"
            ? i.provider === "telegram_otp" : i.provider === "email_otp");
        const identifier = otpRow?.provider_subject || otpRow?.email || user.email;
        if (!identifier) throw new Error("reauth_no_method");
        await api.post("/auth/otp/request", {
            channel: reauth?.channel || "email",
            identifier, purpose: "verify_contact",
        });
    }, t("أرسلنا رمز إعادة التأكيد. أدخله ثم أكّد الحذف."));
    const submitReauth = async () => {
        if (busy || !reauth) return;
        const body = { identity_id: reauth.identityId };
        if (reauthPw) body.current_password = reauthPw;
        if (reauthCode.trim()) body.code = reauthCode.trim();
        if (reauthMfa.trim()) body.mfa_code = reauthMfa.trim();
        if (!body.current_password && !body.code && !body.mfa_code) {
            setError(t("يلزم تأكيد هويتك قبل هذا الإجراء.")); return;
        }
        setBusy("reauth"); setError(""); setNotice("");
        try {
            await api.post("/auth/me/unlink-identity", body);
            setReauth(null); setReauthPw(""); setReauthCode(""); setReauthMfa("");
            await loadIdentities();
            await auth.refresh();
            if (aliveRef.current) setNotice(t("تم فك طريقة الدخول."));
        } catch (e) {
            const gate = reauthOf(e);
            if (gate && gate.methods.length) {
                setReauth((prev) => prev ? { ...prev, ...gate } : prev);
            }
            if (aliveRef.current) setError(formatApiError(e));
        } finally {
            if (aliveRef.current) setBusy("");
        }
    };

    const toggleBiometric = () => {
        if (bioEnabled) {
            return run("bio", async () => {
                const ok = await disableBiometric();
                if (!ok) throw new Error("request_failed");
                setBioEnabled(false);
            }, t("تم إلغاء الدخول بالبصمة ومسح بياناته من الجهاز."));
        }
        if (!passwordAvailable) {
            setError(t("الدخول بالبصمة يحتاج كلمة مرور مفعّلة لحسابك."));
            return undefined;
        }
        if (!bioPassword) {
            setError(t("أدخل كلمة المرور الحالية لتفعيل البصمة."));
            return undefined;
        }
        return run("bio", async () => {
            const ok = await enableBiometric(user.email || "", bioPassword);
            if (!ok) throw new Error("request_failed");
            setBioPassword("");
            setBioEnabled(true);
        }, t("تم تفعيل الدخول بالبصمة."));
    };

    const exportData = () => run("export", async () => {
        let data;
        try {
            ({ data } = await api.get("/auth/me/export"));
        } catch (e) {
            if (e?.response?.status === 404) {
                throw new Error("provider_not_configured");
            }
            throw e;
        }
        await Share.share({
            title: t("بيانات حسابي في شاري"),
            message: JSON.stringify(data, null, 2),
        });
    }, t("تم تجهيز ملف بياناتك للمشاركة أو الحفظ."));

    const deleteOtpIdentity = (identities || []).find(
        (i) => i.provider === "email_otp" || i.provider === "telegram_otp");
    const deleteHasPassword = (identities || []).some(
        (i) => i.provider === "password");
    const sendDeleteCode = () => run("delete-code", async () => {
        if (!deleteOtpIdentity) throw new Error("reauth_no_method");
        await api.post("/auth/otp/request", {
            channel: deleteOtpIdentity.provider === "telegram_otp"
                ? "telegram" : "email",
            identifier: deleteOtpIdentity.provider_subject
                || deleteOtpIdentity.email || user.email,
            purpose: "verify_contact",
        });
    }, t("أرسلنا رمز إعادة التأكيد. أدخله ثم أكّد الحذف."));

    const requestDeletion = () => {
        const hasProof = !!deletePassword || !!deleteMfaCode.trim()
            || !!deleteCode.trim();
        const needsProof = identities === null || deleteHasPassword
            || !!deleteOtpIdentity || mfaEnabled;
        if (needsProof && !hasProof && deleteAwaiting !== "email_code") {
            setError(t("أعد تأكيد هويتك بكلمة المرور أو رمز التحقق بخطوتين قبل الحذف."));
            return;
        }
        showFeedback(
            t("طلب حذف الحساب"),
            t("سيُخفى حسابك وإعلاناتك وتُلغى جلساتك، ثم يُحذف نهائيًا بعد مهلة المراجعة. صدّر بياناتك قبل المتابعة إن أردت الاحتفاظ بها."),
            [
                { text: t("إلغاء"), style: "cancel" },
                {
                    text: t("تأكيد الحذف"), style: "destructive",
                    onPress: () => run("delete", async () => {
                        const body = { confirm: true };
                        if (deletePassword) {
                            body.current_password = deletePassword;
                        }
                        if (deleteMfaCode.trim()) {
                            body.mfa_code = deleteMfaCode.trim();
                        }
                        if (deleteCode.trim()) {
                            body.code = deleteCode.trim();
                        }
                        const { data, status } = await api.post(
                            "/auth/request-account-deletion", body);
                        if (status === 202 || (data
                                && typeof data === "object"
                                && data.status === "confirmation_required")) {
                            const method = typeof data?.method === "string"
                                ? data.method : "email_link";
                            setDeleteAwaiting(method);
                            setNotice(method === "email_code"
                                ? t("أرسلنا رمز تأكيد الحذف إلى بريدك المؤكد. أدخله ثم أكّد الحذف.")
                                : t("أرسلنا رابط تأكيد الحذف إلى بريدك المؤكد. افتحه وأكّد الحذف من هناك."));
                            return;
                        }
                        const token = data && typeof data === "object"
                            && typeof data.cancel_token === "string"
                            ? data.cancel_token : "";
                        if (token) {
                            try {
                                await AsyncStorage.setItem(
                                    "shaary_deletion_cancel_token", token);
                            } catch (_) {}
                        }
                        setDeletePassword("");
                        setDeleteMfaCode("");
                        setDeleteCode("");
                        setNotice(t("تم استلام طلب حذف الحساب."));
                        await auth.logout();
                        navigation?.navigate?.("Main");
                    }),
                },
            ],
        );
    };

    const cancelDeletion = () => run("cancel-delete", async () => {
        let token = "";
        try {
            token = await AsyncStorage.getItem(
                "shaary_deletion_cancel_token") || "";
        } catch (_) { token = ""; }
        await api.post("/auth/me/cancel-deletion",
            token ? { confirm: true, token } : { confirm: true });
        try {
            await AsyncStorage.removeItem("shaary_deletion_cancel_token");
        } catch (_) {}
        setDeletion(normalizeDeletionStatus(null));
        await auth.refresh();
    }, t("تم إلغاء طلب حذف الحساب."));

    const moveAccount = (code) => {
        if (code === user.country_code) return;
        showFeedback(
            t("نقل دولة الحساب"),
            t("نقل الحساب يغيّر دولة حسابك ويمسح مدينتك المحفوظة، ويوقف إعلاناتك النشطة في الدولة الحالية مؤقتًا، وستحتاج لتسجيل الدخول من جديد. هل أنت متأكد؟"),
            [
                { text: t("إلغاء"), style: "cancel" },
                {
                    text: t("نقل الحساب"), style: "destructive",
                    onPress: () => run("move-country", async () => {
                        const data = await moveAccountCountry(code);
                        if (data && data.requires_relogin === true) {
                            await auth.logout();
                        } else {
                            await auth.refresh();
                        }
                    }, t("تم نقل دولة الحساب.")),
                },
            ],
        );
    };

    const avatarUri = typeof user.avatar_url === "string" ? user.avatar_url
        : typeof user.avatar === "string" ? user.avatar : "";

    return (
        <ScrollView style={styles.wrap} contentContainerStyle={styles.content} testID="account-settings-screen">
            <Text style={styles.pageTitle}>{t("إعدادات الحساب")}</Text>
            {deletionLinkCard}
            {notice ? <Text accessibilityLiveRegion="polite" style={styles.notice}>{notice}</Text> : null}
            {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}

            <Section title={t("الاسم والصورة")}>
                {avatarUri ? <Image source={{ uri: avatarUri }} style={styles.avatar} accessibilityLabel={t("صورة الحساب")} /> : null}
                <TextInput placeholderTextColor={palette.textMuted}
                    value={name} onChangeText={(v) => setName(v.slice(0, 100))}
                    maxLength={100} style={styles.input}
                    accessibilityLabel={t("الاسم الكامل")} placeholder={t("الاسم الكامل")}
                    testID="account-name-input"
                    returnKeyType="done" onSubmitEditing={saveName}
                />
                <TouchableOpacity style={styles.btn} onPress={saveName} disabled={!!busy} testID="account-name-save" accessibilityRole="button">
                    <Text style={styles.btnText}>{busy === "name" ? "..." : t("حفظ الاسم")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.ghostBtn} onPress={changePhoto} disabled={!!busy} testID="account-photo-change" accessibilityRole="button">
                    <Text style={styles.ghostText}>{busy === "photo" ? "..." : t("تغيير الصورة")}</Text>
                </TouchableOpacity>
            </Section>

            <Section title={t("البريد الإلكتروني")}>
                <Text style={styles.body}>{user.email || t("لا يوجد بريد مرتبط")}</Text>
                {!emailOtpAvailable ? (
                    <Text style={styles.body} testID="account-email-unavailable">
                        {t("تغيير البريد غير مفعّل حاليًا على الخادم.")}
                    </Text>
                ) : (<>
                <TextInput placeholderTextColor={palette.textMuted}
                    value={newEmail} onChangeText={(v) => setNewEmail(v.slice(0, 254))}
                    maxLength={254} style={styles.input} autoCapitalize="none"
                    keyboardType="email-address" autoComplete="email"
                    accessibilityLabel={t("البريد الإلكتروني الجديد")}
                    placeholder={t("البريد الإلكتروني الجديد")}
                    testID="account-new-email"
                    returnKeyType="send" onSubmitEditing={sendEmailCode}
                />
                {!emailCodeSent ? (
                    <TouchableOpacity style={styles.btn} onPress={sendEmailCode} disabled={!!busy} testID="account-email-send-code" accessibilityRole="button">
                        <Text style={styles.btnText}>{t("إرسال رمز إلى البريد الجديد")}</Text>
                    </TouchableOpacity>
                ) : (
                    <>
                        <TextInput placeholderTextColor={palette.textMuted}
                            value={emailCode}
                            onChangeText={(v) => setEmailCode(toLatinDigits(v).replace(/\D/g, "").slice(0, 12))}
                            maxLength={12} style={styles.input} keyboardType="number-pad"
                            autoComplete="one-time-code"
                            accessibilityLabel={t("رمز التحقق المرسل إلى بريدك")}
                            placeholder={t("رمز التحقق المرسل إلى بريدك")}
                            testID="account-email-code"
                            autoFocus returnKeyType="go"
                            onSubmitEditing={confirmEmailChange}
                        />
                        <TouchableOpacity style={styles.btn} onPress={confirmEmailChange} disabled={!!busy} testID="account-email-confirm" accessibilityRole="button">
                            <Text style={styles.btnText}>{t("تأكيد تغيير البريد")}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={styles.ghostBtn} onPress={sendEmailCode}
                            disabled={!!busy || emailCooldown > 0}
                            testID="account-email-resend" accessibilityRole="button"
                        >
                            <Text style={styles.ghostText}>
                                {emailCooldown > 0 ? `${t("إعادة إرسال الرمز")} (${emailCooldown})` : t("إعادة إرسال الرمز")}
                            </Text>
                        </TouchableOpacity>
                    </>
                )}
                </>)}
            </Section>

            <Section title={t("كلمة المرور والتحقق بخطوتين")}>
                {passwordAvailable && hasPasswordIdentity ? (
                    <>
                        <TextInput placeholderTextColor={palette.textMuted}
                            value={pwCurrent}
                            onChangeText={(v) => setPwCurrent(v.slice(0, PASSWORD_MAX))}
                            maxLength={PASSWORD_MAX} secureTextEntry style={styles.input}
                            autoComplete="current-password" autoCapitalize="none"
                            accessibilityLabel={t("كلمة المرور الحالية")}
                            placeholder={t("كلمة المرور الحالية")}
                            testID="account-password-current"
                            returnKeyType="next"
                            onSubmitEditing={() => pwNextRef.current?.focus()}
                        />
                        <TextInput placeholderTextColor={palette.textMuted}
                            value={pwNext}
                            onChangeText={(v) => setPwNext(v.slice(0, PASSWORD_MAX))}
                            maxLength={PASSWORD_MAX} secureTextEntry style={styles.input}
                            autoComplete="new-password" autoCapitalize="none"
                            accessibilityLabel={t("كلمة المرور الجديدة")}
                            placeholder={t("كلمة المرور الجديدة")}
                            testID="account-password-new"
                            ref={pwNextRef} returnKeyType="next"
                            onSubmitEditing={() => pwConfirmRef.current?.focus()}
                        />
                        <TextInput placeholderTextColor={palette.textMuted}
                            value={pwConfirm}
                            onChangeText={(v) => setPwConfirm(v.slice(0, PASSWORD_MAX))}
                            maxLength={PASSWORD_MAX} secureTextEntry style={styles.input}
                            autoComplete="new-password" autoCapitalize="none"
                            accessibilityLabel={t("تأكيد كلمة المرور")}
                            placeholder={t("تأكيد كلمة المرور")}
                            testID="account-password-confirm"
                            ref={pwConfirmRef} returnKeyType="go"
                            onSubmitEditing={changePasswordInApp}
                        />
                        <TouchableOpacity style={styles.ghostBtn} onPress={changePasswordInApp} disabled={!!busy} testID="account-password-submit" accessibilityRole="button">
                            <Text style={styles.ghostText}>{t("تغيير كلمة المرور")}</Text>
                        </TouchableOpacity>
                    </>
                ) : null}
                {passwordResetAvailable ? (
                    <TouchableOpacity style={styles.ghostBtn} onPress={requestPasswordChange} disabled={!!busy} testID="account-password-change" accessibilityRole="button">
                        <Text style={styles.ghostText}>{t("تغيير كلمة المرور عبر رابط بريدي")}</Text>
                    </TouchableOpacity>
                ) : (
                    <Text style={styles.body} testID="account-password-unavailable">
                        {t("الدخول بكلمة المرور غير مفعّل لحسابك؛ تدخل برمز البريد أو الطرق المرتبطة.")}
                    </Text>
                )}
                <TouchableOpacity style={styles.ghostBtn} onPress={() => navigation?.navigate?.("MfaSecurity")} testID="account-mfa" accessibilityRole="button">
                    <Text style={styles.ghostText}>{t("التحقق بخطوتين")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.ghostBtn} onPress={() => navigation?.navigate?.("Sessions")} testID="account-sessions" accessibilityRole="button">
                    <Text style={styles.ghostText}>{t("جلسات تسجيل الدخول")}</Text>
                </TouchableOpacity>
            </Section>

            <Section title={t("طرق الدخول المرتبطة")}>
                {identities === null ? <Text style={styles.body}>{t("جارٍ التحميل...")}</Text> : null}
                {identities !== null && identities.length === 0 ? (
                    <Text style={styles.body}>{t("تعذر تحميل طرق الدخول المرتبطة.")}</Text>
                ) : null}
                {(identities || []).map((identity) => (
                    <View key={String(identity.id)} style={styles.row}>
                        <Text style={styles.body}>
                            {t(PROVIDER_LABELS[identity.provider] || identity.provider || "")}
                            {identity.email ? ` — ${identity.email}` : ""}
                        </Text>
                        <TouchableOpacity
                            onPress={() => unlink(identity)}
                            disabled={!!busy || (identities || []).length <= 1}
                            testID={`account-unlink-${identity.provider}`}
                            accessibilityRole="button"
                            accessibilityLabel={t("فك الارتباط")}
                            style={{ minHeight: 48, justifyContent: "center", paddingHorizontal: 8 }}
                        >
                            <Text style={[styles.dangerText, (identities || []).length <= 1 && styles.disabledText]}>
                                {t("فك الارتباط")}
                            </Text>
                        </TouchableOpacity>
                    </View>
                ))}
                {identities !== null && identities.length <= 1 ? (
                    <Text style={styles.body}>{t("هذه طريقتك الوحيدة للدخول؛ اربط طريقة أخرى قبل فكها.")}</Text>
                ) : null}
                {reauth ? (
                    <View testID="unlink-reauth-panel">
                        <Text style={styles.body}>{t("يلزم تأكيد هويتك قبل هذا الإجراء.")}</Text>
                        {reauth.methods.includes("current_password") ? (
                            <TextInput placeholderTextColor={palette.textMuted} value={reauthPw}
                                onChangeText={(v) => setReauthPw(v.slice(0, PASSWORD_MAX))}
                                maxLength={PASSWORD_MAX} secureTextEntry style={styles.input}
                                autoComplete="current-password" autoCapitalize="none"
                                accessibilityLabel={t("كلمة المرور الحالية")}
                                placeholder={t("كلمة المرور الحالية")}
                                testID="unlink-reauth-password" />
                        ) : null}
                        {reauth.methods.includes("otp_code") ? (
                            <>
                                <TextInput placeholderTextColor={palette.textMuted} value={reauthCode}
                                    onChangeText={(v) => setReauthCode(toLatinDigits(v).replace(/\D/g, "").slice(0, 12))}
                                    maxLength={12} keyboardType="number-pad" style={styles.input}
                                    autoComplete="one-time-code" textContentType="oneTimeCode"
                                    accessibilityLabel={t("رمز التأكيد")}
                                    placeholder={t("رمز التأكيد")}
                                    testID="unlink-reauth-code" />
                                <Pressable style={({ pressed }) => [styles.ghostBtn, pressed && { opacity: stateTokens.pressedOpacity }]} onPress={sendReauthCode}
                                    disabled={!!busy} testID="unlink-reauth-send-code"
                                    accessibilityRole="button"
                                    accessibilityLabel={t("إرسال رمز إعادة التأكيد")}>
                                    <Text style={styles.ghostText}>
                                        {t("إرسال رمز إعادة التأكيد")}
                                        {reauth.destinationMasked ? ` (${reauth.destinationMasked})` : ""}
                                    </Text>
                                </Pressable>
                            </>
                        ) : null}
                        {reauth.methods.includes("mfa_code") ? (
                            <TextInput placeholderTextColor={palette.textMuted} value={reauthMfa}
                                onChangeText={(v) => setReauthMfa(v.slice(0, 32))}
                                maxLength={32} style={styles.input}
                                autoComplete="one-time-code" autoCapitalize="none"
                                accessibilityLabel={t("رمز التحقق بخطوتين")}
                                placeholder={t("رمز التحقق بخطوتين")}
                                testID="unlink-reauth-mfa" />
                        ) : null}
                        <Pressable style={({ pressed }) => [styles.btn, pressed && { opacity: stateTokens.pressedOpacity }]} onPress={submitReauth}
                            disabled={!!busy} testID="unlink-reauth-submit"
                            accessibilityRole="button" accessibilityLabel={t("تأكيد")}>
                            <Text style={styles.btnText}>{busy === "reauth" ? "..." : t("تأكيد")}</Text>
                        </Pressable>
                        <Pressable style={({ pressed }) => [styles.ghostBtn, pressed && { opacity: stateTokens.pressedOpacity }]} disabled={!!busy}
                            testID="unlink-reauth-cancel" accessibilityRole="button"
                            accessibilityLabel={t("إلغاء")}
                            onPress={() => { setReauth(null); setReauthPw(""); setReauthCode(""); setReauthMfa(""); }}>
                            <Text style={styles.ghostText}>{t("إلغاء")}</Text>
                        </Pressable>
                    </View>
                ) : null}
            </Section>

            <Section title={t("الدخول بالبصمة")}>
                {!bioAvailable ? (
                    <Text style={styles.body} testID="account-biometric-unavailable">
                        {t("جهازك لا يدعم البصمة أو لم تُسجّل بصمة/FaceID في الإعدادات.")}
                    </Text>
                ) : (
                    <>
                        <Text style={styles.body}>
                            {bioEnabled ? t("الدخول بالبصمة مفعّل على هذا الجهاز.") : t("الدخول بالبصمة غير مفعّل.")}
                        </Text>
                        {!bioEnabled && passwordAvailable ? (
                            <TextInput placeholderTextColor={palette.textMuted}
                                value={bioPassword}
                                onChangeText={(v) => setBioPassword(v.slice(0, 256))}
                                maxLength={256} secureTextEntry style={styles.input}
                                autoComplete="current-password"
                                accessibilityLabel={t("كلمة المرور الحالية")}
                                placeholder={t("كلمة المرور الحالية")}
                                testID="account-biometric-password"
                            />
                        ) : null}
                        <TouchableOpacity style={styles.ghostBtn} onPress={toggleBiometric} disabled={!!busy} testID="account-biometric-toggle" accessibilityRole="button">
                            <Text style={styles.ghostText}>
                                {bioEnabled ? t("إلغاء البصمة ومسح بياناتها") : t("تفعيل الدخول بالبصمة")}
                            </Text>
                        </TouchableOpacity>
                    </>
                )}
            </Section>

            <Section title={t("دولة التصفح ودولة الحساب")}>
                <Text style={styles.body}>
                    {t("دولة التصفح")}: {t(COUNTRY_NAMES_AR[browseCountry] || browseCountry || "")}
                    {" — "}{t("تغييرها لا يغيّر حسابك.")}
                </Text>
                <View style={styles.chips}>
                    {SUPPORTED_COUNTRIES.map((code) => (
                        <TouchableOpacity
                            key={`browse-${code}`}
                            style={[styles.chip, browseCountry === code && styles.chipActive]}
                            onPress={() => setCountry(code)}
                            testID={`account-browse-country-${code}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: browseCountry === code }}
                        >
                            <Text style={styles.chipText}>{t(COUNTRY_NAMES_AR[code])}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
                <Text style={styles.body}>
                    {t("دولة الحساب")}: {t(COUNTRY_NAMES_AR[user.country_code] || user.country_code || "")}
                    {" — "}{t("نقلها إجراء صريح يمسح مدينتك المحفوظة.")}
                </Text>
                <View style={styles.chips}>
                    {SUPPORTED_COUNTRIES.map((code) => (
                        <TouchableOpacity
                            key={`account-${code}`}
                            style={[styles.chip, user.country_code === code && styles.chipActive]}
                            onPress={() => moveAccount(code)}
                            testID={`account-country-${code}`}
                            accessibilityRole="button"
                            accessibilityState={{ selected: user.country_code === code }}
                        >
                            <Text style={styles.chipText}>{t(COUNTRY_NAMES_AR[code])}</Text>
                        </TouchableOpacity>
                    ))}
                </View>
            </Section>

            <Section title={t("المستخدمون المحظورون")}>
                {blocked === null && !blockedError ? (
                    <Text style={styles.body} testID="blocked-loading">{t("جاري التحميل...")}</Text>
                ) : blockedError ? (
                    <View testID="blocked-error">
                        <Text style={styles.body}>{t("تعذر تحميل البيانات")}</Text>
                        <TouchableOpacity style={styles.ghostBtn} onPress={loadBlocked}
                            testID="blocked-retry" accessibilityRole="button"
                            accessibilityLabel={t("إعادة المحاولة")}>
                            <Text style={styles.ghostText}>{t("إعادة المحاولة")}</Text>
                        </TouchableOpacity>
                    </View>
                ) : blocked.length === 0 ? (
                    <Text style={styles.body} testID="blocked-empty">{t("لا يوجد مستخدمون محظورون.")}</Text>
                ) : blocked.map((row) => (
                    <View key={row.id} style={styles.row} testID={`blocked-${row.id}`}>
                        <Text style={styles.body}>{row.name || t("مستخدم")}</Text>
                        <TouchableOpacity style={styles.ghostBtn}
                            onPress={() => unblock(row)}
                            disabled={busy === `unblock-${row.id}`}
                            testID={`unblock-${row.id}`} accessibilityRole="button"
                            accessibilityLabel={t("إلغاء الحظر")}>
                            <Text style={styles.ghostText}>{t("إلغاء الحظر")}</Text>
                        </TouchableOpacity>
                    </View>
                ))}
            </Section>

            <Section title={t("بياناتي وحذف الحساب")}>
                <TouchableOpacity style={styles.ghostBtn} onPress={exportData} disabled={!!busy} testID="account-export" accessibilityRole="button">
                    <Text style={styles.ghostText}>{busy === "export" ? "..." : t("تصدير بياناتي")}</Text>
                </TouchableOpacity>
                {deletion?.requested ? (
                    <>
                        <Text style={styles.body} testID="account-deletion-requested">
                            {t("طلب حذف حسابك قيد التنفيذ.")}
                            {deletion.cancelUntil ? ` ${t("يمكنك الإلغاء حتى")} ${deletion.cancelUntil}` : ""}
                        </Text>
                        {deletion.canCancel ? (
                            <TouchableOpacity style={styles.btn} onPress={cancelDeletion} disabled={!!busy} testID="account-deletion-cancel" accessibilityRole="button">
                                <Text style={styles.btnText}>{t("إلغاء طلب الحذف")}</Text>
                            </TouchableOpacity>
                        ) : (
                            <Text style={styles.body}>{t("إلغاء الحذف من التطبيق غير متاح بعد؛ تواصل مع الدعم فورًا إن غيّرت رأيك.")}</Text>
                        )}
                    </>
                ) : (
                    <>
                        <Text style={styles.body}>
                            {t("الحذف يخفي حسابك وإعلاناتك ويلغي جلساتك، ثم يحذف بياناتك نهائيًا بعد مهلة المراجعة. بعض السجلات القانونية قد تبقى للمدة التي يفرضها النظام.")}
                        </Text>
                        <Text style={styles.body}>
                            {t("أعد تأكيد هويتك قبل الحذف؛ وسيلة واحدة تكفي.")}
                        </Text>
                        {(identities === null || deleteHasPassword) ? (
                            <TextInput placeholderTextColor={palette.textMuted}
                                value={deletePassword}
                                onChangeText={(v) => setDeletePassword(v.slice(0, 128))}
                                maxLength={128} style={styles.input}
                                secureTextEntry autoComplete="current-password"
                                accessibilityLabel={t("كلمة المرور الحالية")}
                                placeholder={t("كلمة المرور الحالية")}
                                testID="account-delete-password"
                            />
                        ) : null}
                        {mfaEnabled ? (
                            <TextInput placeholderTextColor={palette.textMuted}
                                value={deleteMfaCode}
                                onChangeText={(v) => setDeleteMfaCode(v.slice(0, 32))}
                                maxLength={32} style={styles.input}
                                autoComplete="one-time-code"
                                accessibilityLabel={t("رمز التحقق بخطوتين")}
                                placeholder={t("رمز التحقق بخطوتين")}
                                testID="account-delete-mfa-code"
                            />
                        ) : null}
                        {(deleteOtpIdentity
                            || deleteAwaiting === "email_code") ? (
                            <TextInput placeholderTextColor={palette.textMuted}
                                value={deleteCode}
                                onChangeText={(v) => setDeleteCode(
                                    toLatinDigits(v).replace(/\D/g, "").slice(0, 12))}
                                maxLength={12} style={styles.input}
                                keyboardType="number-pad"
                                autoComplete="one-time-code"
                                accessibilityLabel={t("رمز التأكيد")}
                                placeholder={t("رمز التأكيد")}
                                testID="account-delete-code"
                            />
                        ) : null}
                        {deleteOtpIdentity ? (
                            <TouchableOpacity style={styles.ghostBtn} onPress={sendDeleteCode} disabled={!!busy} testID="account-delete-send-code" accessibilityRole="button">
                                <Text style={styles.ghostText}>{t("إرسال رمز إعادة التأكيد")}</Text>
                            </TouchableOpacity>
                        ) : null}
                        <HoldToConfirmButton onConfirm={requestDeletion} disabled={!!busy}
                            testID="account-delete" hint={t("اضغط مطولاً للتأكيد")}
                            accessibilityLabel={t("طلب حذف الحساب")}>
                            {t("طلب حذف الحساب")}
                        </HoldToConfirmButton>
                    </>
                )}
            </Section>
        </ScrollView>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    wrap: { flex: 1, backgroundColor: palette.bg },
    content: { padding: 16, paddingBottom: 48 },
    guestWrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 },
    pageTitle: { fontSize: 20, fontWeight: "900", color: palette.text, marginBottom: 12 },
    section: {
        backgroundColor: palette.surface, borderRadius: theme.radius.xl,
        borderWidth: 1, borderColor: palette.border, padding: 16, marginBottom: 14,
    },
    sectionTitle: { fontSize: 16, fontWeight: "700", color: palette.text, marginBottom: 10 },
    body: { fontSize: 14, color: palette.textMuted, marginBottom: 10, lineHeight: 20 },
    notice: {
        backgroundColor: palette.successBg, color: palette.success, padding: 10,
        borderRadius: theme.radius.md, marginBottom: 10, textAlign: "auto",
    },
    error: {
        backgroundColor: palette.dangerBg, color: palette.danger, padding: 10,
        borderRadius: theme.radius.md, marginBottom: 10, textAlign: "auto",
    },
    input: {
        backgroundColor: palette.surfaceElevated, borderRadius: theme.radius.md,
        borderWidth: 1, borderColor: palette.border, paddingHorizontal: 14,
        minHeight: 52, fontSize: 16, color: palette.text,
        marginBottom: 10, textAlign: "auto",
    },
    btn: {
        backgroundColor: palette.primary, minHeight: 52, justifyContent: "center",
        borderRadius: theme.radius.md, alignItems: "center", marginBottom: 8,
    },
    btnText: { color: palette.primaryFg, fontWeight: "700", fontSize: 14 },
    ghostBtn: {
        borderWidth: 1, borderColor: palette.border, minHeight: 52, justifyContent: "center",
        borderRadius: theme.radius.md, alignItems: "center", marginBottom: 8,
    },
    ghostText: { color: palette.primaryText, fontWeight: "700", fontSize: 14 },
    dangerBtn: {
        backgroundColor: palette.danger, paddingVertical: 13,
        borderRadius: theme.radius.md, alignItems: "center",
    },
    dangerText: { color: palette.danger, fontWeight: "700", fontSize: 14 },
    disabledText: { opacity: 0.4 },
    row: {
        flexDirection: "row", justifyContent: "space-between",
        alignItems: "center", marginBottom: 8,
    },
    chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
    chip: { minHeight: 44, justifyContent: "center",
        borderWidth: 1, borderColor: palette.border, borderRadius: 999,
        paddingHorizontal: 12, paddingVertical: 7,
    },
    chipActive: { backgroundColor: palette.primaryTintBg, borderColor: palette.primary },
    chipText: { fontSize: 14, fontWeight: "700", color: palette.text },
    avatar: { width: 72, height: 72, borderRadius: 36, marginBottom: 10 },
});
