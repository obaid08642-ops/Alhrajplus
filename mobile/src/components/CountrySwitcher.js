// CountrySwitcher — pill button + bottom-sheet modal to change the current
// country. Mirrors web `CountrySwitcher` + `CountryPicker`. Country selection
// is persisted via CountryContext.setCountry() as BROWSE country only
// (S10: it never writes the account country/city server-side)
// profile so refresh keeps the choice (matches the audit fix from Phase 0).
import { useRef, useState } from "react";
import { Text, TouchableOpacity, StyleSheet } from "react-native";
import { Globe2, ChevronDown } from "lucide-react-native";
import { OptionSheet } from "./ui/primitives";
import { useCountry } from "../CountryContext";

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
  const pickCountry = async (code) => {
    if (pickingRef.current || typeof setCountry !== "function") return;
    pickingRef.current = true;
    setPicking(true);
    try {
      await setCountry(code);
      setOpen(false);
    } catch (_) {
      // Keep the sheet open: the country did not change.
      setOpen(true);
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  };
  return <>
            <TouchableOpacity accessibilityRole="button"
                accessibilityLabel={t("اختر الدولة")}
                accessibilityState={{ expanded: open }}
                onPress={() => setOpen(true)} style={[styles.btn, light && styles.btnLight]}
                testID="country-switcher-btn" activeOpacity={0.85}>
                {cur?.flag ? <Text style={[styles.flag, light && {
        color: palette.onMedia
      }]}>{cur.flag}</Text> : <Globe2 size={18} color={light ? palette.surface : palette.text} />}
                {cur?.code ? <Text style={[styles.code, light && { color: palette.onMedia }]}>{cur.code}</Text> : null}
                <ChevronDown size={14} color={light ? palette.onMedia : palette.textMuted} />
            </TouchableOpacity>

            <OptionSheet open={open} onClose={closeSheet}
                title={t("اختر الدولة")} closeTestID="country-switcher-close"
                labels={{ close: t("إغلاق"), search: t("ابحث..."),
                          empty: t("لا توجد نتائج"), loading: t("جاري التحميل..."),
                          retry: t("إعادة المحاولة") }}
                options={rows.map(c => ({
                  key: c.code, label: c.name_ar,
                  sublabel: `${c.currency_code} • ${c.code}`,
                  testID: `country-pick-${c.code}`,
                  icon: c.flag ? <Text style={styles.rowFlag}>{c.flag}</Text> : null,
                }))}
                selectedKey={cur?.code}
                onPick={(o) => pickCountry(o.key)} />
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
    paddingHorizontal: 12,
    minHeight: 44
  },
  btnLight: {
    backgroundColor: palette.onMediaSoft,
    borderColor: palette.onMediaSoft
  },
  flag: { fontSize: 16 },
  code: {
    fontSize: 12,
    fontWeight: "800",
    color: palette.text,
    maxWidth: 80
  },
  rowFlag: { fontSize: 22 }
});
