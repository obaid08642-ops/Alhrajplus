// Phase 6 notifications (30 plan routes).
// Rules: country isolation on every surface (foreign rows = 404), marketing/
// broadcast/digest caps 2/day + 5/week per user (transactional chat/call/
// offer exempt), preferences + mutes honored, dedupe_key idempotency,
// push transport honest: web-push VAPID with RFC 8291 aes128gcm
// encrypted payload when the subscription keys are stored (empty-payload
// ping fallback for legacy keyless subscriptions) and Expo push; unconfigured => configured:false / 503,
// never fake sent. Templates built-in in 6 locales, admin overrides per
// country. Quiet hours (country-local) defer push transport only — the
// inbox row still lands — and a cron flush sends after quiet ends
// (priority 'high' bypasses). Broadcast/digest fan-out is a durable D1
// job table drained in bounded chunks by the shaary-jobs queue
// consumer (queue-consumer.ts) with the 1-minute Cron Trigger as the
// fallback drain, so chunk
// size + per-job audience cap below are the free-tier guardrails.
// ChatDO calls pushChatMessage() after a stored send (best-effort).
import type { Env } from './env.ts';
import { jsonNoStore, errorJson, methodNotAllowed } from './http.ts';
import { requireActor, isActor, type Actor } from './listings-routes.ts';
import { dbForCountry, isSupportedCountry } from './logic.mjs';
import { PRICE_DROP_DIGEST_TEMPLATES } from './price-drop-digest.mjs';
import { enqueueJobWake } from './queue-messages.ts';

type Row = Record<string, unknown>;
const DAY = 86_400_000;
export const LOCALES = ['ar', 'en', 'ur', 'hi', 'bn', 'fr'] as const;
export const CAPPED_CATEGORIES = ['marketing', 'broadcast', 'digest', 'promo'];
export const CAP_PER_DAY = 2;
export const CAP_PER_WEEK = 5;
// Broadcast/digest fan-out bounds (free tier, no Queues binding yet):
// at most BROADCAST_CHUNK_SIZE recipients are processed per invocation
// (inline first chunk on the admin request, then one chunk per
// 1-minute cron tick), and one job never exceeds BROADCAST_MAX_AUDIENCE
// recipients. Worst case a max job is 100 chunks (~100 cron minutes)
// and ~3 D1 writes per recipient (notification + inbox delivery +
// push delivery) = ~15k writes, inside the D1 free 100k writes/day
// documented in docs/country-isolation-scale.md. Push fetches remain
// bounded per user by the 20-subscription cap in pushToUser; a real
// Queues binding (owner step) is the upgrade path past these bounds.
export const BROADCAST_CHUNK_SIZE = 50;
export const BROADCAST_MAX_AUDIENCE = 5000;
export const DEFERRED_PUSH_FLUSH_LIMIT = 25;
// Web-push endpoints are fetched server-side with a VAPID JWT, so an
// arbitrary https URL is an SSRF/abuse relay (internal metadata hosts,
// userinfo/port tricks, redirect chains). Only the real browser push
// services may be stored or fetched; everything else fails closed.
// Unsubscribe is exempt (it only deletes the caller's own row, so a
// legacy bad endpoint can always be removed).
const WEB_PUSH_HOSTS = new Set([
  'fcm.googleapis.com', // Chrome / Chromium
  'updates.push.services.mozilla.com', // Firefox autopush
  'web.push.apple.com', // Safari
]);
export function isAllowedWebPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string' || endpoint.length === 0 || endpoint.length > 2048) return false;
  if (/[\s\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\\]/.test(endpoint)) return false;
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash) return false;
  if (url.port !== '' && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (WEB_PUSH_HOSTS.has(host) || host.endsWith('.notify.windows.com')) return true; // Edge/WNS
  // RFC 2606 reserved TLDs never resolve to a real host (test fixtures).
  return host.endsWith('.example') || host.endsWith('.invalid') || host.endsWith('.test');
}
// Country-local time zones for quiet hours / digest day keys. Quiet
// hours are stored as local hours (0-23); there is no per-user zone.
export const COUNTRY_TIME_ZONES: Record<string, string> = {
  EG: 'Africa/Cairo', SA: 'Asia/Riyadh', AE: 'Asia/Dubai',
  KW: 'Asia/Kuwait', QA: 'Asia/Qatar', BH: 'Asia/Bahrain', OM: 'Asia/Muscat',
};
function tzFor(country: unknown): string {
  return typeof country === 'string' &&
    Object.prototype.hasOwnProperty.call(COUNTRY_TIME_ZONES, country)
    ? COUNTRY_TIME_ZONES[country]! : 'UTC';
}
function safeNow(now: unknown): number {
  return typeof now === 'number' && Number.isFinite(now) &&
    Math.abs(now) <= 8_640_000_000_000_000 ? now : Date.now();
}
export function localHour(country: string, now: number): number {
  const tz = tzFor(country); now = safeNow(now);
  const part = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date(now)).find((x) => x.type === 'hour');
  return Number(part?.value ?? 0) % 24;
}
export function localDayKey(country: string, now: number): string {
  const tz = tzFor(country); now = safeNow(now);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}
/** Quiet window [start, end) in country-local hours; wraps midnight
 *  (22 -> 7). start === end or either null = quiet hours disabled. */
export function isQuietHours(
  prefs: Row | null, country: string, now: number,
): boolean {
  if (!prefs) return false;
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) return false;
  const start = prefs.quiet_start; const end = prefs.quiet_end;
  if (typeof start !== 'number' || typeof end !== 'number' ||
    !Number.isInteger(start) || !Number.isInteger(end) ||
    start < 0 || start > 23 || end < 0 || end > 23 || start === end) return false;
  const hour = localHour(country, now);
  return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
}

// Built-in templates: key -> locale -> [title, body]. {param} substitution.
export const BUILTIN_TEMPLATES: Record<string, Record<string, [string, string]>> = {
  // Earned-only referral coins (2026-12-30): earn/spend/expiry.
  // {amount} is always passed by the ledger hooks in phase5-coins.
  coins_earned_referral: { ar: ['كسبت عملات دعوة', 'أضيفت {amount} عملة إلى رصيدك لأن دعوتك تأهلت — استخدمها لترقية إعلاناتك'], en: ['You earned invite coins', '{amount} coins were added because your invite qualified — use them to upgrade your listings'], ur: ['آپ نے دعوتی سکے کمائے', 'آپ کی دعوت اہل ہوئی، {amount} سکے شامل ہوئے — اپنے اشتہارات اپ گریڈ کریں'], hi: ['आपने आमंत्रण सिक्के कमाए', 'आपका आमंत्रण योग्य हुआ, {amount} सिक्के जुड़े — अपने विज्ञापन अपग्रेड करें'], bn: ['আপনি আমন্ত্রণ কয়েন পেয়েছেন', 'আপনার আমন্ত্রণ যোগ্য হয়েছে, {amount} কয়েন যোগ হয়েছে — আপনার বিজ্ঞাপন আপগ্রেড করুন'], fr: ['Vous avez gagné des pièces d’invitation', '{amount} pièces ajoutées car votre invitation est qualifiée — améliorez vos annonces'] },
  coins_spent_upgrade: { ar: ['تمت ترقية إعلانك', 'استخدمت {amount} عملة مكتسبة لترقية إعلانك'], en: ['Your listing was upgraded', 'You used {amount} earned coins to upgrade your listing'], ur: ['آپ کا اشتہار اپ گریڈ ہوا', 'آپ نے {amount} کمائے گئے سکے استعمال کیے'], hi: ['आपका विज्ञापन अपग्रेड हुआ', 'आपने {amount} कमाए सिक्के उपयोग किए'], bn: ['আপনার বিজ্ঞাপন আপগ্রেড হয়েছে', 'আপনি {amount} অর্জিত কয়েন ব্যবহার করেছেন'], fr: ['Votre annonce a été améliorée', 'Vous avez utilisé {amount} pièces gagnées'] },
  coins_expiring_soon: { ar: ['عملاتك تقترب من الانتهاء', 'لديك {amount} عملة ستنتهي قريبًا — استخدمها لترقية إعلاناتك قبل انتهائها'], en: ['Your coins expire soon', 'You have {amount} coins expiring soon — use them to upgrade your listings'], ur: ['آپ کے سکے جلد ختم ہوں گے', 'آپ کے پاس {amount} سکے ہیں جو جلد ختم ہوں گے'], hi: ['आपके सिक्के जल्द समाप्त होंगे', 'आपके पास {amount} सिक्के जल्द समाप्त होंगे'], bn: ['আপনার কয়েন শীঘ্রই শেষ হবে', 'আপনার {amount} কয়েন শীঘ্রই শেষ হবে'], fr: ['Vos pièces expirent bientôt', 'Vous avez {amount} pièces qui expirent bientôt'] },
  coins_expired: { ar: ['انتهت عملات', 'انتهت {amount} عملة من رصيدك لعدم استخدامها في الوقت المحدد'], en: ['Coins expired', '{amount} coins expired unused from your balance'], ur: ['سکے ختم ہو گئے', 'آپ کے {amount} سکے استعمال کے بغیر ختم ہو گئے'], hi: ['सिक्के समाप्त हुए', 'आपके {amount} सिक्के बिना उपयोग समाप्त हुए'], bn: ['কয়েন শেষ হয়েছে', 'আপনার {amount} কয়েন অব্যবহৃত শেষ হয়েছে'], fr: ['Pièces expirées', '{amount} pièces ont expiré sans être utilisées'] },
  coins_clawback: { ar: ['استُرجعت عملات دعوة', 'استُرجعت {amount} عملة من رصيدك لأن حسابًا دعوته حُظر أو حُذف بعد تأهله'], en: ['Invite coins taken back', '{amount} coins were taken back because an account you invited was banned or deleted after qualifying'], ur: ['دعوتی سکے واپس لیے گئے', '{amount} سکے واپس لیے گئے کیونکہ آپ کا مدعو اکاؤنٹ اہل ہونے کے بعد بند یا حذف ہوا'], hi: ['आमंत्रण कॉइन वापस लिए गए', '{amount} कॉइन वापस लिए गए क्योंकि आपका आमंत्रित खाता योग्य होने के बाद प्रतिबंधित या हटाया गया'], bn: ['আমন্ত্রণ কয়েন ফেরত নেওয়া হয়েছে', '{amount} কয়েন ফেরত নেওয়া হয়েছে কারণ আপনার আমন্ত্রিত অ্যাকাউন্ট যোগ্য হওয়ার পর নিষিদ্ধ বা মুছে ফেলা হয়েছে'], fr: ['Pièces d’invitation reprises', '{amount} pièces ont été reprises car un compte invité a été banni ou supprimé après sa qualification'] },
  coins_clawback_reversed: { ar: ['أُعيدت عملات الدعوة', 'أُعيدت {amount} عملة إلى رصيدك بعد رفع الحظر عن حساب دعوته'], en: ['Invite coins restored', '{amount} coins were restored after the invited account was unbanned'], ur: ['دعوتی سکے بحال ہوئے', '{amount} سکے بحال ہوئے کیونکہ مدعو اکاؤنٹ کی پابندی ختم ہوئی'], hi: ['आमंत्रण कॉइन बहाल हुए', '{amount} कॉइन बहाल हुए क्योंकि आमंत्रित खाते का प्रतिबंध हटा'], bn: ['আমন্ত্রণ কয়েন ফিরিয়ে দেওয়া হয়েছে', '{amount} কয়েন ফিরিয়ে দেওয়া হয়েছে কারণ আমন্ত্রিত অ্যাকাউন্টের নিষেধাজ্ঞা উঠেছে'], fr: ['Pièces d’invitation restaurées', '{amount} pièces ont été restaurées après la levée du bannissement du compte invité'] },
  referral_review_rejected: { ar: ['لم تُحتسب دعوة', 'راجعت الإدارة إحدى دعواتك ولم تُحتسب — لم يتأثر حسابك'], en: ['An invite was not counted', 'An invite was reviewed and not counted — your account is unaffected'], ur: ['ایک دعوت شمار نہیں ہوئی', 'ایک دعوت کا جائزہ لیا گیا اور شمار نہیں ہوئی'], hi: ['एक आमंत्रण नहीं गिना गया', 'एक आमंत्रण की समीक्षा हुई और नहीं गिना गया'], bn: ['একটি আমন্ত্রণ গণনা হয়নি', 'একটি আমন্ত্রণ পর্যালোচনা করে গণনা হয়নি'], fr: ['Une invitation non comptée', 'Une invitation a été examinée et non comptée'] },
  chat_message: { ar: ['رسالة جديدة', 'لديك رسالة جديدة'], en: ['New message', 'You have a new message'], ur: ['نیا پیغام', 'آپ کے پاس نیا پیغام ہے'], hi: ['नया संदेश', 'आपके पास नया संदेश है'], bn: ['নতুন বার্তা', 'আপনার নতুন বার্তা আছে'], fr: ['Nouveau message', 'Vous avez un nouveau message'] },
  incoming_call: { ar: ['مكالمة واردة', 'لديك مكالمة واردة الآن'], en: ['Incoming call', 'You have an incoming call now'], ur: ['آنے والی کال', 'آپ کو ابھی کال آ رہی ہے'], hi: ['आने वाली कॉल', 'आपको अभी कॉल आ रही है'], bn: ['ইনকামিং কল', 'আপনার এখন একটি কল আসছে'], fr: ['Appel entrant', 'Vous recevez un appel maintenant'] },
  call_cancelled: { ar: ['تم إلغاء المكالمة', 'أُلغيت المكالمة قبل الرد'], en: ['Call cancelled', 'The call was cancelled before it was answered'], ur: ['کال منسوخ ہو گئی', 'جواب سے پہلے کال منسوخ کر دی گئی'], hi: ['कॉल रद्द हुई', 'जवाब से पहले कॉल रद्द कर दी गई'], bn: ['কল বাতিল হয়েছে', 'উত্তরের আগেই কল বাতিল করা হয়েছে'], fr: ['Appel annulé', "L'appel a été annulé avant d'être décroché"] },
  missed_call: { ar: ['مكالمة فائتة', 'فاتتك مكالمة'], en: ['Missed call', 'You missed a call'], ur: ['مس کال', 'آپ کی کال مس ہو گئی'], hi: ['छूटी कॉल', 'आपकी कॉल छूट गई'], bn: ['মিসড কল', 'আপনার কল মিস হয়েছে'], fr: ['Appel manqué', 'Vous avez manqué un appel'] },
  // i18n-data: price_drop now has a real producer (price-drop-sweep.mjs)
  // passing {title}/{pct}; 6 locales.
  price_drop: { ar: ['انخفض سعر إعلان تتابعه', '«{title}» انخفض {pct}% — راجعه قبل أن يُباع'], en: ['Price drop on a watched listing', '“{title}” dropped {pct}% — check it before it sells'], ur: ['دیکھے گئے اشتہار کی قیمت کم ہوئی', '«{title}» کی قیمت {pct}% کم ہوئی — بکنے سے پہلے دیکھ لیں'], hi: ['देखे गए विज्ञापन की कीमत घटी', '“{title}” की कीमत {pct}% घटी — बिकने से पहले देखें'], bn: ['দেখা বিজ্ঞাপনের দাম কমেছে', '«{title}»-এর দাম {pct}% কমেছে — বিক্রি হওয়ার আগে দেখুন'], fr: ['Baisse de prix sur une annonce suivie', '« {title} » a baissé de {pct} % — consultez-la avant sa vente'] },
  // S15: buy-request match + follow new-listing (6 locales, {title}).
  buy_request_match: { ar: ['إعلان مطابق لطلب الشراء', 'ظهر إعلان يطابق طلبك: «{title}» — افتح طلبك لمراجعته'], en: ['Listing matches your buy request', 'A listing matches your request: “{title}” — open your request to review it'], ur: ['اشتہار آپ کی خریداری کی درخواست سے مماثل ہے', 'ایک اشتہار آپ کی درخواست سے مماثل ہے: «{title}» — جائزے کے لیے درخواست کھولیں'], hi: ['विज्ञापन आपके खरीद अनुरोध से मेल खाता है', 'एक विज्ञापन आपके अनुरोध से मेल खाता है: “{title}” — समीक्षा के लिए अनुरोध खोलें'], bn: ['বিজ্ঞাপন আপনার ক্রয়ের অনুরোধের সাথে মেলে', 'একটি বিজ্ঞাপন আপনার অনুরোধের সাথে মেলে: «{title}» — পর্যালোচনার জন্য অনুরোধ খুলুন'], fr: ['Annonce correspondant à votre demande', 'Une annonce correspond à votre demande : « {title} » — ouvrez votre demande pour la voir'] },
  follow_new_listing: { ar: ['إعلان جديد ممن تتابعه', 'نُشر إعلان جديد: «{title}» — افتحه لمراجعته'], en: ['New listing from who you follow', 'A new listing was posted: “{title}” — open it to review'], ur: ['آپ کے فالو کردہ سے نیا اشتہار', 'نیا اشتہار شائع ہوا: «{title}» — جائزے کے لیے کھولیں'], hi: ['आपके फ़ॉलो किए गए से नया विज्ञापन', 'नया विज्ञापन प्रकाशित हुआ: “{title}” — समीक्षा के लिए खोलें'], bn: ['আপনার অনুসরণ করা থেকে নতুন বিজ্ঞাপন', 'নতুন বিজ্ঞাপন প্রকাশিত হয়েছে: «{title}» — পর্যালোচনার জন্য খুলুন'], fr: ['Nouvelle annonce de vos suivis', 'Une nouvelle annonce a été publiée : « {title} » — ouvrez-la pour la voir'] },
  saved_search: { ar: ['نتائج جديدة', 'إعلانات جديدة لبحثك المحفوظ'], en: ['New matches', 'New listings for your saved search'], ur: ['نئے نتائج', 'آپ کی محفوظ تلاش کے نئے اشتہار'], hi: ['नए परिणाम', 'आपकी सहेजी खोज के नए विज्ञापन'], bn: ['নতুন ফলাফল', 'আপনার সংরক্ষিত অনুসন্ধানের নতুন বিজ্ঞাপন'], fr: ['Nouveaux résultats', 'Nouvelles annonces pour votre recherche'] },
  digest: { ar: ['ملخصك اليومي', 'جديد اليوم في منطقتك'], en: ['Your daily digest', 'New today in your area'], ur: ['آپ کا روزانہ خلاصہ', 'آج آپ کے علاقے میں نیا'], hi: ['आपका दैनिक सारांश', 'आज आपके क्षेत्र में नया'], bn: ['আপনার দৈনিক সারাংশ', 'আজ আপনার এলাকায় নতুন'], fr: ['Votre résumé quotidien', 'Nouveautés du jour près de chez vous'] },
  // i18n-data: 6-lang notification template table
  seller_demand: { ar: ['طلب بلا عرض في فئتك', 'بحث {count} مشترين عن «{term}» ولم يجدوا إعلانًا مطابقًا — انشر إعلانك ليصلوا إليك مباشرة'], en: ['Unmet demand in your category', '{count} buyers searched for “{term}” and found no matching listing — publish yours so they reach you directly'], ur: ['آپ کے زمرے میں غیر پوری طلب', '{count} خریداروں نے «{term}» تلاش کیا اور مماثل اشتہار نہ ملا — اپنا اشتہار شائع کریں تاکہ وہ براہ راست آپ تک پہنچیں'], hi: ['आपकी श्रेणी में अधूरी माँग', '{count} खरीदारों ने “{term}” खोजा और मिलता विज्ञापन नहीं मिला — अपना विज्ञापन प्रकाशित करें ताकि वे सीधे आप तक पहुँचें'], bn: ['আপনার বিভাগে অপূর্ণ চাহিদা', '{count} জন ক্রেতা «{term}» খুঁজেছেন কিন্তু মিল বিজ্ঞাপন পাননি — আপনার বিজ্ঞাপন প্রকাশ করুন যাতে তারা সরাসরি আপনার কাছে পৌঁছান'], fr: ['Demande non satisfaite dans votre catégorie', '{count} acheteurs ont cherché « {term} » sans trouver d’annonce correspondante — publiez la vôtre pour qu’ils vous joignent directement'] },
  price_alert: { ar: ['وصل السعر إلى هدفك', '«{title}» أصبح بسعر {new_price} — عند هدفك أو أقل'], en: ['Price reached your target', '“{title}” is now {new_price} — at or below your target'], ur: ['قیمت آپ کے ہدف تک پہنچ گئی', '«{title}» اب {new_price} ہے — آپ کے ہدف پر یا اس سے کم'], hi: ['कीमत आपके लक्ष्य तक पहुँची', '“{title}” अब {new_price} है — आपके लक्ष्य पर या उससे कम'], bn: ['দাম আপনার লক্ষ্যে পৌঁছেছে', '«{title}» এখন {new_price} — আপনার লক্ষ্যে বা তার নিচে'], fr: ['Le prix a atteint votre objectif', '« {title} » est à {new_price} — à votre objectif ou en dessous'] },
  price_drop_digest: PRICE_DROP_DIGEST_TEMPLATES,
  // i18n-data: verbatim backend notification_i18n.py
  // moderation_flagged (6 locales, {title}/{flags}).
  moderation_flagged: { ar: ["إعلان بانتظار المراجعة", "تم احتجاز إعلان «{title}» — السبب: {flags}"], en: ["Listing awaiting review", "Listing “{title}” was held — reason: {flags}"], ur: ["اشتہار جائزے کا منتظر ہے", "اشتہار «{title}» روک دیا گیا — وجہ: {flags}"], hi: ["विज्ञापन समीक्षा की प्रतीक्षा में है", "विज्ञापन “{title}” रोका गया — कारण: {flags}"], bn: ["বিজ্ঞাপন পর্যালোচনার অপেক্ষায়", "বিজ্ঞাপন “{title}” আটকানো হয়েছে — কারণ: {flags}"], fr: ["Annonce en attente de révision", "L'annonce « {title} » a été retenue — raison : {flags}"] },
  // i18n-data: verbatim backend notification_i18n.py
  // ai_moderation_flagged (6 locales, {score}/{categories}).
  ai_moderation_flagged: { ar: ["AI رصد إعلاناً مشتبهاً", "درجة الخطر {score}% — {categories}"], en: ["AI flagged a suspicious listing", "Risk score {score}% — {categories}"], ur: ["AI نے مشتبہ اشتہار پکڑا", "خطرے کا اسکور {score}% — {categories}"], hi: ["AI ने संदिग्ध विज्ञापन पकड़ा", "जोखिम स्कोर {score}% — {categories}"], bn: ["AI সন্দেহজনক বিজ্ঞাপন ধরেছে", "ঝুঁকির স্কোর {score}% — {categories}"], fr: ["L'IA a signalé une annonce suspecte", "Score de risque {score} % — {categories}"] },
  // i18n-data: 6-lang notification template table (listing expiry +
  // car-document expiry; {title}/{car}/{document}/{days} params).
  listing_expiring: { ar: ['إعلانك يقترب من الانتهاء', 'إعلان «{title}» سينتهي خلال ساعات — جدّده مجانًا ليبقى ظاهرًا للمشترين'], en: ['Your listing is about to expire', '“{title}” expires within hours — renew it free to stay visible to buyers'], ur: ['آپ کا اشتہار ختم ہونے والا ہے', '«{title}» چند گھنٹوں میں ختم ہو جائے گا — خریداروں کے لیے نظر آتے رہنے کے لیے مفت تجدید کریں'], hi: ['आपका विज्ञापन समाप्त होने वाला है', '“{title}” कुछ घंटों में समाप्त होगा — खरीदारों को दिखते रहने के लिए मुफ़्त नवीनीकरण करें'], bn: ['আপনার বিজ্ঞাপন শেষ হতে চলেছে', '«{title}» কয়েক ঘণ্টার মধ্যে শেষ হবে — ক্রেতাদের কাছে দৃশ্যমান থাকতে বিনামূল্যে নবায়ন করুন'], fr: ['Votre annonce va expirer', '« {title} » expire dans quelques heures — renouvelez-la gratuitement pour rester visible'] },
  listing_expired: { ar: ['انتهى إعلانك', 'انتهت مدة إعلان «{title}» وأصبح مخفيًا — جدّده مجانًا ليظهر من جديد'], en: ['Your listing expired', '“{title}” has expired and is hidden — renew it free to show it again'], ur: ['آپ کا اشتہار ختم ہو گیا', '«{title}» کی مدت ختم ہو گئی اور وہ چھپ گیا ہے — دوبارہ دکھانے کے لیے مفت تجدید کریں'], hi: ['आपका विज्ञापन समाप्त हो गया', '“{title}” समाप्त होकर छिप गया है — फिर दिखाने के लिए मुफ़्त नवीनीकरण करें'], bn: ['আপনার বিজ্ঞাপন শেষ হয়েছে', '«{title}» শেষ হয়ে লুকিয়ে গেছে — আবার দেখাতে বিনামূল্যে নবায়ন করুন'], fr: ['Votre annonce a expiré', '« {title} » a expiré et est masquée — renouvelez-la gratuitement pour la réafficher'] },
  car_document_expiring: { ar: ['وثيقة سيارة تقترب من الانتهاء', 'وثيقة {document} لسيارتك {car} تنتهي خلال {days} يوم'], en: ['Car document expiring soon', 'The {document} for your {car} expires in {days} days'], ur: ['گاڑی کی دستاویز ختم ہونے والی ہے', 'آپ کی {car} کی {document} {days} دن میں ختم ہو جائے گی'], hi: ['कार दस्तावेज़ समाप्त होने वाला है', 'आपकी {car} का {document} {days} दिनों में समाप्त होगा'], bn: ['গাড়ির নথি শেষ হতে চলেছে', 'আপনার {car}-এর {document} {days} দিনে শেষ হবে'], fr: ['Document auto bientôt expiré', 'Le document {document} de votre {car} expire dans {days} jours'] },
  car_document_expired: { ar: ['انتهت وثيقة سيارة', 'انتهت وثيقة {document} لسيارتك {car}'], en: ['Car document expired', 'The {document} for your {car} has expired'], ur: ['گاڑی کی دستاویز ختم ہو گئی', 'آپ کی {car} کی {document} ختم ہو گئی ہے'], hi: ['कार दस्तावेज़ समाप्त हो गया', 'आपकी {car} का {document} समाप्त हो गया है'], bn: ['গাড়ির নথি শেষ হয়েছে', 'আপনার {car}-এর {document} শেষ হয়েছে'], fr: ['Document auto expiré', 'Le document {document} de votre {car} a expiré'] },
  // i18n-data: 6-lang templates for every kind the offers/trade/
  // auction paths actually emit (phase4-offers, phase4-trade,
  // chat-engine auction_outbid). Before this table those rows fell
  // back to the generic text, so a buyer offer, a viewing request
  // and a deal confirmation all read "new notification". Bodies are
  // param-free on purpose: those emitters pass ids/amounts, not a
  // title, and a missing {param} would render as an empty gap.
  listing_offer: { ar: ['عرض سعر جديد', 'وصلك عرض سعر على إعلانك — افتح الإعلان لمراجعته والرد'], en: ['New price offer', 'You received a price offer on your listing — open it to review and reply'], ur: ['نئی قیمت کی پیشکش', 'آپ کے اشتہار پر قیمت کی پیشکش موصول ہوئی — جائزے اور جواب کے لیے کھولیں'], hi: ['नया मूल्य प्रस्ताव', 'आपके विज्ञापन पर मूल्य प्रस्ताव मिला — समीक्षा और जवाब के लिए खोलें'], bn: ['নতুন দামের প্রস্তাব', 'আপনার বিজ্ঞাপনে দামের প্রস্তাব এসেছে — দেখতে ও জবাব দিতে খুলুন'], fr: ['Nouvelle offre de prix', 'Vous avez reçu une offre de prix sur votre annonce — ouvrez-la pour répondre'] },
  listing_offer_update: { ar: ['تحديث على عرض السعر', 'تغيّرت حالة عرض السعر — افتح الإعلان لمعرفة التفاصيل'], en: ['Price offer update', 'The price offer status changed — open the listing for details'], ur: ['قیمت کی پیشکش میں تبدیلی', 'پیشکش کی حالت بدل گئی — تفصیلات کے لیے اشتہار کھولیں'], hi: ['मूल्य प्रस्ताव अपडेट', 'प्रस्ताव की स्थिति बदली — विवरण के लिए विज्ञापन खोलें'], bn: ['দামের প্রস্তাবে পরিবর্তন', 'প্রস্তাবের অবস্থা বদলেছে — বিবরণের জন্য বিজ্ঞাপন খুলুন'], fr: ['Mise à jour de l’offre', 'Le statut de l’offre de prix a changé — ouvrez l’annonce pour les détails'] },
  seller_offer: { ar: ['عرض من البائع', 'أرسل لك البائع سعرًا خاصًا — افتح الإعلان لمراجعته'], en: ['Offer from the seller', 'The seller sent you a special price — open the listing to review it'], ur: ['بیچنے والے کی پیشکش', 'بیچنے والے نے آپ کو خصوصی قیمت بھیجی — جائزے کے لیے اشتہار کھولیں'], hi: ['विक्रेता का प्रस्ताव', 'विक्रेता ने आपको विशेष मूल्य भेजा — समीक्षा के लिए विज्ञापन खोलें'], bn: ['বিক্রেতার প্রস্তাব', 'বিক্রেতা আপনাকে বিশেষ দাম পাঠিয়েছেন — দেখতে বিজ্ঞাপন খুলুন'], fr: ['Offre du vendeur', 'Le vendeur vous a envoyé un prix spécial — ouvrez l’annonce pour le voir'] },
  seller_offer_update: { ar: ['تحديث على عرض البائع', 'تغيّرت حالة عرض البائع — افتح الإعلان لمعرفة التفاصيل'], en: ['Seller offer update', 'The seller offer status changed — open the listing for details'], ur: ['بیچنے والے کی پیشکش میں تبدیلی', 'پیشکش کی حالت بدل گئی — تفصیلات کے لیے اشتہار کھولیں'], hi: ['विक्रेता प्रस्ताव अपडेट', 'प्रस्ताव की स्थिति बदली — विवरण के लिए विज्ञापन खोलें'], bn: ['বিক্রেতার প্রস্তাবে পরিবর্তন', 'প্রস্তাবের অবস্থা বদলেছে — বিবরণের জন্য বিজ্ঞাপন খুলুন'], fr: ['Mise à jour de l’offre du vendeur', 'Le statut de l’offre du vendeur a changé — ouvrez l’annonce pour les détails'] },
  follower_offer: { ar: ['خصم من بائع تتابعه', 'بائع تتابعه يعرض خصمًا لفترة محدودة — افتح الإعلان قبل انتهائه'], en: ['Discount from a seller you follow', 'A seller you follow is offering a limited-time discount — open the listing before it ends'], ur: ['آپ کے پسندیدہ بیچنے والے کی رعایت', 'محدود مدت کی رعایت دستیاب ہے — ختم ہونے سے پہلے اشتہار کھولیں'], hi: ['आपके अनुसरण किए विक्रेता की छूट', 'सीमित समय की छूट उपलब्ध है — समाप्त होने से पहले विज्ञापन खोलें'], bn: ['আপনার অনুসরণ করা বিক্রেতার ছাড়', 'সীমিত সময়ের ছাড় চলছে — শেষ হওয়ার আগে বিজ্ঞাপন খুলুন'], fr: ['Remise d’un vendeur suivi', 'Un vendeur que vous suivez propose une remise limitée — ouvrez l’annonce avant la fin'] },
  viewing: { ar: ['طلب معاينة', 'يوجد طلب معاينة أو تحديث عليه — افتح التفاصيل للرد'], en: ['Viewing request', 'There is a viewing request or an update on it — open the details to reply'], ur: ['معائنے کی درخواست', 'معائنے کی درخواست یا اس میں تبدیلی ہے — جواب کے لیے تفصیلات کھولیں'], hi: ['देखने का अनुरोध', 'देखने का अनुरोध या उसमें बदलाव है — जवाब के लिए विवरण खोलें'], bn: ['দেখার অনুরোধ', 'দেখার অনুরোধ বা তাতে পরিবর্তন আছে — জবাব দিতে বিবরণ খুলুন'], fr: ['Demande de visite', 'Une demande de visite ou sa mise à jour vous attend — ouvrez les détails pour répondre'] },
  deal_confirmation: { ar: ['تأكيد الصفقة المباشرة', 'يوجد تأكيد صفقة مباشرة بانتظارك أو تحديث عليه — راجعه قبل المقابلة'], en: ['Direct deal confirmation', 'A direct deal confirmation is waiting for you or was updated — review it before meeting'], ur: ['براہ راست سودے کی تصدیق', 'براہ راست سودے کی تصدیق آپ کی منتظر ہے یا بدل گئی — ملاقات سے پہلے جائزہ لیں'], hi: ['सीधे सौदे की पुष्टि', 'सीधे सौदे की पुष्टि आपकी प्रतीक्षा में है या बदली — मिलने से पहले समीक्षा करें'], bn: ['সরাসরি চুক্তির নিশ্চয়তা', 'সরাসরি চুক্তির নিশ্চয়তা আপনার অপেক্ষায় বা বদলেছে — দেখা করার আগে যাচাই করুন'], fr: ['Confirmation d’accord direct', 'Une confirmation d’accord direct vous attend ou a changé — vérifiez-la avant la rencontre'] },
  delivery_pin: { ar: ['رمز تأكيد الاستلام', 'تمت مشاركة رمز تأكيد الاستلام — قابل الطرف الآخر مباشرة ولا تشارك الرمز إلا عند الاستلام الفعلي'], en: ['Handover confirmation code', 'A handover confirmation code was shared — meet the other party directly and only share the code at actual handover'], ur: ['حوالگی کی تصدیق کا کوڈ', 'تصدیقی کوڈ شیئر ہوا — براہ راست ملیں اور کوڈ صرف اصل حوالگی پر بتائیں'], hi: ['सुपुर्दगी पुष्टि कोड', 'पुष्टि कोड साझा हुआ — सीधे मिलें और कोड केवल वास्तविक सुपुर्दगी पर बताएं'], bn: ['হস্তান্তর নিশ্চয়তার কোড', 'নিশ্চয়তার কোড শেয়ার হয়েছে — সরাসরি দেখা করুন এবং কোড শুধু প্রকৃত হস্তান্তরে জানান'], fr: ['Code de confirmation de remise', 'Un code de confirmation a été partagé — rencontrez l’autre partie directement et ne donnez le code qu’à la remise réelle'] },
  delivery_confirmed: { ar: ['تم تأكيد الاستلام', 'أكّد الطرف الآخر استلام الصفقة المباشرة'], en: ['Handover confirmed', 'The other party confirmed receiving the direct deal'], ur: ['حوالگی کی تصدیق ہو گئی', 'دوسرے فریق نے براہ راست سودا موصول ہونے کی تصدیق کی'], hi: ['सुपुर्दगी की पुष्टि हुई', 'दूसरे पक्ष ने सीधा सौदा मिलने की पुष्टि की'], bn: ['হস্তান্তর নিশ্চিত হয়েছে', 'অপর পক্ষ সরাসরি চুক্তি পাওয়ার নিশ্চয়তা দিয়েছেন'], fr: ['Remise confirmée', 'L’autre partie a confirmé la réception de l’accord direct'] },
  blind_rating_submitted: { ar: ['تقييم جديد بانتظارك', 'قيّمك الطرف الآخر — قيّمه بدورك ليظهر التقييمان معًا'], en: ['A rating is waiting for you', 'The other party rated you — rate them back so both ratings appear together'], ur: ['درجہ بندی آپ کی منتظر ہے', 'دوسرے فریق نے آپ کو درجہ دیا — آپ بھی درجہ دیں تاکہ دونوں ظاہر ہوں'], hi: ['एक रेटिंग आपकी प्रतीक्षा में है', 'दूसरे पक्ष ने आपको रेट किया — आप भी रेट करें ताकि दोनों एक साथ दिखें'], bn: ['একটি রেটিং আপনার অপেক্ষায়', 'অপর পক্ষ আপনাকে রেটিং দিয়েছেন — আপনিও দিন যাতে দুটোই একসাথে দেখায়'], fr: ['Une note vous attend', 'L’autre partie vous a noté — notez-la aussi pour que les deux notes paraissent ensemble'] },
  blind_rating_revealed: { ar: ['ظهر تقييم الصفقة', 'اكتمل تقييم الطرفين وظهر تقييم صفقتك المباشرة'], en: ['Deal rating revealed', 'Both sides rated and your direct deal rating is now visible'], ur: ['سودے کی درجہ بندی ظاہر ہو گئی', 'دونوں فریقوں نے درجہ دیا اور آپ کی درجہ بندی ظاہر ہو گئی'], hi: ['सौदे की रेटिंग दिखी', 'दोनों पक्षों ने रेट किया और आपकी रेटिंग अब दिख रही है'], bn: ['চুক্তির রেটিং প্রকাশিত', 'দুই পক্ষই রেটিং দিয়েছেন এবং আপনার রেটিং এখন দেখা যাচ্ছে'], fr: ['Note de l’accord révélée', 'Les deux parties ont noté et votre note est maintenant visible'] },
  deal_receipt: { ar: ['إيصال الصفقة المباشرة', 'يوجد إيصال صفقة مباشرة جديد أو تحديث عليه — افتحه للمراجعة'], en: ['Direct deal receipt', 'There is a new direct deal receipt or an update on it — open it to review'], ur: ['براہ راست سودے کی رسید', 'نئی رسید یا اس میں تبدیلی ہے — جائزے کے لیے کھولیں'], hi: ['सीधे सौदे की रसीद', 'नई रसीद या उसमें बदलाव है — समीक्षा के लिए खोलें'], bn: ['সরাসরি চুক্তির রসিদ', 'নতুন রসিদ বা তাতে পরিবর্তন আছে — দেখতে খুলুন'], fr: ['Reçu d’accord direct', 'Un nouveau reçu d’accord direct ou sa mise à jour vous attend — ouvrez-le'] },
  inspection_checklist: { ar: ['قائمة فحص المعاينة', 'يوجد تحديث على قائمة فحص المعاينة بينك وبين الطرف الآخر'], en: ['Viewing inspection checklist', 'There is an update on the inspection checklist between you and the other party'], ur: ['معائنے کی جانچ فہرست', 'آپ اور دوسرے فریق کے درمیان جانچ فہرست میں تبدیلی ہے'], hi: ['निरीक्षण चेकलिस्ट', 'आपके और दूसरे पक्ष के बीच निरीक्षण चेकलिस्ट में बदलाव है'], bn: ['পরিদর্শন চেকলিস্ট', 'আপনার ও অপর পক্ষের মধ্যে পরিদর্শন চেকলিস্টে পরিবর্তন আছে'], fr: ['Liste d’inspection de visite', 'La liste d’inspection entre vous et l’autre partie a été mise à jour'] },
  buy_request_response: { ar: ['رد على طلب الشراء', 'وصلك رد على طلب الشراء الذي نشرته — افتحه للمراجعة'], en: ['Reply to your buy request', 'You received a reply to the buy request you posted — open it to review'], ur: ['خریداری کی درخواست کا جواب', 'آپ کی خریداری کی درخواست کا جواب موصول ہوا — جائزے کے لیے کھولیں'], hi: ['खरीद अनुरोध का जवाब', 'आपके खरीद अनुरोध का जवाब मिला — समीक्षा के लिए खोलें'], bn: ['ক্রয়ের অনুরোধের জবাব', 'আপনার ক্রয়ের অনুরোধের জবাব এসেছে — দেখতে খুলুন'], fr: ['Réponse à votre demande d’achat', 'Vous avez reçu une réponse à votre demande d’achat — ouvrez-la'] },
  bundle_offer: { ar: ['عرض حزمة جديد', 'وصلك عرض على مجموعة إعلانات معًا — افتحه لمراجعته والرد'], en: ['New bundle offer', 'You received an offer for several listings together — open it to review and reply'], ur: ['بنڈل کی نئی پیشکش', 'کئی اشتہارات کے لیے اکٹھی پیشکش موصول ہوئی — جائزے اور جواب کے لیے کھولیں'], hi: ['नया बंडल प्रस्ताव', 'कई विज्ञापनों के लिए एक साथ प्रस्ताव मिला — समीक्षा और जवाब के लिए खोलें'], bn: ['নতুন বান্ডল প্রস্তাব', 'একসাথে কয়েকটি বিজ্ঞাপনের প্রস্তাব এসেছে — দেখতে ও জবাব দিতে খুলুন'], fr: ['Nouvelle offre groupée', 'Vous avez reçu une offre pour plusieurs annonces ensemble — ouvrez-la pour répondre'] },
  bundle_update: { ar: ['تحديث على عرض الحزمة', 'تغيّرت حالة عرض الحزمة — افتحه لمعرفة التفاصيل'], en: ['Bundle offer update', 'The bundle offer status changed — open it for details'], ur: ['بنڈل پیشکش میں تبدیلی', 'بنڈل پیشکش کی حالت بدل گئی — تفصیلات کے لیے کھولیں'], hi: ['बंडल प्रस्ताव अपडेट', 'बंडल प्रस्ताव की स्थिति बदली — विवरण के लिए खोलें'], bn: ['বান্ডল প্রস্তাবে পরিবর্তন', 'বান্ডল প্রস্তাবের অবস্থা বদলেছে — বিবরণের জন্য খুলুন'], fr: ['Mise à jour de l’offre groupée', 'Le statut de l’offre groupée a changé — ouvrez-la pour les détails'] },
  rental_update: { ar: ['تحديث على طلب الإيجار', 'تغيّرت حالة طلب الإيجار — افتحه لمعرفة التفاصيل'], en: ['Rental request update', 'The rental request status changed — open it for details'], ur: ['کرائے کی درخواست میں تبدیلی', 'کرائے کی درخواست کی حالت بدل گئی — تفصیلات کے لیے کھولیں'], hi: ['किराया अनुरोध अपडेट', 'किराया अनुरोध की स्थिति बदली — विवरण के लिए खोलें'], bn: ['ভাড়ার অনুরোধে পরিবর্তন', 'ভাড়ার অনুরোধের অবস্থা বদলেছে — বিবরণের জন্য খুলুন'], fr: ['Mise à jour de la demande de location', 'Le statut de la demande de location a changé — ouvrez-la pour les détails'] },
  reservation_update: { ar: ['تحديث على الحجز', 'تغيّرت حالة حجز الإعلان — افتحه لمعرفة التفاصيل'], en: ['Reservation update', 'The listing reservation status changed — open it for details'], ur: ['ریزرویشن میں تبدیلی', 'اشتہار کی ریزرویشن کی حالت بدل گئی — تفصیلات کے لیے کھولیں'], hi: ['आरक्षण अपडेट', 'विज्ञापन आरक्षण की स्थिति बदली — विवरण के लिए खोलें'], bn: ['সংরক্ষণে পরিবর্তন', 'বিজ্ঞাপন সংরক্ষণের অবস্থা বদলেছে — বিবরণের জন্য খুলুন'], fr: ['Mise à jour de la réservation', 'Le statut de la réservation de l’annonce a changé — ouvrez-la pour les détails'] },
  auction_outbid: { ar: ['تم تجاوز مزايدتك', 'زايد شخص آخر بسعر أعلى منك — افتح الإعلان إذا أردت المزايدة مجددًا'], en: ['You were outbid', 'Someone bid higher than you — open the listing if you want to bid again'], ur: ['آپ کی بولی سے آگے نکل گئے', 'کسی نے آپ سے زیادہ بولی لگائی — دوبارہ بولی کے لیے اشتہار کھولیں'], hi: ['आपकी बोली पीछे रह गई', 'किसी ने आपसे ऊंची बोली लगाई — फिर बोली के लिए विज्ञापन खोलें'], bn: ['আপনার বিড ছাড়িয়ে গেছে', 'কেউ আপনার চেয়ে বেশি বিড করেছেন — আবার বিড করতে বিজ্ঞাপন খুলুন'], fr: ['Vous avez été surenchéri', 'Quelqu’un a enchéri plus haut que vous — ouvrez l’annonce pour enchérir à nouveau'] },
  // i18n-data: 6-lang auction-end templates (winner/seller/buy-now).
  auction_won: { ar: ['فزت بالمزاد', 'انتهى المزاد وأنت صاحب أعلى مزايدة — تواصل مع البائع مباشرة لإتمام الصفقة'], en: ['You won the auction', 'The auction ended with your bid highest — contact the seller directly to complete the deal'], ur: ['آپ نیلامی جیت گئے', 'نیلامی ختم ہو گئی اور آپ کی بولی سب سے زیادہ ہے — سودا مکمل کرنے کے لیے بیچنے والے سے براہ راست رابطہ کریں'], hi: ['आप नीलामी जीत गए', 'नीलामी समाप्त हुई और आपकी बोली सबसे ऊंची है — सौदा पूरा करने के लिए विक्रेता से सीधे संपर्क करें'], bn: ['আপনি নিলাম জিতেছেন', 'নিলাম শেষ হয়েছে এবং আপনার বিড সর্বোচ্চ — চুক্তি সম্পন্ন করতে বিক্রেতার সাথে সরাসরি যোগাযোগ করুন'], fr: ['Vous avez gagné l’enchère', 'L’enchère est terminée avec votre offre la plus haute — contactez directement le vendeur pour conclure'] },
  auction_ended: { ar: ['انتهى مزاد إعلانك', 'انتهت مدة مزاد إعلانك — افتح الإعلان لمراجعة أعلى مزايدة والتواصل مع صاحبها مباشرة'], en: ['Your auction ended', 'Your listing auction has ended — open it to review the highest bid and contact the bidder directly'], ur: ['آپ کی نیلامی ختم ہو گئی', 'آپ کے اشتہار کی نیلامی ختم ہو گئی — سب سے زیادہ بولی دیکھنے اور بولی دہندہ سے براہ راست رابطے کے لیے کھولیں'], hi: ['आपकी नीलामी समाप्त हुई', 'आपके विज्ञापन की नीलामी समाप्त हुई — सबसे ऊंची बोली देखने और बोलीदाता से सीधे संपर्क के लिए खोलें'], bn: ['আপনার নিলাম শেষ হয়েছে', 'আপনার বিজ্ঞাপনের নিলাম শেষ হয়েছে — সর্বোচ্চ বিড দেখতে ও বিডদাতার সাথে সরাসরি যোগাযোগ করতে খুলুন'], fr: ['Votre enchère est terminée', 'L’enchère de votre annonce est terminée — ouvrez-la pour voir la plus haute offre et contacter directement l’enchérisseur'] },
  auction_cancelled: { ar: ['أُلغي المزاد', 'ألغى البائع المزاد قبل أي مزايدة'], en: ['Auction cancelled', 'The seller cancelled the auction before any bid'], ur: ['نیلامی منسوخ ہو گئی', 'بیچنے والے نے کسی بولی سے پہلے نیلامی منسوخ کر دی'], hi: ['नीलामी रद्द हुई', 'विक्रेता ने किसी बोली से पहले नीलामी रद्द कर दी'], bn: ['নিলাম বাতিল হয়েছে', 'বিক্রেতা কোনো বিডের আগেই নিলাম বাতিল করেছেন'], fr: ['Enchère annulée', 'Le vendeur a annulé l’enchère avant toute offre'] },
  auction_relisted: { ar: ['أُعيد إدراج المزاد', 'عاد المزاد من جديد — افتح الإعلان وزايد الآن'], en: ['Auction relisted', 'The auction is back — open the listing and bid now'], ur: ['نیلامی دوبارہ درج ہو گئی', 'نیلامی واپس آ گئی ہے — اشتہار کھولیں اور ابھی بولی لگائیں'], hi: ['नीलामी फिर सूचीबद्ध हुई', 'नीलामी वापस आ गई है — विज्ञापन खोलें और अभी बोली लगाएँ'], bn: ['নিলাম আবার তালিকাভুক্ত হয়েছে', 'নিলাম ফিরে এসেছে — বিজ্ঞাপন খুলে এখনই বিড করুন'], fr: ['Enchère republiée', 'L’enchère est de retour — ouvrez l’annonce et enchérissez'] },
  report_received: { ar: ['تم استلام بلاغك', 'استلمنا بلاغك وسيراجعه فريق الإشراف — سنعلمك بالنتيجة'], en: ['Report received', 'We received your report; moderation will review it and we will tell you the outcome'], ur: ['آپ کی رپورٹ موصول ہو گئی', 'آپ کی رپورٹ موصول ہو گئی؛ نگرانی ٹیم جائزہ لے گی اور نتیجہ بتائے گی'], hi: ['आपकी रिपोर्ट मिली', 'आपकी रिपोर्ट मिल गई; मॉडरेशन समीक्षा करेगा और परिणाम बताएगा'], bn: ['আপনার রিপোর্ট পেয়েছি', 'আপনার রিপোর্ট পেয়েছি; মডারেশন পর্যালোচনা করে ফলাফল জানাবে'], fr: ['Signalement reçu', 'Nous avons reçu votre signalement ; la modération l’examinera et vous informera du résultat'] },
  auction_sold: { ar: ['تم بيع إعلانك بسعر الشراء الفوري', 'اشترى مشترٍ إعلانك بسعر الشراء الفوري — تواصل معه مباشرة لإتمام الصفقة'], en: ['Your listing sold at buy-now price', 'A buyer took your listing at the buy-now price — contact them directly to complete the deal'], ur: ['آپ کا اشتہار فوری خرید قیمت پر بک گیا', 'خریدار نے آپ کا اشتہار فوری قیمت پر لیا — سودا مکمل کرنے کے لیے براہ راست رابطہ کریں'], hi: ['आपका विज्ञापन खरीद-मूल्य पर बिका', 'एक खरीदार ने आपका विज्ञापन खरीद-मूल्य पर लिया — सौदा पूरा करने के लिए सीधे संपर्क करें'], bn: ['আপনার বিজ্ঞাপন তাৎক্ষণিক দামে বিক্রি হয়েছে', 'একজন ক্রেতা তাৎক্ষণিক দামে আপনার বিজ্ঞাপন নিয়েছেন — চুক্তি সম্পন্ন করতে সরাসরি যোগাযোগ করুন'], fr: ['Votre annonce vendue au prix d’achat immédiat', 'Un acheteur a pris votre annonce au prix d’achat immédiat — contactez-le directement pour conclure'] },
  auction_bid: { ar: ['مزايدة جديدة على إعلانك', 'وصلت مزايدة جديدة على مزاد إعلانك — افتح الإعلان لمتابعة السعر'], en: ['New bid on your listing', 'A new bid landed on your listing auction — open it to follow the price'], ur: ['آپ کے اشتہار پر نئی بولی', 'آپ کی نیلامی پر نئی بولی آئی — قیمت دیکھنے کے لیے کھولیں'], hi: ['आपके विज्ञापन पर नई बोली', 'आपकी नीलामी पर नई बोली आई — मूल्य देखने के लिए खोलें'], bn: ['আপনার বিজ্ঞাপনে নতুন বিড', 'আপনার নিলামে নতুন বিড এসেছে — দাম দেখতে খুলুন'], fr: ['Nouvelle enchère sur votre annonce', 'Une nouvelle enchère est arrivée sur votre annonce — ouvrez-la pour suivre le prix'] },
  // i18n-data: 6-lang job application templates.
  job_application: { ar: ['طلب توظيف جديد', 'وصلك طلب توظيف على إعلان الوظيفة — افتحه لمراجعة المتقدم'], en: ['New job application', 'You received an application for your job listing — open it to review the applicant'], ur: ['ملازمت کی نئی درخواست', 'آپ کی ملازمت کے اشتہار پر درخواست موصول ہوئی — امیدوار دیکھنے کے لیے کھولیں'], hi: ['नया नौकरी आवेदन', 'आपके नौकरी विज्ञापन पर आवेदन मिला — आवेदक देखने के लिए खोलें'], bn: ['নতুন চাকরির আবেদন', 'আপনার চাকরির বিজ্ঞাপনে আবেদন এসেছে — আবেদনকারী দেখতে খুলুন'], fr: ['Nouvelle candidature', 'Vous avez reçu une candidature pour votre offre — ouvrez-la pour voir le candidat'] },
  job_application_update: { ar: ['تحديث على طلب التوظيف', 'تغيّرت حالة طلب التوظيف الذي قدمته — افتح طلباتك لمعرفة التفاصيل'], en: ['Job application update', 'The status of your job application changed — open your applications for details'], ur: ['ملازمت درخواست میں تبدیلی', 'آپ کی درخواست کی حالت بدل گئی — تفصیلات کے لیے اپنی درخواستیں کھولیں'], hi: ['नौकरी आवेदन अपडेट', 'आपके आवेदन की स्थिति बदली — विवरण के लिए अपने आवेदन खोलें'], bn: ['চাকরির আবেদনে পরিবর্তন', 'আপনার আবেদনের অবস্থা বদলেছে — বিবরণের জন্য আপনার আবেদন খুলুন'], fr: ['Mise à jour de candidature', 'Le statut de votre candidature a changé — ouvrez vos candidatures pour les détails'] },
  test: { ar: ['إشعار تجريبي', 'هذا إشعار تجريبي للتأكد أن الإشعارات تصلك'], en: ['Test notification', 'This is a test notification to confirm notifications reach you'], ur: ['آزمائشی نوٹیفکیشن', 'یہ آزمائشی نوٹیفکیشن ہے تاکہ تصدیق ہو کہ نوٹیفکیشن آپ تک پہنچتے ہیں'], hi: ['परीक्षण सूचना', 'यह परीक्षण सूचना है ताकि पुष्टि हो कि सूचनाएं आप तक पहुंचती हैं'], bn: ['পরীক্ষামূলক বিজ্ঞপ্তি', 'এটি পরীক্ষামূলক বিজ্ঞপ্তি যাতে নিশ্চিত হয় বিজ্ঞপ্তি আপনার কাছে পৌঁছায়'], fr: ['Notification de test', 'Ceci est une notification de test pour confirmer leur réception'] },
  // i18n-data: 6-lang admin-decision templates ({title} always
  // passed by the phase5-admin hook; reason lives on my-listings).
  listing_approved: { ar: ['تم اعتماد إعلانك', 'إعلان «{title}» أصبح ظاهرًا للمشترين الآن'], en: ['Your listing was approved', '“{title}” is now visible to buyers'], ur: ['آپ کا اشتہار منظور ہو گیا', '«{title}» اب خریداروں کو نظر آ رہا ہے'], hi: ['आपका विज्ञापन स्वीकृत हुआ', '“{title}” अब खरीदारों को दिख रहा है'], bn: ['আপনার বিজ্ঞাপন অনুমোদিত হয়েছে', '«{title}» এখন ক্রেতাদের কাছে দৃশ্যমান'], fr: ['Votre annonce a été approuvée', '« {title} » est maintenant visible par les acheteurs'] },
  listing_rejected: { ar: ['لم يُعتمد إعلانك', 'إعلان «{title}» لم يُعتمد — افتح إعلاناتي لمعرفة السبب وتعديله ثم إعادة نشره'], en: ['Your listing was not approved', '“{title}” was not approved — open My listings to see the reason, edit it and publish again'], ur: ['آپ کا اشتہار منظور نہیں ہوا', '«{title}» منظور نہیں ہوا — وجہ دیکھنے، ترمیم اور دوبارہ شائع کرنے کے لیے میرے اشتہارات کھولیں'], hi: ['आपका विज्ञापन स्वीकृत नहीं हुआ', '“{title}” स्वीकृत नहीं हुआ — कारण देखने, बदलने और फिर प्रकाशित करने के लिए मेरे विज्ञापन खोलें'], bn: ['আপনার বিজ্ঞাপন অনুমোদিত হয়নি', '«{title}» অনুমোদিত হয়নি — কারণ দেখতে, বদলাতে ও আবার প্রকাশ করতে আমার বিজ্ঞাপন খুলুন'], fr: ['Votre annonce n’a pas été approuvée', '« {title} » n’a pas été approuvée — ouvrez Mes annonces pour voir la raison, la modifier et republier'] },
  listing_hidden: { ar: ['أُخفي إعلانك مؤقتًا', 'إعلان «{title}» أخفته الإدارة مؤقتًا — افتح إعلاناتي لمعرفة السبب وتقديم اعتراض'], en: ['Your listing was hidden', '“{title}” was temporarily hidden by moderation — open My listings for the reason and to appeal'], ur: ['آپ کا اشتہار عارضی طور پر چھپایا گیا', '«{title}» انتظامیہ نے عارضی طور پر چھپایا — وجہ اور اپیل کے لیے میرے اشتہارات کھولیں'], hi: ['आपका विज्ञापन अस्थायी रूप से छिपाया गया', '“{title}” मॉडरेशन द्वारा अस्थायी रूप से छिपाया गया — कारण और अपील के लिए मेरे विज्ञापन खोलें'], bn: ['আপনার বিজ্ঞাপন সাময়িকভাবে লুকানো হয়েছে', '«{title}» মডারেশন সাময়িকভাবে লুকিয়েছে — কারণ ও আপিলের জন্য আমার বিজ্ঞাপন খুলুন'], fr: ['Votre annonce a été masquée', '« {title} » a été temporairement masquée par la modération — ouvrez Mes annonces pour le motif et faire appel'] },
  listing_removed: { ar: ['تمت إزالة إعلانك', 'إعلان «{title}» أزالته الإدارة ولم يعد ظاهرًا — افتح إعلاناتي لمعرفة التفاصيل'], en: ['Your listing was removed', '“{title}” was removed by the administration and is no longer visible — open My listings for details'], ur: ['آپ کا اشتہار ہٹا دیا گیا', '«{title}» انتظامیہ نے ہٹا دیا اور اب نظر نہیں آ رہا — تفصیلات کے لیے میرے اشتہارات کھولیں'], hi: ['आपका विज्ञापन हटाया गया', '“{title}” प्रशासन ने हटाया और अब नहीं दिख रहा — विवरण के लिए मेरे विज्ञापन खोलें'], bn: ['আপনার বিজ্ঞাপন সরানো হয়েছে', '«{title}» প্রশাসন সরিয়েছে এবং আর দৃশ্যমান নয় — বিবরণের জন্য আমার বিজ্ঞাপন খুলুন'], fr: ['Votre annonce a été retirée', '« {title} » a été retirée par l’administration et n’est plus visible — ouvrez Mes annonces pour les détails'] },
  // i18n-data: 6-lang templates for the silent-event kinds wired
  // 2026-12-29 (Q&A/comments, admin appeal/report/question/
  // verification/unban decisions). Param-free. S06: no coin/stake
  // templates exist; legacy rows of those kinds render generic text.
  listing_question: { ar: ['سؤال جديد على إعلانك', 'وصلك سؤال من مشترٍ على إعلانك — افتح الإعلان للرد عليه'], en: ['New question on your listing', 'A buyer asked a question on your listing — open it to reply'], ur: ['آپ کے اشتہار پر نیا سوال', 'خریدار نے آپ کے اشتہار پر سوال پوچھا — جواب کے لیے کھولیں'], hi: ['आपके विज्ञापन पर नया प्रश्न', 'एक खरीदार ने आपके विज्ञापन पर प्रश्न पूछा — जवाब के लिए खोलें'], bn: ['আপনার বিজ্ঞাপনে নতুন প্রশ্ন', 'একজন ক্রেতা আপনার বিজ্ঞাপনে প্রশ্ন করেছেন — জবাব দিতে খুলুন'], fr: ['Nouvelle question sur votre annonce', 'Un acheteur a posé une question sur votre annonce — ouvrez-la pour répondre'] },
  question_answered: { ar: ['تم الرد على سؤالك', 'رد البائع على سؤالك — افتح الإعلان لقراءة الرد'], en: ['Your question was answered', 'The seller answered your question — open the listing to read it'], ur: ['آپ کے سوال کا جواب مل گیا', 'بیچنے والے نے آپ کے سوال کا جواب دیا — پڑھنے کے لیے اشتہار کھولیں'], hi: ['आपके प्रश्न का जवाब मिला', 'विक्रेता ने आपके प्रश्न का जवाब दिया — पढ़ने के लिए विज्ञापन खोलें'], bn: ['আপনার প্রশ্নের উত্তর এসেছে', 'বিক্রেতা আপনার প্রশ্নের উত্তর দিয়েছেন — পড়তে বিজ্ঞাপন খুলুন'], fr: ['Réponse à votre question', 'Le vendeur a répondu à votre question — ouvrez l’annonce pour la lire'] },
  question_rejected: { ar: ['لم يُنشر سؤالك', 'سؤالك على الإعلان لم يُعتمد للنشر — يمكنك صياغته من جديد دون بيانات تواصل'], en: ['Your question was not published', 'Your question on the listing was not approved — you can rephrase it without contact details'], ur: ['آپ کا سوال شائع نہیں ہوا', 'اشتہار پر آپ کا سوال منظور نہیں ہوا — رابطے کی تفصیلات کے بغیر دوبارہ لکھیں'], hi: ['आपका प्रश्न प्रकाशित नहीं हुआ', 'विज्ञापन पर आपका प्रश्न स्वीकृत नहीं हुआ — संपर्क विवरण के बिना फिर लिखें'], bn: ['আপনার প্রশ্ন প্রকাশিত হয়নি', 'বিজ্ঞাপনে আপনার প্রশ্ন অনুমোদিত হয়নি — যোগাযোগের তথ্য ছাড়া আবার লিখুন'], fr: ['Votre question n’a pas été publiée', 'Votre question sur l’annonce n’a pas été approuvée — reformulez-la sans coordonnées'] },
  listing_comment: { ar: ['تعليق جديد على إعلانك', 'علّق شخص على إعلانك — افتح الإعلان لقراءته والرد'], en: ['New comment on your listing', 'Someone commented on your listing — open it to read and reply'], ur: ['آپ کے اشتہار پر نیا تبصرہ', 'کسی نے آپ کے اشتہار پر تبصرہ کیا — پڑھنے اور جواب کے لیے کھولیں'], hi: ['आपके विज्ञापन पर नई टिप्पणी', 'किसी ने आपके विज्ञापन पर टिप्पणी की — पढ़ने और जवाब के लिए खोलें'], bn: ['আপনার বিজ্ঞাপনে নতুন মন্তব্য', 'কেউ আপনার বিজ্ঞাপনে মন্তব্য করেছেন — পড়তে ও জবাব দিতে খুলুন'], fr: ['Nouveau commentaire sur votre annonce', 'Quelqu’un a commenté votre annonce — ouvrez-la pour lire et répondre'] },
  comment_reply: { ar: ['رد على تعليقك', 'رد شخص على تعليقك — افتح الإعلان لقراءة الرد'], en: ['Reply to your comment', 'Someone replied to your comment — open the listing to read it'], ur: ['آپ کے تبصرے کا جواب', 'کسی نے آپ کے تبصرے کا جواب دیا — پڑھنے کے لیے اشتہار کھولیں'], hi: ['आपकी टिप्पणी का जवाब', 'किसी ने आपकी टिप्पणी का जवाब दिया — पढ़ने के लिए विज्ञापन खोलें'], bn: ['আপনার মন্তব্যের জবাব', 'কেউ আপনার মন্তব্যের জবাব দিয়েছেন — পড়তে বিজ্ঞাপন খুলুন'], fr: ['Réponse à votre commentaire', 'Quelqu’un a répondu à votre commentaire — ouvrez l’annonce pour la lire'] },
  comment_rejected: { ar: ['لم يُنشر تعليقك', 'تعليقك على الإعلان لم يُعتمد للنشر — يمكنك صياغته من جديد دون بيانات تواصل'], en: ['Your comment was not published', 'Your comment on the listing was not approved — you can rephrase it without contact details'], ur: ['آپ کا تبصرہ شائع نہیں ہوا', 'اشتہار پر آپ کا تبصرہ منظور نہیں ہوا — رابطے کی تفصیلات کے بغیر دوبارہ لکھیں'], hi: ['आपकी टिप्पणी प्रकाशित नहीं हुई', 'विज्ञापन पर आपकी टिप्पणी स्वीकृत नहीं हुई — संपर्क विवरण के बिना फिर लिखें'], bn: ['আপনার মন্তব্য প্রকাশিত হয়নি', 'বিজ্ঞাপনে আপনার মন্তব্য অনুমোদিত হয়নি — যোগাযোগের তথ্য ছাড়া আবার লিখুন'], fr: ['Votre commentaire n’a pas été publié', 'Votre commentaire sur l’annonce n’a pas été approuvé — reformulez-le sans coordonnées'] },
  appeal_approved: { ar: ['تم قبول طعنك', 'راجعت الإدارة طعنك وقبلته — افتح حسابك لمعرفة الخطوة التالية'], en: ['Your appeal was approved', 'The administration reviewed and approved your appeal — open your account for the next step'], ur: ['آپ کی اپیل منظور ہو گئی', 'انتظامیہ نے آپ کی اپیل منظور کر لی — اگلے قدم کے لیے اپنا اکاؤنٹ کھولیں'], hi: ['आपकी अपील स्वीकृत हुई', 'प्रशासन ने आपकी अपील स्वीकृत की — अगले कदम के लिए अपना खाता खोलें'], bn: ['আপনার আপিল অনুমোদিত হয়েছে', 'প্রশাসন আপনার আপিল অনুমোদন করেছে — পরের ধাপের জন্য আপনার অ্যাকাউন্ট খুলুন'], fr: ['Votre recours a été approuvé', 'L’administration a approuvé votre recours — ouvrez votre compte pour la suite'] },
  appeal_rejected: { ar: ['لم يُقبل طعنك', 'راجعت الإدارة طعنك ولم تقبله — القرار موثق في حسابك'], en: ['Your appeal was not approved', 'The administration reviewed your appeal and did not approve it — the decision is recorded on your account'], ur: ['آپ کی اپیل منظور نہیں ہوئی', 'انتظامیہ نے آپ کی اپیل منظور نہیں کی — فیصلہ آپ کے اکاؤنٹ میں درج ہے'], hi: ['आपकी अपील स्वीकृत नहीं हुई', 'प्रशासन ने आपकी अपील स्वीकृत नहीं की — निर्णय आपके खाते में दर्ज है'], bn: ['আপনার আপিল অনুমোদিত হয়নি', 'প্রশাসন আপনার আপিল অনুমোদন করেনি — সিদ্ধান্ত আপনার অ্যাকাউন্টে নথিভুক্ত আছে'], fr: ['Votre recours n’a pas été approuvé', 'L’administration n’a pas approuvé votre recours — la décision est enregistrée sur votre compte'] },
  // i18n-data: 6-lang chat-block appeal decision templates (S08-B).
  chat_appeal_approved: { ar: ['قُبل طعنك على حظر الرسالة', 'راجعت الإدارة رسالتك المحظورة وقبلت الطعن — يمكنك إعادة إرسال النص نفسه مرة واحدة خلال 7 أيام'], en: ['Your chat appeal was approved', 'The administration reviewed your blocked message and approved the appeal — you may re-send the exact same text once within 7 days'], ur: ['آپ کی چیٹ اپیل منظور ہو گئی', 'انتظامیہ نے آپ کا مسدود پیغام دیکھ کر اپیل منظور کی — آپ وہی متن 7 دن کے اندر ایک بار دوبارہ بھیج سکتے ہیں'], hi: ['आपकी चैट अपील स्वीकृत हुई', 'प्रशासन ने आपका अवरुद्ध संदेश देखकर अपील स्वीकृत की — आप वही पाठ 7 दिनों के भीतर एक बार फिर भेज सकते हैं'], bn: ['আপনার চ্যাট আপিল অনুমোদিত হয়েছে', 'প্রশাসন আপনার অবরুদ্ধ বার্তা দেখে আপিল অনুমোদন করেছে — আপনি একই লেখা 7 দিনের মধ্যে একবার আবার পাঠাতে পারেন'], fr: ['Votre recours chat a été approuvé', 'L’administration a examiné votre message bloqué et approuvé le recours — vous pouvez renvoyer le texte exact une fois sous 7 jours'] },
  chat_appeal_rejected: { ar: ['لم يُقبل طعنك على حظر الرسالة', 'راجعت الإدارة رسالتك المحظورة ولم تقبل الطعن — عدّل الرسالة دون المحتوى المحظور ثم أعد الإرسال'], en: ['Your chat appeal was not approved', 'The administration reviewed your blocked message and did not approve the appeal — edit the message without the blocked content and send again'], ur: ['آپ کی چیٹ اپیل منظور نہیں ہوئی', 'انتظامیہ نے آپ کا مسدود پیغام دیکھا اور اپیل منظور نہیں کی — مسدود مواد کے بغیر پیغام بدل کر دوبارہ بھیجیں'], hi: ['आपकी चैट अपील स्वीकृत नहीं हुई', 'प्रशासन ने आपका अवरुद्ध संदेश देखा और अपील स्वीकृत नहीं की — अवरुद्ध सामग्री के बिना संदेश बदलकर फिर भेजें'], bn: ['আপনার চ্যাট আপিল অনুমোদিত হয়নি', 'প্রশাসন আপনার অবরুদ্ধ বার্তা দেখেছে এবং আপিল অনুমোদন করেনি — অবরুদ্ধ বিষয়বস্তু ছাড়া বার্তা বদলে আবার পাঠান'], fr: ['Votre recours chat n’a pas été approuvé', 'L’administration a examiné votre message bloqué sans approuver le recours — modifiez le message sans le contenu bloqué puis renvoyez-le'] },
  report_resolved: { ar: ['تمت مراجعة بلاغك', 'راجعت الإدارة البلاغ الذي أرسلته واتخذت قرارها — شكرًا لمساعدتك في حماية السوق'], en: ['Your report was reviewed', 'The administration reviewed your report and made its decision — thanks for helping keep the marketplace safe'], ur: ['آپ کی رپورٹ کا جائزہ مکمل ہوا', 'انتظامیہ نے آپ کی رپورٹ کا جائزہ لے کر فیصلہ کیا — بازار کو محفوظ رکھنے میں مدد کا شکریہ'], hi: ['आपकी रिपोर्ट की समीक्षा हुई', 'प्रशासन ने आपकी रिपोर्ट की समीक्षा कर निर्णय लिया — बाज़ार सुरक्षित रखने में मदद के लिए धन्यवाद'], bn: ['আপনার রিপোর্ট পর্যালোচিত হয়েছে', 'প্রশাসন আপনার রিপোর্ট পর্যালোচনা করে সিদ্ধান্ত নিয়েছে — বাজার নিরাপদ রাখতে সাহায্যের জন্য ধন্যবাদ'], fr: ['Votre signalement a été examiné', 'L’administration a examiné votre signalement et pris sa décision — merci d’aider à protéger la plateforme'] },
  verification_approved: { ar: ['تم اعتماد تحققك', 'اعتمدت الإدارة تحقق حسابك — أصبحت شارة التحقق مرتبطة بحسابك'], en: ['Your verification was approved', 'The administration approved your account verification — the verification badge is now linked to your account'], ur: ['آپ کی تصدیق منظور ہو گئی', 'انتظامیہ نے آپ کے اکاؤنٹ کی تصدیق منظور کر لی — تصدیقی بیج اب آپ کے اکاؤنٹ سے منسلک ہے'], hi: ['आपका सत्यापन स्वीकृत हुआ', 'प्रशासन ने आपके खाते का सत्यापन स्वीकृत किया — सत्यापन बैज अब आपके खाते से जुड़ा है'], bn: ['আপনার যাচাই অনুমোদিত হয়েছে', 'প্রশাসন আপনার অ্যাকাউন্টের যাচাই অনুমোদন করেছে — যাচাই ব্যাজ এখন আপনার অ্যাকাউন্টে যুক্ত'], fr: ['Votre vérification a été approuvée', 'L’administration a approuvé la vérification de votre compte — le badge est maintenant lié à votre compte'] },
  verification_rejected: { ar: ['لم يُعتمد تحققك', 'تحقق حسابك لم يُعتمد — افتح حسابك لمراجعة بياناتك وإعادة المحاولة'], en: ['Your verification was not approved', 'Your account verification was not approved — open your account to review your details and try again'], ur: ['آپ کی تصدیق منظور نہیں ہوئی', 'آپ کے اکاؤنٹ کی تصدیق منظور نہیں ہوئی — تفصیلات دیکھنے اور دوبارہ کوشش کے لیے اکاؤنٹ کھولیں'], hi: ['आपका सत्यापन स्वीकृत नहीं हुआ', 'आपके खाते का सत्यापन स्वीकृत नहीं हुआ — विवरण देखने और फिर प्रयास के लिए खाता खोलें'], bn: ['আপনার যাচাই অনুমোদিত হয়নি', 'আপনার অ্যাকাউন্টের যাচাই অনুমোদিত হয়নি — তথ্য দেখতে ও আবার চেষ্টা করতে অ্যাকাউন্ট খুলুন'], fr: ['Votre vérification n’a pas été approuvée', 'La vérification de votre compte n’a pas été approuvée — ouvrez votre compte pour vérifier vos informations et réessayer'] },
  account_unbanned: { ar: ['تم رفع الحظر عن حسابك', 'رفعت الإدارة الحظر عن حسابك — يمكنك تسجيل الدخول واستخدام حسابك من جديد'], en: ['Your account ban was lifted', 'The administration lifted the ban on your account — you can sign in and use your account again'], ur: ['آپ کے اکاؤنٹ سے پابندی ہٹ گئی', 'انتظامیہ نے آپ کے اکاؤنٹ سے پابندی ہٹا دی — دوبارہ سائن ان کر کے اکاؤنٹ استعمال کریں'], hi: ['आपके खाते से प्रतिबंध हटा', 'प्रशासन ने आपके खाते से प्रतिबंध हटाया — फिर साइन इन करके खाता उपयोग करें'], bn: ['আপনার অ্যাকাউন্টের নিষেধাজ্ঞা উঠেছে', 'প্রশাসন আপনার অ্যাকাউন্টের নিষেধাজ্ঞা তুলেছে — আবার সাইন ইন করে অ্যাকাউন্ট ব্যবহার করুন'], fr: ['Le blocage de votre compte a été levé', 'L’administration a levé le blocage de votre compte — reconnectez-vous pour l’utiliser à nouveau'] },
  // i18n-data: 6-lang new-follower template (web bell/page/links
  // already knew new_follower; the backend never emitted it).
  new_follower: { ar: ['متابِع جديد', 'بدأ شخص متابعتك — افتح صفحته لترى من هو وتتواصل معه مباشرة'], en: ['New follower', 'Someone started following you — open their page to see who it is and contact them directly'], ur: ['نیا فالوور', 'کسی نے آپ کو فالو کرنا شروع کیا — ان کا صفحہ کھول کر دیکھیں اور براہ راست رابطہ کریں'], hi: ['नया फ़ॉलोअर', 'किसी ने आपको फ़ॉलो करना शुरू किया — उनका पेज खोलकर देखें और सीधे संपर्क करें'], bn: ['নতুন ফলোয়ার', 'কেউ আপনাকে ফলো করা শুরু করেছেন — তাঁর পেজ খুলে দেখুন ও সরাসরি যোগাযোগ করুন'], fr: ['Nouvel abonné', 'Quelqu’un a commencé à vous suivre — ouvrez sa page pour voir qui c’est et le contacter directement'] },
  // i18n-data: S13 parity templates (6 locales) for kinds Python
  // already produced but Workers could not render (incl. support_reply).
  support_reply: { ar: ["رد جديد من الدعم", "ردّ فريق الدعم على تذكرتك: {text}"], en: ["New support reply", "Support replied to your ticket: {text}"], ur: ["سپورٹ کا نیا جواب", "سپورٹ نے آپ کے ٹکٹ کا جواب دیا: {text}"], hi: ["सहायता का नया जवाब", "सहायता ने आपके टिकट का जवाब दिया: {text}"], bn: ["সাপোর্টের নতুন উত্তর", "সাপোর্ট আপনার টিকিটে উত্তর দিয়েছে: {text}"], fr: ["Nouvelle réponse du support", "Le support a répondu à votre ticket : {text}"] },
  kyc_approved: { ar: ["تم توثيق هويتك", "راجعنا مستند هويتك وأصبحت شارة الهوية الموثّقة ظاهرة على حسابك. التوثيق لا يعني ضمانًا من المنصة لأي تعامل."], en: ["Your identity is verified", "We reviewed your identity document and the verified badge now shows on your account. Verification is not a platform guarantee of any deal."], ur: ["آپ کی شناخت تصدیق شدہ ہے", "ہم نے آپ کی شناختی دستاویز کا جائزہ لیا اور تصدیق شدہ بیج اب آپ کے اکاؤنٹ پر نظر آ رہا ہے۔ تصدیق کسی سودے کی پلیٹ فارم ضمانت نہیں ہے۔"], hi: ["आपकी पहचान सत्यापित है", "हमने आपके पहचान दस्तावेज़ की समीक्षा की और सत्यापित बैज अब आपके खाते पर दिख रहा है। सत्यापन किसी सौदे की प्लेटफ़ॉर्म गारंटी नहीं है।"], bn: ["আপনার পরিচয় যাচাই করা হয়েছে", "আমরা আপনার পরিচয় নথি পর্যালোচনা করেছি এবং যাচাইকৃত ব্যাজ এখন আপনার অ্যাকাউন্টে দেখাচ্ছে। যাচাইকরণ কোনো লেনদেনের প্ল্যাটফর্ম গ্যারান্টি নয়।"], fr: ["Votre identité est vérifiée", "Nous avons examiné votre document d'identité et le badge vérifié s'affiche sur votre compte. La vérification n'est pas une garantie de la plateforme pour une transaction."] },
  kyc_rejected: { ar: ["لم يكتمل توثيق الهوية", "لم نتمكن من اعتماد مستند الهوية. يمكنك المحاولة مجددًا من ملفك الشخصي بمستند واضح وسارٍ."], en: ["Identity verification not completed", "We could not approve your identity document. You can try again from your profile with a clear, valid document."], ur: ["شناخت کی تصدیق مکمل نہیں ہوئی", "ہم آپ کی شناختی دستاویز منظور نہیں کر سکے۔ آپ اپنے پروفائل سے واضح اور درست دستاویز کے ساتھ دوبارہ کوشش کر سکتے ہیں۔"], hi: ["पहचान सत्यापन पूरा नहीं हुआ", "हम आपके पहचान दस्तावेज़ को स्वीकृत नहीं कर सके। आप अपनी प्रोफ़ाइल से स्पष्ट और वैध दस्तावेज़ के साथ फिर प्रयास कर सकते हैं।"], bn: ["পরিচয় যাচাই সম্পন্ন হয়নি", "আমরা আপনার পরিচয় নথি অনুমোদন করতে পারিনি। আপনি আপনার প্রোফাইল থেকে স্পষ্ট ও বৈধ নথি দিয়ে আবার চেষ্টা করতে পারেন।"], fr: ["Vérification d'identité non terminée", "Nous n'avons pas pu approuver votre document d'identité. Vous pouvez réessayer depuis votre profil avec un document clair et valide."] },
  kyc_revoked: { ar: ["تم إلغاء شارة الهوية الموثّقة", "أُلغيت شارة توثيق الهوية على حسابك. تواصل مع الدعم إن كنت ترى أن هذا خطأ."], en: ["Verified badge removed", "The identity-verified badge on your account was removed. Contact support if you believe this is a mistake."], ur: ["تصدیق شدہ بیج ہٹا دیا گیا", "آپ کے اکاؤنٹ پر شناخت تصدیق شدہ بیج ہٹا دیا گیا ہے۔ اگر آپ سمجھتے ہیں کہ یہ غلطی ہے تو سپورٹ سے رابطہ کریں۔"], hi: ["सत्यापित बैज हटाया गया", "आपके खाते पर पहचान-सत्यापित बैज हटा दिया गया है। यदि आपको लगता है कि यह गलती है तो सहायता से संपर्क करें।"], bn: ["যাচাইকৃত ব্যাজ সরানো হয়েছে", "আপনার অ্যাকাউন্টে পরিচয়-যাচাইকৃত ব্যাজ সরানো হয়েছে। এটি ভুল মনে হলে সহায়তার সঙ্গে যোগাযোগ করুন।"], fr: ["Badge vérifié retiré", "Le badge d'identité vérifiée de votre compte a été retiré. Contactez l'assistance si vous pensez qu'il s'agit d'une erreur."] },
  viewing_proposed: { ar: ["اقتراح موعد معاينة", "اقترح مشترٍ معاينة «{title}» في {place} بتاريخ {when}"], en: ["Viewing proposed", "A buyer proposed viewing “{title}” at {place} on {when}"], ur: ["معائنہ کی تجویز", "ایک خریدار نے «{title}» کا معائنہ {place} پر {when} کو تجویز کیا"], hi: ["देखने का प्रस्ताव", "एक खरीदार ने «{title}» को {place} पर {when} को देखने का प्रस्ताव दिया"], bn: ["দেখার প্রস্তাব", "একজন ক্রেতা «{title}» {place}-এ {when} তারিখে দেখার প্রস্তাব দিয়েছেন"], fr: ["Visite proposée", "Un acheteur propose de voir « {title} » à {place} le {when}"] },
  viewing_accepted: { ar: ["تم قبول موعد المعاينة", "قُبل موعد معاينة «{title}» في {place} بتاريخ {when} — قابل في مكان عام"], en: ["Viewing accepted", "The viewing of “{title}” at {place} on {when} was accepted — meet in a public place"], ur: ["معائنہ قبول ہو گیا", "«{title}» کا معائنہ {place} پر {when} کو قبول ہو گیا — عوامی جگہ پر ملیں"], hi: ["देखना स्वीकृत", "«{title}» को {place} पर {when} को देखना स्वीकृत हुआ — सार्वजनिक जगह पर मिलें"], bn: ["দেখা গৃহীত", "«{title}» {place}-এ {when} তারিখে দেখা গৃহীত হয়েছে — প্রকাশ্য জায়গায় দেখা করুন"], fr: ["Visite acceptée", "La visite de « {title} » à {place} le {when} est acceptée — rencontrez-vous dans un lieu public"] },
  viewing_declined: { ar: ["تم رفض موعد المعاينة", "رُفض اقتراح معاينة «{title}» في {place} بتاريخ {when}"], en: ["Viewing declined", "The viewing proposal for “{title}” at {place} on {when} was declined"], ur: ["معائنہ مسترد ہو گیا", "«{title}» کے معائنہ کی تجویز {place} پر {when} کو مسترد ہو گئی"], hi: ["देखना अस्वीकृत", "«{title}» को {place} पर {when} को देखने का प्रस्ताव अस्वीकृत हुआ"], bn: ["দেখা প্রত্যাখ্যাত", "«{title}» {place}-এ {when} তারিখে দেখার প্রস্তাব প্রত্যাখ্যাত হয়েছে"], fr: ["Visite refusée", "La proposition de visite de « {title} » à {place} le {when} a été refusée"] },
  viewing_cancelled: { ar: ["أُلغي موعد المعاينة", "أُلغي موعد معاينة «{title}» في {place} بتاريخ {when}"], en: ["Viewing cancelled", "The viewing of “{title}” at {place} on {when} was cancelled"], ur: ["معائنہ منسوخ ہو گیا", "«{title}» کا معائنہ {place} پر {when} کو منسوخ ہو گیا"], hi: ["देखना रद्द", "«{title}» को {place} पर {when} को देखना रद्द हुआ"], bn: ["দেখা বাতিল", "«{title}» {place}-এ {when} তারিখে দেখা বাতিল হয়েছে"], fr: ["Visite annulée", "La visite de « {title} » à {place} le {when} a été annulée"] },
  viewing_completed: { ar: ["اكتملت المعاينة", "سُجّلت معاينة «{title}» كمكتملة"], en: ["Viewing completed", "The viewing of “{title}” was marked completed"], ur: ["معائنہ مکمل ہو گیا", "«{title}» کا معائنہ مکمل درج ہو گیا"], hi: ["देखना पूरा हुआ", "«{title}» का देखना पूरा दर्ज हुआ"], bn: ["দেখা সম্পন্ন", "«{title}» দেখা সম্পন্ন হিসেবে নথিভুক্ত হয়েছে"], fr: ["Visite terminée", "La visite de « {title} » est marquée comme terminée"] },
  viewing_reminder: { ar: ["تذكير بموعد المعاينة", "معاينة «{title}» في {place} بتاريخ {when} — قابل في مكان عام ولا تحوّل مبلغًا مقدمًا"], en: ["Viewing reminder", "Viewing “{title}” at {place} on {when} — meet in a public place and never pay in advance"], ur: ["معائنہ کی یاد دہانی", "«{title}» کا معائنہ {place} پر {when} کو ہے — عوامی جگہ پر ملیں اور پیشگی رقم نہ بھیجیں"], hi: ["देखने की याद", "«{title}» को {place} पर {when} को देखना है — सार्वजनिक जगह पर मिलें और अग्रिम भुगतान न करें"], bn: ["দেখার রিমাইন্ডার", "«{title}» {place}-এ {when} তারিখে দেখা — প্রকাশ্য জায়গায় দেখা করুন, অগ্রিম টাকা পাঠাবেন না"], fr: ["Rappel de visite", "Visite de « {title} » à {place} le {when} — lieu public, aucun paiement à l'avance"] },
  seriousness_appeal: { ar: ["حُسم اعتراض سجل الجدية", "راجع نتيجة اعتراضك على سجل الجدية في صفحة الثقة"], en: ["Seriousness appeal decided", "Check your seriousness-record appeal result on the trust page"], ur: ["سنجیدگی اپیل کا فیصلہ ہو گیا", "ٹرسٹ صفحے پر اپیل کا نتیجہ دیکھیں"], hi: ["गंभीरता अपील का निर्णय हुआ", "ट्रस्ट पेज पर अपील का परिणाम देखें"], bn: ["গুরুত্ব আপিলের সিদ্ধান্ত হয়েছে", "ট্রাস্ট পেজে আপিলের ফলাফল দেখুন"], fr: ["Appel sérieux tranché", "Consultez le résultat de votre appel sur la page confiance"] },
  licence_update: { ar: ["تحديث توثيق الترخيص", "تحدّثت حالة توثيق ترخيصك — راجع مستويات التوثيق"], en: ["Licence verification update", "Your licence verification status changed — check your verification levels"], ur: ["لائسنس تصدیق اپڈیٹ", "آپ کے لائسنس کی تصدیق کی حالت بدل گئی"], hi: ["लाइसेंस सत्यापन अपडेट", "आपके लाइसेंस सत्यापन की स्थिति बदली"], bn: ["লাইসেন্স যাচাই আপডেট", "আপনার লাইসেন্স যাচাইয়ের অবস্থা বদলেছে"], fr: ["Vérification de licence", "Le statut de vérification de votre licence a changé"] },
  offer_auto_rejected: { ar: ["رُفض عرضك تلقائيًا", "عرضك على «{title}» أقل من الحد الأدنى الذي حدده البائع — جرّب مبلغًا أعلى"], en: ["Offer auto-rejected", "Your offer on “{title}” is below the seller's minimum — try a higher amount"], ur: ["آفر خودکار مسترد ہو گیا", "«{title}» پر آپ کا آفر بیچنے والے کی کم از کم حد سے کم ہے"], hi: ["ऑफ़र स्वतः अस्वीकृत", "«{title}» पर आपका ऑफ़र विक्रेता की न्यूनतम सीमा से कम है"], bn: ["অফার স্বয়ংক্রিয়ভাবে প্রত্যাখ্যাত", "«{title}»-এ আপনার অফার বিক্রেতার সর্বনিম্ন সীমার নিচে"], fr: ["Offre rejetée automatiquement", "Votre offre sur « {title} » est sous le minimum du vendeur"] },
  vacation_resumed: { ar: ["انتهى وضع الإجازة", "عادت إعلاناتك الموقوفة للإجازة إلى الظهور"], en: ["Vacation mode ended", "Your vacation-paused listings are visible again"], ur: ["چھٹی موڈ ختم", "آپ کے روکے گئے اشتہارات دوبارہ نظر آ رہے ہیں"], hi: ["छुट्टी मोड समाप्त", "आपके रोके गए विज्ञापन फिर दिख रहे हैं"], bn: ["ছুটির মোড শেষ", "আপনার থামানো বিজ্ঞাপন আবার দেখা যাচ্ছে"], fr: ["Mode vacances terminé", "Vos annonces mises en pause sont de nouveau visibles"] },
  comment_new: { ar: ["تعليق جديد على إعلانك", "{name}: {text}"], en: ["New comment on your listing", "{name}: {text}"], ur: ["آپ کے اشتہار پر نیا تبصرہ", "{name}: {text}"], hi: ["आपके विज्ञापन पर नई टिप्पणी", "{name}: {text}"], bn: ["আপনার বিজ্ঞাপনে নতুন মন্তব্য", "{name}: {text}"], fr: ["Nouveau commentaire sur votre annonce", "{name} : {text}"] },
  listing_question_new: { ar: ["سؤال عام جديد على إعلانك", "{name}: {text}"], en: ["New public question on your listing", "{name}: {text}"], ur: ["آپ کے اشتہار پر نیا عوامی سوال", "{name}: {text}"], hi: ["आपके विज्ञापन पर नया सार्वजनिक प्रश्न", "{name}: {text}"], bn: ["আপনার বিজ্ঞাপনে নতুন প্রকাশ্য প্রশ্ন", "{name}: {text}"], fr: ["Nouvelle question publique sur votre annonce", "{name} : {text}"] },
  listing_question_answered: { ar: ["أجاب البائع عن سؤالك", "{text}"], en: ["The seller answered your question", "{text}"], ur: ["بیچنے والے نے آپ کے سوال کا جواب دیا", "{text}"], hi: ["विक्रेता ने आपके प्रश्न का उत्तर दिया", "{text}"], bn: ["বিক্রেতা আপনার প্রশ্নের উত্তর দিয়েছেন", "{text}"], fr: ["Le vendeur a répondu à votre question", "{text}"] },
  category_new_listing: { ar: ["إعلان جديد في فئة تتابعها", "«{title}» — {price}"], en: ["New listing in a category you follow", "“{title}” — {price}"], ur: ["آپ کی فالو کردہ قسم میں نیا اشتہار", "«{title}» — {price}"], hi: ["आपकी फ़ॉलो की गई श्रेणी में नया विज्ञापन", "“{title}” — {price}"], bn: ["আপনার অনুসরণ করা ক্যাটাগরিতে নতুন বিজ্ঞাপন", "“{title}” — {price}"], fr: ["Nouvelle annonce dans une catégorie suivie", "« {title} » — {price}"] },
  job_application_new: { ar: ["تقديم جديد على وظيفتك", "{name} قدّم على «{title}»"], en: ["New application for your job", "{name} applied to “{title}”"], ur: ["آپ کی ملازمت کے لیے نئی درخواست", "{name} نے «{title}» کے لیے درخواست دی"], hi: ["आपकी नौकरी के लिए नया आवेदन", "{name} ने “{title}” के लिए आवेदन किया"], bn: ["আপনার চাকরির জন্য নতুন আবেদন", "{name} “{title}”-এ আবেদন করেছেন"], fr: ["Nouvelle candidature pour votre poste", "{name} a postulé à « {title} »"] },
  job_application_status: { ar: ["تحديث حالة تقديمك", "حالة تقديمك على «{title}»: {status}"], en: ["Application status update", "Your application to “{title}” is now: {status}"], ur: ["درخواست کی صورتحال میں تبدیلی", "«{title}» کے لیے آپ کی درخواست اب: {status}"], hi: ["आवेदन स्थिति अपडेट", "“{title}” के लिए आपका आवेदन अब: {status}"], bn: ["আবেদনের অবস্থা আপডেট", "“{title}”-এ আপনার আবেদন এখন: {status}"], fr: ["Mise à jour de votre candidature", "Votre candidature à « {title} » est maintenant : {status}"] },
  auction_buy_now_seller: { ar: ["بيع فوري!", "تم شراء «{title}» بسعر الشراء الفوري {amount} {currency} — تواصل مع المشتري لإتمام البيع مباشرة"], en: ["Buy-now sale!", "“{title}” was bought at the buy-now price {amount} {currency} — contact the buyer to complete the sale directly"], ur: ["فوری خریداری!", "«{title}» فوری قیمت {amount} {currency} پر خریدا گیا — فروخت مکمل کرنے کے لیے خریدار سے رابطہ کریں"], hi: ["तुरंत खरीद बिक्री!", "“{title}” तुरंत-खरीद मूल्य {amount} {currency} पर खरीदा गया — बिक्री पूरी करने के लिए खरीदार से संपर्क करें"], bn: ["তাৎক্ষণিক কেনা বিক্রি!", "“{title}” তাৎক্ষণিক দামে {amount} {currency}-এ কেনা হয়েছে — বিক্রি শেষ করতে ক্রেতার সাথে যোগাযোগ করুন"], fr: ["Vente immédiate !", "« {title} » a été acheté au prix d'achat immédiat {amount} {currency} — contactez l'acheteur pour finaliser"] },
  auction_buy_now_loser: { ar: ["انتهى المزاد بشراء فوري", "اشترى مستخدم آخر «{title}» بسعر الشراء الفوري"], en: ["Auction ended by buy-now", "Another user bought “{title}” at the buy-now price"], ur: ["نیلامی فوری خریداری پر ختم ہوئی", "ایک اور صارف نے «{title}» فوری قیمت پر خریدا"], hi: ["नीलामी तुरंत-खरीद से समाप्त हुई", "एक अन्य उपयोगकर्ता ने “{title}” तुरंत-खरीद मूल्य पर खरीदा"], bn: ["নিলাম তাৎক্ষণিক কেনায় শেষ হয়েছে", "অন্য একজন ব্যবহারকারী “{title}” তাৎক্ষণিক দামে কিনেছেন"], fr: ["Enchère terminée par achat immédiat", "Un autre utilisateur a acheté « {title} » au prix d'achat immédiat"] },
  offer_accepted: { ar: ["تم قبول عرضك", "{message}"], en: ["Your offer was accepted", "{message}"], ur: ["آپ کی پیشکش منظور ہو گئی", "{message}"], hi: ["आपका प्रस्ताव स्वीकृत हो गया", "{message}"], bn: ["আপনার প্রস্তাব গৃহীত হয়েছে", "{message}"], fr: ["Votre offre a été acceptée", "{message}"] },
  // S32b giveaway claim lifecycle (U-083): free, no money moves.
  giveaway_claim_received: { ar: ["طلب عطاء جديد", "طلب أحدهم «{title}» — راجع الطلب واقبله أو ارفضه"], en: ["New giveaway request", "Someone requested “{title}” — review and accept or decline"], ur: ["عطیے کی نئی درخواست", "کسی نے «{title}» مانگا — جائزہ لے کر قبول یا رد کریں"], hi: ["नया उपहार अनुरोध", "किसी ने “{title}” मांगा — समीक्षा करके स्वीकार या अस्वीकार करें"], bn: ["নতুন উপহারের অনুরোধ", "কেউ «{title}» চেয়েছেন — পর্যালোচনা করে গ্রহণ বা প্রত্যাখ্যান করুন"], fr: ["Nouvelle demande de don", "Quelqu'un a demandé « {title} » — acceptez ou refusez"] },
  giveaway_claim_accepted: { ar: ["قُبل طلب العطاء", "وافق المعطي على طلبك لـ«{title}» — اتفقا على الاستلام في مكان عام"], en: ["Giveaway request accepted", "The giver accepted your request for “{title}” — arrange pickup in a public place"], ur: ["عطیے کی درخواست منظور", "دینے والے نے «{title}» کے لیے آپ کی درخواست منظور کی — عوامی جگہ پر وصولی طے کریں"], hi: ["उपहार अनुरोध स्वीकृत", "दाता ने “{title}” के लिए आपका अनुरोध स्वीकार किया — सार्वजनिक स्थान पर प्राप्ति तय करें"], bn: ["উপহারের অনুরোধ গৃহীত", "দাতা «{title}»-এর জন্য আপনার অনুরোধ গ্রহণ করেছেন — প্রকাশ্য স্থানে সংগ্রহ ঠিক করুন"], fr: ["Demande de don acceptée", "Le donateur a accepté votre demande pour « {title} » — convenez d'un lieu public"] },
  giveaway_claim_declined: { ar: ["لم يُقبل طلب العطاء", "طلبك لـ«{title}» لم يُقبل — جرّب عطاءً آخر"], en: ["Giveaway request not accepted", "Your request for “{title}” was not accepted — try another giveaway"], ur: ["عطیے کی درخواست منظور نہیں ہوئی", "«{title}» کے لیے آپ کی درخواست منظور نہیں ہوئی"], hi: ["उपहार अनुरोध स्वीकार नहीं हुआ", "“{title}” के लिए आपका अनुरोध स्वीकार नहीं हुआ"], bn: ["উপহারের অনুরোধ গৃহীত হয়নি", "«{title}»-এর জন্য আপনার অনুরোধ গৃহীত হয়নি"], fr: ["Demande de don non acceptée", "Votre demande pour « {title} » n'a pas été acceptée"] },
  giveaway_claim_cancelled: { ar: ["أُلغي طلب عطاء", "ألغى المستلم طلبه لـ«{title}» — العطاء ما زال متاحًا لغيره"], en: ["Giveaway request cancelled", "The requester cancelled their request for “{title}” — it is still available"], ur: ["عطیے کی درخواست منسوخ", "«{title}» کی درخواست منسوخ ہو گئی — عطیہ اب بھی دستیاب ہے"], hi: ["उपहार अनुरोध रद्द", "“{title}” का अनुरोध रद्द हो गया — उपहार अभी भी उपलब्ध है"], bn: ["উপহারের অনুরোধ বাতিল", "«{title}»-এর অনুরোধ বাতিল হয়েছে — উপহারটি এখনও উপলব্ধ"], fr: ["Demande de don annulée", "La demande pour « {title} » a été annulée — le don reste disponible"] },
  offer_rejected: { ar: ["تم رفض العرض", "{message}"], en: ["The offer was rejected", "{message}"], ur: ["پیشکش مسترد ہو گئی", "{message}"], hi: ["प्रस्ताव अस्वीकृत हो गया", "{message}"], bn: ["প্রস্তাব প্রত্যাখ্যাত হয়েছে", "{message}"], fr: ["L'offre a été refusée", "{message}"] },
  offer_counter: { ar: ["عرض مضاد جديد", "{message}"], en: ["New counter-offer", "{message}"], ur: ["نئی جوابی پیشکش", "{message}"], hi: ["नया प्रति-प्रस्ताव", "{message}"], bn: ["নতুন পাল্টা প্রস্তাব", "{message}"], fr: ["Nouvelle contre-offre", "{message}"] },
  listing_appeal_new: { ar: ["استئناف جديد على رفض إعلان", "«{title}» — بانتظار مراجعة الاستئناف"], en: ["New listing appeal", "“{title}” — an appeal is waiting for review"], ur: ["نئی اپیل", "«{title}» — اپیل جائزے کی منتظر ہے"], hi: ["नई अपील", "“{title}” — अपील समीक्षा की प्रतीक्षा में है"], bn: ["নতুন আপিল", "«{title}» — আপিল পর্যালোচনার অপেক্ষায়"], fr: ["Nouvel appel", "« {title} » — un appel attend examen"] },
  listing_appeal_decided: { ar: ["نتيجة استئناف إعلانك", "«{title}» — {decision}"], en: ["Your listing appeal result", "“{title}” — {decision}"], ur: ["آپ کی اپیل کا نتیجہ", "«{title}» — {decision}"], hi: ["आपकी अपील का परिणाम", "“{title}” — {decision}"], bn: ["আপনার আপিলের ফলাফল", "«{title}» — {decision}"], fr: ["Résultat de votre appel", "« {title} » — {decision}"] },
  report_status_update: { ar: ["تحديث على بلاغك", "حالة بلاغك الآن: {status}"], en: ["Update on your report", "Your report is now: {status}"], ur: ["آپ کی رپورٹ پر تازہ کاری", "آپ کی رپورٹ اب: {status}"], hi: ["आपकी रिपोर्ट पर अपडेट", "आपकी रिपोर्ट अब: {status}"], bn: ["আপনার রিপোর্টের আপডেট", "আপনার রিপোর্ট এখন: {status}"], fr: ["Mise à jour de votre signalement", "Votre signalement est maintenant : {status}"] },
  wanted_match: { ar: ["إعلان جديد يطابق طلبك", "طلبك «{title}» — ظهر إعلان مطابق: «{listing}»"], en: ["New listing matches your wanted ad", "Your request “{title}” — a matching listing appeared: “{listing}”"], ur: ["نیا اشتہار آپ کی طلب سے میل کھاتا ہے", "آپ کی طلب «{title}» — میل کھاتا اشتہار: «{listing}»"], hi: ["नया विज्ञापन आपकी मांग से मेल खाता है", "आपकी मांग «{title}» — मेल खाता विज्ञापन: «{listing}»"], bn: ["নতুন বিজ্ঞাপন আপনার চাহিদার সাথে মেলে", "আপনার চাহিদা «{title}» — মিলে যাওয়া বিজ্ঞাপন: «{listing}»"], fr: ["Nouvelle annonce pour votre demande", "Votre demande « {title} » — annonce correspondante : « {listing} »"] },
  haggle_counter: { ar: ["عرض مضاد تلقائي", "ردّ البائع تلقائيًا على عرضك في «{title}» بعرض مضاد {amount} — اقبله أو ارفضه"], en: ["Automatic counter-offer", "The seller's structured haggle countered your offer on “{title}” at {amount} — accept or decline"], ur: ["خودکار جوابی پیشکش", "«{title}» پر آپ کی پیشکش کا خودکار جواب {amount} ہے — قبول کریں یا رد کریں"], hi: ["स्वचालित जवाबी प्रस्ताव", "«{title}» पर आपके प्रस्ताव का स्वचालित जवाब {amount} है — स्वीकार करें या अस्वीकार करें"], bn: ["স্বয়ংক্রিয় পাল্টা প্রস্তাব", "«{title}»-এ আপনার প্রস্তাবের স্বয়ংক্রিয় পাল্টা প্রস্তাব {amount} — গ্রহণ বা প্রত্যাখ্যান করুন"], fr: ["Contre-offre automatique", "La négociation structurée du vendeur a contre-proposé {amount} pour « {title} » — acceptez ou refusez"] },
  haggle_declined: { ar: ["عرضك أقل مما يقبله البائع", "شكرًا لعرضك على «{title}» — البائع لا يقبل هذا السعر، جرّب عرضًا أقرب للسعر المعلن"], en: ["Below what the seller accepts", "Thanks for your offer on “{title}” — the seller cannot accept that price; try closer to the asking price"], ur: ["بیچنے والے کی قبولیت سے کم", "«{title}» پر پیشکش کا شکریہ — بیچنے والا یہ قیمت قبول نہیں کر سکتا، مطلوبہ قیمت کے قریب کوشش کریں"], hi: ["विक्रेता की स्वीकृति से कम", "«{title}» पर प्रस्ताव के लिए धन्यवाद — विक्रेता यह मूल्य स्वीकार नहीं कर सकता, मांगी कीमत के करीब प्रयास करें"], bn: ["বিক্রেতার গ্রহণযোগ্যতার নিচে", "«{title}»-এ প্রস্তাবের জন্য ধন্যবাদ — বিক্রেতা এই দাম গ্রহণ করতে পারবেন না, চাওয়া দামের কাছাকাছি চেষ্টা করুন"], fr: ["En dessous de ce que le vendeur accepte", "Merci pour votre offre sur « {title} » — le vendeur ne peut pas accepter ce prix ; essayez plus près du prix demandé"] },
  abandoned_draft: { ar: ["أكمل إعلانك الآن", "{body}"], en: ["Finish your listing", "{body}"], ur: ["اپنا اشتہار مکمل کریں", "{body}"], hi: ["अपना विज्ञापन पूरा करें", "{body}"], bn: ["আপনার বিজ্ঞাপন শেষ করুন", "{body}"], fr: ["Terminez votre annonce", "{body}"] },
  reengage: { ar: ["اشتقنا لك", "إعلانات جديدة وصفقات في بلدك بانتظارك — افتح شاري الآن."], en: ["We miss you", "New listings and deals in your country are waiting — open Shaary now."], ur: ["آپ کی یاد آئی", "آپ کے ملک میں نئے اشتہارات اور سودے منتظر ہیں — ابھی شاری کھولیں۔"], hi: ["आपकी याद आई", "आपके देश में नए विज्ञापन और सौदे प्रतीक्षा कर रहे हैं — अभी हराज प्लस खोलें।"], bn: ["আপনাকে মিস করছি", "আপনার দেশে নতুন বিজ্ঞাপন ও ডিল অপেক্ষা করছে — এখনই শারি খুলুন।"], fr: ["Vous nous manquez", "De nouvelles annonces et offres dans votre pays vous attendent — ouvrez Shaary."] },
  viewed_bought_found: { ar: ["هل اشتريت أو وجدت ما تبحث عنه؟", "شاهدت «{title}» — هل اشتريته أو وجدت بديلاً؟ إن لم تجد بعد، ما زال الإعلان متاحاً للتواصل مع البائع"], en: ["Did you buy or find what you wanted?", "You viewed “{title}” — did you buy it or find an alternative? If not yet, it is still available to contact the seller"], ur: ["کیا آپ نے خرید لیا یا مطلوبہ چیز مل گئی؟", "آپ نے «{title}» دیکھا تھا — خرید لیا یا متبادل مل گیا؟ اگر نہیں تو اشتہار اب بھی دستیاب ہے"], hi: ["क्या आपने खरीदा या मनचाही चीज़ मिल गई?", "आपने «{title}» देखा था — खरीदा या विकल्प मिला? यदि नहीं, तो विज्ञापन अभी भी उपलब्ध है"], bn: ["কিনেছেন বা কাঙ্ক্ষিত জিনিস পেয়েছেন?", "আপনি «{title}» দেখেছিলেন — কিনেছেন বা বিকল্প পেয়েছেন? না হলে বিজ্ঞাপনটি এখনও আছে"], fr: ["Avez-vous acheté ou trouvé ce que vous cherchiez ?", "Vous avez vu « {title} » — acheté ou trouvé une alternative ? Sinon, l'annonce est toujours disponible"] },
  listing_stale_price: { ar: ["إعلانك يحتاج دفعة صغيرة", "«{title}» منشور منذ {days} يوم ولم يصله تفاعل يُذكر — جرّب صورة أوضح أو سعرًا أنسب أو جدّده مجانًا"], en: ["Your listing could use a nudge", "“{title}” has been up for {days} days with little engagement — try a clearer photo, a keener price, or renew it free"], ur: ["آپ کے اشتہار کو تھوڑی توجہ چاہیے", "«{title}» {days} دن سے ہے اور خاص ردعمل نہیں ملا — واضح تصویر، بہتر قیمت آزمائیں یا مفت تجدید کریں"], hi: ["आपके विज्ञापन को थोड़ी मदद चाहिए", "“{title}” {days} दिन से है और खास प्रतिक्रिया नहीं मिली — साफ़ फ़ोटो, बेहतर दाम आज़माएँ या मुफ़्त नवीनीकृत करें"], bn: ["আপনার বিজ্ঞাপনের একটু যত্ন দরকার", "«{title}» {days} দিন ধরে আছে, তেমন সাড়া পায়নি — পরিষ্কার ছবি, ভালো দাম চেষ্টা করুন বা ফ্রি নবায়ন করুন"], fr: ["Votre annonce mérite un coup de pouce", "« {title} » est en ligne depuis {days} jours sans grand écho — essayez une photo plus nette, un prix plus doux, ou renouvelez-la gratuitement"] },
  saved_search_match: { ar: ["إعلان جديد يطابق بحثك «{query}»", "«{title}» — {price}"], en: ["New listing matching your search “{query}”", "“{title}” — {price}"], ur: ["آپ کی تلاش «{query}» سے میل کھاتا نیا اشتہار", "«{title}» — {price}"], hi: ["आपकी खोज “{query}” से मेल खाता नया विज्ञापन", "“{title}” — {price}"], bn: ["আপনার খোঁজ “{query}”-এর সাথে মিলে যাওয়া নতুন বিজ্ঞাপন", "“{title}” — {price}"], fr: ["Nouvelle annonce pour votre recherche « {query} »", "« {title} » — {price}"] },
  listing_reconfirm_due: { ar: ["هل ما يزال إعلانك متاحًا؟", "«{title}» — أكّد توفره خلال {days} يوم ليبقى ظاهرًا للمشترين"], en: ["Is your listing still available?", "“{title}” — confirm within {days} day(s) to stay visible to buyers"], ur: ["کیا آپ کا اشتہار اب بھی دستیاب ہے؟", "«{title}» — {days} دن میں تصدیق کریں تاکہ خریداروں کو نظر آئے"], hi: ["क्या आपका विज्ञापन अभी भी उपलब्ध है?", "“{title}” — खरीदारों को दिखने के लिए {days} दिन में पुष्टि करें"], bn: ["আপনার বিজ্ঞাপন কি এখনও আছে?", "«{title}» — ক্রেতাদের কাছে থাকতে {days} দিনে নিশ্চিত করুন"], fr: ["Votre annonce est-elle toujours disponible ?", "« {title} » — confirmez sous {days} jour(s) pour rester visible"] },
  listing_reconfirm_expired: { ar: ["⌛ أُخفي إعلانك لعدم تأكيد التوفر", "«{title}» لم يعد ظاهرًا — جدّده بضغطة واحدة إذا كان ما يزال متاحًا"], en: ["⌛ Listing hidden: availability not confirmed", "“{title}” is no longer visible — renew in one tap if it is still available"], ur: ["⌛ دستیابی کی تصدیق نہ ہونے پر اشتہار چھپا", "«{title}» اب نظر نہیں آتا — اگر دستیاب ہے تو تجدید کریں"], hi: ["⌛ उपलब्धता की पुष्टि न होने से विज्ञापन छिपा", "“{title}” अब नहीं दिखता — उपलब्ध हो तो नवीनीकृत करें"], bn: ["⌛ প্রাপ্যতা নিশ্চিত না হওয়ায় বিজ্ঞাপন লুকানো", "«{title}» আর দেখা যাচ্ছে না — থাকলে নবায়ন করুন"], fr: ["⌛ Annonce masquée : disponibilité non confirmée", "« {title} » n'est plus visible — renouvelez si toujours disponible"] },
  price_drop_schedule: { ar: ["انخفض سعر إعلانك تلقائيًا", "أصبح سعر «{title}» الآن {price} وفق جدولة التخفيض التي فعّلتها"], en: ["Your listing price auto-dropped", "“{title}” is now {price} under your price-drop schedule"], ur: ["آپ کے اشتہار کی قیمت خودکار کم ہوئی", "«{title}» اب {price} ہے آپ کے شیڈول کے مطابق"], hi: ["आपके विज्ञापन की कीमत स्वतः घटी", "«{title}» अब {price} है आपके शेड्यूल के अनुसार"], bn: ["আপনার বিজ্ঞাপনের দাম স্বয়ংক্রিয় কমেছে", "«{title}» এখন {price} আপনার সময়সূচি অনুযায়ী"], fr: ["Prix de votre annonce baissé", "« {title} » est maintenant à {price} selon votre calendrier"] },
  publish_prompt: { ar: ["انشر إعلانك مجاناً", "عندك شيء للبيع؟ انشر إعلانك الآن مجاناً ليصل لمشترين في بلدك"], en: ["Post your listing for free", "Have something to sell? Post it now for free to reach buyers in your country"], ur: ["اپنا اشتہار مفت لگائیں", "کچھ بیچنا ہے؟ ابھی مفت اشتہار لگائیں تاکہ آپ کے ملک کے خریدار دیکھیں"], hi: ["अपना विज्ञापन मुफ़्त लगाएँ", "कुछ बेचना है? अभी मुफ़्त विज्ञापन लगाएँ ताकि आपके देश के खरीदार देखें"], bn: ["বিনামূল্যে বিজ্ঞাপন দিন", "কিছু বিক্রি করবেন? এখনই বিনামূল্যে বিজ্ঞাপন দিন যাতে আপনার দেশের ক্রেতারা দেখেন"], fr: ["Publiez votre annonce gratuitement", "Quelque chose à vendre ? Publiez gratuitement pour toucher les acheteurs de votre pays"] },
  periodic_digest: { ar: ["ملخص نشاط إعلاناتك", "خلال ٢٤ ساعة: {favorites} مفضلة جديدة، {offers} عرض سعر، {messages} رسالة غير مقروءة"], en: ["Your listings activity summary", "In 24 hours: {favorites} new favourites, {offers} price offers, {messages} unread messages"], ur: ["آپ کے اشتہارات کا خلاصہ", "٢٤ گھنٹوں میں: {favorites} نئے پسندیدہ، {offers} قیمت کی پیشکشیں، {messages} غیر پڑھے پیغامات"], hi: ["आपके विज्ञापनों का सारांश", "24 घंटे में: {favorites} नए पसंदीदा, {offers} मूल्य प्रस्ताव, {messages} अपठित संदेश"], bn: ["আপনার বিজ্ঞাপনের সারাংশ", "২৪ ঘণ্টায়: {favorites} নতুন পছন্দ, {offers} দামের প্রস্তাব, {messages} অপঠিত বার্তা"], fr: ["Résumé d'activité de vos annonces", "En 24 h : {favorites} nouveaux favoris, {offers} offres de prix, {messages} messages non lus"] },
  // i18n-data: S13 support/appeal templates (6 locales).
  support_ticket_new: { ar: ["تذكرة دعم جديدة", "وصلت تذكرة دعم جديدة: {subject}"], en: ["New support ticket", "A new support ticket arrived: {subject}"], ur: ["نیا سپورٹ ٹکٹ", "نیا سپورٹ ٹکٹ آیا ہے: {subject}"], hi: ["नया सहायता टिकट", "नया सहायता टिकट आया है: {subject}"], bn: ["নতুন সাপোর্ট টিকিট", "নতুন সাপোর্ট টিকিট এসেছে: {subject}"], fr: ["Nouveau ticket d’assistance", "Un nouveau ticket d’assistance est arrivé : {subject}"] },
  support_ticket_escalated: { ar: ["تصعيد تذكرة دعم", "صُعّدت تذكرة الدعم «{subject}» لتجاوزها مهلة الرد"], en: ["Support ticket escalated", "Support ticket “{subject}” was escalated after breaching its response deadline"], ur: ["سپورٹ ٹکٹ بڑھا دیا گیا", "سپورٹ ٹکٹ «{subject}» جواب کی مہلت گزرنے پر بڑھا دیا گیا"], hi: ["सहायता टिकट बढ़ाया गया", "सहायता टिकट «{subject}» जवाब की समय-सीमा बीतने पर बढ़ाया गया"], bn: ["সাপোর্ট টিকিট এসকেলেট হয়েছে", "উত্তরের সময়সীমা পেরোনোয় সাপোর্ট টিকিট «{subject}» এসকেলেট হয়েছে"], fr: ["Ticket d’assistance escaladé", "Le ticket « {subject} » a été escaladé après dépassement du délai de réponse"] },
  support_ticket_assigned: { ar: ["أُسندت إليك تذكرة دعم", "أُسندت إليك تذكرة الدعم «{subject}»"], en: ["Support ticket assigned to you", "Support ticket “{subject}” was assigned to you"], ur: ["سپورٹ ٹکٹ آپ کو سونپا گیا", "سپورٹ ٹکٹ «{subject}» آپ کو سونپا گیا"], hi: ["सहायता टिकट आपको सौंपा गया", "सहायता टिकट «{subject}» आपको सौंपा गया"], bn: ["সাপোর্ট টিকিট আপনাকে দেওয়া হয়েছে", "সাপোর্ট টিকিট «{subject}» আপনাকে দেওয়া হয়েছে"], fr: ["Ticket d’assistance assigné", "Le ticket « {subject} » vous a été assigné"] },
  account_ban_appeal_new: { ar: ["استئناف حظر حساب جديد", "وصل استئناف جديد على حظر حساب بانتظار المراجعة"], en: ["New account-ban appeal", "A new account-ban appeal is waiting for review"], ur: ["اکاؤنٹ پابندی کی نئی اپیل", "اکاؤنٹ پابندی کی نئی اپیل جائزے کی منتظر ہے"], hi: ["खाता प्रतिबंध की नई अपील", "खाता प्रतिबंध की नई अपील समीक्षा की प्रतीक्षा में है"], bn: ["অ্যাকাউন্ট নিষেধাজ্ঞার নতুন আপিল", "অ্যাকাউন্ট নিষেধাজ্ঞার নতুন আপিল পর্যালোচনার অপেক্ষায়"], fr: ["Nouvel appel de bannissement", "Un nouvel appel de bannissement de compte attend un examen"] },
  account_ban_appeal_decided: { ar: ["قرار استئناف حظر الحساب", "صدر قرار بشأن استئناف حظر حسابك: {decision}"], en: ["Account-ban appeal decision", "A decision was made on your account-ban appeal: {decision}"], ur: ["اکاؤنٹ پابندی اپیل کا فیصلہ", "آپ کی اکاؤنٹ پابندی اپیل پر فیصلہ ہو گیا: {decision}"], hi: ["खाता प्रतिबंध अपील का निर्णय", "आपकी खाता प्रतिबंध अपील पर निर्णय हो गया: {decision}"], bn: ["অ্যাকাউন্ট নিষেধাজ্ঞা আপিলের সিদ্ধান্ত", "আপনার অ্যাকাউন্ট নিষেধাজ্ঞা আপিলে সিদ্ধান্ত হয়েছে: {decision}"], fr: ["Décision sur l’appel de bannissement", "Une décision a été rendue sur votre appel : {decision}"] },
  account_banned: { ar: ["تم حظر حسابك", "حُظر حسابك. يمكنك تقديم استئناف مجاني من صفحة الاستئناف"], en: ["Your account was banned", "Your account was banned. You can file a free appeal from the appeal page"], ur: ["آپ کا اکاؤنٹ پابند کر دیا گیا", "آپ کا اکاؤنٹ پابند کر دیا گیا۔ اپیل صفحے سے مفت اپیل کر سکتے ہیں"], hi: ["आपका खाता प्रतिबंधित हुआ", "आपका खाता प्रतिबंधित हुआ। अपील पेज से मुफ़्त अपील कर सकते हैं"], bn: ["আপনার অ্যাকাউন্ট নিষিদ্ধ হয়েছে", "আপনার অ্যাকাউন্ট নিষিদ্ধ হয়েছে। আপিল পেজ থেকে বিনামূল্যে আপিল করতে পারেন"], fr: ["Votre compte a été banni", "Votre compte a été banni. Vous pouvez faire appel gratuitement depuis la page d’appel"] },
  support_user_reply: { ar: ["رد جديد على تذكرة دعم", "ردّ صاحب التذكرة «{subject}»"], en: ["New reply on a support ticket", "The ticket owner replied on “{subject}”"], ur: ["سپورٹ ٹکٹ پر نیا جواب", "ٹکٹ مالک نے «{subject}» پر جواب دیا"], hi: ["सहायता टिकट पर नया जवाब", "टिकट मालिक ने «{subject}» पर जवाब दिया"], bn: ["সাপোর্ট টিকিটে নতুন উত্তর", "টিকিটের মালিক «{subject}»-এ উত্তর দিয়েছেন"], fr: ["Nouvelle réponse sur un ticket", "Le propriétaire du ticket « {subject} » a répondu"] },
  broadcast: { ar: ['إعلان من المنصة', '{body}'], en: ['Platform announcement', '{body}'], ur: ['پلیٹ فارم کا اعلان', '{body}'], hi: ['प्लेटफ़ॉर्म घोषणा', '{body}'], bn: ['প্ল্যাটফর্ম ঘোষণা', '{body}'], fr: ['Annonce de la plateforme', '{body}'] },
};


// S13 canonical kind -> delivery category. Every built-in kind has an
// explicit category so the destination matrix is decidable per type:
// in-app always lands (subject to prefs/mutes), email only for the
// EMAIL_NOTIFICATION_CATEGORIES below and only on explicit opt-in,
// marketing/broadcast/digest/promo under the 2/day + 5/week caps,
// chat/call/offer/transactional/support exempt from those caps.
export const NOTIFICATION_KIND_CATEGORY: Record<string, string> = {
  chat_message: 'chat', incoming_call: 'call', missed_call: 'call', call_cancelled: 'call',
  support_reply: 'support', support_ticket_new: 'support',
  support_ticket_escalated: 'support', support_ticket_assigned: 'support',
  support_user_reply: 'support',
  account_ban_appeal_new: 'support', account_ban_appeal_decided: 'support',
  account_banned: 'support', account_unbanned: 'support',
  broadcast: 'broadcast', digest: 'digest', periodic_digest: 'digest',
  reengage: 'marketing', abandoned_draft: 'marketing',
  viewed_bought_found: 'marketing', publish_prompt: 'marketing',
  category_new_listing: 'marketing', seller_demand: 'marketing',
  listing_stale_price: 'marketing',
  saved_search: 'saved_search', saved_search_match: 'saved_search',
  price_alert: 'saved_search', wanted_match: 'saved_search',
  listing_offer: 'offer', listing_offer_update: 'offer',
  seller_offer: 'offer', seller_offer_update: 'offer',
  follower_offer: 'offer', offer_accepted: 'offer',
  offer_rejected: 'offer', offer_counter: 'offer',
  offer_auto_rejected: 'offer', haggle_counter: 'offer',
  haggle_declined: 'offer', bundle_offer: 'offer', bundle_update: 'offer',
};
export function notificationKindCategory(kind: unknown): string {
  return typeof kind === 'string' &&
    Object.prototype.hasOwnProperty.call(NOTIFICATION_KIND_CATEGORY, kind)
    ? NOTIFICATION_KIND_CATEGORY[kind]! : 'transactional';
}
export function emailEligibleKind(kind: unknown, category?: unknown): boolean {
  const cat = typeof category === 'string' && category
    ? category : notificationKindCategory(kind);
  return EMAIL_NOTIFICATION_CATEGORIES.has(cat);
}

function bad(code: string, extra: Row = {}): Response { return errorJson(400, code, code, extra); }
function notFoundRow(): Response { return errorJson(404, 'not_found', 'not_found'); }
function internalError(): Response { return errorJson(500, 'internal_error', 'internal_error'); }
// Malformed-input hardening (2026-12-22 audit): every id/key/token that
// reaches a bind or an echo is shape-checked; every DB row is re-validated
// before it is trusted or serialized; counts/changes fail closed; and no
// helper/DB/auth throw escapes a route or an exported best-effort hook.
const BAD_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/;
const BIDI_CHARS = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
function isPlainObject(v: unknown): v is Row {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
function cleanId(v: unknown, max = 128): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= max &&
    v !== '.' && v !== '..' && !/[\s/\\]/.test(v) && !BAD_CHARS.test(v) ? v : null;
}
function cleanToken(v: unknown, max = 100): string | null {
  return typeof v === 'string' && v.length >= 1 && v.length <= max &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v) ? v : null;
}
function stripInvisible(v: string): string {
  return v.replace(BIDI_CHARS, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
}
function freeText(v: unknown, max: number): string | null {
  if (typeof v !== 'string' || v.length > max * 2) return null;
  const out = stripInvisible(v).trim();
  return out.length >= 1 && out.length <= max ? out : null;
}
function bodyText(v: unknown, max: number): string | null {
  if (v === undefined) return '';
  if (typeof v !== 'string' || v.length > max * 2) return null;
  const out = stripInvisible(v).trim();
  return out.length <= max ? out : null;
}
function safeInt(v: unknown): number | null {
  if (typeof v === 'bigint') {
    return v >= BigInt(Number.MIN_SAFE_INTEGER) && v <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(v) : null;
  }
  return typeof v === 'number' && Number.isSafeInteger(v) ? v : null;
}
function countDisplay(v: unknown): number {
  const n = safeInt(v);
  return n !== null && n >= 0 ? n : 0;
}
/** COUNT(*) for a cap/rate decision: garbage fails CLOSED (Infinity). */
function countLimit(row: unknown): number {
  if (!isPlainObject(row)) return Number.POSITIVE_INFINITY;
  const n = safeInt(row.n);
  return n !== null && n >= 0 ? n : Number.POSITIVE_INFINITY;
}
function changesOf(res: unknown): number {
  if (!isPlainObject(res) || !isPlainObject(res.meta)) return 0;
  const n = safeInt(res.meta.changes);
  return n !== null && n >= 0 ? n : 0;
}
function validDb(db: unknown): db is D1Database {
  return !!db && typeof db === 'object' &&
    typeof (db as Row).prepare === 'function';
}
function safeSupported(cc: unknown): boolean {
  try { return typeof cc === 'string' && isSupportedCountry(cc) === true; }
  catch { return false; }
}
function safeDbForCountry(env: Env, cc: string): D1Database | null {
  try {
    const db: unknown = dbForCountry(env, cc);
    return validDb(db) ? db : null;
  } catch { return null; }
}
function normalizeCountry(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 10 || BAD_CHARS.test(v)) return null;
  const cc = v.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(cc) && safeSupported(cc) ? cc : null;
}
/** All country-ish query values (country/country_code/cc, repeats
 *  included) must agree on one supported country; disagreement or a
 *  malformed value is an error, never a silent substitution. Returns
 *  the agreed country, null when none was supplied, or 'invalid'. */
function queryCountry(url: URL): string | null | 'invalid' {
  const values: string[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    for (const value of url.searchParams.getAll(name)) {
      if (value.trim() !== '') values.push(value);
    }
  }
  if (values.length === 0) return null;
  const distinct = [...new Set(values.map((v) => normalizeCountry(v)))];
  return distinct.length === 1 && distinct[0] ? distinct[0] : 'invalid';
}
function bodyCountry(body: Row | undefined): string | null | 'invalid' {
  if (!body) return null;
  const values: unknown[] = [];
  for (const name of ['country', 'country_code', 'cc']) {
    if (body[name] !== undefined) values.push(body[name]);
  }
  if (values.length === 0) return null;
  const distinct = [...new Set(values.map((v) => normalizeCountry(v)))];
  return distinct.length === 1 && distinct[0] ? distinct[0] : 'invalid';
}
function sanitizeParams(v: unknown, depth = 0): Row {
  const out: Row = {};
  if (!isPlainObject(v)) return out;
  let count = 0;
  for (const [k, val] of Object.entries(v)) {
    if (count >= 32) break;
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    if (!cleanToken(k, 50)) continue;
    const clean = sanitizeValue(val, depth);
    if (clean === undefined) continue;
    out[k] = clean; count += 1;
  }
  while (Object.keys(out).length > 0 && JSON.stringify(out).length > 4000) {
    delete out[Object.keys(out)[Object.keys(out).length - 1]!];
  }
  return out;
}
function sanitizeValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return stripInvisible(v).slice(0, 300);
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'bigint') { const n = safeInt(v); return n === null ? undefined : n; }
  if (typeof v === 'boolean' || v === null) return v;
  if (Array.isArray(v) && depth < 2) {
    return v.slice(0, 20).map((x) => sanitizeValue(x, depth + 1))
      .filter((x) => x !== undefined);
  }
  if (isPlainObject(v) && depth < 2) return sanitizeParams(v, depth + 1);
  return undefined;
}
function parseJson(v: unknown): Row {
  if (typeof v !== 'string' || v.length > 16384) return {};
  try {
    const p: unknown = JSON.parse(v);
    return isPlainObject(p) ? sanitizeParams(p) : {};
  } catch { return {}; }
}
function boolMapFromJson(v: unknown): Row {
  if (typeof v !== 'string' || v.length > 16384) return {};
  try {
    const p: unknown = JSON.parse(v);
    if (!isPlainObject(p)) return {};
    const out: Row = {};
    for (const [k, val] of Object.entries(p)) {
      if (Object.keys(out).length >= 64) break;
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (/^[a-z0-9_-]{1,50}$/.test(k) && typeof val === 'boolean') out[k] = val;
    }
    return out;
  } catch { return {}; }
}
// Canonical notification pref keys (backend push_service.py
// CANONICAL_NOTIFICATION_PREFS, Smoke15-A): the flat boolean keys
// FastAPI GET /push/preferences returns and PUT accepts, and the web
// NotificationsPanel reads/writes one toggle at a time. Workers stores
// them in notification_preferences.categories_json (same store
// gap-routes notifSettings reads for /users/me/notifications/settings).
// Resolution mirrors backend resolve_notification_pref: stored value,
// else the split-out fallback key (listing_questions rode comments;
// category_alerts and deals rode broadcasts), else default on.
export const CANONICAL_NOTIFICATION_PREFS = [
  'messages', 'listing_status', 'deals', 'watchlist', 'broadcasts',
  'comments', 'listing_questions', 'price_alerts',
  'category_alerts', 'jobs', 'stale_listing_alerts',
] as const;
const PREF_FALLBACKS: Record<string, string> = {
  listing_questions: 'comments',
  category_alerts: 'broadcasts',
  deals: 'broadcasts',
};
export function legacyPushPrefs(categories: Row): Row {
  const out: Row = {};
  for (const key of CANONICAL_NOTIFICATION_PREFS) {
    const fallback = PREF_FALLBACKS[key];
    const value = typeof categories[key] === 'boolean' ? categories[key]
      : fallback && typeof categories[fallback] === 'boolean'
        ? categories[fallback] : true;
    out[key] = value;
  }
  return out;
}
// Legacy stored deep links pointed at routes that never existed
// (/chat/<convoId>, /sell?..., /admin/listings/<id>): the web SPA
// has no such routes (true 404 at the edge) and mobile routing
// matches none of them, so every chat-message / missed-call /
// seller-demand / moderation notification tap was a dead page.
// Normalize on read so already-stored inbox rows heal too.
function normalizeDeepLink(v: string): string {
  const chat = /^\/chat\/([^/?#]+)(\?[^#]*)?$/.exec(v);
  if (chat) {
    const rest = chat[2] ? '&' + chat[2].slice(1) : '';
    return `/chat?convo=${chat[1]}${rest}`;
  }
  if (v === '/sell' || v.startsWith('/sell?')) return '/post' + v.slice(5);
  if (/^\/admin\/listings\/[^/?#]+$/.test(v)) return '/admin?tab=moderation';
  return v;
}
// Notifications never route to a wallet/showcase/mission/ads/
// checkout/payment surface. The earned referral-coin pages
// (/coins, /referral) are the only economy destinations allowed.
const REMOVED_DEEP_LINK_RE =
  /(^|\/+)(wallet|showcase|missions?|ads|affiliate|checkout|payments?|billing|subscriptions?|premium|top-?up|stakes?|wagers?)(\/+|\?|#|$)/i;
const ALLOWED_COIN_KINDS = new Set([
  'coins_earned_referral', 'coins_spent_upgrade',
  'coins_expiring_soon', 'coins_expired', 'referral_review_rejected',
  'coins_clawback', 'coins_clawback_reversed',
]);
const REMOVED_KIND_RE =
  /(wallet|boost|showcase|stake|wager|affiliate|topup|checkout|payment|subscription|mission)/i;
const isRemovedKind = (kind: string): boolean =>
  !ALLOWED_COIN_KINDS.has(kind) &&
  (REMOVED_KIND_RE.test(kind) || /coin|referral/i.test(kind));
export function validDeepLink(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 500) return null;
  if (/[\s\\]/.test(v) || BAD_CHARS.test(v)) return null;
  if (v.startsWith('/') && !v.startsWith('//')) {
    return REMOVED_DEEP_LINK_RE.test(v) ? null : normalizeDeepLink(v);
  }
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    // Own hosts only, normalized to the internal path. Any other
    // https host used to be stored verbatim: web/mobile routers
    // reject foreign hosts, so the tap was a dead end, and the
    // inbox/push payload carried an arbitrary external URL under
    // the platform's name (phishing-shaped).
    if (!['shaary.net', 'www.shaary.net'].includes(u.hostname.toLowerCase())) {
      return null;
    }
    const path = `${u.pathname}${u.search}${u.hash}`;
    return REMOVED_DEEP_LINK_RE.test(u.pathname) ? null
      : normalizeDeepLink(path);
  } catch { return null; }
}
function validTs(v: unknown): number | null {
  const n = safeInt(v);
  return n !== null && n >= 0 && n <= 8_640_000_000_000_000 ? n : null;
}
const EXEMPT_CATEGORIES = new Set(['system', 'chat', 'call', 'offer', 'transactional', 'support', 'saved_search']);
// Backend _MUTE_EXEMPT_TYPES: a muted listing/kind must
// never silence a moderation flag to an admin.
const MUTE_EXEMPT_KINDS = new Set([
  'moderation_flagged', 'ai_moderation_flagged',
]);
function normalizeCategory(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const c = v.trim().toLowerCase();
  return /^[a-z][a-z0-9_-]{0,29}$/.test(c) ? c : null;
}
const EXPO_TOKEN = /^(?:ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9._-]{1,200}\]$/;
/** Streaming body read with a hard 65,536-BYTE cap (the shared reader
 *  counted characters after a full read, so multibyte bodies could
 *  exceed the cap several-fold). Plain-object JSON only. */
async function readBodyLocal(request: Request): Promise<Row | null> {
  try {
    const declared = request.headers.get('content-length');
    if (declared !== null && /^\d+$/.test(declared) && Number(declared) > 65536) return null;
    if (!request.body) return null;
    const reader = request.body.getReader();
    const chunks: Uint8Array[] = []; let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > 65536) { try { await reader.cancel(); } catch { /* noop */ } return null; }
      chunks.push(value);
    }
    const buf = new Uint8Array(total); let off = 0;
    for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buf));
    return isPlainObject(parsed) ? parsed : null;
  } catch { return null; }
}
function safeDecode(s: string): string | null { try { return decodeURIComponent(s); } catch { return null; } }
export function renderTemplateText(text: string, params: Row): string {
  const safeText = typeof text === 'string' ? text.slice(0, 2000) : '';
  const safeParams = isPlainObject(params) ? params : {};
  return safeText.replace(/\{(\w+)\}/g, (_m, k: string) => {
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') return '';
    const v = safeParams[k];
    if (typeof v === 'string') return stripInvisible(v).slice(0, 300);
    if (typeof v === 'number' && Number.isFinite(v)) return String(v).slice(0, 300);
    if (typeof v === 'bigint') return String(v).slice(0, 300);
    return '';
  });
}
// i18n-data: generic notification fallback, 6 locales
const GENERIC_NOTIF: Record<string, [string, string]> = {
  ar: ['إشعار جديد', 'لديك إشعار جديد'], en: ['New notification', 'You have a new notification'],
  ur: ['نیا نوٹیفکیشن', 'آپ کے پاس نیا نوٹیفکیشن ہے'], hi: ['नई सूचना', 'आपके पास नई सूचना है'],
  bn: ['নতুন বিজ্ঞপ্তি', 'আপনার নতুন বিজ্ঞপ্তি আছে'], fr: ['Nouvelle notification', 'Vous avez une nouvelle notification'],
};
/** Rendered title/body for one notification row/input. Template key is
 *  derived from title_key (notifications.<key>.title) with kind as the
 *  fallback, so car_document_expiry rows (template car_document_*)
 *  and plain kinds both resolve. Unknown kinds get a generic localized
 *  text — clients must never render a blank title or a raw kind token. */
// Stored admin templates (post-766 audit): the panel CRUD wrote
// notification_templates rows that NO sender or inbox render ever
// read -- every notification rendered the built-in text, so
// editing/deactivating a template silently did nothing. Active
// stored rows for the country now overlay the built-ins (exact
// locale first, then ar) in inbox list, push and email renders.
export type StoredTemplates = Map<string, [string, string]>;
export async function loadStoredTemplates(
  db: D1Database, country: string,
): Promise<StoredTemplates> {
  const out: StoredTemplates = new Map();
  try {
    if (!validDb(db) || !safeSupported(country)) return out;
    const res: unknown = await db.prepare(
      'SELECT key, locale, title, body FROM notification_templates ' +
      'WHERE country_code = ? AND active = 1 LIMIT 500',
    ).bind(country).all<Row>();
    const rows = isPlainObject(res) && Array.isArray(res.results)
      ? res.results : [];
    for (const r of rows) {
      if (!isPlainObject(r) || !cleanToken(r.key, 100) ||
          !(LOCALES as readonly string[]).includes(r.locale as string) ||
          typeof r.title !== 'string' || r.title.length > 200 ||
          BAD_CHARS.test(r.title) ||
          typeof r.body !== 'string' || r.body.length > 1000 ||
          BAD_CHARS.test(r.body.replace(/\n/g, ''))) continue;
      out.set(`${r.key}:${r.locale}`, [r.title, r.body]);
    }
  } catch { /* storage failure renders built-ins, never blanks */ }
  return out;
}
export function renderNotificationText(
  kind: unknown, titleKey: unknown, params: unknown, locale: unknown,
  stored?: StoredTemplates | null,
): { title: string; body: string } {
  const loc = typeof locale === 'string' &&
    (LOCALES as readonly string[]).includes(locale) ? locale : 'ar';
  const fromKey = typeof titleKey === 'string'
    ? titleKey.replace(/^notifications\./, '').replace(/\.(title|body)$/, '') : '';
  const key = Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, fromKey)
    ? fromKey
    : (typeof kind === 'string' &&
        Object.prototype.hasOwnProperty.call(BUILTIN_TEMPLATES, kind) ? kind : '');
  let storedTpl: [string, string] | undefined;
  if (stored && stored.size > 0) {
    for (const cand of [fromKey, typeof kind === 'string' ? kind : '']) {
      if (!cand) continue;
      storedTpl = stored.get(`${cand}:${loc}`) ?? stored.get(`${cand}:ar`);
      if (storedTpl) break;
    }
  }
  const tpl = storedTpl
    ?? (key ? BUILTIN_TEMPLATES[key]?.[loc] ?? BUILTIN_TEMPLATES[key]?.ar : undefined)
    ?? GENERIC_NOTIF[loc] ?? GENERIC_NOTIF.ar!;
  const safeParams = isPlainObject(params) ? params : {};
  return {
    title: renderTemplateText(tpl[0], safeParams).slice(0, 200),
    body: renderTemplateText(tpl[1], safeParams).slice(0, 500),
  };
}
async function audit(db: D1Database, country: string, actorId: string, action: string, targetId: string | null, details: Row = {}): Promise<void> {
  try {
    await db.prepare('INSERT INTO audit_log (id, country_code, actor_id, actor_kind, action, target_type, target_id, details_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), country, actorId, 'admin', action, 'notification', targetId, JSON.stringify(sanitizeParams(details)), Date.now()).run();
  } catch { /* audit table from phase5; never block delivery */ }
}

interface StaffCtx { actor: Actor; db: D1Database; country: string }
/** A malformed actor (helper bug / tampered row) must never be trusted:
 *  exact supported country, clean id, usable DB handle. */
function validActor(v: unknown): Actor | null {
  try {
    if (!isActor(v as Actor)) return null;
  } catch { return null; }
  const actor = v as Actor;
  if (!isPlainObject(actor.user) || !validDb(actor.db)) return null;
  if (!cleanId(actor.user.id) || !safeSupported(actor.user.country_code)) return null;
  if (actor.user.deleted_at !== null && actor.user.deleted_at !== undefined) return null;
  if (actor.user.status !== undefined && actor.user.status !== 'active') return null;
  return actor;
}
async function requireAdmin(request: Request, env: Env, url: URL, body?: Row): Promise<StaffCtx | { error: Response }> {
  const rawActor: unknown = await requireActor(request, env, 'admin', url.pathname);
  const actor = validActor(rawActor);
  if (!actor) {
    return isPlainObject(rawActor) && rawActor.error instanceof Response
      ? { error: rawActor.error } : { error: internalError() };
  }
  if (actor.adminMfaBlocked) return { error: errorJson(403, 'admin_mfa_required', 'admin_mfa_required') };
  if (actor.user.role !== 'admin') return { error: errorJson(403, 'admin_required', 'admin_required') };
  const q = queryCountry(url);
  const b = bodyCountry(body);
  if (q === 'invalid' || b === 'invalid' || (q !== null && b !== null && q !== b)) {
    return { error: bad('country_unsupported') };
  }
  const country = q ?? b ?? actor.user.country_code;
  const db = country === actor.user.country_code ? actor.db : safeDbForCountry(env, country);
  if (!db) return { error: internalError() };
  return { actor, db, country };
}
function isStaff(v: StaffCtx | { error: Response }): v is StaffCtx { return !('error' in v); }

async function getPrefs(db: D1Database, userId: string): Promise<Row | null> {
  // Notification language: the prefs row's locale, kept in sync
  // with the account language at both write points (PUT /users/me
  // language and PUT /push/preferences locale). Before that sync
  // the column was written by nobody -- phase6 inserts defaulted
  // it to 'ar' and no client ever PUT it -- so inbox/push/email
  // rendered Arabic for en/ur/hi/bn/fr users forever (post-768
  // audit). A user with no prefs row gets synthetic defaults
  // carrying users.locale instead of null (read as Arabic).
  const row: unknown = await db.prepare(
    'SELECT p.*, u.locale AS user_locale FROM users u ' +
    'LEFT JOIN notification_preferences p ON p.user_id = u.id WHERE u.id = ?',
  ).bind(userId).first<Row>();
  if (!isPlainObject(row)) return null;
  const userLocale = (LOCALES as readonly string[])
    .includes(row.user_locale as string) ? row.user_locale as string : null;
  if (row.user_id === userId) {
    const { user_locale: _ignored, ...prefs } = row;
    return prefs;
  }
  return {
    user_id: userId, categories_json: null, channels_json: null,
    digest_enabled: 1, quiet_start: null, quiet_end: null,
    locale: userLocale ?? 'ar',
  };
}
// Canonical user toggles (messages/listing_status/...) are stored in
// categories_json, but delivery families use internal categories
// (chat/transactional/offer/...) and kinds. Without this mapping every
// switch in the web/mobile settings UI was a no-op: cats['chat'] is
// never set by a 'messages' toggle, cats['broadcast'] never by
// 'broadcasts', and so on (lane D audit 2026-12-29). Kind wins over
// category; safety/transactional kinds with no toggle (moderation,
// verification, deal/delivery, incoming/missed call) stay exempt so a
// messages toggle can never silence a ringing call or a fraud flag.
const KIND_PREF_KEYS: Record<string, string> = {
  chat_message: 'messages',
  listing_approved: 'listing_status', listing_rejected: 'listing_status',
  listing_removed: 'listing_status', listing_hidden: 'listing_status',
  listing_expiring: 'listing_status',
  listing_expired: 'listing_status', appeal_approved: 'listing_status',
  appeal_rejected: 'listing_status',
  auction_outbid: 'deals', auction_won: 'deals', auction_ended: 'deals',
  auction_cancelled: 'deals', auction_relisted: 'deals',
  auction_sold: 'deals', auction_bid: 'deals', follower_offer: 'deals',
  bundle_offer: 'deals', bundle_update: 'deals',
  price_drop: 'price_alerts', price_alert: 'price_alerts',
  price_drop_digest: 'price_alerts',
  saved_search: 'category_alerts', saved_search_match: 'category_alerts',
  wanted_match: 'category_alerts', seller_demand: 'category_alerts',
  buy_request_match: 'category_alerts',
  follow_new_listing: 'category_alerts', buy_request_response: 'category_alerts',
  listing_comment: 'comments', comment_reply: 'comments',
  comment_rejected: 'comments',
  listing_question: 'listing_questions',
  question_answered: 'listing_questions',
  question_rejected: 'listing_questions',
  job_application: 'jobs', job_application_update: 'jobs',
  listing_stale_price: 'stale_listing_alerts',
  broadcast: 'broadcasts',
};
const CATEGORY_PREF_KEYS: Record<string, string> = {
  chat: 'messages', broadcast: 'broadcasts', marketing: 'broadcasts',
  promo: 'broadcasts', saved_search: 'category_alerts',
};
export function notificationPrefKey(kind: unknown, category: unknown): string | null {
  if (typeof kind === 'string' &&
      Object.prototype.hasOwnProperty.call(KIND_PREF_KEYS, kind)) {
    return KIND_PREF_KEYS[kind]!;
  }
  if (typeof category === 'string' &&
      Object.prototype.hasOwnProperty.call(CATEGORY_PREF_KEYS, category)) {
    return CATEGORY_PREF_KEYS[category]!;
  }
  // A caller already using a canonical key keeps working verbatim.
  if (typeof category === 'string' &&
      (CANONICAL_NOTIFICATION_PREFS as readonly string[]).includes(category)) {
    return category;
  }
  return null;
}
// Legacy watchlist gate (backend alert_dispatch/server price-drop):
// the web+mobile 'watchlist' toggle governed saved-search matches
// and watched-listing price drops. Workers remapped those kinds to
// category_alerts/price_alerts and never consulted 'watchlist'
// again, so the toggle shown in both clients was dead (post-767
// audit). It stays a second gate: either toggle off silences.
const WATCHLIST_KINDS = new Set([
  'saved_search', 'saved_search_match', 'wanted_match',
  'price_drop', 'price_alert', 'price_drop_digest',
]);
export function watchlistGateApplies(kind: unknown): boolean {
  return typeof kind === 'string' && WATCHLIST_KINDS.has(kind);
}
function prefAllows(prefs: Row | null, category: string, channel: string, kind?: string): boolean {
  if (!prefs) return true;
  const cats = boolMapFromJson(prefs.categories_json);
  // Global switch (S13): off silences push + email for every kind;
  // the in-app inbox row still lands so support/moderation outcomes
  // are never lost (mirrors the Python notifications_enabled rule).
  if (channel !== 'inbox' && cats.notifications_enabled === false) return false;
  if (cats[category] === false) return false;
  const prefKey = notificationPrefKey(kind, category);
  if (prefKey && cats[prefKey] === false) return false;
  if (watchlistGateApplies(kind) && cats.watchlist === false) return false;
  // Split-out fallbacks mirror legacyPushPrefs: a stored comments=false
  // from before listing_questions existed still silences questions.
  const fallback = prefKey ? PREF_FALLBACKS[prefKey] : undefined;
  if (prefKey && cats[prefKey] === undefined && fallback &&
      cats[fallback] === false) return false;
  const chans = boolMapFromJson(prefs.channels_json);
  if (chans[channel] === false) return false;
  return true;
}
async function isMuted(db: D1Database, userId: string, kind: string, params: Row): Promise<boolean> {
  const targets: Array<[string, string]> = [['kind', kind]];
  // Every scope the web/mobile UI can set must be checked here, or the
  // mute button silently does nothing: 'seller' (listing detail) and
  // 'search' (saved searches) were accepted by the mutes API and shown
  // as muted in both clients but never consulted (2026-12-29 lane B).
  // The actor travels under several param names by family (chat/offer
  // from_user_id, trade sender_id, call caller_id, seller_id), so the
  // seller/user scopes check all of them.
  for (const [scope, key] of [
    ['user', 'from_user_id'], ['user', 'sender_id'],
    ['user', 'caller_id'], ['user', 'seller_id'],
    ['seller', 'from_user_id'], ['seller', 'sender_id'],
    ['seller', 'caller_id'], ['seller', 'seller_id'],
    ['conversation', 'conversation_id'], ['listing', 'listing_id'],
    ['category', 'category_id'], ['search', 'saved_search_id'],
  ] as const) {
    const v = cleanId(params[key], 200);
    if (v) targets.push([scope, v]);
  }
  // One probe for all scopes instead of up to 13 sequential
  // round-trips per notification (chat push paid 4).
  const unique = [...new Map(targets.map(
    ([scope, target]) => [`${scope}\0${target}`, [scope, target]] as const,
  )).values()];
  const pairs = unique.map(() => '(scope = ? AND target_id = ?)').join(' OR ');
  const row: unknown = await db.prepare(
    `SELECT 1 AS x FROM notification_mutes WHERE user_id = ? AND (${pairs}) LIMIT 1`,
  ).bind(userId, ...unique.flat()).first<Row>();
  return isPlainObject(row) && row.x === 1;
}
// Vacation pause (post-770 audit): the web+mobile vacation checkbox
// ("pause non-essential notifications while away") stored
// user_vacation_modes.pause_notifications and echoed it back, but no
// delivery path ever read it -- every notification still landed.
// Legacy semantics (backend/adjacent_features.py vacation_suppresses):
// while vacation is active in the recipient's country and the toggle
// is on, non-essential kinds are suppressed entirely (no inbox, no
// push, no email); account-security/moderation kinds always pass.
// Fail-open: a gate read error never loses a notification.
export const VACATION_ESSENTIAL_MARKERS = [
  'security', 'mfa', 'password', 'moderation', 'appeal',
  'admin', 'account_', 'verification_expired',
] as const;
export function vacationEssentialKind(kind: unknown): boolean {
  if (typeof kind !== 'string') return false;
  const k = kind.toLowerCase();
  return VACATION_ESSENTIAL_MARKERS.some((marker) => k.includes(marker));
}
export async function vacationPausesNotifications(
  db: D1Database, userId: string, country: string, now: number,
): Promise<boolean> {
  try {
    const row: unknown = await db.prepare(
      'SELECT 1 AS x FROM user_vacation_modes WHERE user_id = ? ' +
      'AND country_code = ? AND active = 1 AND pause_notifications = 1 ' +
      'AND ends_at > ? LIMIT 1',
    ).bind(userId, country, now).first<Row>();
    return isPlainObject(row) && row.x === 1;
  } catch { return false; }
}
// Conversation mute (post-773 audit): both clients' per-conversation
// "mute notifications" toggle stores conversation_participants
// .muted_until, but no delivery path ever read it -- the inbox row
// and the push for every new message still landed, exactly as if
// the toggle did not exist (the notification_mutes table checked
// above is a different store the chat UI never writes). A muted
// conversation still rings for calls (pushIncomingCall, matching
// WhatsApp); message + missed-call notifications silence.
// Fail-open like vacation: a gate read error never loses a row.
export async function conversationMuted(
  db: D1Database, conversationId: string, userId: string, now: number,
): Promise<boolean> {
  try {
    const row: unknown = await db.prepare(
      'SELECT 1 AS x FROM conversation_participants ' +
      'WHERE conversation_id = ? AND user_id = ? AND muted_until > ? LIMIT 1',
    ).bind(conversationId, userId, now).first<Row>();
    return isPlainObject(row) && row.x === 1;
  } catch { return false; }
}
async function capExceeded(db: D1Database, userId: string, now: number): Promise<boolean> {
  const marks = CAPPED_CATEGORIES.map(() => '?').join(',');
  // One week-window scan with a conditional day count instead of
  // scanning the day subset and then the whole week again.
  const row: unknown = await db.prepare(
    `SELECT COUNT(*) AS week_n, ` +
    `COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS day_n ` +
    `FROM notifications WHERE user_id = ? AND category IN (${marks}) AND created_at >= ?`,
  ).bind(now - DAY, userId, ...CAPPED_CATEGORIES, now - 7 * DAY)
    .first<{ week_n: number; day_n: number }>();
  if (!isPlainObject(row)) return true; // garbage count: fail closed
  const dayN = countLimit({ n: row.day_n });
  const weekN = countLimit({ n: row.week_n });
  if (!Number.isFinite(dayN) || !Number.isFinite(weekN)) return true;
  return dayN >= CAP_PER_DAY || weekN >= CAP_PER_WEEK;
}
async function recordDelivery(db: D1Database, nId: string | null, userId: string, country: string, channel: string, status: string, provider = '', error = ''): Promise<void> {
  try {
    await db.prepare('INSERT INTO notification_deliveries (id, notification_id, user_id, country_code, channel, status, provider, error, attempts, created_at, sent_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(crypto.randomUUID(), nId, userId, country, channel, status, provider, stripInvisible(String(error)).slice(0, 500), status === 'sent' || status === 'failed' ? 1 : 0, Date.now(), status === 'sent' ? Date.now() : null).run();
  } catch { /* delivery log is best-effort; never fail the notification */ }
}

// Opt-in email channel (2026-12-29): email/Telegram were login-only,
// so with APNs/FCM credentials deferred by the owner a closed app had
// no reachable channel at all. Email is OFF unless the user explicitly
// sets channels.email=true (prefAllows defaults on, so it must never
// gate this), only to a verified address, only for decision-grade
// categories (never chat/call/digest/marketing), capped per day, and
// every outcome lands in notification_deliveries like push.
export const EMAIL_NOTIFICATION_CATEGORIES = new Set([
  'transactional', 'offer', 'system', 'saved_search', 'support',
]);
export const EMAIL_NOTIFICATION_DAILY_CAP = 10;
export function emailChannelOptedIn(prefs: Row | null): boolean {
  if (!prefs) return false;
  return boolMapFromJson(prefs.channels_json).email === true;
}
const EMAIL_FOOTER: Record<string, string> = {
  ar: 'تصلك هذه الرسالة لأنك فعّلت إشعارات البريد في شاري. يمكنك إيقافها من إعدادات الإشعارات.',
  en: 'You receive this because you enabled email notifications on Shaary. Turn them off in notification settings.',
  ur: 'یہ پیغام اس لیے ملا کہ آپ نے شاری پر ای میل اطلاعات فعال کی ہیں۔ اطلاعاتی ترتیبات سے بند کریں۔',
  hi: 'यह संदेश इसलिए मिला क्योंकि आपने Shaary पर ईमेल सूचनाएँ चालू की हैं। सूचना सेटिंग्स से बंद करें।',
  bn: 'Shaary-তে ইমেইল বিজ্ঞপ্তি চালু থাকায় এই বার্তা পেয়েছেন। বিজ্ঞপ্তি সেটিংস থেকে বন্ধ করুন।',
  fr: 'Vous recevez ceci car les notifications par e-mail sont activées sur Shaary. Désactivez-les dans les réglages.',
};
async function emailNotifyUser(
  env: Env, db: D1Database, user: Row, prefs: Row | null,
  nId: string, country: string, kind: string, category: string,
  titleKey: string, params: Row,
  deepLink: string | null, now: number,
): Promise<void> {
  const userId = user.id as string;
  if (!EMAIL_NOTIFICATION_CATEGORIES.has(category)) return;
  if (!emailChannelOptedIn(prefs)) return;
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  const verified = typeof user.email_verified_at === 'number'
    && Number.isFinite(user.email_verified_at) && user.email_verified_at > 0;
  if (!verified || email.length > 254
      || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || BAD_CHARS.test(email)) {
    await recordDelivery(db, nId, userId, country, 'email', 'skipped_pref', 'resend', 'email_unverified');
    return;
  }
  const key = typeof env?.RESEND_API_KEY === 'string' && env.RESEND_API_KEY
    && !/[\s\u0000-\u001f\u007f]/.test(env.RESEND_API_KEY) ? env.RESEND_API_KEY
    : typeof env?.EMAIL_API_KEY === 'string' && env.EMAIL_API_KEY
      && !/[\s\u0000-\u001f\u007f]/.test(env.EMAIL_API_KEY) ? env.EMAIL_API_KEY : '';
  const from = typeof env?.EMAIL_OTP_FROM === 'string'
    && !/[\u0000-\u001f\u007f]/.test(env.EMAIL_OTP_FROM) ? env.EMAIL_OTP_FROM : '';
  if (!key || !from) {
    await recordDelivery(db, nId, userId, country, 'email', 'unconfigured', 'resend');
    return;
  }
  try {
    const sent: unknown = await db.prepare(
      "SELECT COUNT(*) AS n FROM notification_deliveries WHERE user_id = ? AND channel = 'email' AND status = 'sent' AND created_at >= ?",
    ).bind(userId, now - DAY).first<Row>();
    if (countLimit(sent) >= EMAIL_NOTIFICATION_DAILY_CAP) {
      await recordDelivery(db, nId, userId, country, 'email', 'skipped_cap', 'resend');
      return;
    }
  } catch { /* cap read failure must not mail unbounded: fail closed */
    await recordDelivery(db, nId, userId, country, 'email', 'failed', 'resend', 'cap_read_failed');
    return;
  }
  const locale = prefs && (LOCALES as readonly string[]).includes(prefs.locale as string)
    ? prefs.locale as string : 'ar';
  const rendered = renderNotificationText(kind, titleKey, params, locale,
    await loadStoredTemplates(db, country));
  const link = deepLink && deepLink.startsWith('/') && !deepLink.startsWith('//')
    ? `https://www.shaary.net${deepLink}` : null;
  const text = [rendered.body, link ?? '', EMAIL_FOOTER[locale] ?? EMAIL_FOOTER.ar]
    .filter(Boolean).join('\n\n');
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'manual',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from, to: [email],
        subject: (rendered.title || 'Shaary').slice(0, 200),
        text: text.slice(0, 4000),
      }),
    });
    if (res.ok) await recordDelivery(db, nId, userId, country, 'email', 'sent', 'resend');
    else await recordDelivery(db, nId, userId, country, 'email', 'failed', 'resend', `http_${res.status}`);
  } catch (e) {
    await recordDelivery(db, nId, userId, country, 'email', 'failed', 'resend',
      e instanceof Error ? e.message : 'fetch_failed');
  }
}

export interface NotifyInput {
  userId: string; country: string; kind: string; category?: string;
  titleKey?: string; bodyKey?: string; params?: Row; deepLink?: string | null;
  dedupeKey?: string | null; priority?: string; push?: boolean;
}
/** Single entry for automatic notifications (chat/call/offer/digest hooks). */
export async function notifyUser(env: Env, db: D1Database, input: NotifyInput): Promise<{ status: string; id: string | null }> {
  try {
    if (!validDb(db) || !isPlainObject(input)) return { status: 'skipped_pref', id: null };
    const userId = cleanId(input.userId);
    const kind = cleanToken(input.kind, 64);
    const category = input.category === undefined ? notificationKindCategory(kind) : normalizeCategory(input.category);
    if (!userId || !kind || !category || !safeSupported(input.country)) {
      return { status: 'skipped_pref', id: null };
    }
    // S06: economy notification kinds are never created.
    if (isRemovedKind(kind)) return { status: 'skipped_pref', id: null };
    const country = input.country;
    const titleKey = input.titleKey === undefined ? `notifications.${kind}.title` : cleanToken(input.titleKey, 200);
    const bodyKey = input.bodyKey === undefined ? `notifications.${kind}.body` : cleanToken(input.bodyKey, 200);
    const dedupeKey = input.dedupeKey === undefined || input.dedupeKey === null
      ? null : cleanToken(input.dedupeKey, 200);
    if (!titleKey || !bodyKey || (input.dedupeKey != null && !dedupeKey)) {
      return { status: 'skipped_pref', id: null };
    }
    const priority = input.priority === 'high' ? 'high' : 'normal';
    const deepLink = input.deepLink == null ? null : validDeepLink(input.deepLink);
    const now = Date.now();
    const user: unknown = await db.prepare('SELECT id, country_code, status, deleted_at, email, email_verified_at FROM users WHERE id = ?').bind(userId).first<Row>();
    if (!isPlainObject(user) || user.id !== userId || user.deleted_at !== null || user.status !== 'active') {
      return { status: 'skipped_pref', id: null };
    }
    if (user.country_code !== country) return { status: 'skipped_pref', id: null }; // isolation: never cross-country
    const params = sanitizeParams(input.params ?? {});
    const prefs = await getPrefs(db, userId);
    if (!prefAllows(prefs, category, 'inbox', kind)) {
      await recordDelivery(db, null, userId, country, 'inbox', 'skipped_pref');
      return { status: 'skipped_pref', id: null };
    }
    if (!MUTE_EXEMPT_KINDS.has(kind) &&
        await isMuted(db, userId, kind, params)) {
      await recordDelivery(db, null, userId, country, 'inbox', 'skipped_mute');
      return { status: 'skipped_mute', id: null };
    }
    const mutedConvoId = (kind === 'chat_message' || kind === 'missed_call')
      ? cleanId(params.conversation_id) : null;
    if (mutedConvoId &&
        await conversationMuted(db, mutedConvoId, userId, now)) {
      await recordDelivery(db, null, userId, country, 'inbox', 'skipped_mute');
      return { status: 'skipped_mute', id: null };
    }
    if (!vacationEssentialKind(kind) &&
        await vacationPausesNotifications(db, userId, country, now)) {
      await recordDelivery(db, null, userId, country, 'inbox',
        'skipped_pref', '', 'vacation_paused');
      return { status: 'vacation_paused', id: null };
    }
    // Unknown categories are capped too: only the named transactional
    // set is exempt, so a case-variant/typo can never bypass the caps.
    if (!EXEMPT_CATEGORIES.has(category) && await capExceeded(db, userId, now)) {
      await recordDelivery(db, null, userId, country, 'inbox', 'skipped_cap');
      return { status: 'skipped_cap', id: null };
    }
    const id = crypto.randomUUID();
    const res: unknown = await db.prepare(
      'INSERT OR IGNORE INTO notifications (id, user_id, country_code, kind, title_key, body_key, params_json, deep_link, dedupe_key, category, priority, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).bind(id, userId, country, kind, titleKey, bodyKey, JSON.stringify(params),
      deepLink, dedupeKey, category, priority, now).run();
    if (changesOf(res) === 0) return { status: 'duplicate', id: null };
    // No inbox delivery row (quota audit 2027-01-02): the
    // notifications row itself is the inbox record, and every
    // delivery reader filters channel <> 'inbox' or a transport
    // channel -- the extra row (+ its indexes) was write-only,
    // one per notification. Chat inbox rows never wrote one.
    if (input.push !== false && prefAllows(prefs, category, 'push', kind)) {
      try {
        await pushToUser(env, db, userId, country, id,
          { userId, country, kind, category, titleKey, bodyKey, params, deepLink, dedupeKey, priority },
          { prefs });
      } catch { /* push transport is best-effort; inbox already landed */ }
    }
    try {
      // Email opt-in is necessary, not sufficient: the family toggle
      // (e.g. listing_status off) must silence email too.
      if (prefAllows(prefs, category, 'email', kind)) {
        await emailNotifyUser(env, db, user, prefs, id, country, kind,
          category, titleKey, params, deepLink, now);
      }
    } catch { /* email transport is best-effort; inbox already landed */ }
    return { status: 'sent', id };
  } catch {
    return { status: 'skipped_pref', id: null };
  }
}

function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function vapidJwt(env: Env, audience: string): Promise<string | null> {
  if (!env || typeof env.VAPID_PUBLIC_KEY !== 'string' || typeof env.VAPID_PRIVATE_KEY !== 'string' ||
    env.VAPID_PUBLIC_KEY.length > 200 || env.VAPID_PRIVATE_KEY.length > 200) return null;
  try {
    const raw = env.VAPID_PRIVATE_KEY.replace(/-/g, '+').replace(/_/g, '/');
    const priv = Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    const pubRaw = env.VAPID_PUBLIC_KEY.replace(/-/g, '+').replace(/_/g, '/');
    const pub = Uint8Array.from(atob(pubRaw.padEnd(Math.ceil(pubRaw.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
    if (pub.length !== 65 || priv.length !== 32) return null;
    const key = await crypto.subtle.importKey('jwk', {
      kty: 'EC', crv: 'P-256', d: b64url(priv),
      x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)),
    }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const enc = new TextEncoder();
    const head = b64url(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
    const body = b64url(enc.encode(JSON.stringify({
      aud: audience, exp: Math.floor(Date.now() / 1000) + 12 * 3600,
      sub: `mailto:${typeof env.VAPID_CLAIM_EMAIL === 'string' && /^[^\s@]+@[^\s@]+$/.test(env.VAPID_CLAIM_EMAIL) ? env.VAPID_CLAIM_EMAIL : 'admin@example.invalid'}`,
    })));
    const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`)));
    return `${head}.${body}.${b64url(sig)}`;
  } catch { return null; }
}

function b64urlDecode(value: unknown): Uint8Array | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 300) return null;
  try {
    const raw = value.replace(/-/g, '+').replace(/_/g, '/');
    return Uint8Array.from(atob(raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')), (c) => c.charCodeAt(0));
  } catch { return null; }
}
async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: salt as BufferSource, info: info as BufferSource }, key, length * 8));
}
/**
 * RFC 8291 + RFC 8188 aes128gcm web-push payload encryption.
 * Returns the full content-encoded body (salt | rs | idlen | ephemeral
 * public key | ciphertext) or null when subscription keys are missing/
 * malformed — caller then falls back to an empty-payload ping, never
 * sends plaintext. Payload is capped well under one 4096 record.
 */
export async function encryptWebPushPayload(
  payload: string, p256dh: unknown, auth: unknown,
): Promise<Uint8Array | null> {
  try {
    const uaPublic = b64urlDecode(p256dh);
    const authSecret = b64urlDecode(auth);
    if (!uaPublic || uaPublic.length !== 65 || uaPublic[0] !== 0x04) return null;
    if (!authSecret || authSecret.length < 16 || authSecret.length > 64) return null;
    const plaintext = new TextEncoder().encode(payload);
    if (plaintext.length > 3800) return null;
    const ephemeral = await crypto.subtle.generateKey(
      { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair;
    const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey) as ArrayBuffer);
    const uaKey = await crypto.subtle.importKey('raw', uaPublic as BufferSource,
      { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaKey } as SubtleCryptoDeriveKeyAlgorithm, ephemeral.privateKey, 256));
    const enc = new TextEncoder();
    const keyInfo = new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]);
    const ikm = await hkdf(shared, authSecret, keyInfo, 32);
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
    const aesKey = await crypto.subtle.importKey('raw', cek as BufferSource, 'AES-GCM', false, ['encrypt']);
    // Single record: plaintext || 0x02 final-record delimiter (RFC 8188).
    const record = new Uint8Array(plaintext.length + 1);
    record.set(plaintext); record[plaintext.length] = 0x02;
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce as BufferSource, tagLength: 128 }, aesKey, record as BufferSource));
    const rs = 4096;
    const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
    header.set(salt, 0);
    new DataView(header.buffer).setUint32(16, rs);
    header[20] = asPublic.length;
    header.set(asPublic, 21);
    const body = new Uint8Array(header.length + ciphertext.length);
    body.set(header); body.set(ciphertext, header.length);
    return body;
  } catch { return null; }
}

// Listing expiry notifications (24h free-listing model): the seller
// is warned once while renewal can still keep the listing live, and
// once after it expires. Before this sweep the cron flipped listings
// to 'expired' silently — the first sellers would lose visibility
// with no signal to renew. dedupe_key is per listing+expiry cycle, so
// a renewed listing warns again next cycle and hourly reruns never
// duplicate. The LEFT JOIN excludes already-notified rows so the
// bounded batch always advances; expired lookback is 7 days so a
// backlog drains across hourly runs without notifying ancient rows.
export const LISTING_EXPIRY_WARN_MS = 3 * 60 * 60 * 1000;
export async function sweepListingExpiryNotifications(
  env: Env, db: D1Database, now: number = Date.now(),
): Promise<{ expiring_sent: number; expired_sent: number;
  duplicates: number; skipped: number }> {
  const counts = { expiring_sent: 0, expired_sent: 0, duplicates: 0, skipped: 0 };
  if (!validDb(db) || !Number.isSafeInteger(now) || now <= 0) return counts;
  const jobs: Array<{ kind: string; sql: string; binds: unknown[] }> = [
    { kind: 'listing_expiring',
      sql: "SELECT l.id, l.seller_id, l.country_code, l.title, l.expires_at " +
        "FROM listings l LEFT JOIN notifications n " +
        "ON n.dedupe_key = 'listing_expiring:' || l.id || ':' || l.expires_at " +
        "WHERE l.status = 'active' AND l.deleted_at IS NULL " +
        "AND l.expires_at IS NOT NULL AND l.expires_at > ? AND l.expires_at <= ? " +
        "AND n.id IS NULL ORDER BY l.expires_at ASC LIMIT 500",
      binds: [now, now + LISTING_EXPIRY_WARN_MS] },
    { kind: 'listing_expired',
      sql: "SELECT l.id, l.seller_id, l.country_code, l.title, l.expires_at " +
        "FROM listings l LEFT JOIN notifications n " +
        "ON n.dedupe_key = 'listing_expired:' || l.id || ':' || l.expires_at " +
        "WHERE l.status = 'expired' AND l.deleted_at IS NULL " +
        "AND l.expires_at IS NOT NULL AND l.expires_at > ? AND l.expires_at <= ? " +
        "AND n.id IS NULL ORDER BY l.expires_at ASC LIMIT 500",
      binds: [now - 7 * DAY, now] },
  ];
  for (const job of jobs) {
    let rows: Row[] = [];
    try {
      const res: unknown = await db.prepare(job.sql).bind(...job.binds).all<Row>();
      rows = isPlainObject(res) && Array.isArray(res.results)
        ? res.results.filter(isPlainObject).slice(0, 500) : [];
    } catch { counts.skipped += 1; continue; }
    for (const row of rows) {
      const listingId = cleanId(row.id);
      const sellerId = cleanId(row.seller_id);
      const expiresAt = safeInt(row.expires_at);
      if (!listingId || !sellerId || expiresAt === null ||
          !safeSupported(row.country_code)) { counts.skipped += 1; continue; }
      const title = typeof row.title === 'string'
        ? stripInvisible(row.title).trim().slice(0, 80) : '';
      const result = await notifyUser(env, db, {
        userId: sellerId, country: row.country_code as string,
        kind: job.kind, category: 'transactional',
        params: { listing_id: listingId, title, expires_at: expiresAt },
        deepLink: '/my-listings',
        dedupeKey: `${job.kind}:${listingId}:${expiresAt}`,
      }).catch(() => null);
      if (result?.status === 'sent') {
        if (job.kind === 'listing_expiring') counts.expiring_sent += 1;
        else counts.expired_sent += 1;
      } else if (result?.status === 'duplicate') counts.duplicates += 1;
      else counts.skipped += 1;
    }
  }
  return counts;
}


// Stale-listing seller nudge (2026-12-31): an active listing that
// has sat 7-21 days since its last sort bump with near-zero
// engagement (<10 views, no favorites, no comments) earns ONE
// helpful tip through the normal notification path. Anti-annoyance
// is structural, not promised: category 'marketing' puts it under
// the 2/day + 5/week caps, the stale_listing_alerts toggle (and
// mutes/quiet hours) silences it, a per-listing 14-day cooldown and
// a per-seller cap of 3/week bound repetition, and the 21-day
// window edge means an ancient backlog is never suddenly nudged.
// It fires a week before the 14-day reconfirm prompt so the two
// never land together. Bounded 200 candidates per DB per run.
export const STALE_NUDGE_AFTER_DAYS = 7;
export const STALE_NUDGE_WINDOW_DAYS = 21;
export const STALE_NUDGE_COOLDOWN_DAYS = 14;
export const STALE_NUDGE_PER_SELLER_WEEK = 3;
export async function sweepStaleListingNotifications(
  env: Env, db: D1Database, now: number = Date.now(),
): Promise<{ sent: number; duplicates: number; skipped: number }> {
  const counts = { sent: 0, duplicates: 0, skipped: 0 };
  if (!validDb(db) || !Number.isSafeInteger(now) || now <= 0) return counts;
  let rows: Row[] = [];
  try {
    const res: unknown = await db.prepare(
      'SELECT l.id, l.seller_id, l.country_code, l.title, l.sort_at, ' +
      'l.view_count FROM listings l ' +
      'JOIN users u ON u.id = l.seller_id ' +
      'AND u.country_code = l.country_code ' +
      "AND u.status = 'active' AND u.deleted_at IS NULL " +
      "WHERE l.status = 'active' AND l.deleted_at IS NULL " +
      'AND (l.expires_at IS NULL OR l.expires_at > ?) ' +
      'AND l.sort_at <= ? AND l.sort_at >= ? ' +
      'AND COALESCE(l.view_count, 0) < 10 ' +
      'AND COALESCE(l.favorite_count, 0) = 0 ' +
      'AND COALESCE(l.comment_count, 0) = 0 ' +
      'AND NOT EXISTS (SELECT 1 FROM notifications n ' +
      'WHERE n.user_id = l.seller_id ' +
      "AND n.kind = 'listing_stale_price' AND n.created_at >= ? " +
      "AND json_extract(n.params_json, '$.listing_id') = l.id) " +
      'ORDER BY l.sort_at ASC LIMIT 200',
    ).bind(now, now - STALE_NUDGE_AFTER_DAYS * DAY,
      now - STALE_NUDGE_WINDOW_DAYS * DAY,
      now - STALE_NUDGE_COOLDOWN_DAYS * DAY).all<Row>();
    rows = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter(isPlainObject).slice(0, 200) : [];
  } catch { return counts; }
  const sellerWeek = new Map<string, number>();
  for (const row of rows) {
    const listingId = cleanId(row.id);
    const sellerId = cleanId(row.seller_id);
    const sortAt = safeInt(row.sort_at);
    if (!listingId || !sellerId || sortAt === null ||
        !safeSupported(row.country_code)) { counts.skipped += 1; continue; }
    let weekCount = sellerWeek.get(sellerId);
    if (weekCount === undefined) {
      try {
        const res: unknown = await db.prepare(
          'SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? ' +
          "AND kind = 'listing_stale_price' AND created_at >= ?",
        ).bind(sellerId, now - 7 * DAY).first<Row>();
        weekCount = countLimit(res);
      } catch { weekCount = STALE_NUDGE_PER_SELLER_WEEK; }
      sellerWeek.set(sellerId, weekCount);
    }
    if (weekCount >= STALE_NUDGE_PER_SELLER_WEEK) {
      counts.skipped += 1;
      continue;
    }
    const title = typeof row.title === 'string'
      ? stripInvisible(row.title).trim().slice(0, 80) : '';
    const result = await notifyUser(env, db, {
      userId: sellerId, country: row.country_code as string,
      kind: 'listing_stale_price', category: 'marketing',
      params: {
        listing_id: listingId, title,
        days: Math.max(STALE_NUDGE_AFTER_DAYS,
          Math.floor((now - sortAt) / DAY)),
        views: countDisplay(row.view_count),
      },
      deepLink: '/my-listings',
      dedupeKey: `listing_stale_price:${listingId}:` +
        `${Math.floor(sortAt / DAY)}`,
    }).catch(() => null);
    if (result?.status === 'sent') {
      counts.sent += 1;
      sellerWeek.set(sellerId, weekCount + 1);
    } else if (result?.status === 'duplicate') counts.duplicates += 1;
    else counts.skipped += 1;
  }
  return counts;
}

// Ringing-call + ended-auction cron sweeps. Before these, missed_call
// and auction end were LAZY only: the notification appeared when
// someone later touched the call/auction row, so a callee whose app
// stayed closed (the exact missed-call case) and an auction winner
// who never reopened the listing were never notified. Bounded per
// invocation; the state flip is guarded (changes===1) and notifyUser
// dedupe_keys make racing lazy sweeps idempotent.
export const CALL_RING_TIMEOUT_MS = 45_000;
export async function sweepMissedCalls(
  env: Env, db: D1Database, now: number = Date.now(),
): Promise<{ missed: number; notified: number }> {
  const counts = { missed: 0, notified: 0 };
  if (!validDb(db) || !Number.isSafeInteger(now) || now <= 0) return counts;
  // Per-country probes (D1-limit slice): idx_calls_country is
  // (country_code, state, created_at), so a state-only predicate
  // full-scans calls every minute tick; seven index range probes
  // read only ringing rows. Total budget stays 100 per tick.
  let rows: Row[] = [];
  try {
    for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']) {
      if (rows.length >= 100) break;
      const res: unknown = await db.prepare(
        "SELECT * FROM calls WHERE country_code = ? AND state = 'ringing' " +
        'AND created_at <= ? ORDER BY created_at ASC LIMIT ?',
      ).bind(cc, now - CALL_RING_TIMEOUT_MS, 100 - rows.length).all<Row>();
      if (isPlainObject(res) && Array.isArray(res.results)) {
        rows.push(...res.results.filter(isPlainObject));
      }
    }
    rows = rows.slice(0, 100);
  } catch { return counts; }
  for (const row of rows) {
    const callId = cleanId(row.id); const calleeId = cleanId(row.callee_id);
    const callerId = cleanId(row.caller_id);
    const conversationId = cleanId(row.conversation_id);
    if (!callId || !calleeId || !callerId || !conversationId
        || !safeSupported(row.country_code)) continue;
    try {
      const flip: unknown = await db.prepare(
        "UPDATE calls SET state = 'missed', ended_at = ?, " +
        "end_reason = 'ring_timeout' WHERE id = ? AND state = 'ringing'",
      ).bind(now, callId).run();
      if (changesOf(flip) !== 1) continue;
      counts.missed += 1;
      const r = await notifyUser(env, db, {
        userId: calleeId, country: row.country_code as string,
        kind: 'missed_call', category: 'call',
        params: { call_id: callId, caller_id: callerId,
          from_user_id: callerId, hasVideo: row.kind === 'video',
          kind: row.kind === 'video' ? 'video' : 'audio' },
        deepLink: `/chat?convo=${conversationId}`,
        dedupeKey: `call:${callId}:missed`,
      });
      if (r.status === 'sent') counts.notified += 1;
    } catch { /* one bad row never blocks the rest */ }
  }
  return counts;
}

export async function sweepEndedAuctions(
  env: Env, db: D1Database, now: number = Date.now(),
): Promise<{ ended: number; notified: number }> {
  const counts = { ended: 0, notified: 0 };
  if (!validDb(db) || !Number.isSafeInteger(now) || now <= 0) return counts;
  // Per-country probes: idx_auctions_country_live is
  // (country_code, status, ends_at); a status-only predicate
  // full-scans auctions every minute tick.
  let rows: Row[] = [];
  try {
    for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']) {
      if (rows.length >= 100) break;
      const res: unknown = await db.prepare(
        "SELECT * FROM auctions WHERE country_code = ? AND status = 'live' " +
        'AND ends_at <= ? ORDER BY ends_at ASC LIMIT ?',
      ).bind(cc, now, 100 - rows.length).all<Row>();
      if (isPlainObject(res) && Array.isArray(res.results)) {
        rows.push(...res.results.filter(isPlainObject));
      }
    }
    rows = rows.slice(0, 100);
  } catch { return counts; }
  for (const row of rows) {
    const auctionId = cleanId(row.id); const listingId = cleanId(row.listing_id);
    const sellerId = cleanId(row.seller_id);
    if (!auctionId || !listingId || !sellerId
        || !safeSupported(row.country_code)) continue;
    try {
      // ends_at guard: an anti-snipe bid may have extended the
      // auction after the SELECT above; ending it here would kill
      // a live auction and notify a premature winner/seller.
      const flip: unknown = await db.prepare(
        "UPDATE auctions SET status = 'ended', updated_at = ? " +
        "WHERE id = ? AND status = 'live' AND ends_at <= ?",
      ).bind(now, auctionId, now).run();
      if (changesOf(flip) !== 1) continue;
      counts.ended += 1;
      // Reload: a last-second bid (extension budget exhausted, so
      // ends_at did not move) may have changed winner/price after
      // the SELECT; archive + notifications must use the final row,
      // never the stale snapshot.
      const freshRaw: unknown = await db.prepare(
        'SELECT * FROM auctions WHERE id = ?',
      ).bind(auctionId).first<Row>();
      const finalRow = isPlainObject(freshRaw)
        && freshRaw.id === auctionId && freshRaw.status === 'ended'
        && cleanId(freshRaw.listing_id) === listingId
        && cleanId(freshRaw.seller_id) === sellerId
        && freshRaw.country_code === row.country_code
        ? freshRaw : row;
      // Archive: winner+reserve met -> sold, otherwise expired, so
      // the listing leaves public feeds with the auction (S04).
      try {
        const price0 = safeInt(finalRow.current_price_minor);
        const reserve0 = safeInt(finalRow.reserve_price_minor);
        const sold = cleanId(finalRow.current_winner_id) !== null
          && (reserve0 === null || (price0 !== null && price0 >= reserve0));
        await db.prepare(
          'UPDATE listings SET status = ?, updated_at = ? WHERE id = ? ' +
          "AND country_code = ? AND status IN ('active', 'paused')",
        ).bind(sold ? 'sold' : 'expired', now, listingId,
          finalRow.country_code).run();
      } catch { /* archive best-effort beside the flip */ }
      const country = finalRow.country_code as string;
      const winnerId = cleanId(finalRow.current_winner_id);
      const price = safeInt(finalRow.current_price_minor);
      const reserve = safeInt(finalRow.reserve_price_minor);
      const reserveMet = reserve === null
        || (price !== null && price >= reserve);
      const seller = await notifyUser(env, db, {
        userId: sellerId, country, kind: 'auction_ended',
        category: 'offer',
        params: { listing_id: listingId, auction_id: auctionId,
          amount_minor: price ?? 0 },
        deepLink: `/listing/${listingId}`,
        dedupeKey: `auction:${auctionId}:ended:seller`,
      });
      if (seller.status === 'sent') counts.notified += 1;
      if (winnerId && winnerId !== sellerId && reserveMet) {
        const winner = await notifyUser(env, db, {
          userId: winnerId, country, kind: 'auction_won',
          category: 'offer',
          params: { listing_id: listingId, auction_id: auctionId,
            amount_minor: price ?? 0, from_user_id: sellerId },
          deepLink: `/listing/${listingId}`,
          dedupeKey: `auction:${auctionId}:ended:winner`,
        });
        if (winner.status === 'sent') counts.notified += 1;
      }
    } catch { /* one bad row never blocks the rest */ }
  }
  return counts;
}

export async function pushToUser(
  env: Env, db: D1Database, userId: string, country: string, nId: string | null,
  input?: NotifyInput,
  opts: { bypassQuiet?: boolean; now?: number; prefs?: Row | null } = {},
): Promise<{ sent: number; failed: number; unconfigured: number; deferred: number }> {
  const zero = { sent: 0, failed: 0, unconfigured: 0, deferred: 0 };
  if (!validDb(db) || !cleanId(userId) || !safeSupported(country)) return zero;
  if (nId !== null && !cleanId(nId)) return zero;
  let subs: Row[];
  try {
    const res: unknown = await db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL LIMIT 20')
      .bind(userId, country).all<Row>();
    subs = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter((r): r is Row => isPlainObject(r) &&
          r.user_id === userId && r.country_code === country &&
          (r.revoked_at === null || r.revoked_at === undefined) &&
          cleanId(r.id) !== null).slice(0, 20)
      : [];
  } catch { return zero; }
  let sent = 0; let failed = 0; let unconfigured = 0;
  // Rendered push text from the built-in templates in the user's
  // locale — never the raw kind token ('listing_expired') as body.
  let pushTitle = 'Shaary';
  let pushBody = cleanToken(input?.kind, 64) ?? 'notification';
  // Callers that already loaded prefs (notifyUser, deferred
  // flush) pass them in; re-reading the same row per push was a
  // wasted point query on every notification.
  let pushPrefs: Row | null = opts.prefs ?? null;
  if (subs.length > 0 && input) {
    if (opts.prefs === undefined) {
      try { pushPrefs = await getPrefs(db, userId); } catch { pushPrefs = null; }
    }
    const rendered = renderNotificationText(input.kind, input.titleKey,
      input.params ?? {}, pushPrefs?.locale,
      await loadStoredTemplates(db, country));
    pushTitle = rendered.title || pushTitle;
    pushBody = rendered.body || pushBody;
  }
  // Quiet hours defer push transport (inbox already landed); the cron
  // flush re-sends after the window. 'high' priority (calls) bypasses.
  if (subs.length > 0 && !opts.bypassQuiet && input?.priority !== 'high') {
    try {
      const prefs = pushPrefs ?? await getPrefs(db, userId);
      if (isQuietHours(prefs, country, safeNow(opts.now))) {
        await recordDelivery(db, nId, userId, country, 'push', 'deferred_quiet', 'quiet_hours');
        return { sent: 0, failed: 0, unconfigured: 0, deferred: 1 };
      }
    } catch { /* prefs failure must not block or crash push */ }
  }
  // iOS badge = real unread inbox count. The app only ever cleared
  // the badge on tap (#662); no push ever set it, so a closed app
  // showed no count. Best-effort: a failed count omits the field
  // rather than guessing. Calls (high priority, no inbox row) keep
  // the current badge untouched by omitting it too.
  let badgeCount: number | null = null;
  if (input?.priority !== 'high' &&
      subs.some((sub) => sub.platform === 'android' || sub.platform === 'ios')) {
    try {
      // Badge caps at 999, so count at most 999 unread rows
      // instead of scanning a heavy user's whole unread backlog
      // on every push.
      const row: unknown = await db.prepare(
        'SELECT COUNT(*) AS n FROM (SELECT 1 FROM notifications ' +
        'WHERE user_id = ? AND country_code = ? AND read_at IS NULL LIMIT 999)',
      ).bind(userId, country).first<Row>();
      const n = isPlainObject(row) ? safeInt(row.n) : null;
      if (typeof n === 'number' && Number.isFinite(n) && n >= 0) {
        badgeCount = Math.min(999, Math.floor(n));
      }
    } catch { badgeCount = null; }
  }
  for (const sub of subs) {
    try {
      const platform = sub.platform;
      // S26: VoIP PushKit / FCM tokens need their own server
      // credentials (APNs VoIP cert/key, FCM service account), which
      // are owner-supplied and not configured here. Never send them
      // to exp.host and never revoke them as invalid Expo tokens:
      // record unconfigured so the gap stays visible in deliveries.
      const tokenKind = typeof sub.token_kind === 'string' ? sub.token_kind : 'expo';
      if (tokenKind === 'voip' || tokenKind === 'fcm') {
        unconfigured += 1;
        await recordDelivery(db, nId, userId, country,
          tokenKind === 'voip' ? 'voip_push' : 'fcm_push',
          'unconfigured', tokenKind, 'transport_credentials_absent');
        continue;
      }
      if (platform === 'web') {
        const endpoint = sub.endpoint;
        if (!isAllowedWebPushEndpoint(endpoint)) {
          // Stored before the allowlist (or tampered): never fetch it.
          failed += 1;
          try {
            await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
          } catch { /* revoke is best-effort */ }
          await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', 'endpoint_not_allowed');
          continue;
        }
        let aud = '';
        try { aud = new URL(endpoint as string).origin; } catch { /* invalid stored endpoint */ }
        const jwt = aud ? await vapidJwt(env, aud) : null;
        if (!jwt || !env.VAPID_PUBLIC_KEY) {
          unconfigured += 1;
          await recordDelivery(db, nId, userId, country, 'web_push', 'unconfigured', 'vapid');
          continue;
        }
        try {
          // Encrypted payload (RFC 8291) when subscription keys exist;
          // the service worker renders title/body/deep-link directly.
          // Legacy keyless subscriptions keep the empty-payload ping.
          let keys: Row = {};
          try {
            const parsed: unknown = JSON.parse(typeof sub.keys_json === 'string' ? sub.keys_json : '{}');
            if (isPlainObject(parsed)) keys = parsed;
          } catch { keys = {}; }
          const pushImage = validBroadcastImage(input?.params?.image);
          const encrypted = await encryptWebPushPayload(JSON.stringify({
            title: pushTitle,
            body: pushBody,
            // The service worker already renders payload.image as
            // the rich notification image; no sender ever set it.
            ...(pushImage ? { image: pushImage } : {}),
            url: validDeepLink(input?.deepLink) || '/',
            data: { notification_id: nId, type: cleanToken(input?.kind, 64) ?? 'notification',
              ...(pushImage ? { image: pushImage } : {}),
              url: validDeepLink(input?.deepLink) || '/',
              call_id: cleanId(input?.params?.call_id),
              conversation_id: cleanId(input?.params?.conversation_id),
              caller_id: cleanId(input?.params?.caller_id),
              call_kind: input?.params?.kind === 'video' ? 'video' : input?.params?.kind === 'audio' ? 'audio' : null,
              hasVideo: input?.params?.hasVideo === true || input?.params?.kind === 'video',
              state: cleanToken(input?.params?.state, 32) },
          }), keys.p256dh, keys.auth);
          const res = await fetch(endpoint as string, {
            method: 'POST',
            redirect: 'manual', // a push service must not bounce us elsewhere
            headers: { TTL: input?.priority === 'high' ? '45' : '86400', Urgency: input?.priority === 'high' ? 'high' : 'normal', Authorization: `vapid t=${jwt}, k=${String(env.VAPID_PUBLIC_KEY)}`,
              ...(encrypted ? { 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', 'Content-Length': String(encrypted.length) } : {}) },
            ...(encrypted ? { body: encrypted as BodyInit } : {}),
          });
          if (res.status === 404 || res.status === 410) {
            try {
              await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
            } catch { /* revoke is best-effort */ }
          }
          if (res.ok || res.status === 201) { sent += 1; await recordDelivery(db, nId, userId, country, 'web_push', 'sent', 'vapid'); }
          else { failed += 1; await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', `http_${res.status}`); }
        } catch (e) {
          failed += 1;
          await recordDelivery(db, nId, userId, country, 'web_push', 'failed', 'vapid', e instanceof Error ? e.message : 'fetch_failed');
        }
      } else if (platform === 'android' || platform === 'ios') {
        // Expo push (android/ios). Token format ExponentPushToken[...].
        const token = sub.endpoint;
        if (typeof token !== 'string' || !EXPO_TOKEN.test(token)) {
          failed += 1;
          // A stored token that can never parse is dead weight: revoke
          // it like a disallowed web endpoint so every later push does
          // not re-fail against it forever.
          try {
            await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
          } catch { /* revoke is best-effort */ }
          await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo', 'token_invalid');
          continue;
        }
        try {
          const res = await fetch('https://exp.host/--/api/v2/push/send', {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              ...(typeof env.EXPO_ACCESS_TOKEN === 'string' && env.EXPO_ACCESS_TOKEN.length <= 500
                ? { authorization: `Bearer ${env.EXPO_ACCESS_TOKEN}` } : {}),
            },
            body: JSON.stringify({ to: token, title: pushTitle, body: pushBody,
              ...(validBroadcastImage(input?.params?.image)
                ? { richContent: { image: validBroadcastImage(input?.params?.image) } }
                : {}),
              priority: input?.priority === 'high' ? 'high' : 'default',
              // Non-call pushes must also ring: without sound iOS
              // delivers silently, and without channelId Android
              // falls back unpredictably instead of the app's MAX-
              // importance 'default' channel (owner mandate: sound +
              // closed-app delivery). Calls keep shaary_calls + ttl.
              ...(input?.priority === 'high'
                ? { channelId: 'shaary_calls', ttl: 45, sound: 'default' }
                : { channelId: 'default', sound: 'default' }),
              ...(badgeCount !== null ? { badge: badgeCount } : {}),
              data: { notification_id: nId, deep_link: validDeepLink(input?.deepLink),
                type: cleanToken(input?.kind, 64) ?? 'notification',
                call_id: cleanId(input?.params?.call_id),
                conversation_id: cleanId(input?.params?.conversation_id),
                caller_id: cleanId(input?.params?.caller_id),
                call_kind: input?.params?.kind === 'video' ? 'video' : input?.params?.kind === 'audio' ? 'audio' : null,
                hasVideo: input?.params?.hasVideo === true || input?.params?.kind === 'video',
                state: cleanToken(input?.params?.state, 32) } }),
          });
          // Expo answers HTTP 200 with a per-message ticket: a dead
          // token is ticket status 'error' + details.error
          // 'DeviceNotRegistered', NOT an HTTP failure. Reading only
          // res.ok recorded dead tokens as 'sent' forever and never
          // revoked them (the web-push 404/410 path already revokes).
          let ticketError: string | null = null;
          if (res.ok) {
            try {
              const payload: unknown = await res.json();
              const ticket: unknown = isPlainObject(payload) && Array.isArray(payload.data)
                ? payload.data[0] : null;
              if (isPlainObject(ticket) && ticket.status === 'error') {
                const details: unknown = ticket.details;
                const code: unknown = isPlainObject(details) ? details.error : null;
                ticketError = typeof code === 'string' && /^[A-Za-z]{1,64}$/.test(code)
                  ? code : 'ticket_error';
              }
            } catch { /* unparseable ticket body: HTTP verdict stands */ }
          }
          if (res.ok && ticketError === null) { sent += 1; await recordDelivery(db, nId, userId, country, 'expo_push', 'sent', 'expo'); }
          else {
            failed += 1;
            if (ticketError === 'DeviceNotRegistered') {
              try {
                await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE id = ?').bind(Date.now(), sub.id).run();
              } catch { /* revoke is best-effort */ }
            }
            await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo',
              ticketError === 'DeviceNotRegistered' ? 'device_not_registered'
                : ticketError !== null ? `expo_${ticketError}` : `http_${res.status}`);
          }
        } catch (e) {
          failed += 1;
          await recordDelivery(db, nId, userId, country, 'expo_push', 'failed', 'expo', e instanceof Error ? e.message : 'fetch_failed');
        }
      } else {
        // Unknown platform row: never guess a transport for it.
        failed += 1;
        await recordDelivery(db, nId, userId, country, 'push', 'failed', '', 'platform_invalid');
      }
    } catch {
      failed += 1;
    }
  }
  return { sent, failed, unconfigured, deferred: 0 };
}

/** ChatDO push hook: the chat-engine batch already inserted the durable
 *  inbox row(s) deduped as chat-msg:<messageId>:<userId>; this sends the
 *  push transport for them honoring preferences, mutes and quiet hours.
 *  Idempotent: a notification that already has any push delivery row is
 *  never pushed twice. Best-effort by contract — callers catch. */
export async function pushChatMessage(
  env: Env, db: D1Database,
  input: { messageId: string; conversationId: string; fromUserId: string; country: string },
): Promise<{ pushed: number; skipped: number; deferred: number }> {
  const zero = { pushed: 0, skipped: 0, deferred: 0 };
  if (!validDb(db) || !isPlainObject(input)) return zero;
  // LIKE wildcards (% _) or separators in an id would match other
  // messages' rows; ids are exact-shape or nothing runs.
  const messageId = cleanId(input.messageId);
  const conversationId = cleanId(input.conversationId);
  const fromUserId = cleanId(input.fromUserId);
  if (!messageId || !conversationId || !fromUserId || !safeSupported(input.country) ||
    /[%_]/.test(messageId)) return zero;
  const country = input.country;
  let rows: Row[];
  try {
    // dedupe_key range probe on its UNIQUE index: the LIKE shape
    // ranged idx_notifications_country (country, kind) and
    // filtered, scanning the country's chat notifications until
    // 10 matches -- per chat message. ':'+1 = ';' bounds the
    // exact prefix; country/kind are re-checked in JS below.
    const prefix = `chat-msg:${messageId}:`;
    const res: unknown = await db.prepare(
      'SELECT * FROM notifications WHERE dedupe_key >= ? AND dedupe_key < ? LIMIT 10',
    ).bind(prefix, `${prefix.slice(0, -1)};`).all<Row>();
    rows = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter((r): r is Row => isPlainObject(r) &&
          r.country_code === country && r.kind === 'chat_message' &&
          typeof r.dedupe_key === 'string' &&
          r.dedupe_key.startsWith(`chat-msg:${messageId}:`) &&
          cleanId(r.id) !== null && cleanId(r.user_id) !== null).slice(0, 10)
      : [];
  } catch { return zero; }
  let pushed = 0; let skipped = 0; let deferred = 0;
  for (const row of rows) {
    try {
      const userId = row.user_id as string; const nId = row.id as string;
      const prior: unknown = await db.prepare(
        "SELECT 1 AS x FROM notification_deliveries WHERE notification_id = ? AND channel IN ('web_push','expo_push','push') LIMIT 1",
      ).bind(nId).first<Row>();
      if (isPlainObject(prior) && prior.x === 1) { skipped += 1; continue; }
      const prefs = await getPrefs(db, userId);
      if (!prefAllows(prefs, 'chat', 'push', 'chat_message')) {
        await recordDelivery(db, nId, userId, country, 'push', 'skipped_pref');
        skipped += 1; continue;
      }
      if (await isMuted(db, userId, 'chat_message', {
        from_user_id: fromUserId, conversation_id: conversationId,
      })) {
        await recordDelivery(db, nId, userId, country, 'push', 'skipped_mute');
        skipped += 1; continue;
      }
      // Conversation mute covers a row that landed just before the
      // mute was set (the engine insert is gated too).
      if (await conversationMuted(db, conversationId, userId, Date.now())) {
        await recordDelivery(db, nId, userId, country, 'push', 'skipped_mute');
        skipped += 1; continue;
      }
      // Vacation pause covers chat push too (the inbox row itself is
      // gated in chat-engine's insert; this covers a row that landed
      // just before vacation started).
      if (await vacationPausesNotifications(db, userId, country, Date.now())) {
        await recordDelivery(db, nId, userId, country, 'push',
          'skipped_pref', '', 'vacation_paused');
        skipped += 1; continue;
      }
      const r = await pushToUser(env, db, userId, country, nId, {
        userId, country, kind: 'chat_message', category: 'chat',
        deepLink: validDeepLink(row.deep_link) ?? `/chat?convo=${conversationId}`,
        params: { conversation_id: conversationId, from_user_id: fromUserId, message_id: messageId },
      });
      deferred += r.deferred;
      if (r.sent + r.failed + r.unconfigured > 0) pushed += 1; else if (!r.deferred) skipped += 1;
    } catch { skipped += 1; }
  }
  return { pushed, skipped, deferred };
}

/** ChatDO hook: ring the callee's devices when a call starts, even with
 *  the app closed/backgrounded. Before this, call_incoming only reached
 *  an already-open WebSocket, so a closed app never rang (only the later
 *  missed_call inbox row appeared). High priority bypasses quiet hours;
 *  TTL is the 45s ring window so a stale push never rings late. No inbox
 *  row: a ringing call is not a notification. Blocked/muted-conversation
 *  callers never reach here (startCall rejects blocked peers); a muted
 *  conversation still rings, matching WhatsApp call behaviour.
 *  Honest limit: Expo/web push is not VoIP PushKit/FCM-call, so iOS may
 *  delay it; CallKit ringing on a killed app still needs PushKit. */
export async function pushIncomingCall(
  env: Env, db: D1Database,
  input: { callId: string; conversationId: string; callerId: string;
    calleeId: string; country: string; kind: string },
): Promise<{ sent: number; failed: number; unconfigured: number; deferred: number }> {
  const zero = { sent: 0, failed: 0, unconfigured: 0, deferred: 0 };
  try {
    if (!validDb(db) || !isPlainObject(input)) return zero;
    const callId = cleanId(input.callId);
    const conversationId = cleanId(input.conversationId);
    const callerId = cleanId(input.callerId);
    const calleeId = cleanId(input.calleeId);
    if (!callId || !conversationId || !callerId || !calleeId
      || callerId === calleeId || !safeSupported(input.country)) return zero;
    const prefs = await getPrefs(db, calleeId);
    if (!prefAllows(prefs, 'call', 'push')) return zero;
    const hasVideo = input.kind === 'video';
    return await pushToUser(env, db, calleeId, input.country, null, {
      userId: calleeId, country: input.country, kind: 'incoming_call',
      category: 'call', priority: 'high',
      deepLink: `/chat?convo=${conversationId}&call_id=${callId}${hasVideo ? '&video=1' : ''}`,
      params: { call_id: callId, conversation_id: conversationId,
        caller_id: callerId, hasVideo, kind: hasVideo ? 'video' : 'audio' },
    }, { bypassQuiet: true });
  } catch { return zero; }
}

/** ChatDO push hook: a ringing call was cancelled by the caller (or
 *  rejected by the callee) — push call_cancelled so the other
 *  device dismisses its native CallKit/ConnectionService ringing UI
 *  instead of ringing on as a ghost call. The mobile receiver
 *  (notifications.js / voipPush.js) already handles this type.
 *  Deep link carries no call_id: tapping must never re-ring. */
export async function pushCallCancelled(
  env: Env, db: D1Database,
  input: { callId: string; conversationId: string; fromUserId: string;
    toUserId: string; country: string; kind: string; state: string },
): Promise<{ sent: number; failed: number; unconfigured: number; deferred: number }> {
  const zero = { sent: 0, failed: 0, unconfigured: 0, deferred: 0 };
  try {
    if (!validDb(db) || !isPlainObject(input)) return zero;
    const callId = cleanId(input.callId);
    const conversationId = cleanId(input.conversationId);
    const fromUserId = cleanId(input.fromUserId);
    const toUserId = cleanId(input.toUserId);
    if (!callId || !conversationId || !fromUserId || !toUserId
      || fromUserId === toUserId || !safeSupported(input.country)
      || !['cancelled', 'rejected'].includes(input.state)) return zero;
    const prefs = await getPrefs(db, toUserId);
    if (!prefAllows(prefs, 'call', 'push')) return zero;
    const hasVideo = input.kind === 'video';
    return await pushToUser(env, db, toUserId, input.country, null, {
      userId: toUserId, country: input.country, kind: 'call_cancelled',
      category: 'call', priority: 'high',
      deepLink: `/chat?convo=${conversationId}`,
      params: { call_id: callId, conversation_id: conversationId,
        caller_id: fromUserId, hasVideo, state: input.state,
        kind: hasVideo ? 'video' : 'audio' },
    }, { bypassQuiet: true });
  } catch { return zero; }
}

/** Cron flush of quiet-deferred pushes (bounded per invocation). */
export async function flushDeferredPushes(
  env: Env, db: D1Database, now = Date.now(),
): Promise<{ flushed: number; still_quiet: number }> {
  if (!validDb(db)) return { flushed: 0, still_quiet: 0 };
  now = safeNow(now);
  let rows: Row[];
  try {
    const res: unknown = await db.prepare(
      "SELECT * FROM notification_deliveries WHERE channel = 'push' AND status = 'deferred_quiet' ORDER BY created_at LIMIT ?",
    ).bind(DEFERRED_PUSH_FLUSH_LIMIT).all<Row>();
    rows = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter((r): r is Row => isPlainObject(r) &&
          r.channel === 'push' && r.status === 'deferred_quiet' &&
          cleanId(r.id) !== null && cleanId(r.user_id) !== null &&
          safeSupported(r.country_code)).slice(0, DEFERRED_PUSH_FLUSH_LIMIT)
      : [];
  } catch { return { flushed: 0, still_quiet: 0 }; }
  let flushed = 0; let stillQuiet = 0;
  for (const d of rows) {
    try {
      const userId = d.user_id as string; const country = d.country_code as string;
      const prefs = await getPrefs(db, userId);
      if (isQuietHours(prefs, country, now)) { stillQuiet += 1; continue; }
      const n: unknown = cleanId(d.notification_id)
        ? await db.prepare('SELECT * FROM notifications WHERE id = ? AND country_code = ?')
          .bind(d.notification_id, country).first<Row>()
        : null;
      const validN = isPlainObject(n) && n.id === d.notification_id &&
        n.user_id === userId && n.country_code === country &&
        cleanToken(n.kind, 64) !== null ? n : null;
      const category = validN && typeof validN.category === 'string' && validN.category !== 'system'
        ? (normalizeCategory(validN.category) ?? 'system')
        : (validN?.kind === 'chat_message' ? 'chat' : 'system');
      if (!validN || !prefAllows(prefs, category, 'push', validN.kind as string)
        || await isMuted(db, userId, validN.kind as string, parseJson(validN.params_json))
        || (!vacationEssentialKind(validN.kind)
          && await vacationPausesNotifications(db, userId, country, now))) {
        await db.prepare("UPDATE notification_deliveries SET status = 'skipped_pref', attempts = attempts + 1 WHERE id = ?")
          .bind(d.id).run();
        continue;
      }
      const r = await pushToUser(env, db, userId, country, validN.id as string, {
        userId, country, kind: validN.kind as string, category,
        deepLink: validDeepLink(validN.deep_link),
        params: parseJson(validN.params_json),
        priority: validN.priority === 'high' ? 'high' : 'normal',
      }, { bypassQuiet: true, now, prefs });
      await db.prepare(
        "UPDATE notification_deliveries SET status = ?, error = ?, attempts = attempts + 1, sent_at = ? WHERE id = ?",
      ).bind(
        r.sent + r.failed + r.unconfigured > 0 ? 'sent' : 'failed',
        r.sent + r.failed + r.unconfigured > 0 ? '' : 'no_subscription',
        now, d.id,
      ).run();
      flushed += 1;
    } catch { /* one bad deferred row never blocks the rest */ }
  }
  return { flushed, still_quiet: stillQuiet };
}

// ---- segment / broadcast / digest -------------------------------------------
// Broadcast presentation meta (deep link / rich image / recurrence)
// rides segment_json under reserved keys: jobs and schedules have no
// columns for them, and the admin panel's url/image/recurrence
// fields were silently dropped by every handler, so a broadcast
// with a deep link landed link-less and a daily schedule fired
// once (post-768 audit). segmentWhere validates the reserved keys
// and never lets them widen the audience.
export const SEGMENT_META_KEYS = ['deep_link', 'image', 'recurrence'] as const;
export function validBroadcastImage(v: unknown): string | null {
  if (typeof v !== 'string' || v.length === 0 || v.length > 400 ||
      /[\s\\]/.test(v) || BAD_CHARS.test(v)) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' && !u.username && !u.password ? v : null;
  } catch { return null; }
}
export function segmentMeta(segment: Row): {
  deepLink: string | null; image: string | null;
  recurrence: 'none' | 'daily' | 'weekly';
} {
  return {
    deepLink: validDeepLink(segment.deep_link),
    image: validBroadcastImage(segment.image),
    recurrence: segment.recurrence === 'daily' ||
      segment.recurrence === 'weekly' ? segment.recurrence : 'none',
  };
}
/** Panel meta fields -> reserved segment keys. Present-but-invalid
 *  is a 400, never a silent drop; empty string clears the field. */
function segmentMetaFromBody(body: Row): Row | null {
  const meta: Row = {};
  const linkRaw = body.url !== undefined ? body.url : body.deep_link;
  if (linkRaw !== undefined && linkRaw !== null && linkRaw !== '') {
    const link = validDeepLink(linkRaw);
    if (!link) return null;
    meta.deep_link = link;
  }
  if (body.image !== undefined && body.image !== null && body.image !== '') {
    const image = validBroadcastImage(body.image);
    if (!image) return null;
    meta.image = image;
  }
  if (body.recurrence !== undefined && body.recurrence !== null &&
      body.recurrence !== '' && body.recurrence !== 'none') {
    if (body.recurrence !== 'daily' && body.recurrence !== 'weekly') return null;
    meta.recurrence = body.recurrence;
  }
  return meta;
}
function segmentWhere(segment: Row, country: string): { sql: string; binds: unknown[] } | { error: Response } {
  // A malformed segment must never widen to the whole country audience:
  // non-object/array segments and unknown keys are rejected outright.
  if (!isPlainObject(segment) || !safeSupported(country)) return { error: bad('segment_invalid') };
  for (const k of Object.keys(segment)) {
    if (!['city_id', 'category_id', 'category_slug', 'active_days',
      'inactive_days', 'verified', 'user_ids',
      ...SEGMENT_META_KEYS].includes(k)) {
      return { error: bad('segment_invalid') };
    }
  }
  if (segment.deep_link !== undefined &&
      !validDeepLink(segment.deep_link)) return { error: bad('segment_invalid') };
  if (segment.image !== undefined &&
      !validBroadcastImage(segment.image)) return { error: bad('segment_invalid') };
  if (segment.recurrence !== undefined &&
      !['daily', 'weekly'].includes(segment.recurrence as string)) {
    return { error: bad('segment_invalid') };
  }
  let sql = "u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL AND u.role = 'user'";
  const binds: unknown[] = [country];
  if (segment.city_id !== undefined) {
    const v = cleanId(segment.city_id, 100); if (!v) return { error: bad('segment_invalid') };
    sql += ' AND EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = u.id AND l.country_code = u.country_code AND l.city_id = ?)';
    binds.push(v);
  }
  if (segment.category_id !== undefined) {
    const v = cleanId(segment.category_id, 100); if (!v) return { error: bad('segment_invalid') };
    sql += ' AND EXISTS (SELECT 1 FROM listings l WHERE l.seller_id = u.id AND l.country_code = u.country_code AND l.category_id = ?)';
    binds.push(v);
  }
  if (segment.category_slug !== undefined) {
    const v = typeof segment.category_slug === 'string' &&
      /^[a-z0-9][a-z0-9_-]{0,63}$/.test(segment.category_slug)
      ? segment.category_slug : null;
    if (!v) return { error: bad('segment_invalid') };
    // Legacy category audience = category followers + posters, always
    // inside the job country (slug is unique per country, never global).
    sql += ' AND (EXISTS (SELECT 1 FROM listings l ' +
      'JOIN categories c ON c.id = l.category_id ' +
      'AND c.country_code = l.country_code ' +
      'WHERE l.seller_id = u.id AND l.country_code = u.country_code ' +
      'AND c.slug = ?) OR EXISTS (SELECT 1 FROM follows f ' +
      'JOIN categories c ON c.id = f.target_id ' +
      'AND c.country_code = f.country_code ' +
      "WHERE f.follower_id = u.id AND f.country_code = u.country_code " +
      "AND f.target_type = 'category' AND c.slug = ?))";
    binds.push(v, v);
  }
  if (segment.verified !== undefined) {
    if (typeof segment.verified !== 'boolean') {
      return { error: bad('segment_invalid') };
    }
    // Canonical verified = identity verification (legacy
    // identity_verified_query; reports-center verified count).
    sql += segment.verified
      ? ' AND u.identity_verified_at IS NOT NULL'
      : ' AND u.identity_verified_at IS NULL';
  }
  if (segment.inactive_days !== undefined) {
    const n = segment.inactive_days;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 3650) return { error: bad('segment_invalid') };
    sql += ' AND COALESCE(u.last_seen_at, u.created_at) < ?';
    binds.push(Date.now() - n * DAY);
  }
  if (segment.active_days !== undefined) {
    const n = segment.active_days;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > 365) return { error: bad('segment_invalid') };
    sql += ' AND COALESCE(u.last_seen_at, u.created_at) >= ?';
    binds.push(Date.now() - n * DAY);
  }
  if (segment.user_ids !== undefined) {
    if (!Array.isArray(segment.user_ids) || segment.user_ids.length > 500) return { error: bad('segment_invalid') };
    const ids: string[] = [];
    for (const x of segment.user_ids) {
      const v = cleanId(x, 100);
      if (!v) return { error: bad('segment_invalid') };
      if (!ids.includes(v)) ids.push(v);
    }
    if (ids.length === 0) sql += ' AND 1 = 0';
    else {
      // json_each: segment allows 500 user_ids; per-id binds blew
      // D1's 100-parameter cap for any segment past ~95 users.
      sql += ' AND u.id IN (SELECT value FROM json_each(?))';
      binds.push(JSON.stringify(ids));
    }
  }
  return { sql, binds };
}
async function audience(db: D1Database, country: string, segment: Row, limit: number): Promise<string[] | { error: Response }> {
  const w = segmentWhere(segment, country);
  if ('error' in w) return w;
  const safeLimit = safeInt(limit);
  if (safeLimit === null || safeLimit < 0) return { error: bad('segment_invalid') };
  const rows: unknown = await db.prepare(`SELECT u.id FROM users u WHERE ${w.sql} ORDER BY u.created_at, u.id LIMIT ?`)
    .bind(...w.binds, Math.min(safeLimit, BROADCAST_MAX_AUDIENCE + 1)).all<Row>();
  if (!isPlainObject(rows) || !Array.isArray(rows.results)) return [];
  return rows.results
    .map((r) => (isPlainObject(r) ? cleanId(r.id) : null))
    .filter((x): x is string => x !== null);
}
export interface BroadcastJobInput {
  title: string; body: string; category: string; segment: Row;
  dedupePrefix: string; templateKey?: string | null;
  kind?: string; scheduleId?: string | null; createdBy?: string | null;
}
/** Enqueue (idempotent on dedupe_prefix) a durable broadcast/digest job.
 *  This D1 table is the durable queue; callers with an Env send a
 *  shaary-jobs wake-up (enqueueJobWake) and the 1-minute cron is the
 *  fallback drain. */
export async function enqueueBroadcastJob(
  db: D1Database, country: string, opts: BroadcastJobInput,
): Promise<Row | { error: Response }> {
  if (!validDb(db) || !safeSupported(country) || !isPlainObject(opts)) {
    return { error: bad('broadcast_invalid') };
  }
  const category = normalizeCategory(opts.category);
  // Broadcast/digest jobs are capped by construction; an uncapped or
  // unknown category row must never be created (cap bypass).
  if (!category || !CAPPED_CATEGORIES.includes(category)) return { error: bad('broadcast_invalid') };
  const dedupePrefix = cleanToken(opts.dedupePrefix, 200);
  const kind = opts.kind === undefined ? 'broadcast' : cleanToken(opts.kind, 64);
  if (kind && isRemovedKind(kind)) return { error: bad('broadcast_invalid') };
  const templateKey = opts.templateKey == null ? null : cleanToken(opts.templateKey, 100);
  const scheduleId = opts.scheduleId == null ? null : cleanId(opts.scheduleId);
  const createdBy = opts.createdBy == null ? null : cleanId(opts.createdBy);
  const title = bodyText(opts.title, 200);
  const body = bodyText(opts.body, 1000);
  if (!dedupePrefix || !kind || (opts.templateKey != null && !templateKey) ||
    (opts.scheduleId != null && !scheduleId) || (opts.createdBy != null && !createdBy) ||
    title === null || body === null) return { error: bad('broadcast_invalid') };
  const w = segmentWhere(opts.segment, country);
  if ('error' in w) return w;
  const now = Date.now();
  const inserted: unknown = await db.prepare(
    'INSERT OR IGNORE INTO notification_broadcast_jobs (id, country_code, dedupe_prefix, kind, template_key, category, title, body, segment_json, schedule_id, status, audience_cap, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
  ).bind(crypto.randomUUID(), country, dedupePrefix, kind,
    templateKey, category, title, body,
    JSON.stringify(opts.segment), scheduleId, 'pending',
    BROADCAST_MAX_AUDIENCE, createdBy, now, now).run();
  const job: unknown = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE dedupe_prefix = ? AND country_code = ?')
    .bind(dedupePrefix, country).first<Row>();
  // `inserted` lets cron callers wake the queue only for a genuinely
  // new job: the hourly digest re-enqueue used to send 7 queue
  // wake-ups/hour (168/day) for jobs that already existed, each
  // costing a consumer invocation + a broadcast-jobs probe.
  return isPlainObject(job) && job.dedupe_prefix === dedupePrefix &&
    job.country_code === country && cleanId(job.id) !== null
    ? { ...job, inserted: changesOf(inserted) > 0 }
    : { error: errorJson(500, 'broadcast_enqueue_failed', 'broadcast_enqueue_failed') };
}
function jobView(job: Row): Row {
  return {
    job_id: cleanId(job.id), status: cleanToken(job.status, 20) ?? 'pending',
    processed: countDisplay(job.processed),
    audience_cap: countDisplay(job.audience_cap), audience_capped: job.audience_capped === 1,
    chunk_size: BROADCAST_CHUNK_SIZE, max_audience: BROADCAST_MAX_AUDIENCE,
    queued: job.status !== 'done' && job.status !== 'failed',
  };
}
/** Process ONE bounded chunk of a job (claim-guarded against concurrent
 *  cron/inline runs; cursor pagination over users.created_at,id). */
export async function processBroadcastJobChunk(
  env: Env, db: D1Database, jobId: string, now = Date.now(),
  budget = BROADCAST_CHUNK_SIZE,
): Promise<{ processed: number; recipients: number; skipped: number; status: string }> {
  if (!validDb(db) || !cleanId(jobId)) {
    return { processed: 0, recipients: 0, skipped: 0, status: 'missing' };
  }
  now = safeNow(now);
  const budgetInt = safeInt(budget);
  if (budgetInt === null) return { processed: 0, recipients: 0, skipped: 0, status: 'pending' };
  const limit0 = Math.max(0, Math.min(budgetInt, BROADCAST_CHUNK_SIZE));
  if (limit0 === 0) return { processed: 0, recipients: 0, skipped: 0, status: 'pending' };
  const claim: unknown = await db.prepare(
    "UPDATE notification_broadcast_jobs SET status = 'running', claimed_at = ?, updated_at = ? " +
    "WHERE id = ? AND (status = 'pending' OR (status = 'running' AND COALESCE(claimed_at, 0) < ?))",
  ).bind(now, now, jobId, now - 5 * 60_000).run();
  if (changesOf(claim) === 0) {
    const cur: unknown = await db.prepare('SELECT status FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
    return { processed: 0, recipients: 0, skipped: 0,
      status: isPlainObject(cur) ? (cleanToken(cur.status, 20) ?? 'missing') : 'missing' };
  }
  const failJob = async (): Promise<{ processed: number; recipients: number; skipped: number; status: string }> => {
    try {
      await db.prepare("UPDATE notification_broadcast_jobs SET status = 'failed', claimed_at = NULL, updated_at = ?, completed_at = ? WHERE id = ?")
        .bind(now, now, jobId).run();
    } catch { /* status write is best-effort */ }
    return { processed: 0, recipients: 0, skipped: 0, status: 'failed' };
  };
  const job: unknown = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
  if (!isPlainObject(job) || job.id !== jobId) {
    return { processed: 0, recipients: 0, skipped: 0, status: 'missing' };
  }
  // A malformed job row fails the job, never the caps: exact supported
  // country, capped category, bounded integer counters/cursor, clean
  // dedupe prefix and bounded title/body are all required.
  const country = job.country_code;
  const category = normalizeCategory(job.category);
  const audienceCap = safeInt(job.audience_cap);
  const processedBefore = safeInt(job.processed ?? 0);
  const dedupePrefix = cleanToken(job.dedupe_prefix, 200);
  const jobTitle = bodyText(job.title ?? '', 200);
  const jobBody = bodyText(job.body ?? '', 1000);
  const templateKey = job.template_key == null ? null : cleanToken(job.template_key, 100);
  const cursorUserId = job.cursor_user_id == null ? null : cleanId(job.cursor_user_id);
  const cursorCreatedAt = job.cursor_user_id == null ? null : validTs(job.cursor_created_at);
  if (!safeSupported(country) || !category || !CAPPED_CATEGORIES.includes(category) ||
    audienceCap === null || audienceCap < 0 || audienceCap > BROADCAST_MAX_AUDIENCE ||
    processedBefore === null || processedBefore < 0 || processedBefore > BROADCAST_MAX_AUDIENCE ||
    !dedupePrefix || jobTitle === null || jobBody === null ||
    (job.template_key != null && !templateKey) ||
    (job.cursor_user_id != null && (!cursorUserId || cursorCreatedAt === null)) ||
    (job.kind !== 'broadcast' && job.kind !== 'digest')) {
    return failJob();
  }
  const remaining = audienceCap - processedBefore;
  const limit = Math.min(limit0, Math.max(0, remaining));
  let rows: Row[] = [];
  if (limit > 0) {
    const segment = parseJson(job.segment_json);
    // segment_json must round-trip as a plain object; garbage stored
    // JSON must not silently become the whole-country segment.
    if (typeof job.segment_json !== 'string' || job.segment_json.length > 16384) return failJob();
    let segmentRaw: unknown;
    try { segmentRaw = JSON.parse(job.segment_json); } catch { return failJob(); }
    if (!isPlainObject(segmentRaw)) return failJob();
    let sql: string; let binds: unknown[];
    if (job.kind === 'digest') {
      sql = "SELECT u.id, u.created_at FROM users u LEFT JOIN notification_preferences p ON p.user_id = u.id " +
        "WHERE u.country_code = ? AND u.status = 'active' AND u.deleted_at IS NULL AND u.role = 'user' " +
        'AND COALESCE(p.digest_enabled, 1) = 1';
      binds = [country];
    } else {
      const w = segmentWhere(segmentRaw, country as string);
      if ('error' in w) return failJob();
      sql = `SELECT u.id, u.created_at FROM users u WHERE ${w.sql}`;
      binds = [...w.binds];
    }
    void segment;
    if (cursorUserId !== null) {
      sql += ' AND (u.created_at > ? OR (u.created_at = ? AND u.id > ?))';
      binds.push(cursorCreatedAt, cursorCreatedAt, cursorUserId);
    }
    sql += ' ORDER BY u.created_at, u.id LIMIT ?';
    binds.push(limit);
    const res: unknown = await db.prepare(sql).bind(...binds).all<Row>();
    rows = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter((r): r is Row => isPlainObject(r) &&
          cleanId(r.id) !== null && validTs(r.created_at) !== null).slice(0, limit)
      : [];
  }
  // Digest counts precomputed once per chunk (quota audit
  // 2027-01-02): the per-recipient fresh COUNT re-scanned every
  // fresh listing of the country for every user (users x fresh
  // rows read). freshN(user) = freshTotal - ownFresh(user) is
  // exact; own/saved counts batch by the chunk's user ids.
  let digestFreshTotal = Number.POSITIVE_INFINITY;
  const digestOwn = new Map<string, number>();
  const digestSaved = new Map<string, number>();
  if (job.kind === 'digest' && rows.length > 0) {
    try {
      const total: unknown = await db.prepare(
        "SELECT COUNT(*) AS n FROM listings WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL AND created_at >= ?",
      ).bind(country, now - DAY).first<{ n: number }>();
      digestFreshTotal = countLimit(total);
      const ids = JSON.stringify(rows.map((r) => r.id));
      const own: unknown = await db.prepare(
        'SELECT seller_id AS uid, COUNT(*) AS n FROM listings ' +
        "WHERE country_code = ? AND status = 'active' AND deleted_at IS NULL " +
        'AND created_at >= ? AND seller_id IN (SELECT value FROM json_each(?)) ' +
        'GROUP BY seller_id',
      ).bind(country, now - DAY, ids).all<Row>();
      if (isPlainObject(own) && Array.isArray(own.results)) {
        for (const r of own.results) {
          if (isPlainObject(r) && cleanId(r.uid) !== null) {
            digestOwn.set(r.uid as string, countLimit(r));
          }
        }
      }
      const savedRows: unknown = await db.prepare(
        'SELECT user_id AS uid, COUNT(*) AS n FROM saved_searches ' +
        'WHERE country_code = ? AND user_id IN (SELECT value FROM json_each(?)) ' +
        'GROUP BY user_id',
      ).bind(country, ids).all<Row>();
      if (isPlainObject(savedRows) && Array.isArray(savedRows.results)) {
        for (const r of savedRows.results) {
          if (isPlainObject(r) && cleanId(r.uid) !== null) {
            digestSaved.set(r.uid as string, countLimit(r));
          }
        }
      }
    } catch {
      digestFreshTotal = Number.POSITIVE_INFINITY;
    }
  }
  let recipients = 0; let skipped = 0;
  for (const u of rows) {
    const userId = u.id as string;
    try {
      if (job.kind === 'digest') {
        const freshN = digestFreshTotal - (digestOwn.get(userId) ?? 0);
        const savedN = digestSaved.get(userId) ?? 0;
        // Garbage counts fail closed: no digest on unproven activity.
        if (!Number.isFinite(freshN) || !Number.isFinite(savedN) ||
          (freshN === 0 && savedN === 0)) { skipped += 1; continue; }
        const r = await notifyUser(env, db, {
          userId, country: country as string, kind: 'digest', category: 'digest',
          params: { new_listings: freshN, saved_searches: savedN },
          dedupeKey: `${dedupePrefix}:${userId}`,
        });
        if (r.status === 'sent') recipients += 1; else skipped += 1;
      } else {
        const meta = segmentMeta((() => {
          try {
            const parsed: unknown = JSON.parse(String(job.segment_json));
            return isPlainObject(parsed) ? parsed : {};
          } catch { return {}; }
        })());
        const r = await notifyUser(env, db, {
          userId, country: country as string,
          kind: templateKey ?? 'broadcast',
          category,
          params: { title: jobTitle, body: jobBody,
            ...(meta.image ? { image: meta.image } : {}) },
          deepLink: meta.deepLink,
          dedupeKey: `${dedupePrefix}:${userId}`,
        });
        if (r.status === 'sent') recipients += 1; else skipped += 1;
      }
    } catch { skipped += 1; }
  }
  const processedTotal = processedBefore + rows.length;
  const capped = processedTotal >= audienceCap;
  const done = rows.length < limit || capped || limit === 0;
  const last = rows[rows.length - 1];
  await db.prepare(
    'UPDATE notification_broadcast_jobs SET status = ?, claimed_at = NULL, processed = ?, ' +
    'recipients = recipients + ?, skipped = skipped + ?, audience_capped = ?, ' +
    'cursor_created_at = ?, cursor_user_id = ?, updated_at = ?, completed_at = ? WHERE id = ?',
  ).bind(done ? 'done' : 'pending', processedTotal, recipients, skipped,
    capped ? 1 : (job.audience_capped === 1 ? 1 : 0),
    last ? last.created_at : (job.cursor_created_at ?? null),
    last ? last.id : (job.cursor_user_id ?? null),
    now, done ? now : null, jobId).run();
  const scheduleId = cleanId(job.schedule_id);
  if (scheduleId) {
    const freshJob: unknown = await db.prepare('SELECT recipients, skipped FROM notification_broadcast_jobs WHERE id = ?').bind(jobId).first<Row>();
    await db.prepare(
      "UPDATE notification_schedules SET status = ?, recipients = ?, skipped = ?, sent_at = COALESCE(sent_at, ?), updated_at = ? WHERE id = ? AND country_code = ?",
    ).bind(done ? 'sent' : 'sending',
      countDisplay(isPlainObject(freshJob) ? freshJob.recipients : 0),
      countDisplay(isPlainObject(freshJob) ? freshJob.skipped : 0),
      done ? now : null, now, scheduleId, country).run();
  }
  return { processed: rows.length, recipients, skipped, status: done ? 'done' : 'pending' };
}
/** Drain jobs within ONE invocation budget (default one chunk total). */
export async function processBroadcastJobs(
  env: Env, db: D1Database, now = Date.now(), budget = BROADCAST_CHUNK_SIZE,
  country: string | null = null,
): Promise<{ processed: number; recipients: number; skipped: number; jobs: number }> {
  if (!validDb(db)) return { processed: 0, recipients: 0, skipped: 0, jobs: 0 };
  if (country !== null && !safeSupported(country)) {
    return { processed: 0, recipients: 0, skipped: 0, jobs: 0 };
  }
  now = safeNow(now);
  const budgetInt = safeInt(budget);
  if (budgetInt === null || budgetInt <= 0) return { processed: 0, recipients: 0, skipped: 0, jobs: 0 };
  let due: Row[];
  try {
    // A queue wake-up names ONE country: in the shared DB it must drain
    // only that country's jobs (cron passes null = every job on this DB,
    // each still pinned to its own job country at chunk time).
    const res: unknown = country === null
      ? await db.prepare(
        "SELECT id FROM notification_broadcast_jobs WHERE status = 'pending' " +
        "OR (status = 'running' AND COALESCE(claimed_at, 0) < ?) ORDER BY created_at, id LIMIT 10",
      ).bind(now - 5 * 60_000).all<Row>()
      : await db.prepare(
        "SELECT id FROM notification_broadcast_jobs WHERE country_code = ? AND (status = 'pending' " +
        "OR (status = 'running' AND COALESCE(claimed_at, 0) < ?)) ORDER BY created_at, id LIMIT 10",
      ).bind(country, now - 5 * 60_000).all<Row>();
    due = isPlainObject(res) && Array.isArray(res.results)
      ? res.results.filter((r): r is Row => isPlainObject(r) && cleanId(r.id) !== null).slice(0, 10)
      : [];
  } catch { return { processed: 0, recipients: 0, skipped: 0, jobs: 0 }; }
  let left = Math.min(budgetInt, BROADCAST_CHUNK_SIZE);
  let processed = 0; let recipients = 0; let skipped = 0; let jobs = 0;
  for (const j of due) {
    if (left <= 0) break;
    try {
      const r = await processBroadcastJobChunk(env, db, j.id as string, now, left);
      if (r.processed > 0 || r.status === 'done' || r.status === 'failed') jobs += 1;
      processed += r.processed; recipients += r.recipients; skipped += r.skipped;
      left -= r.processed;
      if (r.processed === 0 && r.status === 'running') continue;
    } catch { /* one bad job never blocks the drain */ }
  }
  return { processed, recipients, skipped, jobs };
}
export async function runDailyDigest(
  env: Env, db: D1Database, country: string, now = Date.now(),
): Promise<{ sent: number; skipped: number; queued: boolean; job_id: string | null; status: string }> {
  if (!validDb(db) || !safeSupported(country)) {
    return { sent: 0, skipped: 0, queued: false, job_id: null, status: 'failed' };
  }
  now = safeNow(now);
  const dayKey = localDayKey(country, now);
  const job = await enqueueBroadcastJob(db, country, {
    title: '', body: '', category: 'digest', segment: {}, kind: 'digest',
    dedupePrefix: `digest:${country}:${dayKey}`,
  });
  if ('error' in job) return { sent: 0, skipped: 0, queued: false, job_id: null, status: 'failed' };
  // One bounded chunk inline; the 1-minute cron drains the rest.
  const r = await processBroadcastJobChunk(env, db, job.id as string, now);
  return {
    sent: r.recipients, skipped: r.skipped,
    queued: r.status !== 'done', job_id: job.id as string, status: r.status,
  };
}
export async function runPhase6Cron(
  env: Env, now = Date.now(), opts: { digest?: boolean | 'window' | 'force' } = {},
): Promise<void> {
  try {
    const db: unknown = env?.DB;
    if (!validDb(db)) return;
    now = safeNow(now);
    // Due schedules become broadcast jobs (never a synchronous fan-out).
    let due: Row[] = [];
    try {
      const res: unknown = await db.prepare("SELECT * FROM notification_schedules WHERE status = 'pending' AND send_at <= ? ORDER BY send_at LIMIT 10")
        .bind(now).all<Row>();
      due = isPlainObject(res) && Array.isArray(res.results)
        ? res.results.filter((r): r is Row => isPlainObject(r)).slice(0, 10) : [];
    } catch { due = []; }
    for (const s of due) {
      try {
        const scheduleId = cleanId(s.id);
        const country = s.country_code;
        const title = bodyText(s.title ?? '', 200);
        const body = bodyText(s.body ?? '', 1000);
        const category = normalizeCategory(s.category ?? 'broadcast');
        if (!scheduleId || !safeSupported(country) || s.status !== 'pending' ||
          title === null || body === null || !category ||
          !CAPPED_CATEGORIES.includes(category) ||
          typeof s.segment_json !== 'string' || s.segment_json.length > 16384) continue;
        let segmentRaw: unknown;
        try { segmentRaw = JSON.parse(s.segment_json); } catch { continue; }
        if (!isPlainObject(segmentRaw)) continue;
        const cdb = safeDbForCountry(env, country as string) ?? db;
        const claim: unknown = await cdb.prepare("UPDATE notification_schedules SET status = 'sending', updated_at = ? WHERE id = ? AND country_code = ? AND status = 'pending'")
          .bind(now, scheduleId, country).run();
        if (changesOf(claim) === 0) continue;
        const job = await enqueueBroadcastJob(cdb, country as string, {
          title, body, category,
          segment: segmentRaw, dedupePrefix: `schedule:${scheduleId}`,
          templateKey: s.template_key == null ? null : cleanToken(s.template_key, 100),
          scheduleId,
          createdBy: s.created_by == null ? null : cleanId(s.created_by),
        });
        if ('error' in job) {
          await cdb.prepare("UPDATE notification_schedules SET status = 'failed', updated_at = ? WHERE id = ? AND country_code = ?")
            .bind(now, scheduleId, country).run();
        } else {
          await cdb.prepare('UPDATE notification_schedules SET job_id = ? WHERE id = ? AND country_code = ?')
            .bind(job.id, scheduleId, country).run();
          // Recurrence (panel daily/weekly): the claim winner queues
          // the next occurrence as its own pending row. Advance past
          // `now` so a long-overdue schedule never burst-fires.
          const recurrence = segmentMeta(segmentRaw).recurrence;
          if (recurrence !== 'none' && typeof s.send_at === 'number') {
            const period = recurrence === 'daily' ? DAY : 7 * DAY;
            let nextAt = s.send_at + period;
            while (nextAt <= now) nextAt += period;
            await cdb.prepare(
              'INSERT INTO notification_schedules (id, country_code, template_key, category, title, body, segment_json, send_at, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
            ).bind(crypto.randomUUID(), country,
              s.template_key == null ? null : cleanToken(s.template_key, 100),
              category, title, body, JSON.stringify(segmentRaw), nextAt,
              'pending',
              s.created_by == null ? null : cleanId(s.created_by),
              now, now).run();
          }
        }
      } catch { /* one bad schedule never blocks jobs/flush/digest */ }
    }
    // One chunk budget per invocation across all jobs on this DB, then a
    // bounded quiet-deferred push flush.
    // Missed calls + ended auctions: minute tick makes the missed_call
    // push land ~1 minute after the 45s ring window, not on next touch.
    try { await sweepMissedCalls(env, db, now); } catch { /* contained */ }
    try { await sweepEndedAuctions(env, db, now); } catch { /* contained */ }
    try { await processBroadcastJobs(env, db, now); } catch { /* contained */ }
    // Deferred-push flush every minute: the (channel, status,
    // created_at) index has existed since migration 0021, so the
    // probe ranges only over deferred rows -- the old every-5th-
    // minute throttle (based on a missing-index claim) only delayed
    // quiet-hours pushes for no read saving.
    try { await flushDeferredPushes(env, db, now); } catch { /* contained */ }
    // Daily digest: enqueue once per country per local day; minute
    // cron drains chunks. 'window' (hourly tick) enqueues only in
    // the first local hour -- exactly when the old hourly re-enqueue
    // first created the day's job, so digest timing is unchanged --
    // instead of 7 INSERT+SELECT probes every hour (336 statements
    // + 168 queue wake-ups/day for 7 real jobs). 'force' (daily
    // tick / manual) is the fallback if that hour's tick was missed;
    // job dedupe makes it a no-op when the job already exists, and
    // the queue wake fires only for a genuinely inserted job (the
    // minute cron remains the drain fallback either way).
    if (opts.digest !== false) {
      for (const cc of ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG']) {
        if (opts.digest === 'window' && localHour(cc, now) !== 0) continue;
        const cdb = safeDbForCountry(env, cc);
        if (!cdb) continue;
        try {
          const job = await enqueueBroadcastJob(cdb, cc, {
            title: '', body: '', category: 'digest', segment: {}, kind: 'digest',
            dedupePrefix: `digest:${cc}:${localDayKey(cc, now)}`,
          });
          // Wake only when work is actually pending: the hourly
          // re-enqueue of an already-done daily digest used to
          // mint 7 queue messages + consumer drains every hour
          // (quota audit 2027-01-02). The minute cron remains the
          // fallback drain either way.
          if (!('error' in job)
              && (job.status === 'pending' || job.status === 'running')) {
            await enqueueJobWake(env, 'broadcast_drain', cc);
          }
        } catch { /* tables pending */ }
      }
    }
  } catch { /* cron entry is fully contained */ }
}
function cronAuthorized(request: Request, env: Env): Response | null {
  const secret: unknown = env?.CRON_SECRET;
  if (typeof secret !== 'string' || secret.length === 0 || secret.length > 500) {
    return errorJson(503, 'cron_not_configured', 'cron_not_configured');
  }
  const header = request.headers.get('x-cron-secret') ?? '';
  let diff = header.length ^ secret.length;
  for (let i = 0; i < Math.max(header.length, secret.length); i += 1) {
    diff |= (header.charCodeAt(i) || 0) ^ (secret.charCodeAt(i) || 0);
  }
  return diff === 0 ? null : errorJson(401, 'cron_unauthorized', 'cron_unauthorized');
}
function notifView(r: Row, userId: string, country: string, locale: string = 'ar', stored?: StoredTemplates | null): Row | null {
  if (!isPlainObject(r) || !cleanId(r.id) || r.user_id !== userId ||
    r.country_code !== country || !cleanToken(r.kind, 64) ||
    !cleanToken(r.title_key, 200) || !cleanToken(r.body_key, 200) ||
    validTs(r.created_at) === null ||
    (r.read_at !== null && r.read_at !== undefined && validTs(r.read_at) === null)) {
    return null;
  }
  const category = normalizeCategory(r.category);
  // Client contract (web NotificationBell/NotificationsPage + mobile
  // MoreScreens): type/title/body/data/url rendered server-side from
  // the built-in templates in the user's locale. kind/title_key/
  // body_key/params stay for existing consumers. Without these fields
  // every inbox row rendered blank with a fallback link.
  const params = parseJson(r.params_json);
  const rendered = renderNotificationText(r.kind, r.title_key, params, locale, stored);
  let deepLink = r.deep_link == null ? null : validDeepLink(r.deep_link);
  // S13: legacy support rows stored '/support' (list) while carrying
  // the ticket id in params; heal on read so a tap opens that ticket.
  const ticketId = cleanId(isPlainObject(params) ? params.ticket_id : null);
  if (ticketId && (deepLink === '/support' || deepLink === null) &&
      typeof r.kind === 'string' && r.kind.startsWith('support_')) {
    deepLink = `/support/${encodeURIComponent(ticketId)}`;
  }
  const type = r.kind === 'chat_message' ? 'new_message' : r.kind;
  return {
    id: r.id, kind: r.kind, type,
    title: rendered.title, body: rendered.body,
    url: deepLink,
    data: { ...(isPlainObject(params) ? params : {}), type,
      ...(deepLink ? { deep_link: deepLink } : {}) },
    category: (category && category !== 'system') ? category
      : (r.kind === 'chat_message' ? 'chat' : (category ?? 'system')),
    title_key: r.title_key, body_key: r.body_key,
    params, deep_link: deepLink,
    read: r.read_at !== null && r.read_at !== undefined,
    read_at: r.read_at ?? null,
    created_at: r.created_at, country_code: r.country_code,
  };
}
// 'seller'/'search' are the scopes the web/mobile clients actually send
// (MuteButton scope="seller"/"search", matching the FastAPI contract:
// listing|seller|search); without them every seller/search mute 404s.
const MUTE_SCOPES = ['user', 'conversation', 'listing', 'category', 'kind', 'seller', 'search'];
const TEMPLATE_CATEGORIES = [...CAPPED_CATEGORIES, 'system', 'chat', 'call', 'offer'];
function templateView(r: unknown, country: string): Row | null {
  if (!isPlainObject(r) || !cleanId(r.id) || r.country_code !== country ||
    !cleanToken(r.key, 100) ||
    !(LOCALES as readonly string[]).includes(r.locale as string) ||
    !TEMPLATE_CATEGORIES.includes(r.category as string) ||
    typeof r.title !== 'string' || r.title.length > 200 || BAD_CHARS.test(r.title) ||
    typeof r.body !== 'string' || r.body.length > 1000 || BAD_CHARS.test(r.body.replace(/\n/g, '')) ||
    (r.active !== 0 && r.active !== 1) ||
    validTs(r.created_at) === null || validTs(r.updated_at) === null) return null;
  return {
    id: r.id, country_code: r.country_code, key: r.key, locale: r.locale,
    category: r.category, title: r.title, body: r.body, active: r.active,
    created_by: cleanId(r.created_by), created_at: r.created_at, updated_at: r.updated_at,
  };
}
function scheduleView(r: unknown, country: string): Row | null {
  if (!isPlainObject(r) || !cleanId(r.id) || r.country_code !== country ||
    (r.template_key !== null && r.template_key !== undefined && !cleanToken(r.template_key, 100)) ||
    !CAPPED_CATEGORIES.includes(r.category as string) ||
    typeof r.title !== 'string' || r.title.length > 200 || BAD_CHARS.test(r.title) ||
    typeof r.body !== 'string' || r.body.length > 1000 || BAD_CHARS.test(r.body.replace(/\n/g, '')) ||
    typeof r.segment_json !== 'string' || r.segment_json.length > 16384 ||
    validTs(r.send_at) === null ||
    !['pending', 'sending', 'sent', 'cancelled', 'failed'].includes(r.status as string) ||
    validTs(r.created_at) === null || validTs(r.updated_at) === null) return null;
  let segment: unknown;
  try { segment = JSON.parse(r.segment_json); } catch { return null; }
  if (!isPlainObject(segment)) return null;
  // Panel round-trip: the edit form reads target/url/image/
  // recurrence, none of which this view exposed -- editing a
  // schedule reset its audience to 'all' and dropped its link.
  const meta = segmentMeta(segment);
  const target = Array.isArray(segment.user_ids) && segment.user_ids.length
    ? 'user'
    : typeof segment.category_slug === 'string' ? 'category'
    : typeof segment.inactive_days === 'number' ? 'inactive'
    : segment.verified === true ? 'verified'
    : segment.verified === false ? 'unverified' : 'all';
  return {
    id: r.id, country_code: r.country_code, template_key: r.template_key ?? null,
    category: r.category, title: r.title, body: r.body,
    target,
    ...(target === 'category' ? { category_slug: segment.category_slug } : {}),
    ...(target === 'inactive' ? { inactive_days: segment.inactive_days } : {}),
    ...(target === 'user'
      ? { user_id: cleanId((segment.user_ids as unknown[])[0]) } : {}),
    url: meta.deepLink ?? '', deep_link: meta.deepLink,
    image: meta.image ?? '', recurrence: meta.recurrence,
    segment_json: JSON.stringify(segment),
    send_at: r.send_at, status: r.status, job_id: cleanId(r.job_id),
    created_by: cleanId(r.created_by),
    sent_at: r.sent_at == null ? null : validTs(r.sent_at),
    recipients: countDisplay(r.recipients), skipped: countDisplay(r.skipped),
    created_at: r.created_at, updated_at: r.updated_at,
  };
}
function parseSendAt(v: unknown): number | null {
  let n: number;
  if (typeof v === 'number') n = v;
  else if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(v)) n = Date.parse(v);
  else return null;
  if (!Number.isFinite(n)) return null;
  const t = Math.trunc(n);
  return t >= Date.now() - DAY && t <= Date.now() + 366 * DAY ? t : null;
}
const BROADCAST_TARGETS = ['all', 'verified', 'unverified', 'country',
  'category', 'inactive', 'user'];
/** Audience spec from a request body, fail-closed. Two shapes:
 *  native {segment:{...}} and the admin panel's legacy
 *  {target, country_code?, category?, inactive_days?, user_id?}.
 *  The panel shape used to be ignored wholesale, so target=user
 *  broadcast to the whole scoped country. Now every named target
 *  narrows the segment, an unknown/underspecified target is
 *  rejected, and mixing both shapes is rejected — a malformed
 *  audience spec can never widen to the whole country. Country
 *  itself is resolved by requireAdmin (own by default, explicit
 *  admin cross-country); target=country/category additionally
 *  REQUIRE the explicit country_code the panel label promises. */
function segmentFromBody(body: Row): Row | null {
  const hasSegment = body.segment !== undefined;
  const hasTarget = body.target !== undefined;
  if (hasSegment && hasTarget) return null;
  if (hasSegment) {
    if (body.user_id !== undefined || body.inactive_days !== undefined) {
      return null;
    }
    return isPlainObject(body.segment) ? body.segment : null;
  }
  if (!hasTarget) {
    // Stray narrowing fields without a target/segment would be
    // silently ignored and widen the audience: reject instead.
    if (body.user_id !== undefined || body.inactive_days !== undefined) {
      return null;
    }
    return {};
  }
  const target = typeof body.target === 'string' ? body.target : '';
  if (!BROADCAST_TARGETS.includes(target)) return null;
  const explicitCountry = bodyCountry(body);
  if (explicitCountry === 'invalid') return null;
  const strayUser = body.user_id !== undefined && target !== 'user';
  const strayInactive = body.inactive_days !== undefined &&
    target !== 'inactive';
  if (strayUser || strayInactive) return null;
  switch (target) {
    case 'all':
    case 'country':
      if (target === 'country' && explicitCountry === null) return null;
      return {};
    case 'verified': return { verified: true };
    case 'unverified': return { verified: false };
    case 'user': {
      const uid = cleanId(body.user_id, 100);
      return uid ? { user_ids: [uid] } : null;
    }
    case 'inactive': {
      const n = body.inactive_days;
      return typeof n === 'number' && Number.isInteger(n) &&
        n >= 1 && n <= 3650 ? { inactive_days: n } : null;
    }
    case 'category': {
      if (explicitCountry === null) return null;
      const slug = typeof body.category === 'string'
        ? body.category.trim().toLowerCase() : '';
      return /^[a-z0-9][a-z0-9_-]{0,63}$/.test(slug)
        ? { category_slug: slug } : null;
    }
    default: return null;
  }
}
/** Notification category for broadcast/schedule bodies. With
 *  target=category, body.category is the AUDIENCE slug, not the
 *  notification category; the capped category then defaults to
 *  'broadcast' (or an explicit notification_category). */
function broadcastCategory(body: Row): string | null {
  if (body.target === 'category') {
    return body.notification_category === undefined
      ? 'broadcast' : freeText(body.notification_category, 30);
  }
  return body.category === undefined
    ? 'broadcast' : freeText(body.category, 30);
}

export async function handlePhase6Route(request: Request, env: Env, url: URL): Promise<Response | null> {
  try {
    return await handlePhase6RouteInner(request, env, url);
  } catch {
    return internalError();
  }
}

async function handlePhase6RouteInner(request: Request, env: Env, url: URL): Promise<Response | null> {
  if (!request || typeof request.method !== 'string' || !url ||
    typeof url.pathname !== 'string' || !env || typeof env !== 'object') {
    return internalError();
  }
  const { pathname } = url;
  const method = request.method.toUpperCase();
  const seg = pathname.split('/').filter(Boolean).map(safeDecode);
  if (seg.some((s) => s === null)) return null;
  const parts = seg as string[];

  const isNotifRead = parts[0] === 'api' && parts[1] === 'notifications' &&
    parts[3] === 'read' && parts.length === 4;
  const isMuteItem = parts[0] === 'api' && parts[1] === 'notification-mutes' && parts.length === 4;
  const userMethods: Record<string, string[]> = {
    '/api/notifications': ['GET'],
    '/api/notifications/unread-count': ['GET'],
    '/api/notifications/read-all': ['POST'],
    '/api/inbox/intents': ['GET'],
    '/api/notification-mutes': ['GET', 'POST'],
    '/api/push/preferences': ['GET', 'PUT'],
    '/api/push/test': ['POST'],
    '/api/push/web/subscribe': ['POST'],
    '/api/push/web/unsubscribe': ['POST'],
    '/api/push/web/vapid-public-key': ['GET'],
  };
  const isUserRoute = pathname in userMethods || isNotifRead || isMuteItem;

  // ---- user inbox -----------------------------------------------------------
  if (isUserRoute) {
    const allowed = isNotifRead ? ['POST'] : isMuteItem ? ['GET', 'DELETE'] : userMethods[pathname]!;
    if (!allowed.includes(method)) return methodNotAllowed(allowed);
    if (isNotifRead && !cleanId(parts[2])) return notFoundRow();
    if (isMuteItem && (!MUTE_SCOPES.includes(parts[2]!) || !cleanId(parts[3], 200))) {
      return notFoundRow();
    }
    if (pathname === '/api/push/web/vapid-public-key') {
      if (queryCountry(url) === 'invalid') return bad('country_unsupported');
      const pub = typeof env.VAPID_PUBLIC_KEY === 'string' &&
        /^[A-Za-z0-9_-]{1,200}$/.test(env.VAPID_PUBLIC_KEY) ? env.VAPID_PUBLIC_KEY : null;
      const configured = Boolean(pub && typeof env.VAPID_PRIVATE_KEY === 'string' &&
        env.VAPID_PRIVATE_KEY.length > 0 && env.VAPID_PRIVATE_KEY.length <= 200);
      return jsonNoStore({ configured, public_key: pub });
    }
    const rawActor: unknown = await requireActor(request, env, 'notifications', pathname);
    const actor = validActor(rawActor);
    if (!actor) {
      return isPlainObject(rawActor) && rawActor.error instanceof Response
        ? rawActor.error : internalError();
    }
    const { db, user } = actor;
    const country = user.country_code;
    const qCountry = queryCountry(url);
    if (qCountry === 'invalid' || (qCountry !== null && qCountry !== country)) {
      return bad('country_unsupported');
    }
    // Bodies are read once, byte-capped, and country-checked before use.
    let body: Row | undefined;
    if (method !== 'GET' && method !== 'DELETE') {
      const read = await readBodyLocal(request);
      // read-all / read-one / push-test historically accept an empty body.
      const bodyOptional = pathname === '/api/notifications/read-all' || isNotifRead ||
        pathname === '/api/push/test';
      if (!read && !bodyOptional) return bad('body_invalid');
      body = read ?? {};
      const bCountry = bodyCountry(body);
      if (bCountry === 'invalid' || (bCountry !== null && bCountry !== country)) {
        return bad('country_unsupported');
      }
    }

    if (pathname === '/api/notifications') {
      const rawLimits = url.searchParams.getAll('limit');
      let limit = 50;
      if (rawLimits.length > 0) {
        if (rawLimits.some((v) => !/^\d{1,9}$/.test(v))) return bad('limit_invalid');
        const distinct = [...new Set(rawLimits.map((v) => Number(v)))];
        if (distinct.length !== 1 || distinct[0]! < 1) return bad('limit_invalid');
        limit = Math.min(distinct[0]!, 100);
      }
      const rawOffsets = url.searchParams.getAll('offset');
      let offset = 0;
      if (rawOffsets.length > 0) {
        if (rawOffsets.some((v) => !/^\d{1,9}$/.test(v))) return bad('offset_invalid');
        const distinctOffsets = [...new Set(rawOffsets.map((v) => Number(v)))];
        if (distinctOffsets.length !== 1) return bad('offset_invalid');
        offset = Math.min(distinctOffsets[0]!, 100000);
      }
      const unreadValues = [...url.searchParams.getAll('unread'),
        ...url.searchParams.getAll('unread_only')];
      if (unreadValues.some((v) => !['1', 'true', '0', 'false'].includes(v))) {
        return bad('unread_invalid');
      }
      const unreadOnly = unreadValues.includes('1') || unreadValues.includes('true');
      if (unreadOnly && (unreadValues.includes('0') || unreadValues.includes('false'))) {
        return bad('unread_invalid');
      }
      // Cursor pagination beyond the first 100 (journey-remaining):
      // cursor = "<created_at>.<id>" of the last row of the previous
      // page, matching ORDER BY created_at DESC, id DESC. Additive —
      // no cursor keeps the exact legacy first-page contract.
      const rawCursors = url.searchParams.getAll('cursor');
      let cursorTs: number | null = null;
      let cursorId: string | null = null;
      if (rawCursors.length > 0) {
        if (rawCursors.length !== 1) return bad('cursor_invalid');
        const m = /^(\d{1,16})\.(.+)$/.exec(rawCursors[0]!);
        cursorTs = m ? validTs(Number(m[1])) : null;
        cursorId = m ? cleanId(m[2]) : null;
        if (cursorTs === null || cursorId === null) return bad('cursor_invalid');
      }
      // Legacy offset paging stays honoured alongside the cursor
      // (cursor merge dropped OFFSET, silently ignoring ?offset=).
      const rows: unknown = await db.prepare(
        `SELECT * FROM notifications WHERE user_id = ? AND country_code = ? ${unreadOnly ? 'AND read_at IS NULL' : ''} ${cursorTs !== null ? 'AND (created_at < ? OR (created_at = ? AND id < ?))' : ''} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      ).bind(...(cursorTs !== null
        ? [user.id, country, cursorTs, cursorTs, cursorId, limit + 1, offset]
        : [user.id, country, limit + 1, offset])).all<Row>();
      const prefs = await getPrefs(db, user.id).catch(() => null);
      const locale = prefs &&
        (LOCALES as readonly string[]).includes(prefs.locale as string)
        ? prefs.locale as string : 'ar';
      const rawRows = isPlainObject(rows) && Array.isArray(rows.results)
        ? rows.results : [];
      const hasMore = rawRows.length > limit;
      const storedTemplates = await loadStoredTemplates(db, country);
      const items = rawRows.map((r) => notifView(
        r as Row, user.id, country, locale, storedTemplates))
        .filter((x): x is Row => x !== null).slice(0, limit);
      const last = items[items.length - 1];
      const nextCursor = hasMore && last && validTs(last.created_at) !== null
        && cleanId(last.id) !== null
        ? `${last.created_at}.${last.id}` : null;
      return jsonNoStore({ items, notifications: items, count: items.length,
        limit, offset, has_more: nextCursor !== null, next_cursor: nextCursor });
    }
    if (pathname === '/api/notifications/unread-count') {
      const row: unknown = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND country_code = ? AND read_at IS NULL')
        .bind(user.id, country).first<{ n: number }>();
      const n = countDisplay(isPlainObject(row) ? row.n : 0);
      return jsonNoStore({ unread_count: n, count: n });
    }
    if (pathname === '/api/notifications/read-all') {
      const res: unknown = await db.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND country_code = ? AND read_at IS NULL')
        .bind(Date.now(), user.id, country).run();
      // Backend mark_all_read parity: matched = unread rows the update
      // targeted, modified = rows changed; in D1 both are the real
      // changes count of this single UPDATE (read_at was NULL on every
      // matched row, so every match is modified).
      const changed = changesOf(res);
      return jsonNoStore({ ok: true, updated: changed, success: true,
        matched: changed, modified: changed });
    }
    if (isNotifRead) {
      const res: unknown = await db.prepare('UPDATE notifications SET read_at = COALESCE(read_at, ?) WHERE id = ? AND user_id = ? AND country_code = ?')
        .bind(Date.now(), parts[2], user.id, country).run();
      if (changesOf(res) === 0) return notFoundRow();
      return jsonNoStore({ ok: true, id: parts[2] });
    }
    if (pathname === '/api/inbox/intents') {
      const rows: unknown = await db.prepare(
        "SELECT * FROM inbox_intents WHERE user_id = ? AND country_code = ? AND status = 'open' AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT 100",
      ).bind(user.id, country, Date.now()).all<Row>();
      const items = isPlainObject(rows) && Array.isArray(rows.results)
        ? rows.results.filter((r): r is Row => isPlainObject(r) &&
            cleanId(r.id) !== null && r.user_id === user.id &&
            r.country_code === country && r.status === 'open' &&
            cleanToken(r.kind, 64) !== null && cleanToken(r.title_key, 200) !== null &&
            (r.body_key == null || cleanToken(r.body_key, 200) !== null) &&
            validTs(r.created_at) !== null)
          .map((r) => ({
            id: r.id, kind: r.kind, title_key: r.title_key, body_key: r.body_key ?? null,
            params: parseJson(r.params_json),
            deep_link: r.deep_link == null ? null : validDeepLink(r.deep_link),
            created_at: r.created_at,
          })).slice(0, 100)
        : [];
      // Backend inbox_intents parity key. Deviation: backend classifies
      // conversations by keyword (basis 'keyword_classification');
      // Workers serves stored inbox_intents rows, so the honest basis
      // names that source instead of claiming a classification.
      return jsonNoStore({ items, intents: items, count: items.length,
        basis: 'stored_intents' });
    }
    if (pathname === '/api/notification-mutes') {
      if (method === 'GET') {
        const rows: unknown = await db.prepare('SELECT scope, target_id, created_at FROM notification_mutes WHERE user_id = ? AND country_code = ? ORDER BY created_at DESC')
          .bind(user.id, country).all<Row>();
        const items = isPlainObject(rows) && Array.isArray(rows.results)
          ? rows.results.filter((r): r is Row => isPlainObject(r) &&
              MUTE_SCOPES.includes(r.scope as string) &&
              cleanId(r.target_id, 200) !== null && validTs(r.created_at) !== null)
            .map((r) => ({ scope: r.scope, target_id: r.target_id, created_at: r.created_at }))
            .slice(0, 500)
          : [];
        // Backend list_notification_mutes parity: total = len(items)
        // after the same 500 cap, country_code = active country.
        return jsonNoStore({ items, mutes: items, total: items.length,
          country_code: country });
      }
      const scope = typeof body!.scope === 'string' && MUTE_SCOPES.includes(body!.scope)
        ? body!.scope : null;
      const target = cleanId(body!.target_id, 200);
      if (!scope || !target) return bad('mute_invalid');
      await db.prepare('INSERT OR IGNORE INTO notification_mutes (user_id, country_code, scope, target_id, created_at) VALUES (?,?,?,?,?)')
        .bind(user.id, country, scope, target, Date.now()).run();
      // Read back: INSERT OR IGNORE once silently swallowed every
      // seller/search mute (pre-0048 CHECK) while this returned ok.
      const stored: unknown = await db.prepare('SELECT scope, target_id FROM notification_mutes WHERE user_id = ? AND country_code = ? AND scope = ? AND target_id = ?')
        .bind(user.id, country, scope, target).first<Row>();
      if (!isPlainObject(stored) || stored.scope !== scope ||
          stored.target_id !== target) {
        return errorJson(500, 'mute_store_failed', 'mute_store_failed');
      }
      return jsonNoStore({ ok: true, muted: true, scope, target_id: target });
    }
    if (isMuteItem) {
      const scope = parts[2]!; const target = parts[3]!;
      if (method === 'GET') {
        const row: unknown = await db.prepare('SELECT scope, target_id, created_at FROM notification_mutes WHERE user_id = ? AND country_code = ? AND scope = ? AND target_id = ?')
          .bind(user.id, country, scope, target).first<Row>();
        const muted = isPlainObject(row) && row.scope === scope && row.target_id === target;
        return jsonNoStore({ muted, scope, target_id: target });
      }
      const res: unknown = await db.prepare('DELETE FROM notification_mutes WHERE user_id = ? AND country_code = ? AND scope = ? AND target_id = ?')
        .bind(user.id, country, scope, target).run();
      // Backend delete_notification_mute parity: deleted = a row was
      // actually removed (idempotent unmute stays ok with false).
      return jsonNoStore({ ok: true, muted: false, scope, target_id: target,
        deleted: changesOf(res) > 0 });
    }
    if (pathname === '/api/push/preferences') {
      if (method === 'GET') {
        const prefs = await getPrefs(db, user.id);
        const subs: unknown = await db.prepare('SELECT platform, COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL GROUP BY platform')
          .bind(user.id, country).all<Row>();
        const subscriptions = isPlainObject(subs) && Array.isArray(subs.results)
          ? subs.results.filter((r): r is Row => isPlainObject(r) &&
              ['web', 'android', 'ios'].includes(r.platform as string))
            .map((r) => ({ platform: r.platform, n: countDisplay(r.n) }))
          : [];
        const quiet = (v: unknown): number | null =>
          typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : null;
        const categoriesMap = prefs ? boolMapFromJson(prefs.categories_json) : {};
        return jsonNoStore({
          ...legacyPushPrefs(categoriesMap),
          categories: categoriesMap,
          channels: prefs ? boolMapFromJson(prefs.channels_json) : {},
          email_notifications: emailChannelOptedIn(prefs),
          notifications_enabled: categoriesMap.notifications_enabled !== false,
          email_configured: Boolean(env.EMAIL_OTP_FROM
            && (env.RESEND_API_KEY || env.EMAIL_API_KEY)),
          digest_enabled: prefs ? prefs.digest_enabled !== 0 : true,
          quiet_start: prefs ? quiet(prefs.quiet_start) : null,
          quiet_end: prefs ? quiet(prefs.quiet_end) : null,
          locale: prefs && (LOCALES as readonly string[]).includes(prefs.locale as string)
            ? prefs.locale : 'ar',
          caps: { per_day: CAP_PER_DAY, per_week: CAP_PER_WEEK, capped_categories: CAPPED_CATEGORIES },
          subscriptions,
          push_configured: { web: Boolean(typeof env.VAPID_PUBLIC_KEY === 'string' && env.VAPID_PUBLIC_KEY && typeof env.VAPID_PRIVATE_KEY === 'string' && env.VAPID_PRIVATE_KEY), mobile: true },
        });
      }
      const boolMap = (v: unknown): Row | null => {
        if (v === undefined) return {};
        if (!isPlainObject(v)) return null;
        const entries = Object.entries(v);
        if (entries.length > 64) return null;
        const out: Row = {};
        for (const [k, val] of entries) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') return null;
          if (!/^[a-z0-9_-]{1,50}$/.test(k) || typeof val !== 'boolean') return null;
          out[k] = val;
        }
        return out;
      };
      const categories = boolMap(body!.categories); const channels = boolMap(body!.channels);
      if (!categories || !channels) return bad('preferences_invalid');
      const flat: Row = {};
      if (body!.notifications_enabled !== undefined &&
          body!.notifications_enabled !== null) {
        if (typeof body!.notifications_enabled !== 'boolean') {
          return bad('preferences_invalid');
        }
        flat.notifications_enabled = body!.notifications_enabled;
      }
      for (const key of CANONICAL_NOTIFICATION_PREFS) {
        const v = body![key];
        if (v === undefined || v === null) continue;
        if (typeof v !== 'boolean') return bad('preferences_invalid');
        flat[key] = v;
      }
      // Partial PUTs merge over the stored row: a channels-only update
      // (the email toggle) must not wipe categories/locale/quiet, and
      // vice versa. Clearing a key is explicit false, never omission.
      const stored = await getPrefs(db, user.id);
      const categoriesFinal: Row = {
        ...(stored ? boolMapFromJson(stored.categories_json) : {}),
        ...categories,
        ...flat,
      };
      const channelsFinal: Row = {
        ...(stored ? boolMapFromJson(stored.channels_json) : {}),
        ...channels,
      };
      const storedLocale = stored &&
        (LOCALES as readonly string[]).includes(stored.locale as string)
        ? stored.locale as string : 'ar';
      const locale = body!.locale === undefined
        ? storedLocale
        : (typeof body!.locale === 'string' &&
          (LOCALES as readonly string[]).includes(body!.locale) ? body!.locale : null);
      if (!locale) return bad('locale_invalid');
      const quiet = (v: unknown): number | null | 'invalid' =>
        v === undefined || v === null ? null : (typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : 'invalid');
      const storedQuiet = (v: unknown): number | null =>
        typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 23 ? v : null;
      const qs = body!.quiet_start === undefined
        ? storedQuiet(stored?.quiet_start) : quiet(body!.quiet_start);
      const qe = body!.quiet_end === undefined
        ? storedQuiet(stored?.quiet_end) : quiet(body!.quiet_end);
      if (qs === 'invalid' || qe === 'invalid') return bad('quiet_hours_invalid');
      const digest = body!.digest_enabled === undefined
        ? (stored ? (stored.digest_enabled !== 0 ? 1 : 0) : 1)
        : (typeof body!.digest_enabled === 'boolean' ? (body!.digest_enabled ? 1 : 0) : -1);
      if (digest < 0) return bad('preferences_invalid');
      // Mobile device token registration rides preferences (no legacy route).
      let expoToken: string | null = null; let platform = 'android';
      if (body!.expo_push_token !== undefined && body!.expo_push_token !== null && body!.expo_push_token !== '') {
        if (typeof body!.expo_push_token !== 'string' || !EXPO_TOKEN.test(body!.expo_push_token)) {
          return bad('preferences_invalid');
        }
        expoToken = body!.expo_push_token;
        if (body!.platform !== undefined && body!.platform !== 'ios' && body!.platform !== 'android') {
          return bad('preferences_invalid');
        }
        platform = body!.platform === 'ios' ? 'ios' : 'android';
      }
      await db.prepare(
        'INSERT INTO notification_preferences (user_id, country_code, categories_json, channels_json, digest_enabled, quiet_start, quiet_end, locale, updated_at) VALUES (?,?,?,?,?,?,?,?,?) ' +
        'ON CONFLICT(user_id) DO UPDATE SET categories_json = excluded.categories_json, channels_json = excluded.channels_json, digest_enabled = excluded.digest_enabled, quiet_start = excluded.quiet_start, quiet_end = excluded.quiet_end, locale = excluded.locale, updated_at = excluded.updated_at',
      ).bind(user.id, country, JSON.stringify(categoriesFinal), JSON.stringify(channelsFinal), digest, qs, qe, locale, Date.now()).run();
      if (body!.locale !== undefined) {
        // An explicit prefs locale is the account language: write it
        // to users.locale too, the column renderers actually read
        // (getPrefs), or this PUT would store a value nothing uses.
        await db.prepare(
          'UPDATE users SET locale = ?, updated_at = ? WHERE id = ? AND country_code = ?',
        ).bind(locale, Date.now(), user.id, country).run();
      }
      if (expoToken) {
        await db.prepare(
          'INSERT INTO push_subscriptions (id, user_id, country_code, platform, endpoint, keys_json, user_agent, created_at, last_seen_at, revoked_at) VALUES (?,?,?,?,?,?,?,?,?,NULL) ' +
          'ON CONFLICT(platform, endpoint) DO UPDATE SET user_id = excluded.user_id, country_code = excluded.country_code, last_seen_at = excluded.last_seen_at, revoked_at = NULL',
        ).bind(crypto.randomUUID(), user.id, country, platform, expoToken, '{}', '', Date.now(), Date.now()).run();
      }
      return jsonNoStore({ ok: true, success: true, prefs: flat });
    }
    if (pathname === '/api/push/web/subscribe' || pathname === '/api/push/web/unsubscribe') {
      if (body!.subscription !== undefined && !isPlainObject(body!.subscription)) {
        return bad('endpoint_invalid');
      }
      const sub = (isPlainObject(body!.subscription) ? body!.subscription : body!) as Row;
      const endpoint = typeof sub.endpoint === 'string' && sub.endpoint.length <= 2048 &&
        !/[\s\\]/.test(sub.endpoint) && !BAD_CHARS.test(sub.endpoint) ? sub.endpoint : null;
      if (!endpoint || !/^https:\/\//.test(endpoint)) return bad('endpoint_invalid');
      if (pathname.endsWith('/subscribe') && !isAllowedWebPushEndpoint(endpoint)) {
        return bad('endpoint_invalid');
      }
      if (pathname.endsWith('/unsubscribe')) {
        await db.prepare('UPDATE push_subscriptions SET revoked_at = ? WHERE user_id = ? AND country_code = ? AND platform = ? AND endpoint = ?')
          .bind(Date.now(), user.id, country, 'web', endpoint).run();
        return jsonNoStore({ ok: true, subscribed: false });
      }
      if (sub.keys !== undefined && !isPlainObject(sub.keys)) return bad('endpoint_invalid');
      const keys = isPlainObject(sub.keys) ? sub.keys : {};
      const keyField = (v: unknown, max: number): string | null =>
        v === undefined ? '' : (typeof v === 'string' && v.length <= max &&
          /^[A-Za-z0-9_-]*$/.test(v) ? v : null);
      const p256dh = keyField(keys.p256dh, 300);
      const auth = keyField(keys.auth, 100);
      if (p256dh === null || auth === null) return bad('endpoint_invalid');
      await db.prepare(
        'INSERT INTO push_subscriptions (id, user_id, country_code, platform, endpoint, keys_json, user_agent, created_at, last_seen_at, revoked_at) VALUES (?,?,?,?,?,?,?,?,?,NULL) ' +
        'ON CONFLICT(platform, endpoint) DO UPDATE SET user_id = excluded.user_id, country_code = excluded.country_code, keys_json = excluded.keys_json, last_seen_at = excluded.last_seen_at, revoked_at = NULL',
      ).bind(crypto.randomUUID(), user.id, country, 'web', endpoint,
        JSON.stringify({ p256dh, auth }),
        stripInvisible(request.headers.get('user-agent') ?? '').slice(0, 300),
        Date.now(), Date.now()).run();
      return jsonNoStore({ ok: true, subscribed: true, push_configured: Boolean(typeof env.VAPID_PUBLIC_KEY === 'string' && env.VAPID_PUBLIC_KEY && typeof env.VAPID_PRIVATE_KEY === 'string' && env.VAPID_PRIVATE_KEY) });
    }
    if (pathname === '/api/push/test') {
      const r = await notifyUser(env, db, {
        userId: user.id, country, kind: 'test', category: 'system',
        dedupeKey: `push-test:${user.id}:${Math.floor(Date.now() / 60_000)}`,
      });
      const subs: unknown = await db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ? AND country_code = ? AND revoked_at IS NULL')
        .bind(user.id, country).first<{ n: number }>();
      const n = countDisplay(isPlainObject(subs) ? subs.n : 0);
      if (n === 0) return errorJson(409, 'no_push_subscription', 'no_push_subscription', { inbox: r.status });
      return jsonNoStore({ ok: true, inbox: r.status, subscriptions: n, web_configured: Boolean(typeof env.VAPID_PUBLIC_KEY === 'string' && env.VAPID_PUBLIC_KEY && typeof env.VAPID_PRIVATE_KEY === 'string' && env.VAPID_PRIVATE_KEY) });
    }
  }

  // ---- cron digest ----------------------------------------------------------
  if (pathname === '/api/cron/daily-digest') {
    if (method !== 'GET' && method !== 'POST') return methodNotAllowed(['GET', 'POST']);
    const denied = cronAuthorized(request, env); if (denied) return denied;
    if (!validDb(env.DB)) return errorJson(503, 'db_not_configured', 'db_not_configured');
    const q = queryCountry(url);
    if (q === 'invalid') return bad('country_unsupported');
    const countries = q ? [q] : ['SA', 'AE', 'KW', 'QA', 'BH', 'OM', 'EG'];
    const results: Row = {};
    for (const cc of countries) {
      const cdb = safeDbForCountry(env, cc) ?? (env.DB as D1Database);
      results[cc] = await runDailyDigest(env, cdb, cc);
    }
    return jsonNoStore({ ok: true, results });
  }

  // ---- admin ----------------------------------------------------------------
  const isTemplateItem = parts[0] === 'api' && parts[1] === 'admin' &&
    parts[2] === 'notifications' && parts[3] === 'templates' && parts.length === 5;
  const isScheduleItem = parts[0] === 'api' && parts[1] === 'admin' &&
    parts[2] === 'notifications' && parts[3] === 'schedule' && parts.length === 5;
  const adminMethods: Record<string, string[]> = {
    '/api/admin/notifications/ai-suggest': ['GET'],
    '/api/admin/notifications/audience-preview': ['POST'],
    '/api/admin/notifications/broadcast': ['POST'],
    '/api/admin/notifications/test': ['POST'],
    '/api/admin/digest/test': ['POST'],
    '/api/admin/notifications/templates': ['GET', 'POST'],
    '/api/admin/notifications/schedule': ['GET', 'POST'],
  };
  if (pathname in adminMethods || isTemplateItem || isScheduleItem) {
    const allowed = isTemplateItem ? ['PUT', 'DELETE']
      : isScheduleItem ? ['PATCH', 'DELETE'] : adminMethods[pathname]!;
    if (!allowed.includes(method)) return methodNotAllowed(allowed);
    if ((isTemplateItem || isScheduleItem) && !cleanId(parts[4])) return notFoundRow();
    let body: Row | undefined;
    if (method !== 'GET' && method !== 'DELETE') {
      const read = await readBodyLocal(request);
      if (!read) return bad('body_invalid');
      body = read;
    }
    const ctx = await requireAdmin(request, env, url, body);
    if (!isStaff(ctx)) return ctx.error;
    const { db, country } = ctx;

    if (pathname === '/api/admin/notifications/ai-suggest') {
      const configured = Boolean(
        (typeof env.GEMINI_API_KEY === 'string' && env.GEMINI_API_KEY) ||
        (typeof env.EMERGENT_LLM_KEY === 'string' && env.EMERGENT_LLM_KEY));
      // Honest: no invented copy. The built-in template pool is the
      // suggestion pool, returned as {key,title,body} rows the panel
      // can actually apply -- it used to receive bare key strings
      // (or [] when a key was configured), so the button always
      // ended in "no suggestions" (post-768 audit). Workers never
      // calls the LLM here, so a configured key reports
      // 'configured_not_run' rather than a fake 'ok'.
      const suggestions = Object.entries(BUILTIN_TEMPLATES)
        .map(([key, locales]) => ({
          key, title: locales.ar?.[0] ?? key, body: locales.ar?.[1] ?? '',
        }))
        .filter((s) => s.body);
      return jsonNoStore({ configured, suggestions, locales: LOCALES,
        status: configured ? 'configured_not_run' : 'not_configured' });
    }
    if (pathname === '/api/admin/notifications/audience-preview') {
      const segment = segmentFromBody(body!);
      if (!segment) return bad('segment_invalid');
      const ids = await audience(db, country, segment, BROADCAST_MAX_AUDIENCE + 1);
      if (!Array.isArray(ids)) return ids.error;
      // Backend admin_audience_preview parity keys, computed over the
      // same capped audience the native keys report: skipped_optout =
      // audience members whose stored prefs turn broadcasts off
      // (notification_engine.opted_out broadcasts rule, Workers store:
      // categories_json broadcasts/broadcast false; malformed or
      // oversize prefs JSON is not proof of opt-out, matching
      // boolMapFromJson), will_receive = audience - skipped_optout,
      // by_country over the kept set (country-scoped, so at most this
      // country), push_devices = live push_subscriptions of kept users.
      const w = segmentWhere(segment, country);
      if ('error' in w) return w.error;
      const audSql = `SELECT u.id AS id FROM users u WHERE ${w.sql} ORDER BY u.created_at, u.id LIMIT ?`;
      const opted = `(p.categories_json IS NOT NULL AND length(p.categories_json) <= 16384
        AND json_valid(p.categories_json)
        AND (json_extract(p.categories_json, '$.broadcasts') = 0
          OR json_extract(p.categories_json, '$.broadcast') = 0))`;
      const agg: unknown = await db.prepare(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN ${opted} THEN 1 ELSE 0 END), 0) AS skipped
         FROM (${audSql}) a LEFT JOIN notification_preferences p ON p.user_id = a.id`,
      ).bind(...w.binds, BROADCAST_MAX_AUDIENCE).first<Row>();
      if (!isPlainObject(agg) || safeInt(agg.total) === null || safeInt(agg.skipped) === null) {
        return internalError();
      }
      const audienceCount = Math.min(ids.length, BROADCAST_MAX_AUDIENCE);
      const skippedOptout = Math.min(countDisplay(agg.skipped), audienceCount);
      const willReceive = audienceCount - skippedOptout;
      const dev: unknown = await db.prepare(
        `SELECT COUNT(*) AS n FROM push_subscriptions s
         JOIN (${audSql}) a ON a.id = s.user_id
         LEFT JOIN notification_preferences p ON p.user_id = a.id
         WHERE s.country_code = ? AND s.revoked_at IS NULL AND COALESCE(${opted}, 0) = 0`,
      ).bind(...w.binds, BROADCAST_MAX_AUDIENCE, country).first<Row>();
      if (!isPlainObject(dev) || safeInt(dev.n) === null) return internalError();
      return jsonNoStore({ country_code: country, audience: audienceCount, capped: ids.length > BROADCAST_MAX_AUDIENCE, chunk_size: BROADCAST_CHUNK_SIZE, max_audience: BROADCAST_MAX_AUDIENCE,
        will_receive: willReceive, skipped_optout: skippedOptout,
        by_country: willReceive > 0 ? { [country]: willReceive } : {},
        push_devices: countDisplay(dev.n) });
    }
    if (pathname === '/api/admin/notifications/broadcast') {
      const title = freeText(body!.title, 200);
      const text = bodyText(body!.body, 1000);
      const category = broadcastCategory(body!);
      if (!title || text === null || !category || !CAPPED_CATEGORIES.includes(category)) return bad('broadcast_invalid');
      const segment = segmentFromBody(body!);
      if (!segment) return bad('segment_invalid');
      const meta = segmentMetaFromBody(body!);
      if (!meta) return bad('broadcast_invalid');
      // The panel sends idempotency_key; only client_key was read,
      // so a retried broadcast always minted a second job.
      const clientKeyRaw = body!.client_key !== undefined
        ? body!.client_key : body!.idempotency_key;
      const clientKey = clientKeyRaw === undefined ? crypto.randomUUID()
        : cleanToken(clientKeyRaw, 100);
      if (!clientKey) return bad('broadcast_invalid');
      const job = await enqueueBroadcastJob(db, country, {
        title, body: text, category, segment: { ...segment, ...meta },
        dedupePrefix: `broadcast:${country}:${clientKey}`,
        createdBy: ctx.actor.user.id,
      });
      if ('error' in job) return job.error as Response;
      // First bounded chunk inline; remaining chunks drain via the
      // shaary-jobs consumer wake-up below, with the 1-minute cron as
      // fallback. recipients/skipped are this chunk's delta; totals
      // ride in total_* / processed.
      const r = await processBroadcastJobChunk(env, db, job.id as string);
      if (r.status !== 'done' && r.status !== 'failed') {
        await enqueueJobWake(env, 'broadcast_drain', country);
      }
      const freshRaw: unknown = await db.prepare('SELECT * FROM notification_broadcast_jobs WHERE id = ?').bind(job.id).first<Row>();
      const fresh = isPlainObject(freshRaw) && freshRaw.id === job.id &&
        freshRaw.country_code === country ? freshRaw : job;
      await audit(db, country, ctx.actor.user.id, 'notifications.broadcast', clientKey, { ...r, category, job_id: job.id });
      return jsonNoStore({
        ok: true, country_code: country, recipients: r.recipients, skipped: r.skipped,
        audience: countDisplay(fresh.processed),
        total_recipients: countDisplay(fresh.recipients),
        total_skipped: countDisplay(fresh.skipped),
        ...jobView(fresh), caps: { per_day: CAP_PER_DAY, per_week: CAP_PER_WEEK },
      });
    }
    if (pathname === '/api/admin/notifications/test' || pathname === '/api/admin/digest/test') {
      const targetId = body!.user_id === undefined ? ctx.actor.user.id : cleanId(body!.user_id, 100);
      if (!targetId) return bad('user_invalid');
      const title = body!.title === undefined ? 'test' : freeText(body!.title, 200);
      const text = bodyText(body!.body, 1000);
      if (!title || text === null) return bad('broadcast_invalid');
      const target: unknown = await db.prepare('SELECT id, country_code FROM users WHERE id = ?').bind(targetId).first<Row>();
      if (!isPlainObject(target) || target.id !== targetId || target.country_code !== country) return notFoundRow();
      const isDigest = pathname === '/api/admin/digest/test';
      const r = await notifyUser(env, db, {
        userId: targetId, country, kind: isDigest ? 'digest' : 'test',
        category: isDigest ? 'digest' : 'system',
        params: { title, body: text },
        dedupeKey: `admin-test:${country}:${targetId}:${Math.floor(Date.now() / 60_000)}:${isDigest ? 'd' : 't'}`,
      });
      await audit(db, country, ctx.actor.user.id, isDigest ? 'notifications.digest_test' : 'notifications.test', targetId, { status: r.status });
      // Backend admin_notification_test / admin_test_digest parity keys:
      // sent mirrors the real notify outcome (backend test always
      // inserts; Workers prefs/caps can skip, reported honestly),
      // notification_id is the inbox row id, push is the real
      // notification_deliveries ledger for that row (non-inbox
      // channels grouped by channel/status), never an invented result.
      const pushRows: unknown = r.id === null ? null : await db.prepare(
        "SELECT channel, status, COUNT(*) AS n FROM notification_deliveries WHERE notification_id = ? AND channel <> 'inbox' GROUP BY channel, status ORDER BY channel, status",
      ).bind(r.id).all<Row>();
      const deliveries = isPlainObject(pushRows) && Array.isArray(pushRows.results)
        ? pushRows.results.filter((x): x is Row => isPlainObject(x) &&
            cleanToken(x.channel, 40) !== null && cleanToken(x.status, 40) !== null)
          .map((x) => ({ channel: x.channel, status: x.status, n: countDisplay(x.n) }))
        : [];
      const push: Row = { deliveries };
      for (const d of deliveries) {
        push[d.status as string] = countDisplay(push[d.status as string]) + (d.n as number);
      }
      return jsonNoStore({ ok: r.status === 'sent', status: r.status, id: r.id,
        sent: r.status === 'sent', notification_id: r.id, push });
    }
    if (pathname === '/api/admin/notifications/templates') {
      if (method === 'GET') {
        const rows: unknown = await db.prepare('SELECT * FROM notification_templates WHERE country_code = ? ORDER BY key, locale').bind(country).all<Row>();
        const items = isPlainObject(rows) && Array.isArray(rows.results)
          ? rows.results.map((r) => templateView(r, country))
            .filter((x): x is Row => x !== null).slice(0, 500)
          : [];
        // Backend list_notification_templates parity key: templates =
        // builtin pool + stored rows. Deviation: the Workers builtin
        // pool is the key/locale template table (native builtin key),
        // not the backend admin broadcast-template documents, so each
        // builtin entry carries its real key + locale texts.
        const templates = [
          ...Object.entries(BUILTIN_TEMPLATES)
            .map(([key, locales]) => ({ key, builtin: true, locales })),
          ...items,
        ];
        return jsonNoStore({ items, builtin: BUILTIN_TEMPLATES, locales: LOCALES, country_code: country, templates });
      }
      const key = cleanToken(body!.key, 100);
      const locale = typeof body!.locale === 'string' &&
        (LOCALES as readonly string[]).includes(body!.locale) ? body!.locale : null;
      const title = freeText(body!.title, 200);
      const text = bodyText(body!.body, 1000);
      const category = broadcastCategory(body!);
      if (!key || !locale || !title || text === null || !category ||
        !TEMPLATE_CATEGORIES.includes(category)) return bad('template_invalid');
      const id = crypto.randomUUID(); const now = Date.now();
      await db.prepare(
        'INSERT INTO notification_templates (id, country_code, key, locale, category, title, body, active, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,1,?,?,?) ' +
        'ON CONFLICT(country_code, key, locale) DO UPDATE SET title = excluded.title, body = excluded.body, category = excluded.category, active = 1, updated_at = excluded.updated_at',
      ).bind(id, country, key, locale, category, title, text, ctx.actor.user.id, now, now).run();
      const row: unknown = await db.prepare('SELECT * FROM notification_templates WHERE country_code = ? AND key = ? AND locale = ?').bind(country, key, locale).first<Row>();
      const view = templateView(row, country);
      await audit(db, country, ctx.actor.user.id, 'notifications.template_upsert',
        view ? String(view.id) : id, { key, locale });
      return jsonNoStore({ ok: true, template: view });
    }
    if (isTemplateItem) {
      const tid = parts[4]!;
      const existingRaw: unknown = await db.prepare('SELECT * FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).first<Row>();
      const existing = templateView(existingRaw, country);
      if (!existing || existing.id !== tid) return notFoundRow();
      if (method === 'DELETE') {
        const res: unknown = await db.prepare('DELETE FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).run();
        if (changesOf(res) === 0) return notFoundRow();
        await audit(db, country, ctx.actor.user.id, 'notifications.template_delete', tid);
        return jsonNoStore({ ok: true });
      }
      const title = body!.title === undefined ? String(existing.title) : freeText(body!.title, 200);
      const text = body!.body === undefined ? String(existing.body) : bodyText(body!.body, 1000);
      const active = body!.active === undefined ? Number(existing.active)
        : (typeof body!.active === 'boolean' ? (body!.active ? 1 : 0) : -1);
      if (!title || text === null || active < 0) return bad('template_invalid');
      const res: unknown = await db.prepare('UPDATE notification_templates SET title = ?, body = ?, active = ?, updated_at = ? WHERE id = ? AND country_code = ?')
        .bind(title, text, active, Date.now(), tid, country).run();
      if (changesOf(res) === 0) return notFoundRow();
      const row: unknown = await db.prepare('SELECT * FROM notification_templates WHERE id = ? AND country_code = ?').bind(tid, country).first<Row>();
      await audit(db, country, ctx.actor.user.id, 'notifications.template_update', tid);
      return jsonNoStore({ ok: true, template: templateView(row, country) });
    }
    if (pathname === '/api/admin/notifications/schedule') {
      if (method === 'GET') {
        const rows: unknown = await db.prepare('SELECT * FROM notification_schedules WHERE country_code = ? ORDER BY send_at DESC LIMIT 100').bind(country).all<Row>();
        const items = isPlainObject(rows) && Array.isArray(rows.results)
          ? rows.results.map((r) => scheduleView(r, country))
            .filter((x): x is Row => x !== null).slice(0, 100)
          : [];
        return jsonNoStore({ items, schedules: items, country_code: country });
      }
      const sendAt = parseSendAt(body!.send_at);
      const title = freeText(body!.title, 200);
      const text = bodyText(body!.body, 1000);
      // target=category carries the audience slug in body.category;
      // reading it as the notification category rejected every
      // category-targeted schedule the panel sent.
      const category = broadcastCategory(body!);
      const templateKey = body!.template_key === undefined || body!.template_key === null
        ? null : cleanToken(body!.template_key, 100);
      if (sendAt === null || !title || text === null || !category ||
        !CAPPED_CATEGORIES.includes(category) ||
        (body!.template_key != null && !templateKey)) return bad('schedule_invalid');
      const segment = segmentFromBody(body!);
      if (!segment) return bad('segment_invalid');
      const meta = segmentMetaFromBody(body!);
      if (!meta) return bad('schedule_invalid');
      const fullSegment = { ...segment, ...meta };
      const w = segmentWhere(fullSegment, country); if ('error' in w) return w.error;
      // Panel idempotency_key: deterministic id so a retried create
      // returns the same schedule instead of queueing a duplicate.
      const idemRaw = body!.idempotency_key !== undefined
        ? body!.idempotency_key : body!.client_key;
      const idem = idemRaw === undefined ? null : cleanToken(idemRaw, 100);
      if (idemRaw !== undefined && !idem) return bad('schedule_invalid');
      let id = crypto.randomUUID();
      if (idem) {
        const digest = await crypto.subtle.digest('SHA-256',
          new TextEncoder().encode(`schedule:${country}:${idem}`));
        id = [...new Uint8Array(digest)]
          .map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
        const dupe: unknown = await db.prepare(
          'SELECT id, send_at, status FROM notification_schedules WHERE id = ? AND country_code = ?',
        ).bind(id, country).first<Row>();
        if (isPlainObject(dupe) && dupe.id === id) {
          return jsonNoStore({ ok: true, id, country_code: country,
            send_at: dupe.send_at, status: dupe.status, duplicate: true });
        }
      }
      const now = Date.now();
      await db.prepare(
        'INSERT INTO notification_schedules (id, country_code, template_key, category, title, body, segment_json, send_at, status, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      ).bind(id, country, templateKey, category, title, text,
        JSON.stringify(fullSegment), sendAt, 'pending', ctx.actor.user.id, now, now).run();
      await audit(db, country, ctx.actor.user.id, 'notifications.schedule_create', id, { send_at: sendAt });
      return jsonNoStore({ ok: true, id, country_code: country, send_at: sendAt, status: 'pending' });
    }
    if (isScheduleItem) {
      const sid = parts[4]!;
      const existingRaw: unknown = await db.prepare('SELECT * FROM notification_schedules WHERE id = ? AND country_code = ?').bind(sid, country).first<Row>();
      const existing = scheduleView(existingRaw, country);
      if (!existing || existing.id !== sid) return notFoundRow();
      if (method === 'DELETE') {
        if (existing.status === 'sent' || existing.status === 'sending') return errorJson(409, 'schedule_already_sent', 'schedule_already_sent');
        const res: unknown = await db.prepare("UPDATE notification_schedules SET status = 'cancelled', updated_at = ? WHERE id = ? AND country_code = ?")
          .bind(Date.now(), sid, country).run();
        if (changesOf(res) === 0) return notFoundRow();
        await audit(db, country, ctx.actor.user.id, 'notifications.schedule_cancel', sid);
        return jsonNoStore({ ok: true, status: 'cancelled' });
      }
      if (existing.status !== 'pending') return errorJson(409, 'schedule_not_pending', 'schedule_not_pending');
      const sendAt = body!.send_at === undefined ? Number(existing.send_at) : parseSendAt(body!.send_at);
      const title = body!.title === undefined ? String(existing.title) : freeText(body!.title, 200);
      const text = body!.body === undefined ? String(existing.body) : bodyText(body!.body, 1000);
      if (sendAt === null || !title || text === null) return bad('schedule_invalid');
      // An edit naming a target/segment MUST move the stored audience
      // with it; ignoring it kept the old (possibly wider) segment.
      // Meta fields (url/image/recurrence) move the same way: a
      // present field replaces, an empty one clears, an absent one
      // keeps the stored value.
      const meta = segmentMetaFromBody(body!);
      if (!meta) return bad('schedule_invalid');
      const metaTouched = body!.url !== undefined ||
        body!.deep_link !== undefined || body!.image !== undefined ||
        body!.recurrence !== undefined;
      const applyMeta = (segment: Row): Row => {
        if (!metaTouched) return segment;
        const next: Row = { ...segment };
        for (const k of SEGMENT_META_KEYS) delete next[k];
        return { ...next, ...meta };
      };
      let segmentJson = String(existing.segment_json);
      let category = String(existing.category);
      if (body!.target !== undefined || body!.segment !== undefined) {
        const segment = segmentFromBody(body!);
        if (!segment) return bad('segment_invalid');
        const fullSegment = applyMeta(segment);
        const w = segmentWhere(fullSegment, country);
        if ('error' in w) return w.error;
        segmentJson = JSON.stringify(fullSegment);
        const nextCategory = broadcastCategory(body!);
        if (!nextCategory || !CAPPED_CATEGORIES.includes(nextCategory)) {
          return bad('schedule_invalid');
        }
        category = nextCategory;
      } else if (body!.category !== undefined ||
        body!.notification_category !== undefined) {
        const nextCategory = broadcastCategory(body!);
        if (!nextCategory || !CAPPED_CATEGORIES.includes(nextCategory)) {
          return bad('schedule_invalid');
        }
        category = nextCategory;
      }
      if (metaTouched && body!.target === undefined &&
          body!.segment === undefined) {
        let storedSegment: unknown = null;
        try { storedSegment = JSON.parse(segmentJson); } catch { storedSegment = null; }
        if (!isPlainObject(storedSegment)) return bad('segment_invalid');
        const fullSegment = applyMeta(storedSegment);
        const w = segmentWhere(fullSegment, country);
        if ('error' in w) return w.error;
        segmentJson = JSON.stringify(fullSegment);
      }
      const res: unknown = await db.prepare('UPDATE notification_schedules SET title = ?, body = ?, send_at = ?, segment_json = ?, category = ?, updated_at = ? WHERE id = ? AND country_code = ?')
        .bind(title, text, sendAt, segmentJson, category, Date.now(), sid, country).run();
      if (changesOf(res) === 0) return notFoundRow();
      await audit(db, country, ctx.actor.user.id, 'notifications.schedule_update', sid);
      return jsonNoStore({ ok: true, id: sid, send_at: sendAt });
    }
  }
  return null;
}
