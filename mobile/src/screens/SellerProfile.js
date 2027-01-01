/**
 * Public seller profile — info + rating + their listings.
 * Tapped from the seller card on any listing detail.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { showFeedback } from "../feedbackStore";
import { View, Text, ScrollView, FlatList, TouchableOpacity, Pressable, StyleSheet, ActivityIndicator, TextInput, Modal, KeyboardAvoidingView, Platform, Image, Share } from "react-native";
import api from "../api";
import { SITE_URL } from "../siteConfig";
import { theme, state as stateTokens } from "../theme";
import { useI18n } from "../I18nContext";
import { useAuth } from "../AuthContext";
import { useThemeMode } from "../ThemeContext";
import ListingCard from "../components/ListingCard";
import { mergeRatingItems, normRatingsPage, ratingPayload } from "../sellerRatings";
import { thumbUrl } from "../imageUrl";
import {
  SERIOUSNESS_LEVEL_LABELS, VERIFICATION_LEVEL_LABELS,
  VERIFICATION_STATUS_LABELS, labelOf,
} from "../trustSweep";
import { BadgeCheck, Star, MessageCircle } from "lucide-react-native";
import ReportDialogMobile from "../components/ReportDialogMobile";
import { blockedByMeOf } from "../reportReasons";
import { storeHoursRows, isStoreOpenNow } from "../storeHours";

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
const themeRadius=tryCall(()=>({...asObj(safeGet(asObj(theme),"radius"))}),{});
const platformOS=str(tryCall(()=>Platform.OS,""),16);
const safeLabel=(labels,key)=>str(tryCall(()=>labelOf(labels,str(key,64)),""),200);
const safeThumb=(url)=>str(tryCall(()=>thumbUrl(str(url,2000),300),""),2000);
const cleanSeller=(raw)=>{const o=asObj(raw);if(!o)return null;const ver=asObj(safeGet(o,"verification"))||{};const levelsRaw=safeGet(ver,"levels");const levels=[];if(Array.isArray(levelsRaw))for(let i=0;i<levelsRaw.length&&levels.length<20;i++){let r;try{r=levelsRaw[i];}catch(_){continue;}const ro=asObj(r);if(ro)levels.push({key:str(safeGet(ro,"key"),64),status:str(safeGet(ro,"status"),64),number_masked:str(safeGet(ro,"number_masked"),64)});}const ser=asObj(safeGet(o,"seriousness"))||{};const created=str(safeGet(o,"created_at"),64);const yr=created?tryCall(()=>new Date(created).getFullYear(),NaN):NaN;return{name:str(safeGet(o,"name"),200),store_name:str(safeGet(o,"store_name"),200),store_logo:str(safeGet(o,"store_logo"),2000),avatar_url:str(safeGet(o,"avatar_url"),2000),verified:safeGet(o,"verified")===true,store_description:str(safeGet(o,"store_description"),2000),bio:str(safeGet(o,"bio"),2000),store_slug:str(safeGet(o,"store_slug"),120),city:str(safeGet(o,"city"),120),country_code:str(safeGet(o,"country_code"),8),created_at:created,created_year:Number.isFinite(yr)&&yr>=1970&&yr<=2100?yr:null,rating_avg:safeGet(o,"rating_avg")==null?null:clampNum(safeGet(o,"rating_avg"),0,5,0),rating_count:safeGet(o,"rating_count")==null?null:clampNum(safeGet(o,"rating_count"),0,1000000000,0),followers:safeGet(o,"followers")==null?null:clampNum(safeGet(o,"followers"),0,1000000000,0),store_cover:str(safeGet(o,"store_cover"),2000),business_hours:asObj(safeGet(o,"business_hours")),verification:{levels},seriousness:{available:safeGet(ser,"available")===true,score:clampNum(safeGet(ser,"score"),0,100,0),level:str(safeGet(ser,"level"),64)}};};
const cleanListings=(v)=>{if(!Array.isArray(v))return[];const out=[];const seen=new Set();for(let i=0;i<v.length&&out.length<1000;i++){let raw;try{raw=v[i];}catch(_){continue;}const o=asObj(raw);if(!o)continue;const id=idVal(safeGet(o,"id"));if(id===null||seen.has(String(id)))continue;seen.add(String(id));const copy=tryCall(()=>({...o}),{id});out.push({...copy,id,title:str(safeGet(o,"title"),300)});}return out;};
export default function SellerProfileScreen(props) { 
  const route=asObj(safeGet(asObj(props),"route"));
  const navigation=asObj(safeGet(asObj(props),"navigation"));
  const t=safeT(useI18n());
  const themeCtx=asObj(useThemeMode());
  const palette=asObj(safeGet(themeCtx,"palette"))||{};
  const s = makeStyles_s(palette);
  const storeSlug=str(safeGet(asObj(safeGet(route,"params")),"storeSlug"),120);
  const [resolvedIdRaw,setResolvedId]=useState(null);
  const sellerId=idVal(safeGet(asObj(safeGet(route,"params")),"sellerId")) ?? idVal(resolvedIdRaw);
  useEffect(()=>{
    if(!storeSlug||sellerId!==null)return undefined;
    let active=true;
    callApi(()=>api.get(`/stores/${encodeURIComponent(storeSlug)}`))
      .then((res)=>{const id=idVal(safeGet(safeGet(res,"data"),"seller_id"));if(active&&id!==null)setResolvedId(id);})
      .catch(()=>{if(active){setLoadState("not_found");setLoading(false);}});
    return ()=>{active=false;};
  },[storeSlug]);
  const authCtx=asObj(useAuth());
  const user=asObj(safeGet(authCtx,"user"));
  const [sellerRaw,setSeller]=useState(null);
  const [listingsRaw,setListings]=useState([]);
  const [listingTotalRaw,setListingTotal]=useState(0);
  const [ratingsRaw,setRatings]=useState([]);
  const [ratingAggRaw,setRatingAgg]=useState(null);
  const [rateListingRaw,setRateListing]=useState(null);
  const [loadingRaw,setLoading]=useState(true);
  const [followingRaw,setFollowing]=useState(false);
  const [loadingMoreRaw,setLoadingMore]=useState(false);
  const [blockedRaw,setBlocked]=useState(false);
  const [showRateRaw,setShowRate]=useState(false);
  const [reportOpenRaw,setReportOpen]=useState(false);
  const [starsRaw,setStars]=useState(5);
  const [commentRaw,setComment]=useState("");
  const [loadStateRaw,setLoadState]=useState("loading");
  // In-store search + category facets (same endpoint as web).
  const [storeQueryRaw,setStoreQuery]=useState("");
  const [appliedQueryRaw,setAppliedQuery]=useState("");
  const [facetCategoryRaw,setFacetCategory]=useState("");
  const [facetsRaw,setFacets]=useState([]);
  const [catNamesRaw,setCatNames]=useState({});
  const [storeTotalRaw,setStoreTotal]=useState(0);
  const [catalogSortRaw,setCatalogSort]=useState("newest");
  const [ratingsTotalRaw,setRatingsTotal]=useState(0);
  const [ratingsBusyRaw,setRatingsBusy]=useState(false);
  const [rateShownRaw,setRateShown]=useState(5);
  const [followersRaw,setFollowers]=useState([]);
  const [followersTotalRaw,setFollowersTotal]=useState(0);
  const [followersBusyRaw,setFollowersBusy]=useState(false);
  const [searchingRaw,setSearching]=useState(false);
  const searchSeqRef=useRef(0);
  const loadSeqRef=useRef(0);
  const followRef=useRef(false);
  const moreRef=useRef(false);
  const ratingRef=useRef(false);
  const blockRef=useRef(false);
  const seller=cleanSeller(sellerRaw);
  const listings=cleanListings(listingsRaw);
  const listingTotal=Math.round(clampNum(listingTotalRaw,0,1000000000,0));
  const ratings=Array.isArray(ratingsRaw)?ratingsRaw:[];
  const ratingAgg=asObj(ratingAggRaw)||{count:0,average:null};
  const rateListingId=idVal(rateListingRaw)??(listings[0]?listings[0].id:null);
  const loading=loadingRaw===true;
  const following=followingRaw===true;
  const loadingMore=loadingMoreRaw===true;
  const blocked=blockedRaw===true;
  const showRate=showRateRaw===true;
  const stars=Math.round(clampNum(starsRaw,1,5,5));
  const comment=str(commentRaw,2000);
  const loadState=["loading","ready","not_found","error"].includes(loadStateRaw)?loadStateRaw:"error";
  const storeQuery=str(storeQueryRaw,100);
  const appliedQuery=str(appliedQueryRaw,100);
  const facetCategory=str(facetCategoryRaw,64);
  const facets=(Array.isArray(facetsRaw)?facetsRaw:[]).slice(0,50)
    .map((f)=>{const o=asObj(f)||{};const cid=idVal(safeGet(o,"category_id"));
      const n=Math.round(clampNum(safeGet(o,"count"),0,1000000000,0));
      return cid!==null&&n>0?{category_id:String(cid),count:n}:null;})
    .filter(Boolean);
  const catNames=asObj(catNamesRaw)||{};
  const storeTotal=Math.round(clampNum(storeTotalRaw,0,1000000000,0));
  const searching=searchingRaw===true;
  const catalogSort=["newest","oldest","price_asc","price_desc","views"]
    .includes(catalogSortRaw)?catalogSortRaw:"newest";
  const ratingsTotal=Math.round(clampNum(ratingsTotalRaw,0,1000000000,0));
  const ratingsBusy=ratingsBusyRaw===true;
  const rateShown=Math.max(5,Math.round(clampNum(rateShownRaw,5,1000,5)));
  const followersList=Array.isArray(followersRaw)?followersRaw:[];
  const followersTotal=Math.round(clampNum(followersTotalRaw,0,1000000000,0));
  const followersBusy=followersBusyRaw===true;
  const userId=idVal(safeGet(user,"id"));
  const retryText=t("إعادة المحاولة");
  const followText=following?t("متابَع"):t("متابعة");
  const rateText=t("تقييم");
  const moreText=t("عرض المزيد");
  const loadingMoreText=t("جاري التحميل...");
  const commentPlaceholder=t("اكتب تعليقك (اختياري)");
  const cancelText=t("إلغاء");
  const optionsText=t("خيارات");
  const sendText=t("إرسال");
  const goLogin=()=>safeNav(navigation,"Login",{ returnTo: "SellerProfile", returnParams: { sellerId } });
  const openRate=()=>{if(!user){goLogin();return;}setShowRate(true);};
  const closeRate=()=>setShowRate(false);
  const onCommentChange=(v)=>setComment(str(v,2000));
  const onStarsChange=(n)=>setStars(Math.round(clampNum(n,1,5,5)));
  const chatSeller=()=>{if(!user){goLogin();return;}safeNav(navigation,"Chat",{to:sellerId,seller_id:sellerId,seller_name:seller?seller.name:""});};
  const load=useCallback(async()=>{
    if(sellerId===null){setLoadState("not_found");setLoading(false);return false;}
    const seq=++loadSeqRef.current;
    searchSeqRef.current+=1;
    setStoreQuery("");setAppliedQuery("");setFacetCategory("");setCatalogSort("newest");setRateShown(5);
    setLoading(true);setLoadState("loading");
    try{
      const res=await callApi(()=>api.get(`/sellers/${sellerId}`));
      if(seq!==loadSeqRef.current)return false;
      const clean=cleanSeller(safeGet(res,"data"));
      if(!clean)throw new Error("seller");
      setSeller(clean);setLoadState("ready");
    }catch(e){
      if(seq!==loadSeqRef.current)return false;
      setSeller(null);
      setLoadState(safeGet(safeGet(e,"response"),"status")===404?"not_found":"error");
      setLoading(false);
      return false;
    }
    const [lRes,rRes]=await Promise.allSettled([
      callApi(()=>api.get(`/sellers/${sellerId}/listings`,{params:{limit:20,sort:"newest"}})),
      callApi(()=>api.get(`/sellers/${sellerId}/ratings`,{params:{limit:20}})),
    ]);
    if(seq!==loadSeqRef.current)return false;
    if(lRes.status==="fulfilled"){
      const data=asObj(safeGet(lRes.value,"data"))||{};
      setListings(cleanListings(safeGet(data,"items")));
      setListingTotal(Math.round(clampNum(safeGet(data,"total"),0,1000000000,0)));
      setStoreTotal(Math.round(clampNum(safeGet(data,"total"),0,1000000000,0)));
      setFacets(safeGet(asObj(safeGet(data,"facets")),"categories")||[]);
    }
    if(rRes.status==="fulfilled"){const rp=normRatingsPage(safeGet(rRes.value,"data"));setRatings(rp.items);setRatingAgg(rp.aggregate);setRatingsTotal(rp.items_total||rp.items.length);}
    try{const fr=await callApi(()=>api.get(`/sellers/${sellerId}/followers`,{params:{limit:20,offset:0}}));if(seq===loadSeqRef.current){const fd=asObj(safeGet(fr,"data"))||{};setFollowers(Array.isArray(safeGet(fd,"items"))?safeGet(fd,"items"):[]);setFollowersTotal(Math.round(clampNum(safeGet(fd,"total"),0,1000000000,0)));}}catch(_){}
    if(userId!==null){
      try{const fs=await callApi(()=>api.get(`/sellers/${sellerId}/follow-status`));if(seq===loadSeqRef.current)setFollowing(safeGet(safeGet(fs,"data"),"following")===true);}catch(_){}
      try{const bs=await callApi(()=>api.get(`/blocks/${sellerId}/status`));if(seq===loadSeqRef.current)setBlocked(blockedByMeOf(safeGet(bs,"data")));}catch(_){}
    }
    if(seq===loadSeqRef.current)setLoading(false);
    return true;
  },[sellerId,userId]);
  useEffect(()=>{load();},[load]);
  const sellerCountry=seller?str(seller.country_code,8):"";
  useEffect(()=>{
    if(!sellerCountry||!facets.length)return undefined;
    let active=true;
    callApi(()=>api.get("/meta/categories",{params:{country_code:sellerCountry,view:"summary"}}))
      .then((res)=>{
        if(!active)return;
        const data=safeGet(res,"data");
        const rows=Array.isArray(data)?data:(Array.isArray(safeGet(data,"items"))?safeGet(data,"items"):[]);
        const names={};
        const walk=(list,depth)=>{
          for(const c of (Array.isArray(list)?list:[]).slice(0,200)){
            const o=asObj(c);if(!o)continue;
            const label=str(safeGet(o,"label")||safeGet(o,"name_ar")||safeGet(o,"name"),200);
            for(const key of ["key","id","slug"]){
              const cid=idVal(safeGet(o,key));
              if(cid!==null&&label&&!names[String(cid)])names[String(cid)]=label;
            }
            if(depth<2)walk(safeGet(o,"subcategories"),depth+1);
          }
        };
        walk(rows,0);setCatNames(names);
      }).catch(()=>{});
    return ()=>{active=false;};
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[sellerCountry,facets.length]);
  const toggleFollow=async()=>{
    if(!user){goLogin();return false;}
    if(followRef.current||sellerId===null)return false;
    followRef.current=true;
    try{
      const res=await callApi(()=>api.post(`/sellers/${sellerId}/follow`));
      setFollowing(safeGet(safeGet(res,"data"),"following")===true);
      const fc=safeGet(safeGet(res,"data"),"followers");
      if(typeof fc==="number")setSeller(prev=>prev?{...prev,followers:fc}:prev);
      return true;
    }catch(_){safeAlert(t("خطأ"),t("حدث خطأ. حاول مرة أخرى."));return false;}
    finally{followRef.current=false;}
  };
  const fetchFiltered=async(q,categoryId,sortOverride)=>{
    if(sellerId===null)return false;
    const seq=++searchSeqRef.current;
    setSearching(true);
    try{
      const params={limit:20,sort:sortOverride||catalogSort};
      if(q)params.q=q;
      if(categoryId)params.category_id=categoryId;
      const res=await callApi(()=>api.get(`/sellers/${sellerId}/listings`,{params}));
      if(seq!==searchSeqRef.current)return false;
      const data=asObj(safeGet(res,"data"))||{};
      setListings(cleanListings(safeGet(data,"items")));
      setListingTotal(Math.round(clampNum(safeGet(data,"total"),0,1000000000,0)));
      setFacets(safeGet(asObj(safeGet(data,"facets")),"categories")||[]);
      if(!q&&!categoryId)setStoreTotal(Math.round(clampNum(safeGet(data,"total"),0,1000000000,0)));
      return true;
    }catch(_){safeAlert(t("خطأ"),t("حدث خطأ. حاول مرة أخرى."));return false;}
    finally{if(seq===searchSeqRef.current)setSearching(false);}
  };
  const submitStoreSearch=()=>{
    const q=storeQuery.trim().slice(0,100);
    setAppliedQuery(q);fetchFiltered(q,facetCategory);
  };
  const pickFacet=(categoryId)=>{
    const next=facetCategory===categoryId?"":categoryId;
    setFacetCategory(next);fetchFiltered(appliedQuery,next);
  };
  const clearStoreSearch=()=>{
    setStoreQuery("");setAppliedQuery("");setFacetCategory("");
    fetchFiltered("","");
  };
  const pickSort=(next)=>{
    if(next===catalogSort)return;
    setCatalogSort(next);fetchFiltered(appliedQuery,facetCategory,next);
  };
  const loadMoreRatings=async()=>{
    if(ratingsBusy||sellerId===null)return false;
    setRatingsBusy(true);
    try{
      const r=await callApi(()=>api.get(`/sellers/${sellerId}/ratings`,
        {params:{limit:20,offset:ratings.length}}));
      const rp=normRatingsPage(safeGet(r,"data"));
      setRatings(mergeRatingItems(ratings,rp.items));
      setRatingAgg(rp.aggregate);
      setRatingsTotal(rp.items_total||ratings.length+rp.items.length);
      return true;
    }catch(_){return false;}
    finally{setRatingsBusy(false);}
  };
  const loadMoreFollowers=async()=>{
    if(followersBusy||sellerId===null)return false;
    setFollowersBusy(true);
    try{
      const fr=await callApi(()=>api.get(`/sellers/${sellerId}/followers`,
        {params:{limit:20,offset:followersList.length}}));
      const fd=asObj(safeGet(fr,"data"))||{};
      const next=Array.isArray(safeGet(fd,"items"))?safeGet(fd,"items"):[];
      setFollowers([...followersList,...next.filter((f)=>
        !followersList.some((x)=>String(safeGet(asObj(x),"id"))
          ===String(safeGet(asObj(f),"id"))))]);
      setFollowersTotal(Math.round(clampNum(safeGet(fd,"total"),0,1000000000,followersTotal)));
      return true;
    }catch(_){return false;}
    finally{setFollowersBusy(false);}
  };
  const loadMoreListings=async()=>{
    if(moreRef.current||sellerId===null)return false;
    moreRef.current=true;setLoadingMore(true);
    try{
      const moreParams={limit:20,skip:listings.length,sort:catalogSort};
      if(appliedQuery)moreParams.q=appliedQuery;
      if(facetCategory)moreParams.category_id=facetCategory;
      const res=await callApi(()=>api.get(`/sellers/${sellerId}/listings`,{params:moreParams}));
      const data=asObj(safeGet(res,"data"))||{};
      const next=cleanListings(safeGet(data,"items"));
      setListings(cleanListings([...listings,...next]));
      setListingTotal(Math.round(clampNum(safeGet(data,"total"),0,1000000000,listingTotal)));
      return true;
    }catch(_){return false;}
    finally{moreRef.current=false;setLoadingMore(false);}
  };
  const submitRating=async()=>{
    if(ratingRef.current||sellerId===null)return false;
    ratingRef.current=true;
    try{
      const payload=ratingPayload({listingId:rateListingId,stars,body:comment});if(!payload)throw new Error("rating_listing_required");await callApi(()=>api.post(`/sellers/${sellerId}/ratings`,payload));
    }catch(e){
      ratingRef.current=false;
      safeAlert(t("خطأ"),detailText(e,t("حدث خطأ. حاول مرة أخرى.")));
      return false;
    }
    setShowRate(false);
    safeAlert(t("شكراً لك!"));
    try{const r=await callApi(()=>api.get(`/sellers/${sellerId}/ratings`,{params:{limit:20}}));const rp=normRatingsPage(safeGet(r,"data"));setRatings(rp.items);setRatingAgg(rp.aggregate);setRatingsTotal(rp.items_total||rp.items.length);}catch(_){}
    try{const latest=await callApi(()=>api.get(`/sellers/${sellerId}`));const clean=cleanSeller(safeGet(latest,"data"));if(clean)setSeller(clean);}catch(_){}
    ratingRef.current=false;
    return true;
  };
  const reportSeller=()=>{ if(sellerId!==null)setReportOpen(true); };
  const submitReportSeller=async(reason,details)=>{
    if(blockRef.current||sellerId===null)throw new Error("report_unavailable");
    blockRef.current=true;
    try{
      await callApi(()=>api.post("/reports",{target_type:"user",target_id:sellerId,reason,details}));
      safeAlert(t("تم استلام بلاغك"));
      return true;
    }catch(e){
      safeAlert(t("خطأ"),t("تعذر إرسال البلاغ"));
      throw e;
    }finally{blockRef.current=false;}
  };
  const toggleBlock=async()=>{
    if(blockRef.current||sellerId===null)return false;
    blockRef.current=true;
    try{
      if(blocked){
        await callApi(()=>api.delete(`/blocks/${sellerId}`));
        setBlocked(false);
        safeAlert(t("تم إلغاء حظر المستخدم"));
      }else{
        await callApi(()=>api.post(`/blocks/${sellerId}`));
        setBlocked(true);
        safeAlert(t("تم الحظر"));
      }
      return true;
    }catch(_){
      safeAlert(t("خطأ"),blocked?t("تعذر إلغاء الحظر"):t("تعذر الحظر"));
      return false;
    }finally{blockRef.current=false;}
  };
  const openOptions=()=>{safeAlert(optionsText,"",[
    {text:t("الإبلاغ"),onPress:reportSeller},
    {text:blocked?t("إلغاء حظر المستخدم"):t("حظر"),style:blocked?"default":"destructive",onPress:toggleBlock},
    {text:cancelText,style:"cancel"},
  ]);};
  if (loading && !seller) return <View style={s.center} testID="seller-profile-screen"><ActivityIndicator color={themeColors.primary} /></View>;
  if (!seller && loadState === "not_found") return <View style={s.center} testID="seller-not-found"><Text style={{
      color: themeColors.text
    }}>{t("البائع غير موجود")}</Text></View>;
  if (!seller) return <View style={s.center} testID="seller-load-error">
      <Text style={{ color: themeColors.text }}>{t("تعذر تحميل ملف البائع")}</Text>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={retryText} onPress={load} testID="seller-retry" style={[s.actionBtn, { marginTop: 14 }]}>
        <Text style={s.actionText}>{retryText}</Text>
      </TouchableOpacity>
    </View>;
  return <ScrollView style={[s.wrap, { backgroundColor: palette.bg }]} testID="seller-profile-screen">
            <ReportDialogMobile visible={reportOpenRaw===true}
              contextPreview={seller.store_name || seller.name || ""}
              title={t("الإبلاغ عن المستخدم")} initialReason="scam"
              onClose={()=>setReportOpen(false)} onSubmit={submitReportSeller} />
            <View style={[s.header, { paddingTop: 18 }]}>
                <View style={s.avatar}>{(seller.store_logo || seller.avatar_url) ? <Image source={{ uri: safeThumb(seller.store_logo || seller.avatar_url) }} style={{ width: 80, height: 80, borderRadius: 40 }} accessibilityLabel={seller.store_name || seller.name || ""} /> : <Text style={s.avatarText}>{seller.name?.[0] || "U"}</Text>}</View>
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text accessibilityRole="header" style={s.name}>{seller.store_name || seller.name}</Text>{seller.verified ? <BadgeCheck size={20} color={palette.success} accessibilityLabel={t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")} testID="seller-verified-badge" /> : null}</View>
                {blocked && <Text accessibilityRole="alert" style={[s.muted, { color: palette.danger, fontWeight: "800" }]} testID="seller-blocked-status">{t("هذا المستخدم محظور")}</Text>}
                {(seller.store_description || seller.bio) ? <Text style={s.bio}>{seller.store_description || seller.bio}</Text> : null}
                {(() => { const { rows, note } = storeHoursRows(seller.business_hours); const openNow = isStoreOpenNow(seller.business_hours); if (!rows.length && !note) return null; return (
                  <View testID="seller-business-hours" style={{ alignItems: "center", marginTop: 6 }}>
                    <Text style={[s.muted, { fontWeight: "800", color: themeColors.text }]}>{t("ساعات العمل")}{openNow !== null ? <Text testID="seller-open-now" style={{ color: openNow ? palette.success : palette.danger }}>{` · ${openNow ? t("مفتوح الآن") : t("مغلق")}`}</Text> : null}</Text>
                    {rows.map((row) => <Text key={row.key} testID={`seller-hours-${row.key}`} style={s.muted}>{t(row.label)}: {row.closed ? t("مغلق") : `${row.open} – ${row.close}`}</Text>)}
                    {note ? <Text style={s.muted}>{note}</Text> : null}
                  </View>); })()}
                {seller.store_slug ? <Text style={s.muted}>{seller.store_slug}</Text> : null}
                {(seller.city || seller.created_year) ? <Text style={s.muted}>{[seller.city, seller.created_year ? `${t("عضو منذ")} ${seller.created_year}` : null].filter(Boolean).join(" · ")}</Text> : null}
                {seller.verified ? <Text style={[s.muted, { color: palette.success, fontWeight: "800" }]}>{t("حساب موثّق الهوية — لا يعني ضمانًا من المنصة")}</Text> : null}
                <View style={s.stats}>
                    <View style={s.stat}><Text style={s.statNum}>{seller.rating_avg || "—"}</Text><View style={{ flexDirection: "row", alignItems: "center", gap: 3 }}><Star size={16} color={themeColors.textMuted} /><Text style={s.statLbl}>{t("التقييم")}</Text></View></View>
                    <View style={s.stat}><Text style={s.statNum}>{seller.rating_count || 0}</Text><Text style={s.statLbl}>{t("تقييمات")}</Text></View>
                    <View style={s.stat}><Text style={s.statNum}>{seller.followers ?? "—"}</Text><Text style={s.statLbl}>{t("متابعون")}</Text></View>
                    <View style={s.stat}><Text style={s.statNum}>{storeTotal || listings.length}</Text><Text style={s.statLbl}>{t("إعلانات")}</Text></View>
                </View>
                {(!user || userId !== sellerId) && <View style={s.actionRow}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={followText} accessibilityState={{selected:following}} onPress={toggleFollow} style={[s.actionBtn, following && s.actionBtnActive]} testID="mobile-follow-btn">
                            <Text style={[s.actionText, following && s.actionTextActive]}>{followText}</Text>
                        </TouchableOpacity>
                        {listings.length>0&&<TouchableOpacity accessibilityRole="button" accessibilityLabel={rateText} onPress={openRate} style={[s.actionBtn, { flexDirection: "row", alignItems: "center", gap: 5 }]} testID="mobile-rate-btn">
                            <Star size={18} color={themeColors.text} /><Text style={s.actionText}>{rateText}</Text>
                        </TouchableOpacity>}
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مراسلة البائع")} onPress={chatSeller} style={[s.actionBtn, {
          backgroundColor: themeColors.primary
        }]} testID="mobile-chat-seller-btn">
                            <MessageCircle size={20} color={themeColors.primaryFg} />
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={optionsText} onPress={openOptions} style={s.actionBtn} testID="mobile-seller-more">
                            <Text style={s.actionText}>⋮</Text>
                        </TouchableOpacity>
                    </View>}
            </View>

            <View style={s.actionRow}>
                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t("مشاركة / نسخ الرابط")} testID="store-share-btn"
                            onPress={()=>{
                              const slug=seller.store_slug;
                              // Canonical store form is /{cc}/store/{slug}
                              // (sitemap + web share); bare /store was the
                              // only share surface still emitting it.
                              const cc=/^(SA|AE|KW|QA|BH|OM|EG)$/.test(seller.country_code||"")?seller.country_code.toLowerCase():null;
                              const url=slug?`${SITE_URL}${cc?`/${cc}`:""}/store/${encodeURIComponent(slug)}`:`${SITE_URL}/seller/${sellerId}`;
                              tryCall(()=>Share.share({message:url,url}),undefined);
                            }} style={s.actionBtn}>
                            <Text style={s.actionText}>{t("مشاركة / نسخ الرابط")}</Text>
                        </TouchableOpacity>
                    </View>
            {seller.verification.levels.length > 0 && (
              <View>
                <Text style={s.sectionTitle}>{t("مستويات توثيق البائع")}</Text>
                {seller.verification.levels.map(level => (
                  <Text key={level.key} style={s.muted}>
                    {t(safeLabel(VERIFICATION_LEVEL_LABELS, level.key) || level.key)}
                    {": "}
                    {t(safeLabel(VERIFICATION_STATUS_LABELS, level.status) || level.status)}
                    {level.key === "licence" && level.number_masked ? ` ${level.number_masked}` : ""}
                  </Text>
                ))}
                {seller.seriousness.available && (
                  <Text style={s.muted}>
                    {t("سجل الجدية")}: {seller.seriousness.score}/100
                    {" · "}
                    {t(safeLabel(SERIOUSNESS_LEVEL_LABELS, seller.seriousness.level) || "")}
                  </Text>
                )}
              </View>
            )}
            <Text style={s.sectionTitle}>{t("إعلانات البائع")}</Text>
            <View style={{ flexDirection: "row", gap: 8, paddingHorizontal: 12, marginBottom: 8 }} testID="seller-store-search">
                <TextInput value={storeQuery} onChangeText={(v)=>setStoreQuery(str(v,100))}
                    placeholder={t("ابحث في إعلانات هذا البائع")} placeholderTextColor={themeColors.textMuted}
                    accessibilityLabel={t("ابحث في إعلانات هذا البائع")} maxLength={100}
                    returnKeyType="search" onSubmitEditing={submitStoreSearch}
                    style={[s.input, { flex: 1, marginBottom: 0 }]} testID="seller-store-search-input" />
                <Pressable accessibilityRole="button" accessibilityLabel={t("بحث")}
                    accessibilityState={{disabled:searching,busy:searching}} disabled={searching}
                    onPress={submitStoreSearch} testID="seller-store-search-submit"
                    style={({ pressed }) => [s.actionBtn, { justifyContent: "center", backgroundColor: themeColors.primary }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={[s.actionText, { color: themeColors.primaryFg }]}>{searching?t("جاري التحميل..."):t("بحث")}</Text>
                </Pressable>
                {(appliedQuery||facetCategory)?<Pressable accessibilityRole="button" accessibilityLabel={t("مسح البحث")}
                    onPress={clearStoreSearch} testID="seller-store-search-clear"
                    style={({ pressed }) => [s.actionBtn, { justifyContent: "center" }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={s.actionText}>{t("مسح البحث")}</Text>
                </Pressable>:null}
            </View>
            {facets.length>0&&<ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 12, marginBottom: 8 }}
                testID="seller-store-facets">
                <Pressable accessibilityRole="button" accessibilityLabel={t("كل الفئات")}
                    accessibilityState={{selected:!facetCategory}} onPress={()=>pickFacet("")}
                    testID="seller-facet-all"
                    style={({ pressed }) => [s.actionBtn, !facetCategory&&{ backgroundColor: themeColors.primary }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={[s.actionText, !facetCategory&&{ color: themeColors.primaryFg }]}>{t("كل الفئات")} ({facets.reduce((n,f)=>n+f.count,0)})</Text>
                </Pressable>
                {facets.map((f)=><Pressable key={f.category_id} accessibilityRole="button"
                    accessibilityLabel={str(catNames[f.category_id],200)||f.category_id}
                    accessibilityState={{selected:facetCategory===f.category_id}}
                    onPress={()=>pickFacet(f.category_id)} testID={`seller-facet-${f.category_id}`}
                    style={({ pressed }) => [s.actionBtn, facetCategory===f.category_id&&{ backgroundColor: themeColors.primary }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={[s.actionText, facetCategory===f.category_id&&{ color: themeColors.primaryFg }]}>{str(catNames[f.category_id],200)||f.category_id} ({f.count})</Text>
                </Pressable>)}
            </ScrollView>}
            <ScrollView horizontal showsHorizontalScrollIndicator={false}
                contentContainerStyle={{ gap: 8, paddingHorizontal: 12, marginBottom: 8 }}
                testID="seller-store-sort">
                {[["newest",t("الأحدث")],["oldest",t("الأقدم")],
                  ["price_asc",t("الأقل سعرًا")],["price_desc",t("الأعلى سعرًا")],
                  ["views",t("الأكثر مشاهدة")]].map(([key,label])=>
                <Pressable key={key} accessibilityRole="button"
                    accessibilityLabel={label}
                    accessibilityState={{selected:catalogSort===key}}
                    onPress={()=>pickSort(key)} testID={`seller-sort-${key}`}
                    style={({ pressed }) => [s.actionBtn, catalogSort===key&&{ backgroundColor: themeColors.primary }, pressed && { opacity: stateTokens.pressedOpacity }]}>
                    <Text style={[s.actionText, catalogSort===key&&{ color: themeColors.primaryFg }]}>{label}</Text>
                </Pressable>)}
            </ScrollView>
            <FlatList data={listings} keyExtractor={item => String(item.id)} numColumns={2} scrollEnabled={false} contentContainerStyle={{
      paddingHorizontal: 8
    }} renderItem={({
      item
    }) => <View style={{
      flex: 1,
      padding: 4
    }}>
                        <ListingCard listing={item} />
                    </View>} ListEmptyComponent={<Text style={s.muted} testID="seller-store-empty">{(appliedQuery||facetCategory)?t("لا نتائج مطابقة"):t("لا توجد بيانات")}</Text>} />
            {listings.length < listingTotal && <TouchableOpacity accessibilityRole="button" accessibilityLabel={moreText} accessibilityState={{disabled:loadingMore,busy:loadingMore}} onPress={loadMoreListings} disabled={loadingMore} testID="seller-listings-more" style={[s.actionBtn, { alignSelf: "center", marginTop: 8 }]}><Text style={s.actionText}>{loadingMore ? loadingMoreText : `${moreText} (${listings.length} / ${listingTotal})`}</Text></TouchableOpacity>}

            <Text style={s.sectionTitle}>{t("التقييمات")}{ratingAgg.average!==null&&ratingAgg.average!==undefined?` ${ratingAgg.average} (${ratingAgg.count||0})`:""}</Text>
            {ratings.length === 0 ? <Text style={s.muted}>{t("لا توجد تقييمات بعد")}</Text> : ratings.map(r => <View key={r.id} style={s.ratingItem}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}><Text style={s.ratingAuthor}>{r.buyer?.display_name || t("مستخدم")}</Text><View style={{ flexDirection: "row", gap: 1 }} accessibilityRole="image" accessibilityLabel={`${r.stars}/5`}>{Array.from({ length: Math.max(0, Math.min(5, r.stars || 0)) }).map((_, i) => <Star key={i} size={16} color={themeColors.warning} fill={themeColors.warning} />)}</View></View>
                        {r.body ? <Text style={s.ratingComment}>{r.body}</Text> : null}
                    </View>)}

            {ratings.length < ratingsTotal && <TouchableOpacity accessibilityRole="button" accessibilityLabel={moreText} accessibilityState={{disabled:ratingsBusy,busy:ratingsBusy}} onPress={loadMoreRatings} disabled={ratingsBusy} testID="seller-ratings-more" style={[s.actionBtn, { alignSelf: "center", marginTop: 8 }]}><Text style={s.actionText}>{ratingsBusy ? loadingMoreText : `${moreText} (${ratings.length} / ${ratingsTotal})`}</Text></TouchableOpacity>}
            {followersTotal > 0 && (<View testID="seller-followers">
                <Text style={s.sectionTitle}>{t("متابعون")} ({followersTotal})</Text>
                <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, paddingHorizontal: 12 }}>
                    {followersList.map((f)=>{const fo=asObj(f)||{};const fid=idVal(safeGet(fo,"id"));const fname=str(safeGet(fo,"name"),200)||t("مستخدم");return fid===null?null:(<Pressable key={String(fid)} accessibilityRole="button" accessibilityLabel={fname} testID={`seller-follower-${fid}`} onPress={()=>safeNav(navigation,"SellerProfile",{sellerId:fid})} style={({ pressed }) => [s.actionBtn, pressed && { opacity: stateTokens.pressedOpacity }]}><Text style={s.actionText}>{fname}</Text></Pressable>);})}
                </View>
                {followersList.length < followersTotal && <TouchableOpacity accessibilityRole="button" accessibilityLabel={moreText} accessibilityState={{disabled:followersBusy,busy:followersBusy}} onPress={loadMoreFollowers} disabled={followersBusy} testID="seller-followers-more" style={[s.actionBtn, { alignSelf: "center", marginTop: 8 }]}><Text style={s.actionText}>{followersBusy ? loadingMoreText : `${moreText} (${followersList.length} / ${followersTotal})`}</Text></TouchableOpacity>}
            </View>)}
            <Modal visible={showRate} transparent animationType="fade" onRequestClose={closeRate}>
                <KeyboardAvoidingView behavior={platformOS === "ios" ? "padding" : undefined} style={s.modalBg}>
                    <Pressable accessibilityRole="button" accessibilityLabel={t("إغلاق")} onPress={closeRate} style={{ position: "absolute", top: 0, bottom: 0, start: 0, end: 0 }} />
                    <View style={s.modalCard}>
                        <Text style={s.modalTitle}>{t("قيّم البائع")}</Text>
                        {listings.slice(0,rateShown).map(it=><TouchableOpacity key={String(it.id)} accessibilityRole="button" accessibilityState={{selected:String(rateListingId)===String(it.id)}} onPress={()=>setRateListing(it.id)} testID={`mobile-rating-listing-${it.id}`} style={{minHeight:48,justifyContent:"center",paddingHorizontal:12,borderRadius:12,marginBottom:6,backgroundColor:String(rateListingId)===String(it.id)?themeColors.primary:themeColors.surfaceElevated}}><Text numberOfLines={1} style={{color:String(rateListingId)===String(it.id)?themeColors.primaryFg:themeColors.text,fontWeight:"800"}}>{it.title||String(it.id)}</Text></TouchableOpacity>)}
                        {listings.length>rateShown&&<TouchableOpacity accessibilityRole="button" accessibilityLabel={moreText} onPress={()=>setRateShown(rateShown+10)} testID="mobile-rating-listings-more" style={{minHeight:44,justifyContent:"center",alignItems:"center"}}><Text style={{color:themeColors.primary,fontWeight:"800"}}>{moreText} ({rateShown} / {listings.length})</Text></TouchableOpacity>}
                        <View style={s.starsRow}>
                            {[1, 2, 3, 4, 5].map(n => <TouchableOpacity accessibilityRole="button" accessibilityLabel={String(n)} accessibilityState={{selected:n===stars}} key={n} onPress={() => onStarsChange(n)} style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center" }}>
                                    <Star size={28} color={n <= stars ? themeColors.warning : themeColors.textMuted} fill={n <= stars ? themeColors.warning : "transparent"} />
                                </TouchableOpacity>)}
                        </View>
                        <TextInput accessibilityLabel={commentPlaceholder} value={comment} onChangeText={onCommentChange} placeholder={commentPlaceholder} placeholderTextColor={themeColors.textMuted} multiline style={s.input} testID="mobile-rating-comment" />
                        <View style={{
            flexDirection: "row",
            gap: 8
          }}>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={cancelText} onPress={closeRate} style={[s.modalBtn, {
              backgroundColor: themeColors.surfaceElevated
            }]}>
                                <Text style={{
                color: themeColors.text,
                fontWeight: "800"
              }}>{t("إلغاء")}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={sendText} onPress={submitRating} style={[s.modalBtn, {
              backgroundColor: themeColors.primary
            }]} testID="mobile-rating-submit">
                                <Text style={{
                color: themeColors.primaryFg,
                fontWeight: "900"
              }}>{sendText}</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </KeyboardAvoidingView>
            </Modal>
        </ScrollView>;
}
const makeStyles_s = (palette) => StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: themeColors.bg
  },
  center: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center"
  },
  muted: {
    color: themeColors.textMuted,
    textAlign: "center",
    padding: 16
  },
  header: {
    padding: 18,
    alignItems: "center",
    backgroundColor: themeColors.surface,
    borderBottomWidth: 1,
    borderBottomColor: themeColors.border
  },
  avatar: {
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: themeColors.primary,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 8
  },
  avatarText: {
    color: themeColors.primaryFg,
    fontSize: 32,
    fontWeight: "900"
  },
  name: {
    color: themeColors.text,
    fontSize: 18,
    fontWeight: "900",
    marginTop: 4
  },
  bio: {
    color: themeColors.textMuted,
    fontSize: 14,
    marginTop: 6,
    textAlign: "center",
    paddingHorizontal: 12
  },
  stats: {
    flexDirection: "row",
    marginTop: 12,
    gap: 16
  },
  stat: {
    alignItems: "center"
  },
  statNum: {
    color: themeColors.text,
    fontSize: 16,
    fontWeight: "900"
  },
  statLbl: {
    color: themeColors.textMuted,
    fontSize: 12
  },
  actionRow: {
    flexDirection: "row",
    marginTop: 14,
    gap: 8
  },
  actionBtn: { minHeight: 44, justifyContent: "center",
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: themeRadius.md,
    borderWidth: 1,
    borderColor: themeColors.border,
    backgroundColor: themeColors.surfaceElevated
  },
  actionBtnActive: {
    backgroundColor: themeColors.success,
    borderColor: themeColors.success
  },
  actionText: {
    color: themeColors.text,
    fontWeight: "800"
  },
  actionTextActive: {
    color: palette.onMedia
  },
  sectionTitle: {
    color: themeColors.text,
    fontSize: 16,
    fontWeight: "900",
    margin: 12,
    marginTop: 18
  },
  ratingItem: {
    backgroundColor: themeColors.surface,
    marginHorizontal: 12,
    marginBottom: 8,
    padding: 12,
    borderRadius: themeRadius.md,
    borderWidth: 1,
    borderColor: themeColors.border
  },
  ratingAuthor: {
    color: themeColors.text,
    fontWeight: "800",
    marginBottom: 4
  },
  ratingComment: {
    color: themeColors.textMuted,
    fontSize: 14
  },
  modalBg: {
    flex: 1,
    backgroundColor: palette.mediaOverlay,
    justifyContent: "center",
    padding: 24
  },
  modalCard: {
    backgroundColor: themeColors.surface,
    borderRadius: themeRadius.lg,
    padding: 18
  },
  modalTitle: {
    color: themeColors.text,
    fontSize: 18,
    fontWeight: "900",
    textAlign: "center",
    marginBottom: 14
  },
  starsRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 6,
    marginBottom: 14
  },
  star: {
    fontSize: 36,
    color: themeColors.textMuted
  },
  starActive: {
    color: palette.warning
  },
  input: {
    borderWidth: 1,
    borderColor: themeColors.border,
    borderRadius: themeRadius.md,
    padding: 10,
    marginBottom: 14,
    minHeight: 60,
    color: themeColors.text,
    textAlign: "auto",
    textAlignVertical: "top"
  },
  modalBtn: {
    flex: 1,
    padding: 12,
    borderRadius: themeRadius.md,
    alignItems: "center"
  }
});