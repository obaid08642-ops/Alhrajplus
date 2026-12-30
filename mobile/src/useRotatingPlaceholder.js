// Rotating search placeholder hook (competitor touch, 2026-12-31):
// cycles example searches while the caller says the field is empty and unfocused.
// Reduced motion (AccessibilityInfo) freezes it on the first phrase.
import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";
import {
  PLACEHOLDER_INTERVAL_MS,
  nextPlaceholderIndex,
  placeholderAt,
  shouldRotatePlaceholder,
} from "./placeholderRotation";

export default function useRotatingPlaceholder(phrases, active = true) {
  const list = Array.isArray(phrases) ? phrases : [];
  const [index, setIndex] = useState(0);
  const [reducedMotion, setReducedMotion] = useState(false);
  useEffect(() => {
    let cancelled = false;
    try {
      AccessibilityInfo.isReduceMotionEnabled()
        .then((v) => { if (!cancelled) setReducedMotion(v === true); })
        .catch(() => {});
    } catch (_) {}
    let sub = null;
    try {
      sub = AccessibilityInfo.addEventListener(
        "reduceMotionChanged", (v) => setReducedMotion(v === true));
    } catch (_) {}
    return () => {
      cancelled = true;
      try { sub?.remove?.(); } catch (_) {}
    };
  }, []);
  const rotating = shouldRotatePlaceholder({
    active, reducedMotion, count: list.length,
  });
  useEffect(() => {
    if (!rotating) return undefined;
    const id = setInterval(() => {
      setIndex((i) => nextPlaceholderIndex(i, list.length));
    }, PLACEHOLDER_INTERVAL_MS);
    return () => clearInterval(id);
  }, [rotating, list.length]);
  return placeholderAt(list, reducedMotion ? 0 : index);
}
