// Haptics with a user off-switch (batch 1). Default on; the setting
// persists in AsyncStorage (hp_haptics_enabled) and every call is
// guarded so a missing native module degrades silently.
import AsyncStorage from "@react-native-async-storage/async-storage";

const KEY = "hp_haptics_enabled";
let enabled = true;
let hydrated = false;

export async function hydrateHapticsSetting() {
    try {
        const raw = await AsyncStorage.getItem(KEY);
        enabled = raw !== "0";
    } catch (_) { enabled = true; }
    hydrated = true;
    return enabled;
}

export function hapticsEnabled() { return enabled; }

export async function setHapticsEnabled(next) {
    enabled = !!next;
    try { await AsyncStorage.setItem(KEY, enabled ? "1" : "0"); } catch (_) {}
    return enabled;
}

function fire(kind) {
    if (!enabled) return;
    if (!hydrated) { hydrateHapticsSetting().then(() => { if (enabled) fire(kind); }); return; }
    try {
        const Haptics = require("expo-haptics");
        if (!Haptics) return;
        if (kind === "selection") Haptics.selectionAsync?.();
        else if (kind === "success") {
            Haptics.notificationAsync?.(Haptics.NotificationFeedbackType?.Success);
        } else if (kind === "error") {
            Haptics.notificationAsync?.(Haptics.NotificationFeedbackType?.Error);
        } else {
            Haptics.impactAsync?.(Haptics.ImpactFeedbackStyle?.Light);
        }
    } catch (_) {}
}

export const hapticTap = () => fire("impact");
export const hapticSelection = () => fire("selection");
export const hapticSuccess = () => fire("success");
export const hapticError = () => fire("error");
