// Shared feedback surfaces (batch 1, mobile): BottomSheet / Dialog /
// Toast / Skeleton / EmptyState / ErrorState. Drag + snap + spring,
// reduced-motion respect, safe-area padding, content-shaped
// skeletons, haptics on dismiss/undo.
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    Animated, Modal, PanResponder, Pressable,
    ScrollView, Text, View, useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useThemeMode } from "../../ThemeContext";
import { useI18n } from "../../I18nContext";
import { font, PAGE_MARGIN, shadow, state as stateTokens } from "../../theme";
import { hapticSelection, hapticSuccess } from "../../haptics";
import { Button, useReducedMotion } from "./primitives";
import { useSheetEntrance } from "./motion";
import Reanimated from "react-native-reanimated";
import {
    subscribeFeedback, dismissToast, pressDialogButton, dismissDialog,
} from "../../feedbackStore";
import { Icon } from "./Icon";
import { tabBarClearanceOf } from "../../motionMath";

const SPRING = { damping: 22, stiffness: 240, mass: 0.9, useNativeDriver: false };

export function BottomSheet({ open, onClose, title, children, closeLabel,
                              snapPoints = [0.5, 0.92], initialSnap = 0 }) {
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    const reduced = useReducedMotion();
    const { height: vh } = useWindowDimensions();
    const height = useRef(new Animated.Value(snapPoints[initialSnap] * vh)).current;
    const snapRef = useRef(initialSnap);
    const vhRef = useRef(vh);
    vhRef.current = vh;
    const startH = useRef(snapPoints[initialSnap] * vh);
    const { backdropStyle, sheetStyle } = useSheetEntrance(open);

    const settle = useCallback((fraction) => {
        if (reduced) { height.setValue(fraction * vh); return; }
        Animated.spring(height, { toValue: fraction * vh, ...SPRING }).start();
    }, [height, reduced, vh]);

    useEffect(() => {
        if (open) { snapRef.current = initialSnap; settle(snapPoints[initialSnap]); }
    }, [open, initialSnap, settle, snapPoints]);

    const pan = useRef(PanResponder.create({
        onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
            height.stopAnimation((v) => { startH.current = v; });
        },
        onPanResponderMove: (_, g) => {
            const next = Math.max(80, Math.min(vhRef.current * 0.96, startH.current - g.dy));
            height.setValue(next);
        },
        onPanResponderRelease: (_, g) => {
            const current = (startH.current - g.dy) / vhRef.current;
            if (current < snapPoints[0] * 0.62 || g.vy > 1.2) {
                hapticSelection();
                onClose?.();
                return;
            }
            let best = 0;
            snapPoints.forEach((p, i) => {
                if (Math.abs(p - current) < Math.abs(snapPoints[best] - current)) best = i;
            });
            snapRef.current = best;
            settle(snapPoints[best]);
        },
    })).current;

    if (!open) return null;
    return (
        <Modal transparent visible animationType="none"
               onRequestClose={onClose}>
            <View style={{ flex: 1, justifyContent: "flex-end" }}>
                {/* Backdrop is a sibling, never a touchable wrapping
                    the sheet: taps/scrolls inside must not close it.
                    Entrance: 320ms cubic-bezier(.32,.72,0,1). */}
                <Reanimated.View style={[{ position: "absolute", top: 0, bottom: 0,
                                    start: 0, end: 0,
                                    backgroundColor: palette.mediaOverlay }, backdropStyle]}>
                    <Pressable accessibilityRole="button"
                               accessibilityLabel={closeLabel || "إغلاق"}
                               onPress={onClose} style={{ flex: 1 }} />
                </Reanimated.View>
                {/* Outer Reanimated view carries the entrance
                    travel; inner RN Animated view keeps the
                    drag-height value (never mix the two). */}
                <Reanimated.View style={sheetStyle}>
                <Animated.View
                    style={{
                        height, maxHeight: vh * 0.96,
                        backgroundColor: palette.surface, ...shadow.cardLarge,
                        borderTopStartRadius: 28, borderTopEndRadius: 28,
                        paddingBottom: insets.bottom,
                    }}>
                    <View {...pan.panHandlers} style={{ paddingTop: 10, paddingBottom: 4 }}>
                        <View style={{
                            width: 44, height: 5, borderRadius: 999,
                            backgroundColor: palette.borderStrong,
                            alignSelf: "center",
                        }} />
                        <View style={{ flexDirection: "row", alignItems: "center",
                                       paddingHorizontal: PAGE_MARGIN, paddingTop: 6 }}>
                            {title ? (
                                <Text accessibilityRole="header" style={{
                                    flex: 1, color: palette.text,
                                    fontFamily: font.headingFamily,
                                    fontWeight: "700", fontSize: 20,
                                }}>{title}</Text>
                            ) : <View style={{ flex: 1 }} />}
                            <Pressable accessibilityRole="button"
                                       accessibilityLabel={closeLabel || "إغلاق"}
                                       onPress={onClose}
                                       style={({ pressed }) => ({
                                           width: 44, height: 44, borderRadius: 999,
                                           alignItems: "center", justifyContent: "center",
                                           backgroundColor: palette.surfaceSunken,
                                           opacity: pressed ? stateTokens.pressedOpacity : 1,
                                       })}>
                                <Icon name="close" size={20} color={palette.text} />
                            </Pressable>
                        </View>
                    </View>
                    <ScrollView contentContainerStyle={{
                        paddingHorizontal: PAGE_MARGIN, paddingVertical: 12,
                        paddingBottom: 24,
                    }}>{children}</ScrollView>
                </Animated.View>
                </Reanimated.View>
            </View>
        </Modal>
    );
}

export function Dialog({ open, onClose, title, children, actions, testID, closeLabel }) {
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    const reduced = useReducedMotion();
    if (!open) return null;
    return (
        <Modal transparent visible animationType={reduced ? "none" : "fade"}
               onRequestClose={onClose}>
            <View style={{
                           flex: 1, alignItems: "center", justifyContent: "center",
                           padding: 20, paddingTop: 20 + insets.top,
                           paddingBottom: 20 + insets.bottom,
                       }}>
                <Pressable accessibilityRole="button"
                           accessibilityLabel={closeLabel || "إغلاق"}
                           onPress={onClose}
                           style={{ position: "absolute", top: 0, bottom: 0,
                                    start: 0, end: 0,
                                    backgroundColor: palette.mediaOverlay }} />
                <View testID={testID} style={{
                    width: "100%", maxWidth: 420, borderRadius: 20,
                    backgroundColor: palette.surface, padding: 22,
                    ...shadow.cardLarge,
                }}>
                    {title ? (
                        <Text style={{
                            color: palette.text, fontFamily: font.headingFamily,
                            fontWeight: "700", fontSize: 20, marginBottom: 10,
                        }}>{title}</Text>
                    ) : null}
                    {typeof children === "string" ? (
                        <Text style={{
                            color: palette.text, fontFamily: font.bodyFamily,
                            fontSize: 16,
                        }}>{children}</Text>
                    ) : children}
                    {actions ? (
                        <View style={{
                            flexDirection: "row", gap: 10, marginTop: 20,
                            justifyContent: "flex-end", flexWrap: "wrap",
                        }}>{actions}</View>
                    ) : null}
                </View>
            </View>
        </Modal>
    );
}

export function Toast({ message, tone = "info", actionLabel, onAction,
                        onDismiss, duration = 4200, testID }) {
    const { palette } = useThemeMode();
    const { t } = useI18n();
    useEffect(() => {
        if (!duration) return undefined;
        const id = setTimeout(() => onDismiss?.(), duration);
        return () => clearTimeout(id);
    }, [duration, onDismiss]);
    const icon = tone === "success" ? "check" : tone === "danger" ? "alert" : "bell";
    const iconColor = tone === "success" ? palette.success
        : tone === "danger" ? palette.danger : palette.primary;
    return (
        <View testID={testID} accessibilityRole="alert" style={{
            flexDirection: "row", alignItems: "center", gap: 10,
            backgroundColor: palette.brandBlack, borderRadius: 999,
            paddingHorizontal: 16, paddingVertical: 8, maxWidth: 520,
            ...shadow.cardLarge,
        }}>
            <Icon name={icon} size={20} color={iconColor} />
            <Text style={{
                color: palette.onMedia, fontFamily: font.bodyBoldFamily,
                fontWeight: "700", fontSize: 14, flexShrink: 1,
            }}>{message}</Text>
            {actionLabel ? (
                <Pressable accessibilityRole="button"
                           onPress={() => { hapticSuccess(); onAction?.(); onDismiss?.(); }}
                           style={({ pressed }) => ({
                               minHeight: 48, justifyContent: "center", paddingHorizontal: 6,
                               opacity: pressed ? stateTokens.pressedOpacity : 1,
                           })}>
                    <Text style={{
                        color: palette.lime, fontFamily: font.bodyBoldFamily,
                        fontWeight: "700", fontSize: 14,
                    }}>{actionLabel}</Text>
                </Pressable>
            ) : null}
            <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")}
                       onPress={onDismiss}
                       style={({ pressed }) => ({
                           minWidth: 44, minHeight: 48, alignItems: "center",
                           justifyContent: "center",
                           opacity: pressed ? stateTokens.pressedOpacity : 1,
                       })}>
                <Icon name="close" size={18} color={palette.onMedia} />
            </Pressable>
        </View>
    );
}

export function ToastViewport({ toasts = [], onDismiss }) {
    const insets = useSafeAreaInsets();
    return (
        <View pointerEvents="box-none" style={{
            position: "absolute", start: 16, end: 16,
            bottom: tabBarClearanceOf(insets.bottom), alignItems: "center", gap: 8,
            zIndex: 120,
        }}>
            {toasts.map((t) => (
                <Toast key={t.id} {...t} onDismiss={() => onDismiss?.(t.id)} />
            ))}
        </View>
    );
}

export function useToasts() {
    const [toasts, setToasts] = useState([]);
    const push = useCallback((toast) => {
        const id = toast.id || `${Date.now()}-${Math.random()}`;
        setToasts((cur) => [...cur.slice(-2), { ...toast, id }]);
        return id;
    }, []);
    const dismiss = useCallback((id) => {
        setToasts((cur) => cur.filter((t) => t.id !== id));
    }, []);
    return { toasts, push, dismiss };
}

function usePulse() {
    const reduced = useReducedMotion();
    const opacity = useRef(new Animated.Value(1)).current;
    useEffect(() => {
        if (reduced) { opacity.setValue(1); return undefined; }
        const loop = Animated.loop(Animated.sequence([
            Animated.timing(opacity, { toValue: 0.5, duration: 700, useNativeDriver: true }),
            Animated.timing(opacity, { toValue: 1, duration: 700, useNativeDriver: true }),
        ]));
        loop.start();
        return () => loop.stop();
    }, [opacity, reduced]);
    return opacity;
}

/** Content-shaped skeleton (card / list / text variants). */
export function Skeleton({ variant = "text", lines = 3, style }) {
    const { palette } = useThemeMode();
    const opacity = usePulse();
    const block = (s) => (
        <Animated.View style={{
            backgroundColor: palette.skeleton, borderRadius: 12,
            opacity, ...s,
        }} />
    );
    if (variant === "card") {
        return (
            <View style={{
                backgroundColor: palette.surface, borderRadius: 20,
                borderWidth: 1, borderColor: palette.border,
                overflow: "hidden", ...style,
            }}>
                {block({ borderRadius: 0, aspectRatio: 4 / 3 })}
                <View style={{ padding: 14, gap: 8 }}>
                    {block({ height: 20, width: "45%" })}
                    {block({ height: 14, width: "92%" })}
                    {block({ height: 14, width: "70%" })}
                    {block({ height: 12, width: "55%" })}
                </View>
            </View>
        );
    }
    if (variant === "list") {
        return (
            <View style={{ gap: 12, ...style }}>
                {Array.from({ length: lines }).map((_, i) => (
                    <View key={i} style={{ flexDirection: "row", gap: 12, alignItems: "center" }}>
                        {block({ width: 56, height: 56, borderRadius: 16 })}
                        <View style={{ flex: 1, gap: 7 }}>
                            {block({ height: 14, width: "80%" })}
                            {block({ height: 12, width: "52%" })}
                        </View>
                    </View>
                ))}
            </View>
        );
    }
    return (
        <View style={{ gap: 8, ...style }}>
            {Array.from({ length: lines }).map((_, i) => (
                <React.Fragment key={i}>
                    {block({ height: 14, width: i === lines - 1 ? "58%" : "100%" })}
                </React.Fragment>
            ))}
        </View>
    );
}

function StateShell({ icon, iconColor, title, message, action }) {
    const { palette } = useThemeMode();
    return (
        <View style={{ alignItems: "center", paddingVertical: 36, paddingHorizontal: 20 }}>
            <View style={{
                width: 76, height: 76, borderRadius: 22, marginBottom: 16,
                backgroundColor: palette.categoryBg,
                alignItems: "center", justifyContent: "center",
            }}>
                <Icon name={icon} size={34} color={iconColor} />
            </View>
            {title ? (
                <Text style={{
                    color: palette.text, fontFamily: font.headingFamily,
                    fontWeight: "700", fontSize: 20, marginBottom: 6,
                    textAlign: "center",
                }}>{title}</Text>
            ) : null}
            {message ? (
                <Text style={{
                    color: palette.textMuted, fontFamily: font.bodyFamily,
                    fontSize: 16, textAlign: "center", marginBottom: 18,
                    maxWidth: 340,
                }}>{message}</Text>
            ) : null}
            {action}
        </View>
    );
}

export function EmptyState({ icon = "inbox", title, message, actionLabel, onAction }) {
    const { palette } = useThemeMode();
    return (
        <StateShell icon={icon} iconColor={palette.primaryStrong}
                    title={title} message={message}
                    action={actionLabel
                        ? <Button onPress={onAction}>{actionLabel}</Button>
                        : null} />
    );
}

export function ErrorState({ title, message, retryLabel, onRetry, testID }) {
    const { palette } = useThemeMode();
    return (
        <StateShell icon="alert" iconColor={palette.danger}
                    title={title} message={message}
                    action={retryLabel
                        ? <Button variant="secondary" icon="refresh" onPress={onRetry} testID={testID}>{retryLabel}</Button>
                        : null} />
    );
}

/** Global host for showFeedback() (feedbackStore): renders the toast
 *  stack and the front queued dialog. Mounted once in App.js inside
 *  the theme/safe-area providers. Confirmations keep every button:
 *  cancel -> secondary, destructive -> danger, default -> primary;
 *  >2 choices stack full-width like an action sheet. */
export function FeedbackHost() {
    const [fb, setFb] = useState({ toasts: [], dialogs: [] });
    useEffect(() => subscribeFeedback(setFb), []);
    const dialog = fb.dialogs[0] || null;
    const variantOf = (style) => style === "destructive" ? "danger"
        : style === "cancel" ? "secondary" : "primary";
    const buttons = dialog ? dialog.buttons.map((b, i) => (
        <Button key={`${dialog.id}-${i}`} variant={variantOf(b.style)}
                testID={`feedback-dialog-btn-${i}`}
                accessibilityLabel={b.text}
                onPress={() => pressDialogButton(i)}>{b.text}</Button>
    )) : null;
    return (
        <View pointerEvents="box-none" style={{
            position: "absolute", top: 0, bottom: 0, start: 0, end: 0,
            zIndex: 120,
        }}>
            <ToastViewport
                toasts={fb.toasts.map((t) => ({ ...t, testID: "feedback-toast" }))}
                onDismiss={dismissToast} />
            {dialog ? (
                <Dialog open testID="feedback-dialog"
                        onClose={() => dismissDialog()}
                        title={dialog.title || undefined}
                        actions={dialog.buttons.length > 2 ? (
                            <View style={{ width: "100%", gap: 10 }}>{buttons}</View>
                        ) : buttons}>
                    {dialog.message || undefined}
                </Dialog>
            ) : null}
        </View>
    );
}
