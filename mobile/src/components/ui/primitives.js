// Shared primitives (batch 1, mobile): Button / Input / Select /
// Chips / Tabs / Header / NotifyBadge. Identity tokens, >=44pt
// targets, safe-area header, haptics (user can switch off).
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
    ActivityIndicator, FlatList, I18nManager, Modal, Pressable, StyleSheet,
    Text, TextInput, View,
} from "react-native";
import Animated, {
    useAnimatedStyle, useSharedValue, withSpring, withTiming,
} from "react-native-reanimated";
import { LIQUID_MOTION, holdProgressOf } from "../../motionMath";
import { ButtonProgressBar, PressableScale, useReducedMotion, useSheetEntrance } from "./motion";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Path, Circle, Rect } from "react-native-svg";
import { useThemeMode } from "../../ThemeContext";
import { font, PAGE_MARGIN, TOUCH_MIN, state as stateTokens, shadow } from "../../theme";
import { hapticSelection, hapticTap } from "../../haptics";
import { filterOptions } from "../../pickerFields";
import { Icon } from "./Icon";
import { useCompactChrome } from "../../scrollChrome";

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
    sm: { minHeight: 48, paddingHorizontal: 18, fontSize: 14 },
    md: { minHeight: 52, paddingHorizontal: 24, fontSize: 16 },
    lg: { minHeight: 56, paddingHorizontal: 30, fontSize: 16 },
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
                       overflow: "hidden",
                       ...(variant === "ghost" || isDisabled ? null : shadow.card),
                       ...StyleSheet.flatten(style),
                   }}>
            {loading
                ? <ActivityIndicator color={v.fg} />
                : icon ? <Icon name={icon} size={22} color={v.fg} /> : null}
            {typeof children === "string" ? (
                <Text style={{
                    color: v.fg, fontFamily: font.bodyBoldFamily,
                    fontWeight: "700", fontSize: sz.fontSize,
                }}>{children}</Text>
            ) : children}
            {loading ? (
                <ButtonProgressBar color={palette.lime}
                                   testID={testID ? `${testID}-progress` : undefined} />
            ) : null}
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
                    fontSize: 16,
                }}>{label}</Text>
            ) : null}
            {children}
            {error ? (
                <Text accessibilityRole="alert" style={{
                    marginTop: 6, color: palette.danger,
                    fontFamily: font.bodyFamily, fontSize: 14,
                }}>{error}</Text>
            ) : hint ? (
                <Text style={{
                    marginTop: 6, color: palette.textMuted,
                    fontFamily: font.bodyFamily, fontSize: 14,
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

export function Input({ label, error, hint, style, disabled, errorVisible,
                        onFocus, onBlur, accessibilityLabel,
                        placeholderTextColor, editable, ...rest }) {
    const { palette } = useThemeMode();
    const [focused, setFocused] = useState(false);
    const [touched, setTouched] = useState(false);
    const visibleError = useVisibleError(error, touched, errorVisible);
    return (
        <FieldShell label={label} error={visibleError} hint={hint}>
            {/* Caller props are destructured above, never spread after
                style/handlers: a caller onFocus used to replace the
                chained handler (focus ring + touched error state
                silently dead) and a caller style/accessibilityLabel
                replaced the field chrome wholesale. */}
            <TextInput {...rest}
                       accessibilityLabel={accessibilityLabel || label}
                       editable={editable !== undefined ? editable : !disabled}
                       accessibilityState={{ disabled: !!disabled }}
                       placeholderTextColor={placeholderTextColor || palette.textMuted}
                       onFocus={(e) => { setFocused(true); onFocus?.(e); }}
                       onBlur={(e) => { setFocused(false); setTouched(true); onBlur?.(e); }}
                       style={{
                           minHeight: 56, borderRadius: 999,
                           paddingHorizontal: 18,
                           backgroundColor: palette.surface,
                           color: palette.text,
                           fontFamily: font.bodyFamily, fontSize: 16,
                           borderWidth: 2,
                           borderColor: visibleError ? palette.danger
                               : focused && !disabled ? palette.primaryStrong
                               : palette.borderStrong,
                           opacity: disabled ? stateTokens.disabledOpacity : 1,
                           ...style,
                       }} />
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
                              selectedKey, selectedKeys, multi, onPick,
                              loading, loadError,
                              onRetry, clearLabel, onClear,
                              labels = {}, testID, closeTestID }) {
    const { palette } = useThemeMode();
    const insets = useSafeAreaInsets();
    const [query, setQuery] = useState("");
    useEffect(() => { if (open) setQuery(""); }, [open ]);
    const { backdropStyle, sheetStyle } = useSheetEntrance(open);
    if (!open) return null;
    // Same folded search as the posting pickers (Arabic label,
    // alef/ta-marbuta folding, Arabic-Indic digits): a brand the
    // seller found while posting is findable while filtering.
    const rows = filterOptions(
        (Array.isArray(options) ? options : []).filter((o) => o
            && o.key !== undefined && o.key !== null), query);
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
                            fontSize: 20,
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
                            <Icon name="close" size={22} color={palette.text} />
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
                                           color: palette.text, fontSize: 16,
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
                                    <Text style={{ color: palette.danger, fontSize: 16,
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
                                const selected = multi
                                    ? (Array.isArray(selectedKeys) ? selectedKeys : [])
                                        .some((k) => String(k) === String(item.key))
                                    : String(item.key) === String(selectedKey);
                                return (
                                    <Pressable accessibilityRole="button"
                                               accessibilityLabel={String(item.label || item.key)}
                                               accessibilityState={{ selected }}
                                               testID={item.testID}
                                               onPress={() => {
                                                   hapticSelection();
                                                   onPick?.(item);
                                                   if (!multi) onClose?.();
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
                                                fontSize: 16,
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
                                        {selected ? <Icon name="check" size={26} color={palette.primaryText} /> : null}
                                    </Pressable>
                                );
                            }} />
                    )}
                    {multi && !loading && !loadError ? (
                        <View style={{ paddingHorizontal: PAGE_MARGIN,
                                       paddingTop: 10 }}>
                            <Button testID={testID ? `${testID}-done` : undefined}
                                    onPress={onClose}>{labels.done || "تم"}</Button>
                        </View>
                    ) : null}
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
                         options, selectedKey, selectedKeys, multi, onChange,
                         loading, loadError,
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
        // Never auto-open on the manual row alone while the real
        // list is still loading (brand -> model opened empty).
        if (!autoOpenedRef.current && !disabled && !loading && !loadError
            && Array.isArray(options) && options.length > 0) {
            autoOpenedRef.current = true;
            setOpen(true);
        }
    }, [autoOpen, disabled, options, loading, loadError]);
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
                    fontFamily: font.bodyFamily, fontSize: 16,
                }}>{valueLabel || placeholder || ""}</Text>
                {loading
                    ? <ActivityIndicator size="small" color={palette.primary} />
                    : <Icon name="chevronDown" size={22} color={palette.textMuted} />}
            </Pressable>
            {hasPicker ? (
                <OptionSheet open={open} onClose={() => setOpen(false)}
                             title={label} options={options || []}
                             selectedKey={selectedKey}
                             selectedKeys={selectedKeys} multi={multi}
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
                <Text style={{ flex: 1, color: palette.text, fontSize: 16,
                               fontFamily: font.bodyBoldFamily, fontWeight: "700" }}>
                    {title}
                </Text>
                {!isOpen && summary ? (
                    <Text numberOfLines={1} style={{
                        maxWidth: "45%", color: palette.textMuted, fontSize: 14,
                        fontFamily: font.bodyFamily,
                    }}>{summary}</Text>
                ) : null}
                <View style={{ transform: [{ rotate: isOpen ? "180deg" : "0deg" }] }}>
                    <Icon name="chevronDown" size={22} color={palette.textMuted} />
                </View>
            </Pressable>
            {isOpen ? (
                <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>{children}</View>
            ) : null}
            {error ? (
                <Text accessibilityRole="alert" style={{
                    paddingHorizontal: 16, paddingBottom: 12, color: palette.danger,
                    fontSize: 14, fontFamily: font.bodyFamily,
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
                fontWeight: "700", fontSize: 12, fontVariant: ["tabular-nums"],
            }}>{count > 99 ? "99+" : String(count)}</Text>
        </View>
    );
}

export function Chip({ selected, count, children, onPress, style, testID, disabled }) {
    const { palette } = useThemeMode();
    const [pressed, setPressed] = useState(false);
    return (
        <PressableScale squash testID={testID} accessibilityRole="button" disabled={disabled}
                   accessibilityLabel={typeof children === "string" ? children : undefined}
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
                fontSize: 14,
            }}>{children}</Text>
            {count != null ? <NotifyBadge count={count} /> : null}
        </PressableScale>
    );
}

export function Tabs({ tabs = [], value, onChange, style }) {
    const { palette } = useThemeMode();
    const reduced = useReducedMotion();
    const layouts = useRef({});
    const pillX = useSharedValue(0);
    const pillW = useSharedValue(0);
    const pillReady = useRef(false);
    const movePill = useCallback(() => {
        const layout = layouts.current[String(value)];
        if (!layout) return;
        if (!pillReady.current || reduced) {
            pillX.value = layout.x; pillW.value = layout.width;
            pillReady.current = true;
            return;
        }
        pillX.value = withSpring(layout.x, LIQUID_MOTION.pillSpring);
        pillW.value = withSpring(layout.width, LIQUID_MOTION.pillSpring);
    }, [value, reduced, pillX, pillW]);
    useEffect(() => { movePill(); }, [movePill]);
    const pillStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: pillX.value }],
        width: pillW.value,
        opacity: pillW.value > 0 ? 1 : 0,
    }));
    return (
        <View accessibilityRole="tablist" style={{
            position: "relative",
            flexDirection: "row", gap: 4, padding: 4, borderRadius: 999,
            backgroundColor: palette.surfaceSunken, ...style,
        }}>
            <Animated.View pointerEvents="none" testID="tabs-pill" style={[{
                position: "absolute", top: 4, bottom: 4, left: 0,
                borderRadius: 999, backgroundColor: palette.surface,
                ...shadow.soft,
            }, pillStyle]} />
            {tabs.map((t) => {
                const active = t.value === value;
                return (
                    <Pressable key={String(t.value)} accessibilityRole="tab"
                               disabled={!!t.disabled}
                               onLayout={(e) => {
                                   layouts.current[String(t.value)] = e.nativeEvent.layout;
                                   if (t.value === value) movePill();
                               }}
                               accessibilityState={{ selected: active, disabled: !!t.disabled }}
                               onPress={() => { hapticSelection(); onChange?.(t.value); }}
                               style={({ pressed }) => ({
                                   flex: 1, minHeight: TOUCH_MIN,
                                   borderRadius: 999, flexDirection: "row",
                                   alignItems: "center", justifyContent: "center",
                                   gap: 6,
                                   backgroundColor: "transparent",
                                   opacity: t.disabled ? stateTokens.disabledOpacity
                                       : pressed ? stateTokens.pressedOpacity : 1,
                                   transform: [{ scale: pressed && !t.disabled ? stateTokens.pressedScale : 1 }],
                               })}>
                        {t.icon ? (
                            <Icon name={t.icon} size={20}
                                  color={active ? palette.primaryStrong : palette.textMuted} />
                        ) : null}
                        <Text style={{
                            color: active ? palette.primaryStrong : palette.textMuted,
                            fontFamily: font.bodyBoldFamily, fontWeight: "700",
                            fontSize: 14,
                        }}>{t.label}</Text>
                        {t.count != null ? <NotifyBadge count={t.count} /> : null}
                    </Pressable>
                );
            })}
        </View>
    );
}

/** Toggle switch with squash (mobile): knob stretches while
 *  pressed and springs across. Orange = on; lime stays the add
 *  action. role=switch with checked state, 48pt target. */
export function ToggleSwitch({ checked, onChange, label, disabled, testID }) {
    const { palette } = useThemeMode();
    const reduced = useReducedMotion();
    const pos = useSharedValue(checked ? 1 : 0);
    const squash = useSharedValue(1);
    useEffect(() => {
        pos.value = reduced ? (checked ? 1 : 0)
            : withSpring(checked ? 1 : 0, { damping: 16, stiffness: 300, mass: 0.7 });
    }, [checked, reduced, pos]);
    const knobStyle = useAnimatedStyle(() => ({
        transform: [
            // Checked rests at the inline-start side (mirrors web);
            // off slides toward inline-end, sign flips in RTL.
            { translateX: (1 - pos.value) * (I18nManager.isRTL ? -20 : 20) },
            { scaleX: squash.value },
            { scaleY: 2 - squash.value },
        ],
    }));
    return (
        <Pressable testID={testID} accessibilityRole="switch"
                   accessibilityLabel={label}
                   accessibilityState={{ checked: !!checked, disabled: !!disabled }}
                   disabled={disabled}
                   onPressIn={() => { if (!reduced) squash.value = withTiming(1.35, { duration: 120 }); }}
                   onPressOut={() => { squash.value = reduced ? 1 : withSpring(1, { damping: 14, stiffness: 300, mass: 0.7 }); }}
                   onPress={() => { hapticSelection(); onChange?.(!checked); }}
                   style={{
                       width: 56, height: 48, alignItems: "center",
                       justifyContent: "center",
                       opacity: disabled ? stateTokens.disabledOpacity : 1,
                   }}>
            <View style={{
                width: 44, height: 24, borderRadius: 999, padding: 2,
                backgroundColor: checked ? palette.primary : palette.borderStrong,
            }}>
                <Animated.View style={[{
                    width: 20, height: 20, borderRadius: 999,
                    backgroundColor: palette.surface, ...shadow.soft,
                }, knobStyle]} />
            </View>
        </Pressable>
    );
}

/** Hold-to-confirm, dangerous irreversible actions ONLY (account
 *  deletion). A tap does nothing; ~900ms of sustained press fills
 *  the bar and only then fires onConfirm. Fill is timer-driven so
 *  it stays visible under reduced motion. */
export function HoldToConfirmButton({ onConfirm, holdMs = LIQUID_MOTION.holdMs,
                                      disabled, style, textStyle, children,
                                      hint, hintStyle, testID,
                                      accessibilityLabel }) {
    const { palette } = useThemeMode();
    const [progress, setProgress] = useState(0);
    const timerRef = useRef(null);
    const startRef = useRef(0);
    const doneRef = useRef(false);
    const stop = useCallback(() => {
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = null;
        if (!doneRef.current) setProgress(0);
    }, []);
    useEffect(() => () => {
        if (timerRef.current) clearInterval(timerRef.current);
    }, []);
    const begin = () => {
        if (disabled || doneRef.current || timerRef.current) return;
        startRef.current = Date.now();
        timerRef.current = setInterval(() => {
            const p = holdProgressOf(Date.now() - startRef.current, holdMs);
            setProgress(p);
            if (p >= 1) {
                clearInterval(timerRef.current);
                timerRef.current = null;
                doneRef.current = true;
                try { hapticTap(); } catch (_) {}
                onConfirm?.();
                setTimeout(() => { doneRef.current = false; setProgress(0); }, 600);
            }
        }, 30);
    };
    return (
        <View>
            <Pressable testID={testID} accessibilityRole="button"
                       accessibilityLabel={accessibilityLabel
                           || (typeof children === "string" ? children : undefined)}
                       accessibilityHint={hint}
                       accessibilityState={{ disabled: !!disabled }}
                       disabled={disabled}
                       onPressIn={begin} onPressOut={stop}
                       style={[{
                           minHeight: 52, borderRadius: 16, overflow: "hidden",
                           alignItems: "center", justifyContent: "center",
                           backgroundColor: palette.dangerBg,
                           opacity: disabled ? stateTokens.disabledOpacity : 1,
                       }, StyleSheet.flatten(style)]}>
                <View pointerEvents="none" style={{
                    position: "absolute", start: 0, top: 0, bottom: 0,
                    width: `${Math.round(progress * 100)}%`,
                    backgroundColor: palette.danger, opacity: 0.28,
                }} />
                {typeof children === "string" ? (
                    <Text style={[{
                        color: palette.danger, fontFamily: font.bodyBoldFamily,
                        fontWeight: "700", fontSize: 16,
                    }, textStyle]}>{children}</Text>
                ) : children}
            </Pressable>
            {hint ? (
                <Text style={[{
                    marginTop: 6, textAlign: "center", color: palette.textMuted,
                    fontFamily: font.bodyFamily, fontSize: 12,
                }, hintStyle]}>{hint}</Text>
            ) : null}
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
    // Shrinking title: brand compacts with the tab bar on scroll.
    const compact = useCompactChrome();
    const reduced = useReducedMotion();
    const brandScale = compact && !reduced ? 0.88 : 1;
    return (
        <View style={{
            backgroundColor: palette.bg, paddingTop: insets.top,
            paddingHorizontal: PAGE_MARGIN, minHeight: 60 + insets.top,
            flexDirection: "row", alignItems: "center",
            justifyContent: "space-between", gap: 12, ...style,
        }}>
            <Pressable testID={testID} accessibilityRole={onLogoPress ? "button" : undefined}
                       accessibilityLabel={title} disabled={!onLogoPress}
                       onPress={onLogoPress}
                       style={({ pressed }) => ({
                           flexDirection: "row", alignItems: "center", gap: 8,
                           minHeight: TOUCH_MIN, paddingHorizontal: 4,
                           opacity: pressed ? stateTokens.pressedOpacity : 1,
                           transform: [{ scale: brandScale }],
                       })}>
                <ShaaryMark size={36} />
                <Text style={{
                    color: palette.text, fontFamily: font.headingFamily,
                    fontWeight: "700", fontSize: 20,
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
