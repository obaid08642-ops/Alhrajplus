// S15 listing compare selection (2-4): local for guests, synced to
// the account set when signed in. Same contract as web compareStore.
import AsyncStorage from "@react-native-async-storage/async-storage";
import api from "./api";

const KEY = "shaary_compare_ids";
let ids = [];
let loaded = false;
const listeners = new Set();

function emit() { for (const fn of listeners) { try { fn([...ids]); } catch (_) {} } }
async function persist() {
    try { await AsyncStorage.setItem(KEY, JSON.stringify(ids)); } catch (_) {}
}
export async function loadCompareIds() {
    if (!loaded) {
        loaded = true;
        try {
            const raw = await AsyncStorage.getItem(KEY);
            const parsed = JSON.parse(raw || "[]");
            if (Array.isArray(parsed)) {
                ids = [...new Set(parsed.map(String))].slice(0, 4);
            }
        } catch (_) {}
        emit();
    }
    return [...ids];
}
export function getCompareIds() { return [...ids]; }
export function subscribeCompare(fn) {
    listeners.add(fn);
    loadCompareIds();
    return () => listeners.delete(fn);
}
export async function toggleCompare(id) {
    await loadCompareIds();
    const key = String(id);
    if (ids.includes(key)) ids = ids.filter((x) => x !== key);
    else if (ids.length < 4) ids = [...ids, key];
    else return { ok: false, reason: "full", ids: [...ids] };
    emit(); persist(); syncCompareToAccount();
    return { ok: true, ids: [...ids] };
}
export async function clearCompare() {
    ids = []; emit(); persist(); syncCompareToAccount();
}
export async function setCompareIds(next) {
    ids = [...new Set((next || []).map(String))].slice(0, 4);
    emit(); persist();
    return [...ids];
}
let syncTimer = null;
export function syncCompareToAccount() {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
        try { await api.put("/compare/set", { ids }); } catch (_) {}
    }, 400);
}
export async function syncCompareFromAccount() {
    await loadCompareIds();
    try {
        const { data } = await api.get("/compare/set");
        const remote = Array.isArray(data?.ids) ? data.ids.map(String) : [];
        const merged = [...new Set([...ids, ...remote])].slice(0, 4);
        if (merged.join() !== ids.join()) { ids = merged; emit(); persist(); }
        if (merged.join() !== remote.join()) syncCompareToAccount();
    } catch (_) {}
    return [...ids];
}

// Logout/account switch: drop local + in-memory ids without syncing.
export async function resetCompareLocal() {
    ids = []; loaded = true; emit();
    try { await AsyncStorage.removeItem(KEY); } catch (_) {}
}
