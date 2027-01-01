import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { toLatinDigits } from "../latinDigits";
import { View, Text, TouchableOpacity, Pressable, ScrollView, StyleSheet, TextInput, Share } from "react-native";
import api from "../api";
import { SITE_URL } from "../siteConfig";
import { theme, state as stateTokens } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { carInsights } from "../carInsights";
import { useThemeMode } from "../ThemeContext";
import { Select } from "../components/ui/primitives";

/**
 * Phase 5 slice 5A (mobile): «ملف سيارتي» — same logic as web: // i18n-data: tr()/t() key, translated in dictionary
 * my cars, timeline records, document expiries + reminders, opt-in
 * share report, sell-from-file. Owner-reported, never verified.
 */
const DOC_LABELS = { registration: "الاستمارة", inspection: "الفحص الدوري", insurance: "التأمين" }; // i18n-data: tr()/t() key, translated in dictionary
const KIND_LABELS = {
    service: "صيانة", repair: "إصلاح", accident: "حادث", // i18n-data: tr()/t() key, translated in dictionary
    mileage: "عداد", document: "مستند", other: "أخرى", // i18n-data: tr()/t() key, translated in dictionary
};

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const str=(v,max)=>typeof v==="string"?v.slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number"&&Number.isFinite(v))return v;if(typeof v==="string"&&v.trim())return v.trim().slice(0,128);return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};
const callApi=(fn)=>{try{return Promise.resolve(fn());}catch(e){return Promise.reject(e);}};
const clampNum=(v,min,max,fb)=>{const n=typeof v==="number"?v:(typeof v==="string"&&v.trim()?Number(v):NaN);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):fb;};
const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};
const safeT=(ctx)=>{const raw=safeGet(asObj(ctx),"t");return typeof raw==="function"?(k)=>{if(typeof k!=="string")return "";const v=tryCall(()=>raw(k),k);return typeof v==="string"&&v?v:k;}:(k)=>typeof k==="string"?k:"";};
const safeAlert=(...a)=>{tryCall(()=>showFeedback(...a),undefined);};
const safeNav=(nav,route,params)=>{tryCall(()=>{const fn=safeGet(asObj(nav),"navigate");if(typeof fn==="function")fn.call(nav,route,params);},undefined);};

const themeColors=tryCall(()=>({...asObj(safeGet(asObj(theme),"colors"))}),{});
const safeSiteUrl=str(tryCall(()=>SITE_URL,""),500);
const cleanDocs=(v)=>{const o=asObj(v)||{};const out={};for(const k of Object.keys(DOC_LABELS)){const d=asObj(safeGet(o,k))||{};out[k]={status:str(safeGet(d,"status"),32),expiry:str(safeGet(d,"expiry"),32)};}return out;};
const cleanCarFields=(o)=>({brand:str(safeGet(o,"brand"),120),model:str(safeGet(o,"model"),120),trim:str(safeGet(o,"trim"),120),plate:str(safeGet(o,"plate"),32),year:clampNum(safeGet(o,"year"),1900,2100,null),mileage_km:clampNum(safeGet(o,"mileage_km"),0,10000000,null),documents:cleanDocs(safeGet(o,"documents")),service_records_count:clampNum(safeGet(o,"service_records_count"),0,1000000,0),last_service_date:str(safeGet(o,"last_service_date"),32),accidents_count:clampNum(safeGet(o,"accidents_count"),0,1000000,0)});
const cleanCar=(raw)=>{const o=asObj(raw);if(!o)return null;const id=idVal(safeGet(o,"id"));if(id===null)return null;const summary=asObj(safeGet(o,"summary"))||{};const share=asObj(safeGet(o,"share"))||{};const remindersRaw=safeGet(o,"reminders");const recordsRaw=safeGet(o,"records");const reminders=[];if(Array.isArray(remindersRaw))for(let i=0;i<remindersRaw.length&&reminders.length<20;i++){let r;try{r=remindersRaw[i];}catch(_){continue;}const ro=asObj(r);if(ro)reminders.push({type:str(safeGet(ro,"type"),32),document:str(safeGet(ro,"document"),32),status:str(safeGet(ro,"status"),32),expiry:str(safeGet(ro,"expiry"),32)});}const records=[];if(Array.isArray(recordsRaw))for(let i=0;i<recordsRaw.length&&records.length<100;i++){let r;try{r=recordsRaw[i];}catch(_){continue;}const ro=asObj(r);if(!ro)continue;const rid=idVal(safeGet(ro,"id"));if(rid===null)continue;records.push({id:rid,kind:str(safeGet(ro,"kind"),32),title:str(safeGet(ro,"title"),300),date:str(safeGet(ro,"date"),32)});}return {...cleanCarFields(o),id,summary:{service_records_count:clampNum(safeGet(summary,"service_records_count"),0,1000000,0)},share:{enabled:safeGet(share,"enabled")===true,token:str(safeGet(share,"token"),500)},reminders,records};};
const cleanCars=(v)=>{if(!Array.isArray(v))return[];const out=[];const seen=new Set();for(let i=0;i<v.length&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const c=cleanCar(raw);if(c&&!seen.has(String(c.id))){seen.add(String(c.id));out.push(c);}}return out;};
const cleanDetails=(v)=>{const o=asObj(v)||{};const out={};let n=0;for(const k of tryCall(()=>Object.keys(o),[])){if(n>=100)break;const c=cleanCar(safeGet(o,k));if(c){out[String(c.id)]=c;n++;}}return out;};
const cleanStringMap=(v,max)=>{const o=asObj(v)||{};const out={};let n=0;for(const k of tryCall(()=>Object.keys(o),[])){if(n>=100)break;if(k==="__proto__"||k==="constructor"||k==="prototype")continue;out[str(k,128)]=str(safeGet(o,k),max);n++;}return out;};
const cleanBoolMap=(v)=>{const o=asObj(v)||{};const out={};let n=0;for(const k of tryCall(()=>Object.keys(o),[])){if(n>=100)break;if(k==="__proto__"||k==="constructor"||k==="prototype")continue;out[str(k,128)]=safeGet(o,k)===true;n++;}return out;};
const cleanForm=(v)=>{const o=asObj(v)||{};return{brand:str(safeGet(o,"brand"),120),model:str(safeGet(o,"model"),120),year:str(safeGet(o,"year"),8),mileage_km:str(safeGet(o,"mileage_km"),16),plate:str(safeGet(o,"plate"),32)};};

export function CarFileTrustBlockMobile(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const t=safeT(useI18n());
    const raw=asObj(safeGet(asObj(props),"carFile"));
    if (!raw) return null;
    const carFileClean=cleanCarFields(raw);
    const docs=carFileClean.documents;
    return (
        <View style={styles.trustBox}>
            <Text accessibilityRole="header" style={styles.trustTitle}>{t("سجل صيانة موثق من المالك")}</Text>
            <Text style={styles.muted}>{t("بيانات سجلها المالك في ملف سيارته — ليست فحصًا من المنصة")}</Text>
            <Text style={styles.line}>
                {carFileClean.service_records_count} {t("سجل صيانة")}
                {carFileClean.last_service_date ? ` · ${t("آخر صيانة")}: ${carFileClean.last_service_date}` : ""}
                {" · "}{carFileClean.accidents_count === 0
                    ? t("لا حوادث مسجلة من المالك")
                    : `${carFileClean.accidents_count} ${t("حادث مسجل من المالك")}`}
            </Text>
            {Object.entries(DOC_LABELS).map(([key, label]) => {
                const doc = docs[key] || {};
                return (
                    <Text key={key} style={styles.line}>
                        {t(label)}: {doc.status === "valid" ? t("سارية")
                            : doc.status === "expiring" ? t("تنتهي قريبًا")
                            : doc.status === "expired" ? t("منتهية") : t("غير مسجلة")}
                        {doc.expiry ? ` (${doc.expiry})` : ""}
                    </Text>
                );
            })}
        </View>
    );
}

export function MyCarsScreen(props) { const { palette } = useThemeMode(); const styles = makeStyles_styles(palette);
    const navigation=asObj(safeGet(asObj(props),"navigation"));
    const t=safeT(useI18n());
    const authCtx=asObj(useAuth());
    const user=asObj(safeGet(authCtx,"user"));
    const [carsRaw,setCars]=useState([]);
    const [errorRaw,setError]=useState("");
    const [formRaw,setForm]=useState({ brand: "", model: "", year: "", mileage_km: "", plate: "" });
    const [brandOptions,setBrandOptions]=useState([]);
    const [modelOptions,setModelOptions]=useState([]);
    const cleanCatalog=(data)=>{const rows=Array.isArray(safeGet(asObj(data),"entries"))?safeGet(asObj(data),"entries"):[];const seen=new Set();const out=[];for(const r of rows.slice(0,500)){const rec=asObj(r);if(!rec)continue;const key=str(safeGet(rec,"key"),100).trim();const label=str(safeGet(rec,"label"),100).trim()||key;if(!key||seen.has(key))continue;seen.add(key);out.push({key,label});}return out;};
    useEffect(()=>{let cancelled=false;callApi(()=>api.get("/meta/catalog/cars")).then((res)=>{if(!cancelled)setBrandOptions(cleanCatalog(safeGet(res,"data")));}).catch(()=>{if(!cancelled)setBrandOptions([]);});return()=>{cancelled=true;};},[]); // eslint-disable-line react-hooks/exhaustive-deps
    const formBrand=cleanForm(formRaw).brand;
    useEffect(()=>{if(!formBrand){setModelOptions([]);return undefined;}let cancelled=false;callApi(()=>api.get("/meta/catalog/cars",{params:{brand:formBrand}})).then((res)=>{if(!cancelled)setModelOptions(cleanCatalog(safeGet(res,"data")));}).catch(()=>{if(!cancelled)setModelOptions([]);});return()=>{cancelled=true;};},[formBrand]); // eslint-disable-line react-hooks/exhaustive-deps
    const yearOptions=Array.from({length:new Date().getFullYear()+1-1980+1},(_,i)=>{const y=String(new Date().getFullYear()+1-i);return{key:y,label:y};});
    const [recordTitleRaw,setRecordTitle]=useState({});
    const [docExpiryRaw,setDocExpiry]=useState({});
    const [expandedRaw,setExpanded]=useState({});
    const [detailsRaw,setDetails]=useState({});
    const loadRef=useRef(false);
    const callRef=useRef(false);
    const detailRef=useRef(new Set());
    const cars=cleanCars(carsRaw);
    const error=str(errorRaw,300);
    const form=cleanForm(formRaw);
    const recordTitle=cleanStringMap(recordTitleRaw,300);
    const docExpiry=cleanStringMap(docExpiryRaw,32);
    const expanded=cleanBoolMap(expandedRaw);
    const details=cleanDetails(detailsRaw);
    const guestLoginText=t("تسجيل الدخول");
    const titleText=t("ملف سيارتي");
    const saveDocsText=t("حفظ المستندات");
    const addRecordText=t("إضافة سجل");
    const sellText=t("بيع هذه السيارة");
    const shareText=t("مشاركة تقرير التاريخ");
    const unshareText=t("إيقاف مشاركة التقرير");
    const deleteFileText=t("حذف الملف");
    const createText=t("إنشاء الملف");
    const recordPlaceholder=t("عنوان السجل (مثال: تغيير زيت)");
    const guestLogin=()=>safeNav(navigation,"Login",{ returnTo: "MyCars" });
    const onFormChange=(key,v)=>{if(!["brand","model","year","mileage_km","plate"].includes(key))return;const value=str(v,key==="brand"||key==="model"?120:key==="plate"?32:16);setForm(key==="brand"?{...form,brand:value,model:""}:{...form,[key]:value});};
    const onRecordTitleChange=(carId,v)=>{const id=idVal(carId);if(id===null)return;setRecordTitle({...recordTitle,[String(id)]:str(v,300)});};
    const onDocExpiryChange=(carId,key,v)=>{const id=idVal(carId);if(id===null||!Object.keys(DOC_LABELS).includes(key))return;setDocExpiry({...docExpiry,[`${id}:${key}`]:str(v,32)});};
    const load=useCallback(async()=>{
        if(loadRef.current)return false;
        loadRef.current=true;
        try{
            const res=await callApi(()=>api.get("/users/me/cars"));
            const data=asObj(safeGet(res,"data"))||{};
            setCars(cleanCars(safeGet(data,"cars")));setError("");
            return true;
        }catch(e){setError(detailText(e,t("تعذر تحميل البيانات")));return false;}
        finally{loadRef.current=false;}
    },[t]);
    useEffect(()=>{if(user)load();},[load,user]);
    const loadDetail=useCallback(async(carId)=>{
        const id=idVal(carId);
        if(id===null||detailRef.current.has(String(id)))return null;
        detailRef.current.add(String(id));
        try{
            const res=await callApi(()=>api.get(`/users/me/cars/${id}`));
            const car=cleanCar(safeGet(res,"data"));
            if(car)setDetails((d)=>({...cleanDetails(d),[String(car.id)]:car}));
            return car;
        }catch(e){safeAlert(t("خطأ"),detailText(e,t("حدث خطأ")));return null;}
        finally{detailRef.current.delete(String(id));}
    },[t]);
    const toggleExpand=(car)=>{
        const clean=cleanCar(car);if(!clean)return;
        const next=!expanded[String(clean.id)];
        setExpanded({...expanded,[String(clean.id)]:next});
        if(next&&!details[String(clean.id)])loadDetail(clean.id);
    };
    const call=async(fn,carId)=>{
        if(callRef.current||typeof fn!=="function")return false;
        callRef.current=true;
        try{
            await fn();
        }catch(e){safeAlert(t("خطأ"),detailText(e,t("حدث خطأ")));callRef.current=false;return false;}
        const id=idVal(carId);
        if(id!==null&&expanded[String(id)]){try{await loadDetail(id);}catch(_){}}
        try{await load();}catch(_){}
        callRef.current=false;
        return true;
    };
    const sell=(car)=>{const clean=cleanCar(car);if(!clean)return Promise.resolve(false);return call(async()=>{
        await callApi(()=>api.post(`/users/me/cars/${clean.id}/sell-draft`,{payload:{}}));
        safeAlert(t("تم"),t("تم تجهيز مسودة إعلان من ملف سيارتك"));
        safeNav(navigation,"Post");
    });};
    const share=(summaryCar)=>{const summary=cleanCar(summaryCar);if(!summary)return Promise.resolve(false);return call(async()=>{
        let car=details[String(summary.id)]||await loadDetail(summary.id)||summary;
        if(!car.share.enabled||!car.share.token){
            const res=await callApi(()=>api.put(`/users/me/cars/${car.id}/share`,{enabled:true}));
            const updated=cleanCar(safeGet(res,"data"));
            if(!updated)throw new Error("share");
            car=updated;
            setDetails((d)=>({...cleanDetails(d),[String(car.id)]:car}));
        }
        const url=`${safeSiteUrl}/car-report/${car.id}?token=${encodeURIComponent(car.share.token)}`;
        await callApi(()=>Share.share({message:`${car.brand} ${car.model} ${car.year||""}\n${t("تقرير تاريخ السيارة")}: ${url}`,url}));
    });};
    const unshare=(car)=>{const clean=cleanCar(car);if(!clean)return Promise.resolve(false);return call(()=>callApi(()=>api.put(`/users/me/cars/${clean.id}/share`,{enabled:false})),clean.id);};
    const saveDocuments=(car)=>{const clean=cleanCar(car);if(!clean)return Promise.resolve(false);const documents={};for(const k of Object.keys(DOC_LABELS)){const v=docExpiry[`${clean.id}:${k}`]||clean.documents[k].expiry||"";documents[k]={expiry:/^\d{4}-\d{2}-\d{2}$/.test(v)?v:null};}return call(()=>callApi(()=>api.put(`/users/me/cars/${clean.id}`,{payload:{documents}})),clean.id);};
    const deleteRecord=(car,record)=>{const clean=cleanCar(car);const rid=idVal(safeGet(asObj(record),"id"));if(!clean||rid===null)return Promise.resolve(false);return call(()=>callApi(()=>api.delete(`/users/me/cars/${clean.id}/records/${rid}`)),clean.id);};
    const addRecord=(car)=>{const clean=cleanCar(car);if(!clean)return Promise.resolve(false);return call(()=>callApi(()=>api.post(`/users/me/cars/${clean.id}/records`,{payload:{kind:"service",title:str(recordTitle[String(clean.id)],300)}})),clean.id);};
    const confirmDeleteCar=(car)=>{const clean=cleanCar(car);if(!clean)return;safeAlert(deleteFileText,t("تم حذف ملف السيارة"),[
        {text:t("إلغاء"),style:"cancel"},
        {text:t("حذف"),style:"destructive",onPress:()=>call(async()=>{
            await callApi(()=>api.delete(`/users/me/cars/${clean.id}`));
            setDetails((d)=>{const n={...cleanDetails(d)};delete n[String(clean.id)];return n;});
        })},
    ]);};
    const createCar=()=>call(()=>callApi(()=>api.post("/users/me/cars",{payload:{...form,year:clampNum(form.year,1900,2100,null),mileage_km:form.mileage_km?clampNum(form.mileage_km,0,10000000,null):null}})));
    const insightsFor=(car)=>{const ins=asObj(tryCall(()=>carInsights(cleanCar(car)||{}),null))||{};return{ageYears:clampNum(safeGet(ins,"ageYears"),0,200,null),avgKmPerYear:clampNum(safeGet(ins,"avgKmPerYear"),0,10000000,null),lastService:str(safeGet(ins,"lastService"),64),totalRecordedCost:clampNum(safeGet(ins,"totalRecordedCost"),0,1000000000000,null)};};

    if (!user) return (<View testID="my-cars-guest" style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 14 }}>
        <Text style={{ fontSize: 16, fontWeight: "700", textAlign: "center" }}>{t("يجب تسجيل الدخول أولاً")}</Text>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={guestLoginText} testID="my-cars-guest-login-btn" onPress={guestLogin} style={{ paddingHorizontal: 22, paddingVertical: 12, borderRadius: 12, backgroundColor: palette.primary }}>
            <Text style={{ color: palette.onMedia, fontWeight: "800" }}>{guestLoginText}</Text>
        </TouchableOpacity>
    </View>);

    return (
        <ScrollView testID="my-cars-screen" style={styles.root} keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, { paddingTop: 16 }]}>
            <Text accessibilityRole="header" style={styles.title}>{titleText}</Text>
            <Text style={styles.muted}>
                {t("سجل صيانة ومستندات سيارتك في مكان واحد، وتنبيه قبل انتهاء الاستمارة والفحص والتأمين، وبيع بضغطة واحدة بسجل يثق فيه المشتري")}
            </Text>
            {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
            {cars.length === 0 && !error && (
                <Text style={styles.line}>{t("لا توجد سيارات في ملفك بعد")}</Text>
            )}
            {cars.map((summaryCar) => {
                const car = details[String(summaryCar.id)] || summaryCar;
                const isOpen = !!expanded[String(car.id)];
                const carTitleText = `${car.brand} ${car.model} ${car.trim || ""} ${car.year || ""}`.trim();
                return (
                <View key={car.id} style={styles.card}>
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={carTitleText} accessibilityState={{expanded:isOpen}} onPress={() => toggleExpand(summaryCar)}>
                    <Text style={styles.carTitle}>{carTitleText}</Text>
                    </TouchableOpacity>
                    <Text style={styles.muted}>
                        {car.mileage_km ? `${car.mileage_km.toLocaleString()} ${t("كم")}` : t("الممشى غير مسجل")}
                        {" · "}{car.summary?.service_records_count || 0} {t("سجل صيانة")}
                    </Text>
                    {(car.reminders || []).map((r, i) => (
                        <Text key={i} style={styles.reminder}>
                            {r.type === "document"
                                ? `${t(DOC_LABELS[r.document])} ${r.status === "expired" ? t("منتهية") : t("تنتهي قريبًا")} (${r.expiry})`
                                : t("موعد الصيانة القادمة اقترب")}
                        </Text>
                    ))}
                    {isOpen && !details[String(car.id)] && (
                        <Text style={styles.muted}>{t("جارٍ التحميل...")}</Text>
                    )}
                    {isOpen && details[String(car.id)] && (<>
                    {Object.entries(DOC_LABELS).map(([key, label]) => (
                        <View key={key} style={styles.row}>
                            <Text style={styles.line}>{t(label)} — {t("تاريخ الانتهاء")}</Text>
                            <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t(label)} style={styles.input} placeholder="YYYY-MM-DD"
                                value={docExpiry[`${car.id}:${key}`] ?? (car.documents[key]?.expiry || "")}
                                onChangeText={(v) => onDocExpiryChange(car.id, key, v)} />
                        </View>
                    ))}
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={saveDocsText} style={styles.btn} onPress={() => saveDocuments(car)}>
                        <Text style={styles.btnText}>{saveDocsText}</Text>
                    </TouchableOpacity>
                    {(() => { const ins = insightsFor(car); return (
                    <View testID={`car-insights-${car.id}`}>
                        <Text style={styles.carTitle}>{t("رؤى سيارتي")}</Text>
                        {!!ins.ageYears && <Text style={styles.line}>{t("عمر السيارة")}: {ins.ageYears} {t("سنة")}</Text>}
                        {!!ins.avgKmPerYear && <Text style={styles.line}>{t("متوسط الممشى السنوي")}: {ins.avgKmPerYear.toLocaleString()} {t("كم")}</Text>}
                        {!!ins.lastService && <Text style={styles.line}>{t("آخر صيانة")}: {ins.lastService}</Text>}
                        {!!ins.totalRecordedCost && <Text style={styles.line}>{t("إجمالي تكاليف السجلات")}: {ins.totalRecordedCost.toLocaleString()}</Text>}
                        {!ins.ageYears && !ins.lastService && <Text style={styles.muted}>{t("لا بيانات كافية بعد")}</Text>}
                    </View>); })()}
                    {(car.records || []).map((r) => (
                        <View key={r.id} style={styles.row}>
                            <Text style={[styles.line, { flex: 1 }]}>
                                {t(KIND_LABELS[r.kind] || r.kind)} · {r.title} · {r.date}
                            </Text>
                            <TouchableOpacity accessibilityRole="button" testID={`car-record-delete-${r.id}`}
                                accessibilityLabel={t("حذف")}
                                onPress={() => deleteRecord(car, r)}>
                                <Text style={styles.error}>{t("حذف")}</Text>
                            </TouchableOpacity>
                        </View>
                    ))}
                    <View style={styles.row}>
                        <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={recordPlaceholder} style={[styles.input, { flex: 1 }]}
                            placeholder={recordPlaceholder}
                            value={recordTitle[String(car.id)] || ""}
                            onChangeText={(v) => onRecordTitleChange(car.id, v)} />
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={addRecordText} style={styles.btn} onPress={() => addRecord(car)}>
                            <Text style={styles.btnText}>{addRecordText}</Text>
                        </TouchableOpacity>
                    </View>
                    <View style={styles.row}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={sellText} style={[styles.btn, styles.sellBtn]} onPress={() => sell(car)}>
                            <Text style={styles.btnText}>{sellText}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={shareText} style={styles.btn} onPress={() => share(car)}>
                            <Text style={styles.btnText}>{shareText}</Text>
                        </TouchableOpacity>
                        {!!car.share.enabled && !!car.share.token && (
                            <Pressable accessibilityRole="button" accessibilityLabel={t("عرض تقرير تاريخ السيارة الكامل")} style={({ pressed }) => [styles.btn, pressed && { opacity: stateTokens.pressedOpacity }]} testID={`car-report-${car.id}`}
                                onPress={() => safeNav(navigation, "CarReport", { carId: String(car.id), token: car.share.token })}>
                                <Text style={styles.btnText}>{t("عرض تقرير تاريخ السيارة الكامل")}</Text>
                            </Pressable>
                        )}
                        {!!car.share.enabled && (
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={unshareText} style={styles.btn} onPress={() => unshare(car)}>
                                <Text style={styles.btnText}>{unshareText}</Text>
                            </TouchableOpacity>
                        )}
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={deleteFileText} style={styles.btn} testID={`car-delete-${car.id}`}
                            onPress={() => confirmDeleteCar(car)}>
                            <Text style={[styles.btnText, styles.error]}>{t("حذف الملف")}</Text>
                        </TouchableOpacity>
                    </View>
                    </>)}
                </View>
                );
            })}
            <View style={styles.card}>
                <Text style={styles.carTitle}>{t("أضف سيارتك")}</Text>
                <Select testID="mycar-brand" label={t("الماركة")} placeholder={t("الماركة")}
                    options={brandOptions} selectedKey={form.brand}
                    valueLabel={(brandOptions.find((o) => o.key === form.brand) || {}).label || form.brand}
                    onChange={(o) => onFormChange("brand", o.key)} />
                <Select testID="mycar-model" label={t("الموديل")} placeholder={t("الموديل")}
                    options={modelOptions} selectedKey={form.model} disabled={!form.brand}
                    valueLabel={(modelOptions.find((o) => o.key === form.model) || {}).label || form.model}
                    onChange={(o) => onFormChange("model", o.key)} />
                <Select testID="mycar-year" label={t("سنة الصنع")} placeholder={t("سنة الصنع")}
                    options={yearOptions} selectedKey={form.year}
                    valueLabel={form.year}
                    onChange={(o) => onFormChange("year", o.key)} />
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("الممشى الحالي (كم)")} style={styles.input}
                    placeholder={t("الممشى الحالي (كم)")} keyboardType="numeric"
                    value={form.mileage_km}
                    onChangeText={(v) => onFormChange("mileage_km", toLatinDigits(String(v || "")).replace(/[^0-9]/g, ""))} />
                <TextInput placeholderTextColor={palette.textMuted} accessibilityLabel={t("رقم اللوحة (خاص، لا يظهر أبدًا)")} style={styles.input}
                    placeholder={t("رقم اللوحة (خاص، لا يظهر أبدًا)")}
                    value={form.plate}
                    onChangeText={(v) => onFormChange("plate", v)} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={createText} accessibilityState={{ disabled: !form.brand || !form.model }} disabled={!form.brand || !form.model} style={[styles.btn, styles.sellBtn, (!form.brand || !form.model) && { opacity: 0.5 }]} onPress={createCar}>
                    <Text style={styles.btnText}>{createText}</Text>
                </TouchableOpacity>
            </View>
        </ScrollView>
    );
}

const makeStyles_styles = (palette) => StyleSheet.create({
    root: { flex: 1, backgroundColor: themeColors.bg },
    content: { padding: 16, gap: 12 },
    title: { fontSize: 20, fontWeight: "900", color: themeColors.text },
    carTitle: { fontSize: 16, fontWeight: "800", color: themeColors.text },
    muted: { fontSize: 14, color: themeColors.textMuted },
    line: { fontSize: 14, color: themeColors.text },
    error: { fontSize: 14, color: palette.danger },
    reminder: { fontSize: 14, fontWeight: "700", color: palette.warning },
    card: { borderWidth: 1, borderColor: themeColors.border, borderRadius: 16, padding: 14, gap: 8 },
    trustBox: { borderWidth: 1, borderColor: themeColors.border, borderRadius: 16, padding: 14, gap: 6, marginVertical: 8 },
    trustTitle: { fontSize: 16, fontWeight: "700", color: themeColors.text },
    row: { flexDirection: "row", alignItems: "center", gap: 8 },
    input: { borderWidth: 1, borderColor: themeColors.border, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, color: themeColors.text, minWidth: 130, minHeight: 48, fontSize: 16 },
    btn: { borderWidth: 1, borderColor: themeColors.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, minHeight: 48, justifyContent: "center" },
    sellBtn: { backgroundColor: palette.success, borderColor: palette.success },
    btnText: { fontWeight: "700", color: themeColors.text, fontSize: 14 },
});
