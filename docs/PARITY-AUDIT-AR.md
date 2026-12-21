# تدقيق تطابق المرحلة 8 — ويب مقابل موبايل (أندرويد/آيفون)

## 1. النطاق والمنهج وتصحيح العدد
1. المرجع: `origin/main` بعد `git fetch`، الالتزام `400753c10055167bc2cd0863ca97897e7f2da356` (Merge PR #347). شجرة العمل المحلية كانت متسخة (ملفات معدّلة وغير متعقّبة)، فتم الفحص من أرشيف `git archive origin/main` فقط، بلا أي تغيير كود وبلا PR.
2. تصحيح: `frontend/src/pages` فيها **38 ملفًا لا 36**، و`mobile/src/screens` فيها **31 ملفًا** (بعضها يحمل عدة شاشات). المقارنة بالمسارات المسجّلة فعليًا: `frontend/src/App.js:192-266` مقابل `mobile/App.js:106-325`، لا بأسماء الملفات وحدها.
3. هذا تدقيق ثابت (static) للكود: وجود الشاشة/الزر لا يثبت نجاحها على جهاز. بوابة المرحلة 8 في الخطة (أسطر 114-117) تشترط Maestro أخضر فعليًا أندرويد وآيفون وقائمة فروق صفر أو موثّقة بقرار — **غير مثبتة هنا**؛ توجد 153 ملف Maestro في `mobile/.maestro/flows/` (منها `10-chat.yaml` وسلسلة guest طويلة) لكن لم يُشغَّل أيٌّ منها في هذا التدقيق، ونجاح أندرويد لا يثبت آيفون.

## 2. مصفوفة الصفحات (38 ملف ويب)
الحكم: ✅ موجودة · 🟡 جزئية/مختلفة الشكل · ❌ غائبة.

| # | صفحة الويب | نظير الموبايل | الحكم | دليل/ملاحظة |
|---|---|---|---|---|
| 1 | AccountCollectionPage (7 عروض: مفضلة/متابعة/إعلاناتي/عروض/متابعات/أبحاث/مخفية) | OtherScreens + MoreScreens + OffersScreen + ParityScreens | ✅ | الويب `AccountCollectionPage.js:13-19,39`؛ موبايل مسارات Favorites/Watchlist/MyListings/Offers/Following/SavedSearches/HiddenListings في `mobile/App.js:271-316` |
| 2 | AdjacentPage | AdjacentScreens/AdjacentScreen | ✅ | مسار Adjacent |
| 3 | AdminPage (نحو 30 لوحة: إشراف/احتيال/مالية/SEO/استئناف…) | AdminDashboardScreen (80 سطرًا: إحصاءات `/admin/stats` + مراقبة فقط) | 🟡 جزئية جدًا | `AdminPage.js:1-37` لوحات كثيرة؛ الموبايل بلا أي إجراء إداري فعلي. قرار مطلوب: هل الإدارة ويب فقط؟ |
| 4 | AnswerPage (`/answer/:kind/:slug/:categoryKey`، SEO) | لا نظير | ❌ | `AnswerPage.js` يستدعي `/seo/answer`؛ لا شاشة/مسار موبايل. غالبًا SEO ويب فقط — يحتاج قرارًا موثّقًا لا صمتًا |
| 5 | AuctionsPage | AuctionsScreen | ✅ | |
| 6 | Auth (Login/Register/Forgot/Reset) | AuthScreens + PasswordReset | ✅ | + PhoneVerificationScreen موبايل فقط |
| 7 | CategoryPage | MoreScreens Categories/CategoryListings | ✅ | |
| 8 | ChatPage (1295 سطرًا) | ChatScreen (2510 أسطر) | 🟡 | التفاصيل قسم 3 |
| 9 | CompanyPage | JobsScreens/CompanyScreen | ✅ | |
| 10 | ComparePage | ParityScreens/CompareScreen | ✅ | |
| 11 | DealsPage | OtherScreens/DealsScreen | ✅ | |
| 12 | DownloadPage | لا نظير | ❌ منطقيًا | صفحة تنزيل التطبيق على الويب؛ داخل التطبيق لا معنى لها — تُوثَّق كقرار |
| 13 | FlightsPage | FlightsScreen (760 مقابل 359 سطرًا) | ✅ | الموبايل أوسع ظاهريًا |
| 14 | GuidePage (قائمة + `/guides/:slug`) | TrustScreens/GuidesScreen (قائمة + فتح داخلي) | ✅ | الطرفان `/seo/guides` + `/seo/guide` + price-guides |
| 15 | HomePage | HomeScreen | ✅ | |
| 16 | IntentLandingPage (6 أنواع: مدينة/تصنيف/موديل/وظائف…) | CityCategory/CategoryListings/Search فقط | 🟡 | لا صفحات هبوط قصد/SEO بالموبايل؛ التصفح موجود، المحتوى التسويقي غائب |
| 17 | ListingDetail | ListingDetailScreen | ✅ | بوابات ضيف متطابقة تقريبًا (قسم 4) |
| 18 | MarketReportPage (3 أنواع) | ParityScreens/MarketReportScreen | 🟡 | شاشة واحدة مقابل 3 مسارات ويب؛ تغطية الأنواع تحتاج اختبارًا |
| 19 | MyApplicationsPage | JobsScreens/MyApplicationsScreen | ✅ | |
| 20 | MyCarsPage + CarReportPage | MyCarsScreen + ParityScreens/CarReportScreen | ✅ | |
| 21 | MyReportsPage | SellerOpsScreens/MyReportsScreen | ✅ | |
| 22 | NotificationsPage (27 سطرًا) | MoreScreens/NotificationsScreen + NotifSettings | ✅ | الموبايل أوسع (إعدادات إشعارات) |
| 23 | PostListing (2777 سطرًا) | PostScreen (3257 سطرًا) | ✅ | أكبر ملفين؛ خطر انحراف سلوكي عالٍ بلا اختبار رحلة كامل |
| 24 | ProfilePage | ProfileScreen | 🟡 | الويب يحوّل الضيف لـ`/login` (`ProfilePage.js:161-163`)؛ الموبايل شاشة ضيف ترحيبية (`ProfileScreen.js:60-84`) — سلوك مختلف مقصود ظاهريًا |
| 25 | ReauditGapsPage (seller-tools) | ReauditGapsScreen | ✅ | |
| 26 | ReelsPage | ReelsScreen | ✅ | |
| 27 | SearchAndMap (Search+Map) | SearchScreen + MapScreen.native/web | 🟡 | `MapScreen.web.js` (42 سطرًا) نسخة ويب مخفّضة داخل الموبايل؛ الخريطة الأصلية 169 سطرًا |
| 28 | SellerDashboardPage | SellerOpsScreens/SellerDashboardScreen | ✅ | |
| 29 | SellerStorefrontPage | SellerProfile + JourneyScreens/StorefrontSettings | 🟡 | مقسومة شاشتين؛ لا «واجهة متجر» واحدة بنفس الشكل |
| 30 | SnapAuthCallback | socialAuth.js runOAuth("snapchat") | 🟡 | وظيفيًا موجود بلا شاشة callback (`mobile/src/socialAuth.js:81-83`) |
| 31 | StaticPages (Settings/Terms/Privacy/Refunds/Safety/About/Contact) | MoreScreens Settings/StaticPageScreen/MfaSecurity | ✅ | الموبايل يجلب `/static-pages/:slug` مع fallback محلي (`MoreScreens.js:469-526`) |
| 32 | TrustPage | TrustSweepScreens + TrustScreens | ✅ | |
| 33 | VerifyEmailPage | لا شاشة؛ زر إعادة إرسال فقط | 🟡 | `ProfileScreen.js:289` و`MoreScreens.js:335` إعادة إرسال؛ رابط التحقق يفتح الويب غالبًا — رحلة آيفون/أندرويد غير مغلقة داخل التطبيق |
| 34 | VerifySellerPage | ParityScreens/VerifySellerScreen | ✅ | |
| 35 | ViewingsPage (+`/:id`) | TrustScreens/ViewingsScreen | ✅ | |
| 36 | WalletPage | WalletScreen | ✅ | |
| 37 | WorkflowPage (buy/support) | WorkflowScreens BuyRequests/SupportTickets (+Detail) | ✅ | الموبايل أوسع (تفاصيل تذكرة) |
| 38 | XAuthCallback | socialAuth.js runOAuth("x") | 🟡 | كـSnapchat |

1. الخلاصة العددية: ✅ 27 · 🟡 9 · ❌ 2 (واحدة منطقية Download، وواحدة SEO هي Answer). لا توجد صفحة منتج أساسية غائبة كليًا من الموبايل؛ الفجوات الحقيقية: الإدارة، هبوط SEO/Answer، تحقق البريد داخل التطبيق، وشكل واجهة المتجر.
2. موبايل فقط (لا صفحة ويب مستقلة، بعضها لوحات داخل صفحات ويب): AIAssistantScreen (الويب widget)، PhoneVerificationScreen، JourneyScreens (Sessions/ReferralLeaderboard/CallHistory/StorefrontSettings/SupportTicketDetail — سجل المكالمات ويب في `frontend/src/components/account/AccountPanels.js:152-168`)، MfaSecurity/NotifSettings (ويب داخل Settings). هذه ليست فجوات ويب بالضرورة لكنها فروق سطح يجب توثيقها.

## 3. قائمة فحص الشات والمكالمات — 17 بندًا (مواصفة الخطة أسطر 128-160)
| # | البند | ويب | موبايل | الدليل/الفجوة |
|---|---|---|---|---|
| 1 | حالات: إرسال/سيرفر/تسليم/seen | 🟡 | 🟡 | علامات pending/delivered/read_at موجودة (`ChatPage.js:266-272`، `ChatScreen.js:1748-1757`) لكن pending بعلامة واحدة كالمُرسل — لا تمييز «بيتبعت» عن «وصل السيرفر»، ولا توقيت قراءة معروض |
| 2 | typing + حضور/آخر ظهور + خصوصية | ✅ | ✅ | خصوصية `/chat/privacy` الطرفان (`ChatPage.js:935-942,1008-1020`؛ `ChatScreen.js:1210-1217`) |
| 3 | رد مقتبس + قفز للأصل + إعادة توجيه محروسة | 🟡 | 🟡 | الاقتباس والتوجيه موجودان (`ChatPage.js:331-343,1264-1275`؛ `ChatScreen.js:1492-1521`)؛ القفز للأصل غير ظاهر في الكود، وحارس التوجيه خلفي غير مثبت هنا |
| 4 | تفاعلات/تعديل/حذف عندي-الكل/نسخ | ✅ | ✅ | `ChatPage.js:139-165,263,646-652,1181-1192`؛ موبايل نسخ صريح `ChatScreen.js:1443-1473` |
| 5 | بحث داخل المحادثة/تثبيت/أرشفة/كتم/غير مقروء | 🟡 | 🟡 | بحث خيطي + تثبيت **محادثة** + أرشفة + كتم + عدّاد (`BottomNav.js:24-43`)؛ تثبيت **رسائل** غائب — الموجود نجمة/starred بديلًا |
| 6 | حظر/إبلاغ/كتم + حارس روابط/أرقام/OTP | 🟡 | 🟡 | واجهة + guardian قبل الإرسال + ChatBlocked الطرفان (`ChatPage.js:308-314,674-699`؛ `ChatScreen.js:461-471,887-958`)؛ شمول التعديل/التوجيه/WebSocket خلفي غير مثبت بتدقيق واجهة |
| 7 | ميديا: صورة/فيديو مضغوطة، ملفات، صوت بسرعات/موجة، موقع لحظي | 🟡 | 🟡 | صورة + صوت + موقع ثابت/حيّ الطرفان (`ChatPage.js:789-914`؛ `ChatScreen.js:966-1133`)؛ **لا فيديو ولا مستندات، لا ضغط قبل رفع الشات** (رفع مباشر `/media/upload`)، لا سرعات تشغيل/موجة صوتية |
| 8 | معاينة قبل الإرسال/إلغاء رفع/استكمال بلا تكرار | ❌ | ❌ | لا معاينة قبل إرسال ولا إلغاء/استكمال رفع؛ مؤشر uploading فقط موبايل (`ChatScreen.js:473`) |
| 9 | client_message_id وعدم التكرار | ✅ | ✅ | `ChatPage.js:713-746`؛ `ChatScreen.js:937-963` |
| 10 | طابور أوفلاين + backoff + حد محاولات | ❌ | 🟡 | **ويب: لا طابور دائم** — pending بالذاكرة وإعادة يدوية فقط (`ChatPage.js:751-768`)، وقائمة السوكت للإشارات فقط صراحة (`frontend/src/lib/chatSocketQueue.js` — الرسائل لا تُطابَق). موبايل: outbox دائم AsyncStorage بسقف 50 وإعادة كل 8 ثوانٍ ثابتة بلا backoff/حد محاولات (`ChatScreen.js:505-548`)، ونص فقط عمليًا (الميديا خارج الطابور) |
| 11 | تسلسل سيرفر + سد فجوات | ❌ | ❌ | ترقيم `before` cursor فقط (`ChatPage.js:551-565`)؛ لا seq ولا كشف فجوات بأي منصة |
| 12 | مزامنة متعددة أجهزة + مسودات | 🟡 | 🟡 | إعادة جلب/مصالحة عند إعادة الوصل؛ **مسودات الشات لا تتزامن** (مسودات الإعلانات فقط) |
| 13 | Push رسائل/مكالمات + فتح المحادثة + تجميع | 🟡 | 🟡 | موبايل: توجيه إشعار للمحادثة/المكالمة (`mobile/src/notifications.js` routeFromUrl)؛ ويب: اشتراك WebPush (`frontend/src/lib/webPush.js:87-130`) بلا إثبات فتح محادثة/تجميع/احترام كتم من الواجهة |
| 14 | مكالمات صوت **وفيديو** + تحكمات | 🟡 | 🟡 | **صوت فقط الطرفان**: `getUserMedia({audio:true, video:false})` ويب `VoiceCallModal.js:167` وموبايل `NativeVoiceCall.native.js:244`، و`supportsVideo:false` في `mobile/src/calls/nativeCallSystem.native.js:14`. كتم/سماعة/إعادة وصل ICE موجودة؛ لا كاميرا/تبديلها، بلوتوث عبر CallKeep آيفون فقط ضمنيًا |
| 15 | سجل مكالمات/فائتة + مشاركة شاشة بقرار | 🟡 | 🟡 | سجل `/voice/calls` الطرفان؛ إشعار فائتة غير مثبت؛ مشاركة شاشة غائبة بلا قرار موثّق ظاهر |
| 16 | إشارة DO + TURN مثبت | 🟡 | 🟡 | ICE من الباك إند + STUN احتياطي (`VoiceCallModal.js:6,169-175`؛ `NativeVoiceCall.native.js:16,206-216`) وتحذير موبايل عند غياب relay (`:358`)؛ وجود TURN فعلي وشبكات حقيقية غير مثبتين |
| 17 | اختبار كل بند × 3 منصات + شبكة ضعيفة | ❌ | ❌ | لا دليل تشغيل هنا؛ Maestro موجود كملفات لا كنتائج، وآيفون غير مثبت |

## 4. بوابات الضيف (guest-first)
1. الطرفان ضيف-أولًا فعليًا: تبويبات الموبايل مفتوحة للضيف صراحة (`mobile/App.js:267,321`)، ومسارات الويب العامة بلا حارس إلا `/admin` (`frontend/src/App.js:149-153,251-252`).
2. بوابات متطابقة: شات/نشر/بروفايل/محفظة/إشعارات/إدارة تطلب دخولًا؛ أفعال تفاصيل الإعلان (عرض/معاينة/بلاغ/تعليق/تقديم) تحوّل للدخول الطرفان (`ListingDetail.js:235-554` مقابل `ListingDetailScreen.js:304-813`).
3. فروق شكل لا جوهر: ويب يحوّل فورًا (`/login`) في البروفايل والنشر (`PostListing.js:141`)، موبايل يعرض شاشة ضيف بزر دخول/تسجيل (`ChatScreen.js:297-305`، `PostScreen.js:475-479`، `ProfileScreen.js:60-84`). تجربة الموبايل ألطف؛ توحيدها قرار منتج.
4. خطر: لا يوجد في هذا التدقيق إثبات أن كل زر ضيف على كل شاشة (153 تدفق Maestro أغلبها guest ظاهريًا) أخضر فعليًا — البوابة لم تُغلق.

## 5. عزل الدولة وبقايا تبديلها
1. الأساس سليم الطرفان: `hp_country` دائم (localStorage ويب `frontend/src/contexts/CountryContext.js`، AsyncStorage موبايل `mobile/src/CountryContext.js`)، حقن `country_code` في كل طلب (`frontend/src/lib/api.js:213-229`، `mobile/src/api.js:211-223`)، ورفض أكواد مشوّهة/غير مدعومة بلا إسقاط صامت لدولة أخرى.
2. اختلاف أول تشغيل: ويب IP ثم لغة الجهاز ثم SA؛ موبايل GPS (بإذن قائم فقط) ثم بروفايل ثم IP ثم لغة ثم SA. نفس المستخدم قد يبدأ بدولتين مختلفتين على المنصتين.
3. قائمة الدول: ويب ثابتة 7 دول بالكود؛ موبايل من `/meta/countries` مع fallback. إضافة دولة خلفيًا تظهر موبايل ولا تظهر ويب — انحراف مؤكد التصميم.
4. بقايا الشاشات المفتوحة: موبايل عنده `dataVersion` لكن مستهلكيه 6 ملفات شاشات فقط (Home/Search/Other/More/SellerOps/Parity + HomeDiscovery)؛ شاشات مفتوحة أخرى (Chat/ListingDetail/Wallet/Auctions/Flights/Reels جزئيًا) لا تُعاد جلبها عند التبديل فتعرض بيانات الدولة السابقة حتى إعادة الدخول. ويب بلا `dataVersion` أصلًا: 20 صفحة تستعمل `useCountry` و18 لا تستعمله، فالاعتماد على تبعيات effects متفرقة.
5. سباق الطلبات: لا إلغاء/ختم دولة على الاستجابات الظاهر في طبقة api — طلب بطيء من دولة سابقة قد يصل بعد التبديل ويكتب فوق بيانات الدولة الجديدة (خطر كودي، يحتاج اختبار تبديل سريع).
6. بقايا عبر الحسابات: `hp_country` يبقى بعد تسجيل الخروج الطرفان (مقصود غالبًا لكنه يلوّث حسابًا تاليًا على جهاز مشترك)، والأخطر: outbox الشات موبايل مفتاحه `hp_chat_outbox_${convoId}` بلا user_id (`ChatScreen.js:505`) — رسائل معلّقة لحساب قد تُرسَل بعد دخول حساب آخر على نفس الجهاز إن تطابق convoId، أو تبقى يتيمة. مسودات النشر بالمقابل مختومة بالمستخدم والدولة (`PostListing.js:241-242`) وهو النموذج الصحيح.
7. مزامنة البروفايل: ويب PUT `/users/me` عند التبديل للمسجّل فقط؛ موبايل يحاول PUT حتى للضيف (يُبتلع الخطأ) — ضجيج طلبات فاشلة لا تسريب.

## 6. فجوات سرعة (كودية، بلا قياس جهاز)
1. ويب: أغلب الصفحات lazy (`frontend/src/App.js:24-88`) لكن HomePage ثابتة بالحزمة الأولى؛ الشات يرسم كل الرسائل بلا virtualization (الموبايل FlatList مضبوطة: `ChatScreen.js:8-14`، Home/Search/Reels كذلك).
2. موبايل: كل الشاشات مستوردة ثابتًا في `mobile/App.js:40-72` بلا تقسيم — كلفة بدء/حزمة، وملفات عملاقة (Chat 2510، Post 3257، ListingDetail 1532 سطرًا) ترفع كلفة التحليل والانحراف.
3. استطلاع دوري: عدّاد إشعارات ويب كل 60 ثانية (`NotificationBell.js:14`)، outbox موبايل كل 8 ثوانٍ حتى بلا عناصر فاشلة ظاهريًا (`ChatScreen.js:546`)، ومصالحة شات عند ضعف WebSocket — مقبولة وظيفيًا لكنها بطارية/شبكة بلا قياس.
4. صور: ويب srcSet/lazy في الرئيسية والشات؛ موبايل thumbUrl في مواضع — بلا قياس LCP/بدء بارد/زمن شاشة على جهاز فعلي، فلا حكم سرعة نهائي ممكنًا في هذه المرحلة بعد.

## 7. الحكم على بوابة المرحلة 8
1. التطابق الوظيفي للأسطح **عالٍ** (27/38 كاملة، والباقي جزئي موثّق أعلاه) لكن البوابة كما كتبتها الخطة **غير مغلقة**: فروق غير محسومة بقرار (إدارة/Answer/Download/فيديو مكالمات/مشاركة شاشة)، بنود شات ناقصة فعليًا (8، 10 ويب، 11، 14 فيديو، 17)، وMaestro آيفون/أندرويد غير مثبت بنتائج.
2. أولويات إغلاق مقترحة بالترتيب: (أ) قرارات موثّقة للفروق الخمسة؛ (ب) outbox ويب دائم + backoff موبايل + ختم outbox بالمستخدم؛ (ج) فيديو مكالمات أو قرار صوت-فقط؛ (د) `dataVersion` ويب وتعميم استهلاكه + ختم استجابات بالدولة؛ (هـ) تشغيل Maestro فعليًا منصتين ونشر النتائج لا أسماء الملفات.
