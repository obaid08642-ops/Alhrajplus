// Shared motion primitives (mobile, 2026-12-31) — the native
// equivalent of the web NumberFlow + dnd-kit decision, built on the
// Reanimated 4 + Gesture Handler already in the bundle. No new
// library: Motion/Liquid Glass/React Bits/Animate UI/Affect/Magic
// stay out (see ui-libs report). Identity unchanged: orange/lime,
// floating bar, oval add button, two-tone category icons.
//
// Every primitive respects the device reduce-motion setting
// (AccessibilityInfo): numbers set instantly, press scale and card
// stagger switch off, sheets appear without travel.
import React, { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, StyleSheet, Text, View } from "react-native";
import Animated, {
    Easing, FadeIn, useAnimatedStyle, useSharedValue,
    withSpring, withTiming,
} from "react-native-reanimated";
import {
    MOTION, digitColumnsOf, formatAnimatedValue,
    shouldStagger, staggerDelayMs,
} from "../../motionMath";

export { MOTION };

const SHEET_EASING = Easing.bezier(...MOTION.sheetBezier);
export const sheetTiming = (reduced) => ({
    duration: reduced ? 0 : MOTION.sheetMs,
    easing: SHEET_EASING,
});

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

function DigitGlyph({ digit, textStyle, lineHeight, glyphWidth, reduced }) {
    const pos = useSharedValue(digit);
    const first = useRef(true);
    useEffect(() => {
        if (first.current) { first.current = false; pos.value = digit; return; }
        pos.value = withTiming(digit, {
            duration: reduced ? 0 : MOTION.numberMs,
            easing: SHEET_EASING,
        });
    }, [digit, pos, reduced]);
    const columnStyle = useAnimatedStyle(() => ({
        transform: [{ translateY: -pos.value * lineHeight }],
    }));
    return (
        <View style={{ width: glyphWidth, height: lineHeight, overflow: "hidden" }}>
            <Animated.View style={columnStyle}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => (
                    <Text key={d} style={[textStyle, {
                        height: lineHeight, lineHeight,
                        textAlign: "center", fontVariant: ["tabular-nums"],
                    }]}>{d}</Text>
                ))}
            </Animated.View>
        </View>
    );
}

/** Rolling number (NumberFlow equivalent): each digit rolls in its
 *  own column over 450ms when the value changes; first mount renders
 *  settled so lists never roll on scroll. Latin digits, locale
 *  grouping, LTR number inside RTL text, one accessibility label
 *  with the final formatted value (glyphs hidden from the reader).
 *  Props: value, locale, minimum/maximumFractionDigits, format
 *  (override formatter), prefix, suffix, fallback, style, testID,
 *  accessibilityLabel. */
export function AnimatedNumber({
    value, locale, minimumFractionDigits, maximumFractionDigits,
    format, prefix, suffix, fallback = "—", style, testID,
    accessibilityLabel,
}) {
    const reduced = useReducedMotion();
    const flat = StyleSheet.flatten(style) || {};
    const fontSize = typeof flat.fontSize === "number" ? flat.fontSize : 15;
    const lineHeight = typeof flat.lineHeight === "number"
        ? flat.lineHeight : Math.round(fontSize * 1.3);
    const formatted = typeof format === "function"
        ? String(format(value) ?? "")
        : formatAnimatedValue(value, {
            locale, minimumFractionDigits, maximumFractionDigits,
        });
    if (!formatted) {
        return <Text testID={testID} style={style}>{fallback}</Text>;
    }
    const label = accessibilityLabel
        || `${prefix || ""}${formatted}${suffix || ""}`;
    const columns = digitColumnsOf(formatted);
    return (
        <View testID={testID} accessible accessibilityLabel={label}
              style={{ flexDirection: "row", alignItems: "center", direction: "ltr" }}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                  style={{ flexDirection: "row", alignItems: "center", direction: "ltr" }}>
                {prefix ? <Text style={[flat, { lineHeight }]}>{prefix}</Text> : null}
                {columns.map((col) => col.digit === null ? (
                    <Text key={col.key} style={[flat, {
                        lineHeight, textAlign: "center",
                        width: Math.ceil(fontSize
                            * (col.ch === " " ? 0.3 : col.ch === "-" ? 0.4 : 0.34)),
                    }]}>{col.ch}</Text>
                ) : (
                    <DigitGlyph key={col.key} digit={col.digit}
                                textStyle={flat} lineHeight={lineHeight}
                                glyphWidth={Math.ceil(fontSize * 0.62)}
                                reduced={reduced} />
                ))}
                {suffix ? <Text style={[flat, { lineHeight }]}>{suffix}</Text> : null}
            </View>
        </View>
    );
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** Press feedback: scale .97 in 120ms, spring back on release.
 *  Reduced motion or disabled: no scale (opacity feedback stays the
 *  caller's). `style` must be an object/array (animated styles
 *  cannot merge a pressed-state function); a function style falls
 *  back to a plain Pressable so nothing breaks. */
export function PressableScale({
    style, disabled, onPressIn, onPressOut, children,
    accessibilityLabel, accessibilityRole = "button", ...rest
}) {
    const reduced = useReducedMotion();
    const scale = useSharedValue(1);
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ scale: scale.value }],
    }));
    if (typeof style === "function") {
        return (
            <Pressable style={style} disabled={disabled}
                       accessibilityLabel={accessibilityLabel}
                       accessibilityRole={accessibilityRole}
                       onPressIn={onPressIn} onPressOut={onPressOut} {...rest}>
                {children}
            </Pressable>
        );
    }
    return (
        <AnimatedPressable
            style={[style, animatedStyle]} disabled={disabled}
            accessibilityLabel={accessibilityLabel}
            accessibilityRole={accessibilityRole}
            onPressIn={(e) => {
                if (!disabled && !reduced) {
                    scale.value = withTiming(MOTION.pressScale, {
                        duration: MOTION.pressMs, easing: Easing.out(Easing.quad),
                    });
                }
                onPressIn?.(e);
            }}
            onPressOut={(e) => {
                if (!reduced) scale.value = withSpring(1, MOTION.pressSpring);
                else scale.value = 1;
                onPressOut?.(e);
            }}
            {...rest}>
            {children}
        </AnimatedPressable>
    );
}

/** Card entrance: fade with 40ms stagger for the first 8 items
 *  only; later items and reduced-motion render settled. */
export function StaggerView({ index, style, children, testID }) {
    const reduced = useReducedMotion();
    if (reduced || !shouldStagger(index)) {
        return <View testID={testID} style={style}>{children}</View>;
    }
    return (
        <Animated.View testID={testID} style={style}
                       entering={FadeIn.delay(staggerDelayMs(index)).duration(240)}>
            {children}
        </Animated.View>
    );
}

/** Bottom-sheet entrance: sheet travels up and backdrop fades in
 *  over 320ms on cubic-bezier(.32,.72,0,1); reduced motion sets
 *  both instantly. Returns animated styles for backdrop + sheet. */
export function useSheetEntrance(open) {
    const reduced = useReducedMotion();
    const progress = useSharedValue(0);
    useEffect(() => {
        if (open) {
            progress.value = 0;
            progress.value = withTiming(1, sheetTiming(reduced));
        }
    }, [open, reduced, progress]);
    const backdropStyle = useAnimatedStyle(() => ({ opacity: progress.value }));
    const sheetStyle = useAnimatedStyle(() => ({
        transform: [{ translateY: (1 - progress.value) * 560 }],
    }));
    return { backdropStyle, sheetStyle, reduced };
}
