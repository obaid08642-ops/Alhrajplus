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
    withRepeat, withSequence, withSpring, withTiming,
} from "react-native-reanimated";
import {
    LIQUID_MOTION, MOTION, digitColumnsOf, formatAnimatedValue,
    liquidHeartShouldPop, shouldStagger, staggerDelayMs,
} from "../../motionMath";

export { MOTION, LIQUID_MOTION };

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
    style, disabled, onPressIn, onPressOut, children, squash = false,
    accessibilityLabel, accessibilityRole = "button", ...rest
}) {
    const reduced = useReducedMotion();
    const scale = useSharedValue(1);
    const animatedStyle = useAnimatedStyle(() => ({
        // Toggle squash: anisotropic press (wider-than-tall settle)
        // for chips/toggles; plain scale for everything else.
        transform: squash
            ? [{ scaleX: 1 - (1 - scale.value) * 2 },
               { scaleY: 1 + (1 - scale.value) * 2 }]
            : [{ scale: scale.value }],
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
        // Origin-aware: sheet grows from the bottom edge it is
        // anchored to (slight scale), not just sliding in.
        transform: [
            { translateY: (1 - progress.value) * 560 },
            { scale: 0.98 + progress.value * 0.02 },
        ],
    }));
    return { backdropStyle, sheetStyle, reduced };
}

/** Liquid heart: squash-stretch pop when favouriting turns on.
 *  Mounting already-favourited and unfavouriting stay quiet. */
export function LiquidHeart({ active, children, testID }) {
    const reduced = useReducedMotion();
    const scaleX = useSharedValue(1);
    const scaleY = useSharedValue(1);
    const previous = useRef(active === true);
    useEffect(() => {
        const next = active === true;
        const pop = liquidHeartShouldPop(previous.current, next);
        previous.current = next;
        if (!pop || reduced) return;
        scaleX.value = withSequence(
            withTiming(0.55, { duration: 90 }),
            withTiming(1.28, { duration: 150 }),
            withSpring(1, { damping: 12, stiffness: 260, mass: 0.7 }));
        scaleY.value = withSequence(
            withTiming(1.25, { duration: 90 }),
            withTiming(0.82, { duration: 150 }),
            withSpring(1, { damping: 12, stiffness: 260, mass: 0.7 }));
    }, [active, reduced, scaleX, scaleY]);
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ scaleX: scaleX.value }, { scaleY: scaleY.value }],
    }));
    return (
        <Animated.View testID={testID} style={animatedStyle}>
            {children}
        </Animated.View>
    );
}

/** Origin-aware menu surface: scales/translates out of its trigger
 *  edge (top by default) instead of fading in place, so cause and
 *  effect stay linked. Reduced motion: appears instantly. */
export function OriginMenuView({ style, children, testID }) {
    const reduced = useReducedMotion();
    const progress = useSharedValue(reduced ? 1 : 0);
    useEffect(() => {
        progress.value = reduced ? 1 : withTiming(1, {
            duration: LIQUID_MOTION.menuMs, easing: SHEET_EASING,
        });
    }, [progress, reduced]);
    const animatedStyle = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [
            { translateY: (1 - progress.value) * -6 },
            { scale: 0.96 + progress.value * 0.04 },
        ],
    }));
    return (
        <Animated.View testID={testID} style={[style, animatedStyle]}>
            {children}
        </Animated.View>
    );
}

/** Button-to-progress bar: indeterminate lime segment pinned to a
 *  button's bottom edge while publishing/sending. Reduced motion:
 *  a static full-width segment (still signals busy, no travel). */
export function ButtonProgressBar({ color, testID }) {
    const reduced = useReducedMotion();
    const x = useSharedValue(-1);
    useEffect(() => {
        if (reduced) { x.value = 0; return; }
        x.value = -1;
        x.value = withRepeat(
            withTiming(1, { duration: 1150, easing: Easing.inOut(Easing.quad) }),
            -1, false);
    }, [reduced, x]);
    const animatedStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: x.value * 90 }, { scaleX: reduced ? 1 : 0.45 }],
    }));
    return (
        <View testID={testID} pointerEvents="none" style={{
            position: "absolute", start: 12, end: 12, bottom: 5,
            height: 3, borderRadius: 999, overflow: "hidden",
        }}>
            <Animated.View style={[{
                flex: 1, borderRadius: 999,
                backgroundColor: color,
            }, animatedStyle]} />
        </View>
    );
}
