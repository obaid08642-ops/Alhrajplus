// Shared primitives (batch 1, mobile): Button / Input / Select /
// Chips / Tabs / Header / NotifyBadge. Identity tokens, >=44pt
// targets, safe-area header, haptics (user can switch off).
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    AccessibilityInfo, ActivityIndicator, Pressable, Text, TextInput,
    View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Circle, Rect } from "react-native-svg";
import { useThemeMode } from "../../ThemeContext";
import { font, PAGE_MARGIN, TOUCH_MIN, state as stateTokens, shadow } from "../../theme";
import { hapticSelection, hapticTap } from "../../haptics";
import { Icon } from "./Icon";

export function useReducedMotion() {
    const [reduced, setReduced] = useState(false);
    useEffect(() => {
        let alive = true;
        AccessibilityInfo.isReduceMotionEnabled?.()
            .then((v) => { if (alive) setReduced(!!v); })
            .catch(() => {});
        const sub = AccessibilityInfo.addEventListener?.(
            "reduceMotionChanged", (v) => setReduced(!!v));
        return () => { alive = false; sub?.remove?.(); };
    }, []);
    return reduced;
}

/** Optimistic toggle with rollback (favorite/bookmark/follow). */
export function useOptimisticToggle(initial, commit, onError) {
    const [value, setValue] = useState(!!initial);
    const [pending, setPending] = useState(false);
    const busy = useRef(false);
    const toggle = useCallback(async () => {
        if (busy.current) return;
        busy.current = true;
        const next = !value;
        setValue(next);
        setPending(true);
        hapticSelection();
        try {
            if (commit) await commit(next);
        } catch (err) {
            setValue(!next);
            if (onError) onError(err);
        } finally {
            busy.current = false;
            setPending(false);
        }
    }, [value, commit, onError]);
    return [value, toggle, pending];
}

const BUTTON_SIZES = {
    sm: { minHeight: 44, paddingHorizontal: 16, fontSize: 13 },
    md: { minHeight: 48, paddingHorizontal: 22, fontSize: 15 },
    lg: { minHeight: 52, paddingHorizontal: 28, fontSize: 15 },
};

export function Button({ variant = "primary", size = "md", loading, disabled, icon,
                         children, onPress, style, accessibilityLabel, testID }) {
    const sz = BUTTON_SIZES[size] || BUTTON_SIZES.md;
    const { palette } = useThemeMode();
    const variants = {
        primary: { bg: palette.primary, fg: palette.onPrimary, border: "transparent" },
        lime: { bg: palette.lime, fg: palette.onLime, border: "transparent" },
        secondary: { bg: palette.surface, fg: palette.text, border: palette.borderStrong },
        danger: { bg: palette.danger, fg: palette.onDanger, border: "transparent" },
        ghost: { bg: "transparent", fg: palette.primaryText, border: "transparent" },
    };
    const v = variants[variant] || variants.primary;
    const isDisabled = disabled || loading;
    return (
        <Pressable testID={testID} accessibilityRole="button"
                   accessibilityLabel={accessibilityLabel || (typeof children === "string" ? children : undefined)}
                   accessibilityState={{ disabled: !!isDisabled, busy: !!loading }}
                   disabled={isDisabled}
                   onPress={(e) => { hapticTap(); onPress?.(e); }}
                   style={({ pressed }) => ({
                       minHeight: sz.minHeight, minWidth: TOUCH_MIN,
                       paddingHorizontal: sz.paddingHorizontal,
                       borderRadius: 999, backgroundColor: v.bg,
                       borderWidth: 2, borderColor: v.border,
                       flexDirection: "row", alignItems: "center",
                       justifyContent: "center", gap: 8,
                       opacity: isDisabled ? stateTokens.disabledOpacity
                           : pressed ? stateTokens.pressedOpacity : 1,
                       ...(variant === "ghost" || isDisabled ? null : shadow.card),
                       transform: [{ scale: pressed && !isDisabled ? stateTokens.pressedScale : 1 }],
                       ...style,
                   })}>
            {loading
                ? <ActivityIndicator color={v.fg} />
                : icon ? <Icon name={icon} size={20} color={v.fg} /> : null}
            {typeof children === "string" ? (
                <Text style={{
                    color: v.fg, fontFamily: font.bodyBoldFamily,
                    fontWeight: "700", fontSize: sz.fontSize,
                }}>{children}</Text>
            ) : children}
        </Pressable>
    );
}

function FieldShell({ label, error, hint, children }) {
    const { palette } = useThemeMode();
    return (
        <View>
            {label ? (
                <Text style={{
                    marginBottom: 6, color: palette.text,
                    fontFamily: font.bodyBoldFamily, fontWeight: "700",
                    fontSize: 13,
                }}>{label}</Text>
            ) : null}
            {children}
            {error ? (
                <Text accessibilityRole="alert" style={{
                    marginTop: 6, color: palette.danger,
                    fontFamily: font.bodyFamily, fontSize: 13,
                }}>{error}</Text>
            ) : hint ? (
                <Text style={{
                    marginTop: 6, color: palette.textMuted,
                    fontFamily: font.bodyFamily, fontSize: 13,
                }}>{hint}</Text>
            ) : null}
        </View>
    );
}

export function Input({ label, error, hint, style, disabled, ...rest }) {
    const { palette } = useThemeMode();
    const [focused, setFocused] = useState(false);
    return (
        <FieldShell label={label} error={error} hint={hint}>
            <TextInput accessibilityLabel={label} editable={!disabled}
                       accessibilityState={{ disabled: !!disabled }}
                       placeholderTextColor={palette.textMuted}
                       onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
                       onBlur={(e) => { setFocused(false); rest.onBlur?.(e); }}
                       style={{
                           minHeight: 52, borderRadius: 999,
                           paddingHorizontal: 18,
                           backgroundColor: palette.surface,
                           color: palette.text,
                           fontFamily: font.bodyFamily, fontSize: 15,
                           borderWidth: 2,
                           borderColor: error ? palette.danger
                               : focused && !disabled ? palette.primaryStrong
                               : palette.borderStrong,
                           opacity: disabled ? stateTokens.disabledOpacity : 1,
                           ...style,
                       }} {...rest} />
        </FieldShell>
    );
}

/** Select as a pressable field; options open in a BottomSheet
 *  supplied by the caller (onPress) to keep one sheet pattern. */
export function Select({ label, error, hint, valueLabel, placeholder,
                         onPress, style, testID, disabled }) {
    const { palette } = useThemeMode();
    return (
        <FieldShell label={label} error={error} hint={hint}>
            <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label}
                       disabled={disabled}
                       accessibilityState={{ disabled: !!disabled }}
                       onPress={() => { hapticTap(); onPress?.(); }}
                       style={({ pressed }) => ({
                           minHeight: 52, borderRadius: 999,
                           paddingHorizontal: 18, flexDirection: "row",
                           alignItems: "center", justifyContent: "space-between",
                           backgroundColor: palette.surface,
                           borderWidth: 2,
                           borderColor: error ? palette.danger : palette.borderStrong,
                           opacity: disabled ? stateTokens.disabledOpacity
                               : pressed ? stateTokens.pressedOpacity : 1,
                           ...style,
                       })}>
                <Text style={{
                    color: valueLabel ? palette.text : palette.textMuted,
                    fontFamily: font.bodyFamily, fontSize: 15,
                }}>{valueLabel || placeholder || ""}</Text>
                <Icon name="chevronDown" size={20} color="muted" />
            </Pressable>
        </FieldShell>
    );
}

export function NotifyBadge({ count, style }) {
    const { palette } = useThemeMode();
    if (!count) return null;
    return (
        <View style={{
            minWidth: 20, height: 20, paddingHorizontal: 6,
            borderRadius: 999, backgroundColor: palette.notify,
            alignItems: "center", justifyContent: "center", ...style,
        }}>
            <Text style={{
                color: palette.onNotify, fontFamily: font.bodyBoldFamily,
                fontWeight: "700", fontSize: 11, fontVariant: ["tabular-nums"],
            }}>{count > 99 ? "99+" : String(count)}</Text>
        </View>
    );
}

export function Chip({ selected, count, children, onPress, style, testID, disabled }) {
    const { palette } = useThemeMode();
    return (
        <Pressable testID={testID} accessibilityRole="button" disabled={disabled}
                   accessibilityState={{ selected: !!selected, disabled: !!disabled }}
                   onPress={() => { hapticSelection(); onPress?.(); }}
                   style={({ pressed }) => ({
                       minHeight: TOUCH_MIN, paddingHorizontal: 16,
                       borderRadius: 999, flexDirection: "row",
                       alignItems: "center", gap: 6,
                       backgroundColor: selected ? palette.primary : palette.surface,
                       borderWidth: 2,
                       borderColor: selected ? "transparent" : palette.border,
                       opacity: disabled ? stateTokens.disabledOpacity
                           : pressed ? stateTokens.pressedOpacity : 1,
                       transform: [{ scale: pressed && !disabled ? stateTokens.pressedScale : 1 }],
                       ...style,
                   })}>
            <Text style={{
                color: selected ? palette.onPrimary : palette.text,
                fontFamily: font.bodyBoldFamily, fontWeight: "700",
                fontSize: 13,
            }}>{children}</Text>
            {count != null ? <NotifyBadge count={count} /> : null}
        </Pressable>
    );
}

export function Tabs({ tabs = [], value, onChange, style }) {
    const { palette } = useThemeMode();
    return (
        <View accessibilityRole="tablist" style={{
            flexDirection: "row", gap: 4, padding: 4, borderRadius: 999,
            backgroundColor: palette.surfaceSunken, ...style,
        }}>
            {tabs.map((t) => {
                const active = t.value === value;
                return (
                    <Pressable key={String(t.value)} accessibilityRole="tab"
                               disabled={!!t.disabled}
                               accessibilityState={{ selected: active, disabled: !!t.disabled }}
                               onPress={() => { hapticSelection(); onChange?.(t.value); }}
                               style={({ pressed }) => ({
                                   flex: 1, minHeight: TOUCH_MIN,
                                   borderRadius: 999, flexDirection: "row",
                                   alignItems: "center", justifyContent: "center",
                                   gap: 6,
                                   backgroundColor: active ? palette.surface : "transparent",
                                   opacity: t.disabled ? stateTokens.disabledOpacity
                                       : pressed ? stateTokens.pressedOpacity : 1,
                                   ...(active ? shadow.soft : null),
                               })}>
                        {t.icon ? (
                            <Icon name={t.icon} size={18}
                                  color={active ? palette.primaryStrong : palette.textMuted} />
                        ) : null}
                        <Text style={{
                            color: active ? palette.primaryStrong : palette.textMuted,
                            fontFamily: font.bodyBoldFamily, fontWeight: "700",
                            fontSize: 13,
                        }}>{t.label}</Text>
                        {t.count != null ? <NotifyBadge count={t.count} /> : null}
                    </Pressable>
                );
            })}
        </View>
    );
}

export function ShaaryMark({ size = 36, white = false }) {
    const { palette } = useThemeMode();
    const bag = white ? palette.onMedia : palette.primary;
    const side = white ? palette.brandBlack : palette.onMedia;
    const mid = white ? palette.lime : palette.brandBlack;
    return (
        <Svg width={size} height={size} viewBox="0 0 100 100">
            <Path d="M32 34V26a18 18 0 0 1 36 0v8" fill="none" stroke={bag}
                  strokeWidth="9" strokeLinecap="round" />
            <Rect x="8" y="30" width="84" height="66" rx="18" fill={bag} />
            <Circle cx="38" cy="72" r="9" fill={side} />
            <Circle cx="62" cy="72" r="9" fill={side} />
            <Circle cx="50" cy="51" r="9" fill={mid} />
        </Svg>
    );
}

export function Header({ title = "شاري", actions, onLogoPress, style, testID }) { // i18n-data: brand name, not translatable copy
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    return (
        <View style={{
            backgroundColor: palette.bg, paddingTop: insets.top,
            paddingHorizontal: PAGE_MARGIN, minHeight: 60 + insets.top,
            flexDirection: "row", alignItems: "center",
            justifyContent: "space-between", gap: 12, ...style,
        }}>
            <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={title}
                       onPress={onLogoPress}
                       style={({ pressed }) => ({
                           flexDirection: "row", alignItems: "center", gap: 8,
                           minHeight: TOUCH_MIN, paddingHorizontal: 4,
                           opacity: pressed ? stateTokens.pressedOpacity : 1,
                       })}>
                <ShaaryMark size={36} />
                <Text style={{
                    color: palette.text, fontFamily: font.headingFamily,
                    fontWeight: "700", fontSize: 19,
                }}>{title}</Text>
            </Pressable>
            {actions ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    {actions}
                </View>
            ) : null}
        </View>
    );
}
