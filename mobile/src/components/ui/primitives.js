// Shared primitives (batch 1, mobile): Button / Input / Select /
// Chips / Tabs / Header / NotifyBadge. Identity tokens, >=44pt
// targets, safe-area header, haptics (user can switch off).
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    ActivityIndicator, FlatList, Modal, Pressable, StyleSheet,
    Text, TextInput, View,
} from "react-native";
import Animated from "react-native-reanimated";
import { PressableScale, useReducedMotion, useSheetEntrance } from "./motion";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Circle, Rect } from "react-native-svg";
import { useThemeMode } from "../../ThemeContext";
import { font, PAGE_MARGIN, TOUCH_MIN, state as stateTokens, shadow } from "../../theme";
import { hapticSelection, hapticTap } from "../../haptics";
import { Icon } from "./Icon";

export { useReducedMotion };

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
    const [pressed, setPressed] = useState(false);
    return (
        <PressableScale testID={testID} accessibilityRole="button"
                   accessibilityLabel={accessibilityLabel || (typeof children === "string" ? children : undefined)}
                   accessibilityState={{ disabled: !!isDisabled, busy: !!loading }}
                   disabled={isDisabled}
                   onPressIn={() => setPressed(true)}
                   onPressOut={() => setPressed(false)}
                   onPress={(e) => { hapticTap(); onPress?.(e); }}
                   style={{
                       minHeight: sz.minHeight, minWidth: TOUCH_MIN,
                       paddingHorizontal: sz.paddingHorizontal,
                       borderRadius: 999, backgroundColor: v.bg,
                       borderWidth: 2, borderColor: v.border,
                       flexDirection: "row", alignItems: "center",
                       justifyContent: "center", gap: 8,
                       opacity: isDisabled ? stateTokens.disabledOpacity
                           : pressed ? stateTokens.pressedOpacity : 1,
                       ...(variant === "ghost" || isDisabled ? null : shadow.card),
                       ...StyleSheet.flatten(style),
                   }}>
            {loading
                ? <ActivityIndicator color={v.fg} />
                : icon ? <Icon name={icon} size={20} color={v.fg} /> : null}
            {typeof children === "string" ? (
                <Text style={{
                    color: v.fg, fontFamily: font.bodyBoldFamily,
                    fontWeight: "700", fontSize: sz.fontSize,
                }}>{children}</Text>
            ) : children}
        </PressableScale>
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

/** Error visibility rule (forms restructure): never red before the
 *  user has touched the field or a submit/server error arrives.
 *  An error present on first render is treated as precomputed and
 *  stays hidden until blur; an error that appears/changes after
 *  mount (submit validation, server reply) shows immediately.
 *  `errorVisible` forces display (caller knows a submit happened). */
export function useVisibleError(error, touched, errorVisible) {
    const initialRef = useRef(error);
    if (!error) return undefined;
    if (errorVisible || touched) return error;
    return error !== initialRef.current ? error : undefined;
}

export function Input({ label, error, hint, style, disabled, errorVisible, ...rest }) {
    const { palette } = useThemeMode();
    const [focused, setFocused] = useState(false);
    const [touched, setTouched] = useState(false);
    const visibleError = useVisibleError(error, touched, errorVisible);
    return (
        <FieldShell label={label} error={visibleError} hint={hint}>
            <TextInput accessibilityLabel={label} editable={!disabled}
                       accessibilityState={{ disabled: !!disabled }}
                       placeholderTextColor={palette.textMuted}
                       onFocus={(e) => { setFocused(true); rest.onFocus?.(e); }}
                       onBlur={(e) => { setFocused(false); setTouched(true); rest.onBlur?.(e); }}
                       style={{
                           minHeight: 52, borderRadius: 999,
                           paddingHorizontal: 18,
                           backgroundColor: palette.surface,
                           color: palette.text,
                           fontFamily: font.bodyFamily, fontSize: 15,
                           borderWidth: 2,
                           borderColor: visibleError ? palette.danger
                               : focused && !disabled ? palette.primaryStrong
                               : palette.borderStrong,
                           opacity: disabled ? stateTokens.disabledOpacity : 1,
                           ...style,
                       }} {...rest} />
        </FieldShell>
    );
}

/** One option sheet for every picker in the app (forms
 *  restructure): bottom sheet, backdrop is a SIBLING (never a
 *  touchable wrapping the list, so scrolling/tapping inside can
 *  never close it), title + 44pt close, search when >8 options,
 *  52pt rows with a check on the selected value, list opens
 *  scrolled to the selection, and loading / empty / load-error
 *  states with retry instead of a dead button. */
export function OptionSheet({ open, onClose, title, options = [],
                              selectedKey, onPick, loading, loadError,
                              onRetry, clearLabel, onClear,
                              labels = {}, testID, closeTestID }) {
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    const [query, setQuery] = useState("");
    useEffect(() => { if (open) setQuery(""); }, [open ]);
    const { backdropStyle, sheetStyle } = useSheetEntrance(open);
    if (!open) return null;
    const q = query.trim().toLowerCase();
    const rows = (Array.isArray(options) ? options : []).filter((o) => o
        && (o.key !== undefined && o.key !== null)
        && (!q || String(o.label || "").toLowerCase().includes(q)
            || String(o.key).toLowerCase().includes(q)));
    const selectedIndex = rows.findIndex((o) => String(o.key) === String(selectedKey));
    const L = {
        close: labels.close || "إغلاق",
        search: labels.search || "ابحث...",
        empty: labels.empty || "لا توجد نتائج",
        loading: labels.loading || "جاري التحميل...",
        retry: labels.retry || "إعادة المحاولة",
    };
    return (
        <Modal transparent visible animationType="none" onRequestClose={onClose}>
            <View style={{ flex: 1, justifyContent: "flex-end" }}>
                <Animated.View style={[{ position: "absolute", top: 0, bottom: 0,
                                    start: 0, end: 0,
                                    backgroundColor: palette.mediaOverlay }, backdropStyle]}>
                    <Pressable accessibilityRole="button" accessibilityLabel={L.close}
                               onPress={onClose} style={{ flex: 1 }} />
                </Animated.View>
                <Animated.View testID={testID} style={[{
                    backgroundColor: palette.surface,
                    borderTopStartRadius: 24, borderTopEndRadius: 24,
                    maxHeight: "82%", paddingBottom: Math.max(insets.bottom, 12),
                    ...shadow.cardLarge,
                }, sheetStyle]}>
                    <View style={{ alignSelf: "center", width: 44, height: 5,
                                   borderRadius: 999, marginTop: 10,
                                   backgroundColor: palette.borderStrong }} />
                    <View style={{ flexDirection: "row", alignItems: "center",
                                   justifyContent: "space-between",
                                   paddingHorizontal: PAGE_MARGIN, paddingTop: 8 }}>
                        <Text accessibilityRole="header" style={{
                            flex: 1, color: palette.text,
                            fontFamily: font.headingFamily, fontWeight: "700",
                            fontSize: 17,
                        }}>{title || ""}</Text>
                        <Pressable accessibilityRole="button" accessibilityLabel={L.close}
                                   testID={closeTestID}
                                   onPress={onClose}
                                   style={({ pressed }) => ({
                                       width: TOUCH_MIN, height: TOUCH_MIN,
                                       borderRadius: 999, alignItems: "center",
                                       justifyContent: "center",
                                       backgroundColor: palette.surfaceSunken,
                                       opacity: pressed ? stateTokens.pressedOpacity : 1,
                                   })}>
                            <Icon name="close" size={18} color={palette.text} />
                        </Pressable>
                    </View>
                    {(options.length > 8) ? (
                        <View style={{ paddingHorizontal: PAGE_MARGIN, paddingTop: 10 }}>
                            <TextInput value={query} onChangeText={setQuery}
                                       placeholder={L.search}
                                       placeholderTextColor={palette.textMuted}
                                       accessibilityLabel={L.search}
                                       returnKeyType="search"
                                       style={{
                                           minHeight: 48, borderRadius: 999,
                                           paddingHorizontal: 16,
                                           backgroundColor: palette.surfaceSunken,
                                           color: palette.text, fontSize: 15,
                                           fontFamily: font.bodyFamily,
                                       }} />
                        </View>
                    ) : null}
                    {loading ? (
                        <View style={{ paddingVertical: 36, alignItems: "center", gap: 10 }}>
                            <ActivityIndicator color={palette.primary} />
                            <Text style={{ color: palette.textMuted, fontSize: 14,
                                           fontFamily: font.bodyFamily }}>{L.loading}</Text>
                        </View>
                    ) : loadError ? (
                        <View style={{ paddingVertical: 28, paddingHorizontal: PAGE_MARGIN,
                                       alignItems: "center", gap: 12 }}>
                            <Text accessibilityRole="alert" style={{
                                color: palette.danger, fontSize: 14, textAlign: "center",
                                fontFamily: font.bodyFamily,
                            }}>{loadError}</Text>
                            {onRetry ? (
                                <Button variant="secondary" size="sm"
                                        onPress={() => { onRetry(); }}>{L.retry}</Button>
                            ) : null}
                        </View>
                    ) : (
                        <FlatList data={rows}
                            keyExtractor={(o, i) => `${String(o.key)}-${i}`}
                            initialScrollIndex={selectedIndex > 3 ? selectedIndex : undefined}
                            getItemLayout={(_, i) => ({ length: 52, offset: 52 * i, index: i })}
                            onScrollToIndexFailed={() => {}}
                            keyboardShouldPersistTaps="handled"
                            ListHeaderComponent={clearLabel && onClear ? (
                                <Pressable accessibilityRole="button"
                                           accessibilityLabel={clearLabel}
                                           onPress={() => { hapticSelection(); onClear(); onClose?.(); }}
                                           style={({ pressed }) => ({
                                               minHeight: 52, paddingHorizontal: PAGE_MARGIN,
                                               flexDirection: "row", alignItems: "center",
                                               borderBottomWidth: 1,
                                               borderBottomColor: palette.border,
                                               opacity: pressed ? stateTokens.pressedOpacity : 1,
                                           })}>
                                    <Text style={{ color: palette.danger, fontSize: 15,
                                                   fontFamily: font.bodyBoldFamily,
                                                   fontWeight: "700" }}>{clearLabel}</Text>
                                </Pressable>
                            ) : null}
                            ListEmptyComponent={(
                                <Text style={{ textAlign: "center", paddingVertical: 32,
                                               color: palette.textMuted, fontSize: 14,
                                               fontFamily: font.bodyFamily }}>{L.empty}</Text>
                            )}
                            renderItem={({ item }) => {
                                const selected = String(item.key) === String(selectedKey);
                                return (
                                    <Pressable accessibilityRole="button"
                                               accessibilityLabel={String(item.label || item.key)}
                                               accessibilityState={{ selected }}
                                               testID={item.testID}
                                               onPress={() => {
                                                   hapticSelection();
                                                   onPick?.(item);
                                                   onClose?.();
                                               }}
                                               style={({ pressed }) => ({
                                                   minHeight: 52,
                                                   paddingHorizontal: PAGE_MARGIN,
                                                   flexDirection: "row", alignItems: "center",
                                                   gap: 10, borderBottomWidth: 1,
                                                   borderBottomColor: palette.border,
                                                   backgroundColor: selected
                                                       ? palette.primaryTintBg : "transparent",
                                                   opacity: pressed ? stateTokens.pressedOpacity : 1,
                                               })}>
                                        {item.icon ? item.icon : null}
                                        <View style={{ flex: 1 }}>
                                            <Text numberOfLines={1} style={{
                                                color: selected ? palette.primaryText : palette.text,
                                                fontSize: 15,
                                                fontFamily: selected ? font.bodyBoldFamily : font.bodyFamily,
                                                fontWeight: selected ? "700" : "400",
                                            }}>{String(item.label || item.key)}</Text>
                                            {item.sublabel ? (
                                                <Text numberOfLines={1} style={{
                                                    color: palette.textMuted, fontSize: 12,
                                                    fontFamily: font.bodyFamily,
                                                }}>{String(item.sublabel)}</Text>
                                            ) : null}
                                        </View>
                                        {selected ? <Icon name="check" size={20} color={palette.primaryText} /> : null}
                                    </Pressable>
                                );
                            }} />
                    )}
                </Animated.View>
            </View>
        </Modal>
    );
}

/** Select field with a real picker. Pass `options` + `onChange`
 *  and it opens OptionSheet itself; legacy callers passing only
 *  `onPress` keep working. A disabled select always shows WHY
 *  (`disabledReason`) instead of sitting dead. `autoOpen` opens
 *  the sheet once options exist (cascade advance: brand -> model). */
export function Select({ label, error, hint, valueLabel, placeholder,
                         onPress, style, testID, disabled, disabledReason,
                         options, selectedKey, onChange, loading, loadError,
                         onRetry, clearLabel, onClear, labels, autoOpen,
                         errorVisible, hideLabel }) {
    const { palette } = useThemeMode();
    const [open, setOpen] = useState(false);
    const [touched, setTouched] = useState(false);
    const visibleError = useVisibleError(error, touched, errorVisible);
    const hasPicker = Array.isArray(options) || loading || loadError;
    const autoOpenedRef = useRef(false);
    useEffect(() => {
        if (!autoOpen) { autoOpenedRef.current = false; return; }
        if (!autoOpenedRef.current && !disabled && Array.isArray(options)
            && options.length > 0) {
            autoOpenedRef.current = true;
            setOpen(true);
        }
    }, [autoOpen, disabled, options]);
    const shownHint = disabled && disabledReason ? disabledReason : hint;
    return (
        <FieldShell label={hideLabel ? undefined : label} error={visibleError} hint={shownHint}>
            <Pressable testID={testID} accessibilityRole="button"
                       accessibilityLabel={label
                           ? `${label}: ${valueLabel || placeholder || ""}` : valueLabel}
                       disabled={disabled}
                       accessibilityState={{ disabled: !!disabled, expanded: open }}
                       onPress={() => {
                           hapticTap(); setTouched(true);
                           if (hasPicker) setOpen(true); else onPress?.();
                       }}
                       style={({ pressed }) => ({
                           minHeight: 52, borderRadius: 999,
                           paddingHorizontal: 18, flexDirection: "row",
                           alignItems: "center", justifyContent: "space-between",
                           gap: 8,
                           backgroundColor: palette.surface,
                           borderWidth: 2,
                           borderColor: visibleError ? palette.danger : palette.borderStrong,
                           opacity: disabled ? stateTokens.disabledOpacity
                               : pressed ? stateTokens.pressedOpacity : 1,
                           transform: [{ scale: pressed && !disabled ? stateTokens.pressedScale : 1 }],
                           ...style,
                       })}>
                <Text numberOfLines={1} style={{
                    flex: 1,
                    color: valueLabel ? palette.text : palette.textMuted,
                    fontFamily: font.bodyFamily, fontSize: 15,
                }}>{valueLabel || placeholder || ""}</Text>
                {loading
                    ? <ActivityIndicator size="small" color={palette.primary} />
                    : <Icon name="chevronDown" size={20} color={palette.textMuted} />}
            </Pressable>
            {hasPicker ? (
                <OptionSheet open={open} onClose={() => setOpen(false)}
                             title={label} options={options || []}
                             selectedKey={selectedKey}
                             onPick={(o) => onChange?.(o)}
                             loading={loading} loadError={loadError}
                             onRetry={onRetry} clearLabel={clearLabel}
                             onClear={onClear} labels={labels} />
            ) : null}
        </FieldShell>
    );
}

/** Collapsible form section: basics stay visible, optional detail
 *  folds behind one 52pt header showing a value summary, so a
 *  long form reads as a short list of decisions. */
export function CollapsibleSection({ title, summary, expanded, onToggle,
                                     children, testID, error }) {
    const { palette } = useThemeMode();
    const [internal, setInternal] = useState(false);
    const isOpen = expanded !== undefined ? !!expanded : internal;
    const toggle = () => {
        hapticSelection();
        if (onToggle) onToggle(!isOpen); else setInternal(!isOpen);
    };
    return (
        <View testID={testID} style={{
            backgroundColor: palette.surface, borderRadius: 20,
            borderWidth: 1, borderColor: error ? palette.danger : palette.border,
            marginBottom: 12, overflow: "hidden",
        }}>
            <Pressable accessibilityRole="button" accessibilityLabel={title}
                       accessibilityState={{ expanded: isOpen }}
                       onPress={toggle}
                       style={({ pressed }) => ({
                           minHeight: 52, paddingHorizontal: 16,
                           flexDirection: "row", alignItems: "center", gap: 8,
                           opacity: pressed ? stateTokens.pressedOpacity : 1,
                       })}>
                <Text style={{ flex: 1, color: palette.text, fontSize: 15,
                               fontFamily: font.bodyBoldFamily, fontWeight: "700" }}>
                    {title}
                </Text>
                {!isOpen && summary ? (
                    <Text numberOfLines={1} style={{
                        maxWidth: "45%", color: palette.textMuted, fontSize: 13,
                        fontFamily: font.bodyFamily,
                    }}>{summary}</Text>
                ) : null}
                <Icon name="chevronDown" size={20} color={palette.textMuted} />
            </Pressable>
            {isOpen ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>{children}</View>
            ) : null}
            {error ? (
                <Text accessibilityRole="alert" style={{
                    paddingHorizontal: 16, paddingBottom: 12, color: palette.danger,
                    fontSize: 13, fontFamily: font.bodyFamily,
                }}>{error}</Text>
            ) : null}
        </View>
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
    const [pressed, setPressed] = useState(false);
    return (
        <PressableScale testID={testID} accessibilityRole="button" disabled={disabled}
                   accessibilityState={{ selected: !!selected, disabled: !!disabled }}
                   onPressIn={() => setPressed(true)}
                   onPressOut={() => setPressed(false)}
                   onPress={() => { hapticSelection(); onPress?.(); }}
                   style={{
                       minHeight: TOUCH_MIN, paddingHorizontal: 16,
                       borderRadius: 999, flexDirection: "row",
                       alignItems: "center", gap: 6,
                       backgroundColor: selected ? palette.primary : palette.surface,
                       borderWidth: 2,
                       borderColor: selected ? "transparent" : palette.border,
                       opacity: disabled ? stateTokens.disabledOpacity
                           : pressed ? stateTokens.pressedOpacity : 1,
                       ...StyleSheet.flatten(style),
                   }}>
            <Text style={{
                color: selected ? palette.onPrimary : palette.text,
                fontFamily: font.bodyBoldFamily, fontWeight: "700",
                fontSize: 13,
            }}>{children}</Text>
            {count != null ? <NotifyBadge count={count} /> : null}
        </PressableScale>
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
                                   transform: [{ scale: pressed && !t.disabled ? stateTokens.pressedScale : 1 }],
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
