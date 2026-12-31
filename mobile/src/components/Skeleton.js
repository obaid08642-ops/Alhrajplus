// Lightweight pulsing skeleton placeholders. No external libs — uses Animated.
// Pass `count` to render multiple stacked rows or use <SkeletonCard /> directly.
import { useEffect, useRef } from "react";
import { Animated, View, StyleSheet, useWindowDimensions, Easing } from "react-native";
import { columnsForWidth, cardWidthFor } from "../responsive";
import { colors, radius } from "../theme";
import { useThemeMode } from "../ThemeContext";
import { useReducedMotion } from "./ui/motion";

const surfaceElevated = typeof colors?.surfaceElevated === "string"
  && colors.surfaceElevated ? colors.surfaceElevated : colors.surfaceSunken;
const useSkeletonStyles = () => {
  let palette = colors;
  try { palette = { ...colors, ...(useThemeMode()?.palette || {}) }; } catch (_) {}
  return makeStyles(palette);
};
const radiusMd = typeof radius?.md === "number" && Number.isFinite(radius.md)
  && radius.md >= 0 && radius.md <= 100 ? radius.md : 12;


// Dimensions/counts can arrive malformed from callers or a broken
// native window metric: count Infinity threw Invalid array length,
// a huge count allocated unbounded animated rows, and object /
// Infinity / negative width-height-style values broke layout.
export function skeletonCountOf(count, fallback) {
  if (count === undefined) return fallback;
  const n = typeof count === "number" ? count
    : (typeof count === "string" && /^\d+$/.test(count.trim())
      ? Number(count.trim()) : NaN);
  return Number.isSafeInteger(n) ? Math.max(0, Math.min(24, n)) : fallback;
}
export function skeletonDimensionOf(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value)
    && value > 0 && value <= 10000) return value;
  if (typeof value === "string") {
    const m = value.trim().match(/^(\d+(?:\.\d+)?)%$/);
    if (m && Number(m[1]) > 0 && Number(m[1]) <= 100) return `${Number(m[1])}%`;
  }
  return fallback;
}
const isStyleEntry = (s) => (typeof s === "number"
    && Number.isSafeInteger(s) && s > 0)
  || (!!s && typeof s === "object" && !Array.isArray(s));
export function skeletonStyleOf(style) {
  if (Array.isArray(style)) {
    return style.slice(0, 10).filter(isStyleEntry);
  }
  return isStyleEntry(style) ? style : undefined;
}
export function skeletonCardWidthOf(windowWidth) {
  const w = typeof windowWidth === "number" && Number.isFinite(windowWidth)
    ? Math.min(windowWidth, 2000) : NaN;
  return w > 28 ? (w - 28) / 2 : 166;
}
function skeletonPropsOf(props) {
  return props && typeof props === "object" && !Array.isArray(props) ? props : {};
}
function useSkeletonCardWidth() {
  const { width } = useWindowDimensions();
  try {
    const w = cardWidthFor(width, columnsForWidth(width));
    if (typeof w === "number" && Number.isFinite(w) && w > 0 && w <= 2000) return w;
  } catch (_) {}
  return skeletonCardWidthOf(width);
}

function usePulse() {
    const val = useRef(new Animated.Value(0.4)).current;
    const reduced = useReducedMotion();
    useEffect(() => {
        // Skeleton handoff: reduced-motion users get a static
        // placeholder; real cards mount with StaggerView fade so
        // the swap resolves in place instead of cutting.
        if (reduced) { val.setValue(0.75); return undefined; }
        const loop = Animated.loop(
            Animated.sequence([
                Animated.timing(val, { toValue: 1, duration: 700, easing: Easing.out(Easing.ease), useNativeDriver: true }),
                Animated.timing(val, { toValue: 0.4, duration: 700, easing: Easing.in(Easing.ease), useNativeDriver: true }),
            ]),
        );
        loop.start();
        return () => {
            try { loop.stop(); } catch (_) {}
            try { val.stopAnimation?.(); } catch (_) {}
        };
    }, [val, reduced]);
    return val;
}

export function SkeletonCard(props) {
    const { width, height, style } = skeletonPropsOf(props);
    const styles = useSkeletonStyles();
    const op = usePulse();
    return <Animated.View accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={[styles.box, {
        width: skeletonDimensionOf(width, "100%"),
        height: skeletonDimensionOf(height, 180), opacity: op,
    }, skeletonStyleOf(style)]} />;
}

export function SkeletonLine(props) {
    const { width, height, style } = skeletonPropsOf(props);
    const styles = useSkeletonStyles();
    const op = usePulse();
    return <Animated.View accessible={false}
        importantForAccessibility="no-hide-descendants"
        style={[styles.line, {
        width: skeletonDimensionOf(width, "60%"),
        height: skeletonDimensionOf(height, 12), opacity: op,
    }, skeletonStyleOf(style)]} />;
}

// Listing card placeholder (matches ListingCard footprint roughly)
export function SkeletonListingCard() {
    const styles = useSkeletonStyles();
    const cardW = useSkeletonCardWidth(); // matches responsive HomeScreen grid
    return (
        <View style={[styles.cardWrap, { width: cardW }]} testID="skeleton-listing-card"
            accessible={false} importantForAccessibility="no-hide-descendants">
            <SkeletonCard height={cardW} style={{ borderRadius: radiusMd }} />
            <SkeletonLine width="80%" style={{ marginTop: 8 }} />
            <SkeletonLine width="50%" style={{ marginTop: 6 }} />
        </View>
    );
}

// Grid of N listing skeletons — drop-in replacement for ActivityIndicator during feed load
export function SkeletonListingGrid(props) {
    const styles = useSkeletonStyles();
    const count = skeletonCountOf(skeletonPropsOf(props).count, 6);
    return (
        <View style={styles.grid} testID="skeleton-grid"
            accessible={false} importantForAccessibility="no-hide-descendants">
            {Array.from({ length: count }).map((_, i) => <SkeletonListingCard key={i} />)}
        </View>
    );
}

// Category tile skeleton
export function SkeletonCategoryGrid(props) {
    const styles = useSkeletonStyles();
    const count = skeletonCountOf(skeletonPropsOf(props).count, 8);
    const cardW = useSkeletonCardWidth();
    return (
        <View style={styles.grid} testID="skeleton-cat-grid"
            accessible={false} importantForAccessibility="no-hide-descendants">
            {Array.from({ length: count }).map((_, i) => (
                <SkeletonCard key={i} width={cardW} height={84} style={{ borderRadius: radiusMd, marginBottom: 8 }} />
            ))}
        </View>
    );
}

const makeStyles = (palette) => StyleSheet.create({
    box: { backgroundColor: palette.surfaceSunken || surfaceElevated, borderRadius: 20 },
    line: { backgroundColor: palette.surfaceSunken || surfaceElevated, borderRadius: 999 },
    cardWrap: { padding: 6 },
    grid: { flexDirection: "row", flexWrap: "wrap", padding: 6, justifyContent: "space-between" },
});
