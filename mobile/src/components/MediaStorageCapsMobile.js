// Media storage caps (mobile parity for GET /media/storage/status,
// whose only web surface is the admin OpsPanels storage line): the
// user-facing slice is the server upload caps, shown in the post
// flow so limits are read from the server instead of guessed.
// Provider/usage internals are deliberately not shown to sellers.
import { useEffect, useState } from "react";
import { Text } from "react-native";
import api from "../api";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

function recOf(v) {
    return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function field(o, k) {
    try { return o?.[k]; } catch (_) { return undefined; }
}
function mbOf(bytes) {
    const n = typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0
        ? bytes : 0;
    return n ? Math.round(n / 1048576) : 0;
}

export default function MediaStorageCapsMobile() {
    const tRaw = field(recOf(useI18n()), "t");
    const t = (key) => {
        try {
            const v = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof v === "string" && v ? v : key;
        } catch (_) { return key; }
    };
    const palette = recOf(field(recOf(useThemeMode()), "palette"));
    const [caps, setCaps] = useState(null);
    useEffect(() => {
        let alive = true;
        api.get("/media/storage/status")
            .then((res) => {
                if (!alive) return;
                const data = recOf(field(res, "data"));
                const raw = recOf(field(data, "caps"));
                const next = {
                    imageMb: mbOf(field(raw, "image_max_bytes")),
                    videoMb: mbOf(field(raw, "video_max_bytes")),
                    videoSeconds: Math.round(
                        (Number(field(raw, "video_max_duration_ms")) || 0) / 1000),
                };
                if (next.imageMb || next.videoMb) setCaps(next);
            })
            .catch(() => { /* limits line is best-effort; upload still gated server-side */ });
        return () => { alive = false; };
    }, []);
    if (!caps) return null;
    const parts = [];
    if (caps.imageMb) parts.push(`${t("صورة")} ≤ ${caps.imageMb} MB`);
    if (caps.videoMb) {
        parts.push(`${t("فيديو")} ≤ ${caps.videoMb} MB`
            + (caps.videoSeconds ? ` / ${caps.videoSeconds}s` : ""));
    }
    if (!parts.length) return null;
    return (
        <Text testID="media-storage-status" accessibilityRole="text"
              style={{
                  fontSize: 12, marginTop: 6,
                  color: typeof palette.textMuted === "string"
                      ? palette.textMuted : undefined,
              }}>
            {parts.join(" · ")}
        </Text>
    );
}
