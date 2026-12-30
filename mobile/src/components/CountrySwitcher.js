// CountrySwitcher — pill button + bottom-sheet modal to change the current
// country. Mirrors web `CountrySwitcher` + `CountryPicker`. Country selection
// is persisted via CountryContext.setCountry() as BROWSE country only
// (S10: it never writes the account country/city server-side)
// profile so refresh keeps the choice (matches the audit fix from Phase 0).
import { useRef, useState } from "react";
import { View, Text, TouchableOpacity, Modal, FlatList, StyleSheet } from "react-native";
import { Globe2, Check, X } from "lucide-react-native";
import { useCountry } from "../CountryContext";
import { colors, radius } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

// Malformed-context guards: only real country records with a plain
// string code may render or be picked — never an object/array code
// handed to setCountry, an object flag crashing <Text>, duplicate
// FlatList keys, or a rejected setCountry leaving an unhandled
// rejection with the sheet stuck open.
const isRecord = (v) => !!v && typeof v === "object" && !Array.isArray(v);
// Raw-length cap before trim; control/bidi characters rejected so a
// malformed flag/name cannot inject a newline or direction override
// into the sheet rows or accessibility labels.
const shortText = (v, max) => {
    if (typeof v !== "string" || v.length > max + 32) return "";
    const s = v.trim();
    return s && s.length <= max && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(s) ? s : "";
};
function field(obj, key) {
    try {
        return obj?.[key];
    } catch (_) {
        return undefined;
    }
}
function wrapT(tRaw, cap) {
    // t throwing / returning a non-string or a huge value falls back
    // to the source Arabic label instead of handing <Text> an object
    // child or an unbounded string.
    return (key) => {
        try {
            const value = typeof tRaw === "function" ? tRaw(key) : null;
            return typeof value === "string" && value ? value.slice(0, cap) : key;
        } catch (_) {
            return key;
        }
    };
}
function safeT(useI18nFn, cap) {
    // A missing/throwing i18n context (provider not yet mounted,
    // malformed value) degrades to the source Arabic label, never a
    // crash of the host screen.
    let i18n = null;
    try { i18n = useI18nFn(); } catch (_) { i18n = null; }
    return wrapT(field(i18n, "t"), cap);
}

export function countryRowsOf(countries) {
    if (!Array.isArray(countries)) return [];
    const seen = new Set();
    const rows = [];
    // Bounded scan (real country lists are ~200 rows) and throwing
    // getters on the array or its records are malformed data to
    // skip, never a crash or an unbounded render loop.
    let total;
    try { total = countries.length; } catch (_) { return []; }
    const limit = Math.min(Number.isSafeInteger(total) && total > 0 ? total : 0, 1000);
    for (let i = 0; i < limit && rows.length < 300; i += 1) {
        const item = field(countries, i);
        if (!isRecord(item)) continue;
        const code = shortText(field(item, "code"), 8);
        // Case-insensitive dedupe: "SA" and "sa" are one country,
        // never two rows (first occurrence wins).
        const seenKey = code.toUpperCase();
        if (!/^[A-Za-z0-9_-]+$/.test(code) || seen.has(seenKey)) continue;
        seen.add(seenKey);
        rows.push(Object.freeze({ code, flag: shortText(field(item, "flag"), 16),
            name_ar: shortText(field(item, "name_ar"), 80) || code,
            currency_code: shortText(field(item, "currency_code"), 8) }));
    }
    return Object.freeze(rows);
}

export function currentCountryOf(current) {
    if (!isRecord(current)) return null;
    const code = shortText(field(current, "code"), 8);
    const flag = shortText(field(current, "flag"), 16);
    if (!flag && !code) return null;
    return Object.freeze({ code: /^[A-Za-z0-9_-]+$/.test(code) ? code : "", flag });
}

export default function CountrySwitcher(props = {}) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
  // Omitted/null props, throwing prop getters, and a missing or
  // throwing i18n/country context render the pill with no rows
  // instead of crashing the host screen.
  const tintLight = field(props, "tintLight");
  const t = safeT(useI18n, 500);
  let countryCtx = null;
  try { countryCtx = useCountry(); } catch (_) { countryCtx = null; }
  const current = field(countryCtx, "current");
  const countries = field(countryCtx, "countries");
  const setCountry = field(countryCtx, "setCountry");
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  // Ref guard: state alone let two rapid taps (before re-render) both
  // pass the picking check and call setCountry twice.
  const pickingRef = useRef(false);
  const closeSheet = () => { if (!pickingRef.current) setOpen(false); };
  const light = tintLight === true;
  const rows = countryRowsOf(countries);
  const cur = currentCountryOf(current);
  return <>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("اختر الدولة")} onPress={() => setOpen(true)} style={[styles.btn, light && styles.btnLight]} testID="country-switcher-btn" activeOpacity={0.85} hitSlop={6}>
                {cur?.flag ? <Text style={[styles.flag, light && {
        color: palette.onMedia
      }]}>{cur.flag}</Text> : <Globe2 size={18} color={light ? palette.surface : palette.text} />}
                {/* Show country name only when there's room — compact pill in tight headers */}
            </TouchableOpacity>

            <Modal visible={open} transparent animationType="fade" onRequestClose={closeSheet}>
                <TouchableOpacity activeOpacity={1} onPress={closeSheet} style={styles.sheetBg}>
                    <View style={styles.sheet}>
                        <View style={styles.sheetHead}>
                            <Text style={styles.sheetTitle}>{t("اختر الدولة")}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={closeSheet} accessibilityState={{ disabled: picking }} disabled={picking} hitSlop={8} testID="country-switcher-close">
                                <X size={20} color={palette.textMuted} />
                            </TouchableOpacity>
                        </View>
                        <FlatList data={rows} keyExtractor={c => c.code} renderItem={({
            item
          }) => { const { palette } = useThemeMode();
            const isCur = !!cur?.code && cur.code.toUpperCase() === item.code.toUpperCase();
            return <TouchableOpacity accessibilityRole="button" accessibilityLabel={item.name_ar} accessibilityState={{ selected: isCur, disabled: picking }} disabled={picking} onPress={async () => {
              if (pickingRef.current || typeof setCountry !== "function") return;
              pickingRef.current = true;
              setPicking(true);
              try {
                await setCountry(item.code);
                setOpen(false);
              } catch (_) {
                // Keep the sheet open: the country did not change.
              } finally {
                pickingRef.current = false;
                setPicking(false);
              }
            }} style={[styles.row, isCur && styles.rowActive]} testID={`country-pick-${item.code}`}>
                                        <Text style={styles.rowFlag}>{item.flag}</Text>
                                        <View style={{
                flex: 1
              }}>
                                            <Text style={[styles.rowName, isCur && {
                  color: palette.primary,
                  fontWeight: "900"
                }]}>{item.name_ar}</Text>
                                            <Text style={styles.rowSub}>{item.currency_code} • {item.code}</Text>
                                        </View>
                                        {isCur && <Check size={18} color={palette.primary} />}
                                    </TouchableOpacity>;
          }} style={{
            maxHeight: 420
          }} />
                    </View>
                </TouchableOpacity>
            </Modal>
        </>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.border,
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 7
  },
  btnLight: {
    backgroundColor: palette.onMediaSoft,
    borderColor: palette.onMediaSoft
  },
  flag: {
    fontSize: 16
  },
  code: {
    fontSize: 11,
    fontWeight: "800",
    color: palette.text,
    maxWidth: 80
  },
  sheetBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    alignItems: "stretch",
    paddingHorizontal: 20
  },
  sheet: {
    backgroundColor: palette.surface,
    borderRadius: 20,
    padding: 14,
    maxHeight: "75%",
    shadowColor: palette.primaryTint,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.18,
    shadowRadius: 24,
    elevation: 12
  },
  sheetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    paddingBottom: 10
  },
  sheetTitle: {
    fontSize: 16,
    fontWeight: "900",
    color: palette.text
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderColor: palette.border
  },
  rowActive: {
    backgroundColor: palette.primaryTintBg
  },
  rowFlag: {
    fontSize: 26
  },
  rowName: {
    fontSize: 14,
    fontWeight: "700",
    color: palette.text
  },
  rowSub: {
    fontSize: 11,
    color: palette.textMuted,
    marginTop: 1
  }
});