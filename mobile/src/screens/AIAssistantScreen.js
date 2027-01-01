// AIAssistantScreen — mirrors web /app/frontend/src/components/AIAssistantWidget.js (as full screen)
import { useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, TextInput, TouchableOpacity, Pressable, FlatList, ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, Modal, ScrollView } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Send, Bot, Sparkles, RotateCcw, History, Trash2, X } from "lucide-react-native";
import api from "../api";
import { colors, radius, state as stateTokens } from "../theme";
import { useI18n } from "../I18nContext";
import { useThemeMode } from "../ThemeContext";

const safeGet=(o,k)=>{try{return o&&typeof o==="object"?o[k]:undefined;}catch(_){return undefined;}};
const asObj=(v)=>v&&typeof v==="object"&&!Array.isArray(v)?v:null;
const CTRL_RE=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const str=(v,max)=>typeof v==="string"?v.replace(CTRL_RE,"").slice(0,max):"";
const idVal=(v)=>{if(typeof v==="number")return Number.isSafeInteger(v)&&v>0?v:null;if(typeof v==="string"&&v.length<=160&&v.trim()&&!/\s/.test(v.trim()))return str(v.trim(),128)||null;return null;};
const tryCall=(fn,fb)=>{try{const v=fn();return v===undefined?fb:v;}catch(_){return fb;}};
const callApi=(fn)=>{try{return Promise.resolve(fn());}catch(e){return Promise.reject(e);}};
const clampNum=(v,min,max,fb)=>{const n=typeof v==="number"?v:(typeof v==="string"&&v.length<=40&&/^-?\d+(\.\d+)?$/.test(v.trim())?Number(v.trim()):NaN);return Number.isFinite(n)?Math.min(max,Math.max(min,n)):fb;};
const detailText=(e,fb)=>{const d=str(safeGet(safeGet(safeGet(e,"response"),"data"),"detail"),300);return d||fb;};
const safeT=(ctx)=>{const raw=safeGet(asObj(ctx),"t");return typeof raw==="function"?(k)=>{if(typeof k!=="string"||k.length>500)return "";const v=tryCall(()=>raw(k),k);return typeof v==="string"&&v.trim()&&str(v,500)===v.slice(0,500)?v.slice(0,500):k;}:(k)=>typeof k==="string"&&k.length<=500?k:"";};
const safeAlert=(...a)=>{tryCall(()=>showFeedback(...a),undefined);};
const safeNav=(nav,route,params)=>{tryCall(()=>{const fn=safeGet(asObj(nav),"navigate");if(typeof fn==="function"){const r=fn.call(nav,route,params);try{if(r&&typeof r.catch==="function")r.catch(()=>{});}catch(_){}}},undefined);};

const safeColors=tryCall(()=>({...asObj(colors)}),{});
const platformOS=str(tryCall(()=>Platform.OS,""),16);
const cleanMessages=(v)=>{if(!Array.isArray(v))return Object.freeze([]);let len=0;try{len=Math.min(v.length,500);}catch(_){return Object.freeze([]);}const out=[];for(let i=0;i<len&&out.length<100;i++){let raw;try{raw=v[i];}catch(_){continue;}const o=asObj(raw);if(!o)continue;const roleRaw=safeGet(o,"role");const role=typeof roleRaw==="string"&&roleRaw.length<=16?roleRaw.trim().toLowerCase():"";const text=str(safeGet(o,"text"),4000);if((role==="user"||role==="assistant")&&text.trim())out.push(Object.freeze({role,text,created_at:str(safeGet(o,"created_at"),64)||null}));}return Object.freeze(out);};
const storageGet=async(k)=>{try{const v=await AsyncStorage.getItem(k);return typeof v==="string"?v.slice(0,200000):null;}catch(_){return null;}};
const storageSet=async(k,v)=>{try{await AsyncStorage.setItem(k,str(v,200000));}catch(_){}};
const storageRemove=async(k)=>{try{await AsyncStorage.removeItem(k);}catch(_){}};
const SESSION_KEY = "hp_ai_session_id";
const HIST_KEY = "hp_ai_history";
async function getSessionId() {
  const sid=await storageGet(SESSION_KEY);
  return sid&&sid.length<=160&&/^[A-Za-z0-9._~-]{1,128}$/.test(sid.trim())?sid.trim():null;
}
const SUGGESTION_KEYS = Object.freeze(["كيف أنشر إعلاناً جديداً؟", "ما متوسط سعر سيارة كامري 2020؟", "هل البيع آمن؟ نصائح للحماية من الاحتيال"]); // i18n-data: keys passed through t() at use site
export default function AIAssistantScreen(props) {
  const navigation=asObj(safeGet(asObj(props),"navigation"));
  const t=safeT(useI18n());
  const themeCtx=asObj(useThemeMode());
  const palette=asObj(safeGet(themeCtx,"palette"))||{};
  const styles = makeStyles_styles(palette);
  const SUGGESTIONS=SUGGESTION_KEYS.map(k=>str(t(k),300));
  const [messagesRaw,setMessages]=useState([]);
  const [inputRaw,setInput]=useState("");
  const [busyRaw,setBusy]=useState(false);
  const [historyOpenRaw,setHistoryOpen]=useState(false);
  const [historyLoadingRaw,setHistoryLoading]=useState(false);
  const [historyErrorRaw,setHistoryError]=useState("");
  const listRef=useRef(null);
  const sendRef=useRef(false);
  const historyRef=useRef(false);
  const deleteRef=useRef(false);
  const genRef=useRef(0);
  const resetRef=useRef(false);
  const messages=cleanMessages(messagesRaw);
  const input=str(inputRaw,2000);
  const busy=busyRaw===true;
  const historyOpen=historyOpenRaw===true;
  const historyLoading=historyLoadingRaw===true;
  const historyError=str(historyErrorRaw,300);
  const titleText=t("المساعد الذكي");
  const historyTitleText=t("سجل محادثات المساعد");
  const retryText=t("إعادة المحاولة");
  const deleteTitleText=t("حذف سجل المحادثة");
  const inputPlaceholder=t("اكتب رسالتك...");
  const sendText=t("إرسال");
  const unreachableText=t("تعذر الوصول للمساعد");
  const onInputChange=(v)=>setInput(str(v,2000));
  const closeHistory=()=>setHistoryOpen(false);
  // Human escalation, mirroring the web widget's /support link:
  // opens the support-ticket form prefilled with the recent
  // transcript so the user reviews/edits and sends it themselves
  // (never a silently-created ticket).
  const escalateToHuman=()=>{
    const transcript=messages.slice(-10)
      .map((m)=>`${m.role==="user"?t("أنت"):t("المساعد الذكي")}: ${str(m.text,400)}`)
      .join("\n").slice(0,1800);
    safeNav(navigation,"Support",transcript?{
      prefillSubject:t("الدعم البشري"),prefillMessage:transcript,
    }:undefined);
  };
  const loadServerHistory=async()=>{
    if(historyRef.current)return[];
    historyRef.current=true;
    const genAtStart=genRef.current;
    setHistoryLoading(true);setHistoryError("");
    try{
      const sid=await getSessionId();
      if(!sid)return[];
      const res=await callApi(()=>api.get("/ai/assistant/history",{params:{session_id:sid,limit:100}}));
      const rows=cleanMessages(safeGet(res,"data"));
      if(rows.length&&genRef.current===genAtStart)setMessages(rows);
      return rows;
    }catch(_){
      setHistoryError(t("تعذر تحميل سجل محادثات المساعد"));
      return[];
    }finally{historyRef.current=false;setHistoryLoading(false);}
  };
  const openHistory=()=>{setHistoryOpen(true);loadServerHistory();};
  useEffect(()=>{
    (async()=>{
      const raw=await storageGet(HIST_KEY);
      if(raw){
        const parsed=tryCall(()=>JSON.parse(raw.slice(0,200000)),null);
        const rows=cleanMessages(parsed);
        if(rows.length)setMessages(rows);
      }
      loadServerHistory();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[]);
  useEffect(()=>{
    const payload=tryCall(()=>JSON.stringify(cleanMessages(messages).slice(-30)),"[]");
    storageSet(HIST_KEY,payload);
    tryCall(()=>setTimeout(()=>{tryCall(()=>{const fn=safeGet(asObj(safeGet(listRef,"current")),"scrollToEnd");if(typeof fn==="function")fn.call(listRef.current,{animated:true});},undefined);},100),undefined);
  },[messages]);
  const send=async(textOverride)=>{
    if(sendRef.current)return false;
    const rawText=textOverride===undefined||textOverride===null?input:textOverride;
    const text=str(rawText,2000).trim();
    if(!text)return false;
    sendRef.current=true;
    const genAtStart=genRef.current;
    setInput("");
    const next=cleanMessages([...messages.slice(-99),{role:"user",text}]);
    setMessages(next);setBusy(true);
    try{
      const sid=await getSessionId();
      const langRaw=str(await storageGet("hp_lang"),8).trim().toLowerCase();
      const lang=/^[a-z]{2}(-[a-z]{2})?$/.test(langRaw)?langRaw:"ar";
      const res=await callApi(()=>api.post("/ai/assistant",{message:text,session_id:sid||undefined,lang}));
      const data=asObj(safeGet(res,"data"))||{};
      if(genRef.current!==genAtStart)return false;
      const newSidRaw=str(safeGet(data,"session_id"),160).trim();
      const newSid=/^[A-Za-z0-9._~-]{1,128}$/.test(newSidRaw)?newSidRaw:"";
      if(newSid)await storageSet(SESSION_KEY,newSid);
      if(genRef.current!==genAtStart)return false;
      const reply=str(safeGet(data,"reply"),4000);
      const srcRaw=safeGet(data,"sources");
      const sources=Array.isArray(srcRaw)?srcRaw.slice(0,5).map((x)=>{const o=asObj(x)||{};return `${str(safeGet(o,"title"),120)} (${str(safeGet(o,"url"),200)})`}).filter((x)=>x.length>3):[];
      const full=reply.trim()&&sources.length?`${reply}\n${t("المصادر")}: ${sources.join(" · ")}`:reply;
      setMessages(cleanMessages([...next.slice(-99),{role:"assistant",text:full.trim()?full:unreachableText}]));
      return true;
    }catch(e){
      if(genRef.current!==genAtStart)return false;
      const err=detailText(e,unreachableText);
      setMessages(cleanMessages([...next.slice(-99),{role:"assistant",text:err||t("خطأ")}]));
      return false;
    }finally{sendRef.current=false;setBusy(false);}
  };
  const reset=async()=>{
    if(resetRef.current)return;
    resetRef.current=true;
    genRef.current+=1;
    try{
      await storageRemove(SESSION_KEY);
      await storageRemove(HIST_KEY);
      setMessages([]);
    }finally{resetRef.current=false;}
  };
  const deleteHistory=()=>{
    if(deleteRef.current)return;
    safeAlert(deleteTitleText,t("سيُحذف سجل هذه المحادثة وتبدأ محادثة جديدة."),[
      {text:t("إلغاء"),style:"cancel"},
      {text:t("حذف"),style:"destructive",onPress:async()=>{
        if(deleteRef.current)return;
        deleteRef.current=true;
        try{
          const sid=await getSessionId();
          if(sid)await callApi(()=>api.delete("/ai/assistant/history",{params:{session_id:sid}}));
        }catch(_){
          deleteRef.current=false;
          safeAlert(t("خطأ"),t("تعذر حذف سجل محادثات المساعد"));
          return;
        }
        await reset();
        setHistoryOpen(false);
        deleteRef.current=false;
      }},
    ]);
  };
  return <KeyboardAvoidingView behavior={platformOS === "ios" ? "padding" : undefined} style={{
    flex: 1,
    backgroundColor: safeGet(palette,"bg")
  }}>
            {/* Header */}
            <View style={styles.header}>
                <View style={[StyleSheet.absoluteFillObject, { backgroundColor: palette.primary }]} />
                <View style={styles.headerInner}>
                    <View style={styles.botIcon}><Bot size={22} color={palette.primary} /></View>
                    <View style={{
          flex: 1
        }}>
                        <Text accessibilityRole="header" style={styles.headerTitle}>{titleText}</Text>
                        <Text style={styles.headerSub}>{t("اسألني عن أي شيء في شاري")}</Text>
                    </View>
                    <Pressable accessibilityRole="button" onPress={escalateToHuman} style={({ pressed }) => [styles.supportBtn, pressed && { opacity: stateTokens.pressedOpacity }]} testID="ai-support-link" accessibilityLabel={t("الدعم البشري")}>
                            <Text style={styles.supportBtnText}>{t("الدعم البشري")}</Text>
                        </Pressable>
                    <TouchableOpacity accessibilityRole="button" onPress={openHistory} style={styles.resetBtn} testID="ai-history-btn" accessibilityLabel={historyTitleText}>
                            <History size={16} color={palette.onPrimary} />
                        </TouchableOpacity>
                    {messages.length > 0 && <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("محادثة جديدة")} onPress={reset} style={styles.resetBtn} testID="ai-reset-btn">
                            <RotateCcw size={16} color={palette.onPrimary} />
                        </TouchableOpacity>}
                </View>
            </View>

            {/* Messages */}
            {messages.length === 0 ? <View style={styles.empty} testID="ai-empty">
                    <Sparkles size={40} color={palette.primary} style={{
        opacity: 0.5
      }} />
                    <Text style={styles.emptyTitle}>{t("اقتراحات سريعة:")}</Text>
                    {SUGGESTIONS.map((s, i) => <TouchableOpacity accessibilityRole="button" accessibilityLabel={s} accessibilityState={{disabled:busy,busy}} disabled={busy} key={i} onPress={() => send(s)} style={styles.suggBtn} testID={`ai-suggestion-${i}`}>
                            <Text style={styles.suggText}>{s}</Text>
                        </TouchableOpacity>)}
                </View> : <FlatList ref={listRef} data={messages} keyExtractor={(_, i) => String(i)} contentContainerStyle={{
      padding: 12
    }} renderItem={({
      item
    }) => {
      const isUser = item.role === "user";
      return <View style={[styles.bubbleWrap, {
        alignItems: isUser ? "flex-end" : "flex-start"
      }]}>
                                <View style={[styles.bubble, isUser ? styles.userBubble : styles.botBubble]}>
                                    <Text style={[styles.bubbleText, isUser && {
            color: palette.onPrimary
          }]}>{item.text}</Text>
                                </View>
                            </View>;
    }} ListFooterComponent={busy ? <View style={[styles.bubbleWrap, {
      alignItems: "flex-start"
    }]}>
                            <View style={[styles.bubble, styles.botBubble, {
        flexDirection: "row",
        gap: 5,
        alignItems: "center"
      }]}>
                                <ActivityIndicator size="small" color={palette.textMuted} />
                                <Text style={{
          color: palette.textMuted,
          fontSize: 12
        }}>{t("يكتب...")}</Text>
                            </View>
                        </View> : null} />}

            {/* History list / delete */}
            <Modal visible={historyOpen} transparent animationType="fade" onRequestClose={closeHistory}>
                <View style={styles.historyBg}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={closeHistory} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                    <View style={[styles.historySheet, { backgroundColor: safeGet(palette,"surface") }]}>
                        <View style={styles.historyHead}>
                            <Text accessibilityRole="header" style={[styles.historyTitle, { color: safeGet(palette,"text") }]}>{t("سجل محادثات المساعد")}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={closeHistory} style={{ width: 44, height: 44, alignItems: "center", justifyContent: "center" }} testID="ai-history-close">
                                <X size={20} color={safeGet(palette,"textMuted")} />
                            </TouchableOpacity>
                        </View>
                        {historyLoading ? <ActivityIndicator color={palette.primary} style={{ padding: 24 }} testID="ai-history-loading" />
                          : historyError ? <View style={{ padding: 16, gap: 10 }}>
                              <Text accessibilityRole="alert" style={{ color: palette.danger, fontSize: 14 }}>{historyError}</Text>
                              <TouchableOpacity accessibilityRole="button" accessibilityLabel={retryText} onPress={loadServerHistory} testID="ai-history-retry"><Text style={{ color: palette.primaryText, fontWeight: "900" }}>{retryText}</Text></TouchableOpacity>
                            </View>
                          : messages.length === 0 ? <Text style={{ color: safeGet(palette,"textMuted"), fontSize: 14, padding: 16 }} testID="ai-history-empty">{t("لا توجد محادثات سابقة مع المساعد")}</Text>
                          : <ScrollView style={{ maxHeight: 380 }}>
                              {messages.map((m, i) => (
                                <View key={i} style={styles.historyRow} testID={`ai-history-row-${i}`}>
                                    <Text style={[styles.historyRole, { color: m.role === "user" ? palette.primaryText : safeGet(palette,"textMuted") }]}>{m.role === "user" ? t("أنت") : t("المساعد الذكي")}</Text>
                                    <Text style={[styles.historyText, { color: safeGet(palette,"text") }]} numberOfLines={3}>{m.text}</Text>
                                </View>
                              ))}
                            </ScrollView>}
                        {messages.length > 0 && <TouchableOpacity accessibilityRole="button" accessibilityLabel={deleteTitleText} onPress={deleteHistory} style={styles.historyDelete} testID="ai-history-delete">
                            <Trash2 size={18} color={palette.danger} />
                            <Text style={styles.historyDeleteText}>{t("حذف سجل المحادثة")}</Text>
                        </TouchableOpacity>}
                    </View>
                </View>
            </Modal>

            {/* Input bar */}
            <View style={styles.inputBar}>
                <TextInput accessibilityLabel={inputPlaceholder} accessibilityState={{disabled:busy}} value={input} onChangeText={onInputChange} placeholder={inputPlaceholder} placeholderTextColor={palette.textMuted} style={styles.input} testID="ai-input" editable={!busy} multiline maxLength={2000} />
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={sendText} accessibilityState={{disabled:busy||!input.trim(),busy}} onPress={() => send()} testID="ai-send-btn" disabled={busy || !input.trim()} style={[styles.sendBtn, (busy || !input.trim()) && {
        opacity: 0.5
      }]}>
                    {busy ? <ActivityIndicator color={palette.onPrimary} size="small" /> : <Send size={18} color={palette.onPrimary} />}
                </TouchableOpacity>
            </View>
        </KeyboardAvoidingView>;
}
const makeStyles_styles = (palette) => StyleSheet.create({
  header: {
    paddingTop: 4,
    paddingBottom: 14,
    paddingHorizontal: 14
  },
  headerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10
  },
  botIcon: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: palette.surface,
    alignItems: "center",
    justifyContent: "center"
  },
  headerTitle: {
    color: palette.onPrimary,
    fontSize: 16,
    fontWeight: "900"
  },
  headerSub: {
    color: palette.onPrimary,
    fontSize: 12,
    marginTop: 1
  },
  supportBtn: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 10,
    borderRadius: 999,
    backgroundColor: palette.mediaOverlay
  },
  supportBtnText: {
    color: palette.onMedia,
    fontWeight: "700",
    fontSize: 14
  },
  resetBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.mediaOverlay,
    alignItems: "center",
    justifyContent: "center"
  },
  empty: {
    padding: 24,
    alignItems: "stretch",
    gap: 8
  },
  emptyTitle: {
    color: palette.textMuted,
    fontSize: 12,
    textAlign: "center",
    marginTop: 6,
    marginBottom: 6
  },
  suggBtn: {
    backgroundColor: palette.surface,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: palette.border,
    padding: 12
  },
  suggText: {
    color: palette.text,
    fontSize: 14,
    fontWeight: "600"
  },
  bubbleWrap: {
    marginBottom: 8
  },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingVertical: 9
  },
  userBubble: {
    backgroundColor: palette.primary
  },
  botBubble: {
    backgroundColor: palette.surface,
    borderWidth: 1,
    borderColor: palette.border
  },
  bubbleText: {
    fontSize: 16,
    color: palette.text,
    lineHeight: 20
  },
  inputBar: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    padding: 10,
    borderTopWidth: 1,
    borderColor: palette.border,
    backgroundColor: palette.surface
  },
  input: {
    flex: 1,
    backgroundColor: palette.surfaceElevated,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 16,
    color: palette.text,
    maxHeight: 100
  },
  historyBg: {
    flex: 1, backgroundColor: palette.mediaOverlay, justifyContent: "center", padding: 20
  },
  historySheet: { borderRadius: 20, padding: 16, maxHeight: "85%" },
  historyHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 8 },
  historyTitle: { fontSize: 16, fontWeight: "900" },
  historyRow: { paddingVertical: 9, borderBottomWidth: 1, borderBottomColor: palette.border },
  historyRole: { fontSize: 12, fontWeight: "700", marginBottom: 2 },
  historyText: { fontSize: 14, lineHeight: 19 },
  historyDelete: {
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7,
    borderWidth: 1, borderColor: palette.danger, borderRadius: 14, paddingVertical: 12, marginTop: 14
  },
  historyDeleteText: { color: palette.danger, fontWeight: "700", fontSize: 14 },
  sendBtn: {
    width: 44,
    height: 44,
    borderRadius: 999,
    backgroundColor: palette.primary,
    alignItems: "center",
    justifyContent: "center"
  }
});