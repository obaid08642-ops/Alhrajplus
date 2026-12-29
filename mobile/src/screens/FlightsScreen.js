// FlightsScreen — mirrors web /app/frontend/src/pages/FlightsPage.js
import { useState, useMemo, useCallback, useRef } from "react";
import { View, Text, ScrollView, TouchableOpacity, TextInput, StyleSheet, Modal, FlatList, Linking, Alert, Platform } from "react-native";
import { LinearGradient } from "expo-linear-gradient";
import DateTimePicker from "@react-native-community/datetimepicker";
import { Plane, MapPin, Calendar, Users, Search, ExternalLink, Globe, X, BadgeCheck } from "lucide-react-native";
import { colors, radius, shadow } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";
function field(obj, key) {
  try { return obj?.[key]; } catch (_) { return undefined; }
}
function recordOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}
function plainCopyOf(v) {
  const rec = recordOf(v);
  const out = {};
  let keys = [];
  try { keys = Object.keys(rec).slice(0, 200); } catch (_) { keys = []; }
  for (const key of keys) out[key] = field(rec, key);
  return out;
}
function safeHookValue(fn) {
  try { return fn(); } catch (_) { return null; }
}
function textOf(v, max = 500) {
  if (typeof v === "string") return v.slice(0, max);
  if (typeof v === "number" && Number.isFinite(v)) return String(v).slice(0, max);
  return "";
}
function idOf(v) {
  return textOf(v, 200).trim();
}
function rowsOf(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  for (const row of v.slice(0, 500)) {
    if (row && typeof row === "object" && !Array.isArray(row)) out.push(plainCopyOf(row));
  }
  return out;
}
function itemsOf(data) {
  const direct = rowsOf(data);
  return direct.length || Array.isArray(data) ? direct : rowsOf(field(data, "items"));
}
function finiteOf(v, fallback = 0) {
  try {
    const num = typeof v === "number" || typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(num) ? num : fallback;
  } catch (_) { return fallback; }
}
function numberTextOf(v) {
  return finiteOf(v, 0).toLocaleString("en-US");
}
function navigateOf(nav, route, params) {
  try {
    const navigate = field(nav, "navigate");
    if (typeof navigate === "function") navigate(route, params);
  } catch (_) {}
}
function useSafeT() {
  const tRaw = field(safeHookValue(useI18n), "t");
  return useCallback((v) => {
    try {
      const r = typeof tRaw === "function" ? tRaw(v) : v;
      return typeof r === "string" && r ? r.slice(0, 500) : v;
    } catch (_) { return v; }
  }, [tRaw]);
}
function safeUserOf(v) {
  return v && typeof v === "object" && !Array.isArray(v) ? plainCopyOf(v) : null;
}

const safeColors = plainCopyOf(colors);
const shadowCard = recordOf(field(shadow, "card"));
function airportCodeOf(v) {
  const code = textOf(v, 10).trim().toUpperCase();
  return /^[A-Z]{3}$/.test(code) ? code : "";
}
function dateTextOf(v) {
  const text = textOf(v, 10).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
  const parsed = new Date(`${text}T12:00:00`);
  return Number.isFinite(parsed.getTime()) ? text : "";
}
function paxOf(v) {
  return Math.min(9, Math.max(1, Math.floor(finiteOf(v, 1)) || 1));
}
function airportOf(code) {
  const wanted = airportCodeOf(code);
  return rowsOf(AIRPORTS).find((a) => airportCodeOf(field(a, "code")) === wanted) || null;
}


// FlatList perf defaults — defined once at module scope (same values as
// MoreScreens/OtherScreens FLAT_PERF).
const FLAT_PERF = {
  initialNumToRender: 8,
  maxToRenderPerBatch: 8,
  windowSize: 7,
  removeClippedSubviews: true
};

// Top 60 airports — Arabic + IATA codes
const AIRPORTS = [{
  code: "RUH",
  ar: "الرياض",
  country: "السعودية"
}, {
  code: "JED",
  ar: "جدة",
  country: "السعودية"
}, {
  code: "DMM",
  ar: "الدمام",
  country: "السعودية"
}, {
  code: "MED",
  ar: "المدينة",
  country: "السعودية"
}, {
  code: "AHB",
  ar: "أبها",
  country: "السعودية"
}, {
  code: "TIF",
  ar: "الطائف",
  country: "السعودية"
}, {
  code: "TUU",
  ar: "تبوك",
  country: "السعودية"
}, {
  code: "GIZ",
  ar: "جازان",
  country: "السعودية"
}, {
  code: "DXB",
  ar: "دبي",
  country: "الإمارات"
}, {
  code: "AUH",
  ar: "أبوظبي",
  country: "الإمارات"
}, {
  code: "SHJ",
  ar: "الشارقة",
  country: "الإمارات"
}, {
  code: "RKT",
  ar: "رأس الخيمة",
  country: "الإمارات"
}, {
  code: "DOH",
  ar: "الدوحة",
  country: "قطر"
}, {
  code: "KWI",
  ar: "الكويت",
  country: "الكويت"
}, {
  code: "BAH",
  ar: "البحرين",
  country: "البحرين"
}, {
  code: "MCT",
  ar: "مسقط",
  country: "عُمان"
}, {
  code: "SLL",
  ar: "صلالة",
  country: "عُمان"
}, {
  code: "CAI",
  ar: "القاهرة",
  country: "مصر"
}, {
  code: "HRG",
  ar: "الغردقة",
  country: "مصر"
}, {
  code: "SSH",
  ar: "شرم الشيخ",
  country: "مصر"
}, {
  code: "AMM",
  ar: "عمّان",
  country: "الأردن"
}, {
  code: "BEY",
  ar: "بيروت",
  country: "لبنان"
}, {
  code: "BGW",
  ar: "بغداد",
  country: "العراق"
}, {
  code: "EBL",
  ar: "أربيل",
  country: "العراق"
}, {
  code: "BSR",
  ar: "البصرة",
  country: "العراق"
}, {
  code: "SAH",
  ar: "صنعاء",
  country: "اليمن"
}, {
  code: "IST",
  ar: "إسطنبول",
  country: "تركيا"
}, {
  code: "SAW",
  ar: "إسطنبول صبيحة",
  country: "تركيا"
}, {
  code: "AYT",
  ar: "أنطاليا",
  country: "تركيا"
}, {
  code: "ESB",
  ar: "أنقرة",
  country: "تركيا"
}, {
  code: "IKA",
  ar: "طهران",
  country: "إيران"
}, {
  code: "CMN",
  ar: "الدار البيضاء",
  country: "المغرب"
}, {
  code: "RAK",
  ar: "مراكش",
  country: "المغرب"
}, {
  code: "TUN",
  ar: "تونس",
  country: "تونس"
}, {
  code: "ALG",
  ar: "الجزائر",
  country: "الجزائر"
}, {
  code: "KRT",
  ar: "الخرطوم",
  country: "السودان"
}, {
  code: "LHR",
  ar: "لندن",
  country: "بريطانيا"
}, {
  code: "CDG",
  ar: "باريس",
  country: "فرنسا"
}, {
  code: "FRA",
  ar: "فرانكفورت",
  country: "ألمانيا"
}, {
  code: "MUC",
  ar: "ميونخ",
  country: "ألمانيا"
}, {
  code: "AMS",
  ar: "أمستردام",
  country: "هولندا"
}, {
  code: "MAD",
  ar: "مدريد",
  country: "إسبانيا"
}, {
  code: "FCO",
  ar: "روما",
  country: "إيطاليا"
}, {
  code: "ATH",
  ar: "أثينا",
  country: "اليونان"
}, {
  code: "SVO",
  ar: "موسكو",
  country: "روسيا"
}, {
  code: "KUL",
  ar: "كوالالمبور",
  country: "ماليزيا"
}, {
  code: "SIN",
  ar: "سنغافورة",
  country: "سنغافورة"
}, {
  code: "BKK",
  ar: "بانكوك",
  country: "تايلاند"
}, {
  code: "DPS",
  ar: "بالي",
  country: "إندونيسيا"
}, {
  code: "MNL",
  ar: "مانيلا",
  country: "الفلبين"
}, {
  code: "HND",
  ar: "طوكيو",
  country: "اليابان"
}, {
  code: "BOM",
  ar: "مومباي",
  country: "الهند"
}, {
  code: "DEL",
  ar: "دلهي",
  country: "الهند"
}, {
  code: "KHI",
  ar: "كراتشي",
  country: "باكستان"
}, {
  code: "ISB",
  ar: "إسلام آباد",
  country: "باكستان"
}, {
  code: "LHE",
  ar: "لاهور",
  country: "باكستان"
}, {
  code: "DAC",
  ar: "دكا",
  country: "بنغلاديش"
}, {
  code: "JFK",
  ar: "نيويورك",
  country: "أمريكا"
}, {
  code: "LAX",
  ar: "لوس أنجلوس",
  country: "أمريكا"
}, {
  code: "YYZ",
  ar: "تورنتو",
  country: "كندا"
}, {
  code: "SYD",
  ar: "سيدني",
  country: "أستراليا"
}];
const PROVIDERS = [{
  key: "trip",
  name: "Trip.com",
  Icon: Globe,
  bg: ["#287DFA", "#0F58D6"],
  full: true
}, {
  key: "skyscanner",
  name: "Skyscanner",
  Icon: Plane,
  bg: ["#0EA5E9", "#0369A1"]
}, {
  key: "wego",
  name: "Wego",
  Icon: MapPin,
  bg: ["#10B981", "#047857"]
}, {
  key: "kayak",
  name: "Kayak",
  Icon: Plane,
  bg: ["#F97316", "#C2410C"]
}, {
  key: "googleFlights",
  name: "Google Flights",
  Icon: Search,
  bg: ["#3B82F6", "#1D4ED8"]
}];
function fmtYYMMDD(d) {
  const text = dateTextOf(d);
  return text ? text.replace(/-/g, "").slice(2) : "";
}
function AirportPickerModal(props) {
  const visible = field(props, "visible") === true;
  const onCloseRaw = field(props, "onClose");
  const onPickRaw = field(props, "onPick");
  const current = airportCodeOf(field(props, "current"));
  const t = useSafeT();
  const [q, setQ] = useState("");
  const pickRef = useRef(0);
  const onClose = () => { try { if (typeof onCloseRaw === "function") onCloseRaw(); } catch (_) {} };
  const filtered = useMemo(() => {
    const airports = rowsOf(AIRPORTS).filter((a) => airportCodeOf(field(a, "code")));
    const query = textOf(q, 100);
    if (!query) return airports;
    const Q = query.toLowerCase().trim();
    return airports.filter(a => textOf(field(a, "code"), 10).toLowerCase().includes(Q) || textOf(field(a, "ar"), 100).includes(query) || textOf(field(a, "country"), 100).includes(query));
  }, [q]);
  return <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
            <View style={pStyles.bg}>
                <View style={pStyles.sheet} testID="airport-picker">
                    <View style={pStyles.head}>
                        <Search size={16} color={safeColors.textMuted} />
                        <TextInput value={q} onChangeText={(v) => setQ(textOf(v, 100))} placeholder={t("ابحث عن مدينة أو رمز (مثل RUH, DXB)")} accessibilityLabel={t("ابحث عن مدينة أو رمز (مثل RUH, DXB)")} placeholderTextColor={safeColors.textMuted} style={pStyles.input} autoFocus testID="airport-picker-search" />
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={onClose} style={pStyles.closeBtn} testID="airport-picker-close"><X size={16} color={safeColors.textMuted} /></TouchableOpacity>
                    </View>
                    <FlatList data={filtered} keyExtractor={(a, index) => airportCodeOf(field(a, "code")) || `airport-${index}`} {...FLAT_PERF} renderItem={(arg) => {
          const item = plainCopyOf(field(arg, "item"));
          const code = airportCodeOf(field(item, "code"));
          const ar = textOf(field(item, "ar"), 100);
          return <TouchableOpacity accessibilityRole="button" accessibilityLabel={`${t(ar)} (${code})`} accessibilityState={{ selected: code === current }} onPress={() => {
          if (!code) return; // missing-id: no pick
          const now = Date.now();
          if (now - pickRef.current < 600) return; // double-tap pick guard
          pickRef.current = now;
          try { if (typeof onPickRaw === "function") onPickRaw(code); } catch (_) {}
          onClose();
          setQ("");
        }} style={[pStyles.row, code === current && pStyles.rowActive]}>
                                <View style={{
            flex: 1
          }}>
                                    <Text style={pStyles.rowAr}>{t(ar)} <Text style={pStyles.rowCode}>({code})</Text></Text>
                                    <Text style={pStyles.rowCountry}>{t(textOf(field(item, "country"), 100))}</Text>
                                </View>
                            </TouchableOpacity>;
        }} />
                </View>
            </View>
        </Modal>;
}
const pStyles = StyleSheet.create({
  bg: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    justifyContent: "flex-end"
  },
  sheet: {
    backgroundColor: safeColors.surface,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    height: "75%"
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 14,
    borderBottomWidth: 1,
    borderColor: safeColors.border
  },
  input: {
    flex: 1,
    color: safeColors.text,
    fontSize: 14,
    paddingVertical: 8
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: safeColors.surfaceElevated,
    alignItems: "center",
    justifyContent: "center"
  },
  row: {
    padding: 12,
    borderBottomWidth: 1,
    borderColor: safeColors.border,
    flexDirection: "row"
  },
  rowActive: {
    backgroundColor: "rgba(137,207,240,0.10)"
  },
  rowAr: {
    fontSize: 14,
    fontWeight: "800",
    color: safeColors.text
  },
  rowCode: {
    color: safeColors.textMuted,
    fontSize: 11,
    fontWeight: "600"
  },
  rowCountry: {
    fontSize: 10,
    color: safeColors.textMuted,
    marginTop: 1
  }
});
export default function FlightsScreen() {
  const t = useSafeT();
  const safePalette = plainCopyOf(field(safeHookValue(useThemeMode), "palette"));
  const searchRef = useRef(0);
  
  const [from, setFrom] = useState("RUH");
  const [to, setTo] = useState("DXB");
  const [date, setDate] = useState("");
  const [returnDate, setReturnDate] = useState("");
  const [pax, setPax] = useState(1);
  const [tripType, setTripType] = useState("oneway");
  const [pickerFor, setPickerFor] = useState(null);
  const [showDate, setShowDate] = useState(null); // 'go' | 'back'

  const safeFrom = airportCodeOf(from);
  const safeTo = airportCodeOf(to);
  const safeDate = dateTextOf(date);
  const safeReturnDate = dateTextOf(returnDate);
  const safePax = paxOf(pax);
  const safeTripType = tripType === "round" ? "round" : "oneway";
  const fromAirport = airportOf(safeFrom);
  const toAirport = airportOf(safeTo);
  const search = providerRaw => {
    const provider = textOf(providerRaw, 30);
    if (!["trip", "skyscanner", "wego", "kayak", "googleFlights"].includes(provider)) return; // unknown provider: no open
    const nowTap = Date.now();
    if (nowTap - searchRef.current < 800) return; // double-tap search guard
    searchRef.current = nowTap;
    if (!safeFrom || !safeTo || !safeDate) {
      Alert.alert(t("تنبيه"), t("الرجاء اختيار المطار والتاريخ"));
      return;
    }
    if (safeFrom === safeTo) {
      Alert.alert(t("تنبيه"), t("لا يمكن أن يكون المغادرة والوصول متشابهين"));
      return;
    }
    // Same date contract as web (#218): a round trip without a
    // return date, a return before departure (departure moved
    // after the return was picked), or a past departure must not
    // reach provider URLs. Local today, not UTC.
    const nowLocal = new Date();
    const localToday = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, "0")}-${String(nowLocal.getDate()).padStart(2, "0")}`;
    if (safeDate < localToday || (safeTripType === "round" && (!safeReturnDate || safeReturnDate < safeDate))) {
      Alert.alert(t("تنبيه"), t("الرجاء اختيار المطار والتاريخ"));
      return;
    }
    const dDay = fmtYYMMDD(safeDate);
    const rDay = fmtYYMMDD(safeReturnDate);
    const from = encodeURIComponent(safeFrom);
    const to = encodeURIComponent(safeTo);
    const date = encodeURIComponent(safeDate);
    const returnDate = encodeURIComponent(safeReturnDate);
    const tripType = safeTripType;
    const pax = safePax;
    let url = "";
    if (provider === "skyscanner") url = `https://www.skyscanner.net/transport/flights/${from.toLowerCase()}/${to.toLowerCase()}/${dDay}${tripType === "round" && rDay ? `/${rDay}` : ""}/?adults=${pax}&currency=SAR&utm_source=shaary`;else if (provider === "wego") url = `https://www.wego.com/flights/searches/${from}-${to}${tripType === "round" && returnDate ? `-${returnDate}` : ""}-${date}/economy/${pax}adults`;else if (provider === "kayak") url = `https://www.kayak.com/flights/${from}-${to}/${date}${tripType === "round" && returnDate ? `/${returnDate}` : ""}/${pax}adults?currency=SAR`;else if (provider === "googleFlights") url = `https://www.google.com/travel/flights?q=Flights%20to%20${to}%20from%20${from}%20on%20${date}${tripType === "round" && returnDate ? `%20returning%20${returnDate}` : ""}`;else if (provider === "trip") url = `https://www.trip.com/flights/showfarefirst?dcity=${from}&acity=${to}&ddate=${date}${tripType === "round" && returnDate ? `&rdate=${returnDate}` : ""}&triptype=${tripType === "round" ? "rt" : "ow"}&class=y&quantity=${pax}&Allianceid=8199633&SID=309959147&trip_sub1=shaary`;
    if (!url || !/^https:\/\//.test(url)) return; // empty/non-https url: no open
    try {
      const opened = Linking.openURL(url);
      if (opened && typeof opened.catch === "function") opened.catch(() => {});
    } catch (_) {}
  };
  const onDateChange = (event, selected) => {
    const which = showDate === "go" || showDate === "back" ? showDate : null;
    setShowDate(null);
    if (!which || textOf(field(event, "type"), 30) === "dismissed" || !selected) return;
    let selectedTime = NaN;
    try { selectedTime = selected.getTime(); } catch (_) { return; }
    if (!Number.isFinite(selectedTime)) return; // invalid date: no store
    // Local calendar day the user picked: toISOString() is UTC,
    // so a pick made 00:00–02:59 Riyadh (UTC+3) stored the day
    // BEFORE the picked date.
    const iso = `${selected.getFullYear()}-${String(selected.getMonth() + 1).padStart(2, "0")}-${String(selected.getDate()).padStart(2, "0")}`;
    if (which === "go") setDate(iso);else if (which === "back") setReturnDate(iso);
  };
  return <ScrollView testID="flights-screen" style={{
    flex: 1,
    backgroundColor: safePalette.bg
  }} contentContainerStyle={{
    padding: 12,
    paddingBottom: 130
  }}>
            {/* Hero */}
            <View style={[styles.hero, shadowCard]}>
                <LinearGradient colors={["rgba(137,207,240,0.18)", "rgba(15,26,53,0.05)"]} style={StyleSheet.absoluteFillObject} start={{
        x: 0,
        y: 0
      }} end={{
        x: 1,
        y: 1
      }} />
                <View style={styles.heroRow}>
                    <View style={styles.heroIconBox}><Plane size={22} color="#fff" /></View>
                    <View style={{
          flex: 1
        }}>
                        <Text style={styles.heroTitle}>{t("احجز رحلتك")}</Text>
                        <Text style={styles.heroSub}>{t("قارن أسعار 5 محركات بحث في ضغطة واحدة")}</Text>
                    </View>
                </View>
            </View>

            {/* Form */}
            <View style={styles.formCard}>
                {/* Trip type */}
                <View style={styles.tripTypeRow}>
                    <TouchableOpacity testID="flights-oneway" accessibilityRole="button" accessibilityLabel={t("ذهاب فقط")} accessibilityState={{ selected: safeTripType === "oneway" }} onPress={() => setTripType("oneway")} style={[styles.tripBtn, safeTripType === "oneway" && styles.tripBtnActive]}>
                        <Text style={[styles.tripText, safeTripType === "oneway" && styles.tripTextActive]}>{t("ذهاب فقط")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity testID="flights-round" accessibilityRole="button" accessibilityLabel={t("ذهاب وعودة")} accessibilityState={{ selected: safeTripType === "round" }} onPress={() => setTripType("round")} style={[styles.tripBtn, safeTripType === "round" && styles.tripBtnActive]}>
                        <Text style={[styles.tripText, safeTripType === "round" && styles.tripTextActive]}>{t("ذهاب وعودة")}</Text>
                    </TouchableOpacity>
                </View>

                {/* From/To */}
                <View style={{
        gap: 10
      }}>
                    <View>
                        <View style={styles.fieldLabel}><MapPin size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("من")}</Text></View>
                        <TouchableOpacity testID="flights-from" accessibilityRole="button" accessibilityLabel={t("من")} onPress={() => setPickerFor("from")} style={styles.fieldBtn}>
                            <Text style={styles.fieldValue}>{t(textOf(field(fromAirport, "ar"), 100))} ({safeFrom})</Text>
                            <Text style={styles.fieldHint}>{fromAirport ? t(textOf(field(fromAirport, "country"), 100)) : ""}</Text>
                        </TouchableOpacity>
                    </View>
                    <View>
                        <View style={styles.fieldLabel}><MapPin size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("إلى")}</Text></View>
                        <TouchableOpacity testID="flights-to" accessibilityRole="button" accessibilityLabel={t("إلى")} onPress={() => setPickerFor("to")} style={styles.fieldBtn}>
                            <Text style={styles.fieldValue}>{t(textOf(field(toAirport, "ar"), 100))} ({safeTo})</Text>
                            <Text style={styles.fieldHint}>{toAirport ? t(textOf(field(toAirport, "country"), 100)) : ""}</Text>
                        </TouchableOpacity>
                    </View>
                </View>

                {/* Dates + Pax */}
                <View style={{
        flexDirection: "row",
        gap: 8,
        marginTop: 10
      }}>
                    <View style={{
          flex: 1
        }}>
                        <View style={styles.fieldLabel}><Calendar size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("تاريخ الذهاب")}</Text></View>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تاريخ الذهاب")} onPress={() => setShowDate("go")} style={styles.fieldBtn}>
                            <Text style={styles.fieldValue}>{safeDate || t("اختر تاريخ")}</Text>
                        </TouchableOpacity>
                    </View>
                    {safeTripType === "round" ? <View style={{
          flex: 1
        }}>
                            <View style={styles.fieldLabel}><Calendar size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("تاريخ العودة")}</Text></View>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تاريخ العودة")} onPress={() => setShowDate("back")} style={styles.fieldBtn}>
                                <Text style={styles.fieldValue}>{safeReturnDate || t("اختر تاريخ")}</Text>
                            </TouchableOpacity>
                        </View> : <View style={{
          flex: 1
        }}>
                            <View style={styles.fieldLabel}><Users size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("المسافرون")}</Text></View>
                            <View style={styles.paxRow}>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تقليل عدد المسافرين")} accessibilityState={{ disabled: safePax <= 1 }} onPress={() => setPax(p => paxOf(p) - 1 < 1 ? 1 : paxOf(p) - 1)} style={styles.paxBtn}><Text style={styles.paxBtnText}>−</Text></TouchableOpacity>
                                <Text style={styles.paxValue} accessibilityLiveRegion="polite">{numberTextOf(safePax)}</Text>
                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("زيادة عدد المسافرين")} accessibilityState={{ disabled: safePax >= 9 }} onPress={() => setPax(p => Math.min(9, paxOf(p) + 1))} style={styles.paxBtn}><Text style={styles.paxBtnText}>+</Text></TouchableOpacity>
                            </View>
                        </View>}
                </View>
                {safeTripType === "round" && <View style={{
        marginTop: 10
      }}>
                        <View style={styles.fieldLabel}><Users size={11} color={safeColors.text} /><Text style={styles.fieldLabelText}>{t("عدد المسافرين")}</Text></View>
                        <View style={styles.paxRow}>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("تقليل عدد المسافرين")} accessibilityState={{ disabled: safePax <= 1 }} onPress={() => setPax(p => paxOf(p) - 1 < 1 ? 1 : paxOf(p) - 1)} style={styles.paxBtn}><Text style={styles.paxBtnText}>−</Text></TouchableOpacity>
                            <Text style={styles.paxValue} accessibilityLiveRegion="polite">{numberTextOf(safePax)}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("زيادة عدد المسافرين")} accessibilityState={{ disabled: safePax >= 9 }} onPress={() => setPax(p => Math.min(9, paxOf(p) + 1))} style={styles.paxBtn}><Text style={styles.paxBtnText}>+</Text></TouchableOpacity>
                        </View>
                    </View>}

                {/* Providers */}
                <View style={styles.providersHead}>
                    <Globe size={14} color={safeColors.primary} />
                    <Text style={styles.providersTitle}>{t("ابحث في:")}</Text>
                </View>
                <View style={styles.providersGrid}>
                    {rowsOf(PROVIDERS).map(p => <TouchableOpacity key={textOf(field(p, "key"), 30)} accessibilityRole="link" accessibilityLabel={textOf(field(p, "name"), 100)} testID={`flights-provider-${textOf(field(p, "key"), 30)}`} onPress={() => search(field(p, "key"))} style={[styles.providerBtn, field(p, "full") === true && {
          width: "100%"
        }]} activeOpacity={0.9}>
                            <LinearGradient colors={Array.isArray(field(p, "bg")) ? field(p, "bg").map((c) => textOf(c, 30)).filter(Boolean).slice(0, 4) : ["#0EA5E9", "#0369A1"]} style={StyleSheet.absoluteFillObject} start={{
            x: 0,
            y: 0
          }} end={{
            x: 1,
            y: 0
          }} />
                            <p.Icon size={18} color="#fff" strokeWidth={2.2} />
                            <Text style={styles.providerName}>{textOf(field(p, "name"), 100)}</Text>
                            {field(p, "full") === true && <View style={styles.recommend}><BadgeCheck size={12} color="#fff" /><Text style={styles.recommendText}>{t("موصى به")}</Text></View>}
                            <ExternalLink size={13} color="rgba(255,255,255,0.7)" />
                        </TouchableOpacity>)}
                </View>

                <Text style={styles.disclaimer}>{t("شاري وسيط فقط • النتائج من المحركات أعلاه")}</Text>
            </View>

            <AirportPickerModal visible={pickerFor === "from" || pickerFor === "to"} current={pickerFor === "from" ? safeFrom : safeTo} onPick={c => {
      const code = airportCodeOf(c);
      if (!code) return; // missing-id: no pick
      if (pickerFor === "from") setFrom(code);else if (pickerFor === "to") setTo(code);
    }} onClose={() => setPickerFor(null)} />
            {(showDate === "go" || showDate === "back") && <DateTimePicker value={showDate === "go" ? safeDate ? new Date(`${safeDate}T12:00:00`) : new Date() : safeReturnDate ? new Date(`${safeReturnDate}T12:00:00`) : safeDate ? new Date(`${safeDate}T12:00:00`) : new Date()} mode="date" display={textOf(field(Platform, "OS"), 20) === "ios" ? "spinner" : "default"} minimumDate={showDate === "back" && safeDate ? new Date(`${safeDate}T12:00:00`) : new Date()} onChange={onDateChange} />}
        </ScrollView>;
}
const styles = StyleSheet.create({
  hero: {
    borderRadius: 24,
    borderWidth: 1,
    borderColor: "rgba(137,207,240,0.3)",
    overflow: "hidden",
    padding: 16,
    marginBottom: 12
  },
  heroRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12
  },
  heroIconBox: {
    width: 48,
    height: 48,
    borderRadius: 18,
    backgroundColor: safeColors.primary,
    alignItems: "center",
    justifyContent: "center"
  },
  heroTitle: {
    fontSize: 19,
    fontWeight: "900",
    color: safeColors.text
  },
  heroSub: {
    fontSize: 11,
    color: safeColors.textMuted,
    marginTop: 2
  },
  formCard: {
    backgroundColor: safeColors.surface,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: safeColors.border,
    padding: 14
  },
  tripTypeRow: {
    flexDirection: "row",
    gap: 6,
    marginBottom: 12
  },
  tripBtn: {
    flex: 1,
    backgroundColor: safeColors.surfaceElevated,
    borderRadius: 999,
    paddingVertical: 10,
    alignItems: "center"
  },
  tripBtnActive: {
    backgroundColor: safeColors.primary
  },
  tripText: {
    fontSize: 12,
    fontWeight: "800",
    color: safeColors.text
  },
  tripTextActive: {
    color: "#fff"
  },
  fieldLabel: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginBottom: 5
  },
  fieldLabelText: {
    fontSize: 11,
    fontWeight: "800",
    color: safeColors.text
  },
  fieldBtn: {
    backgroundColor: safeColors.surfaceElevated,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: safeColors.border,
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  fieldValue: {
    fontSize: 13,
    fontWeight: "700",
    color: safeColors.text
  },
  fieldHint: {
    fontSize: 10,
    color: safeColors.textMuted
  },
  paxRow: {
    backgroundColor: safeColors.surfaceElevated,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: safeColors.border,
    padding: 6,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between"
  },
  paxBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: safeColors.surface,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: safeColors.border
  },
  paxBtnText: {
    fontSize: 18,
    fontWeight: "900",
    color: safeColors.primary
  },
  paxValue: {
    fontSize: 16,
    fontWeight: "900",
    color: safeColors.text
  },
  providersHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    marginTop: 16,
    marginBottom: 8,
    paddingTop: 14,
    borderTopWidth: 1,
    borderColor: safeColors.border
  },
  providersTitle: {
    fontSize: 12,
    fontWeight: "800",
    color: safeColors.text
  },
  providersGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8
  },
  providerBtn: {
    width: "48%",
    borderRadius: 18,
    paddingVertical: 12,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    overflow: "hidden",
    position: "relative"
  },
  providerIcon: {
    fontSize: 16
  },
  providerName: {
    color: "#fff",
    fontWeight: "800",
    fontSize: 12
  },
  recommend: {
    backgroundColor: "rgba(255,255,255,0.2)",
    borderRadius: 999,
    paddingHorizontal: 6,
    paddingVertical: 2
  },
  recommendText: {
    color: "#fff",
    fontSize: 9,
    fontWeight: "700"
  },
  disclaimer: {
    fontSize: 10,
    color: safeColors.textMuted,
    textAlign: "center",
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderColor: safeColors.border
  }
});