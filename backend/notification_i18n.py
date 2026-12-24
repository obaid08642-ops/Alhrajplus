"""Phase 4 slice 4S: backend notification/email localization.

Templates keyed by stable id, rendered in the recipient's stored
language (users.language; ar default). All six platform languages are
covered for every template; unknown language/template falls back to
Arabic so a notification is never lost. Admin-authored broadcast text
is intentionally NOT templated — it is sent exactly as written.
"""
from __future__ import annotations

LANGUAGES = ("ar", "en", "ur", "hi", "bn", "fr")


def normalize_language(value) -> str:
    if not isinstance(value, str):
        return "ar"
    lang = value.lower().strip()[:2]
    return lang if lang in LANGUAGES else "ar"


# template_id -> lang -> (title, body) with {param} placeholders.
TEMPLATES: dict = {
    # KYC verified badge (Task D). Wording claims document review only,
    # never a platform guarantee of the seller or the deal.
    "kyc_approved": {
        "ar": ("تم توثيق هويتك", "راجعنا مستند هويتك وأصبحت شارة الهوية الموثّقة ظاهرة على حسابك. التوثيق لا يعني ضمانًا من المنصة لأي تعامل."),
        "en": ("Your identity is verified", "We reviewed your identity document and the verified badge now shows on your account. Verification is not a platform guarantee of any deal."),
        "ur": ("آپ کی شناخت تصدیق شدہ ہے", "ہم نے آپ کی شناختی دستاویز کا جائزہ لیا اور تصدیق شدہ بیج اب آپ کے اکاؤنٹ پر نظر آ رہا ہے۔ تصدیق کسی سودے کی پلیٹ فارم ضمانت نہیں ہے۔"),
        "hi": ("आपकी पहचान सत्यापित है", "हमने आपके पहचान दस्तावेज़ की समीक्षा की और सत्यापित बैज अब आपके खाते पर दिख रहा है। सत्यापन किसी सौदे की प्लेटफ़ॉर्म गारंटी नहीं है।"),
        "bn": ("আপনার পরিচয় যাচাই করা হয়েছে", "আমরা আপনার পরিচয় নথি পর্যালোচনা করেছি এবং যাচাইকৃত ব্যাজ এখন আপনার অ্যাকাউন্টে দেখাচ্ছে। যাচাইকরণ কোনো লেনদেনের প্ল্যাটফর্ম গ্যারান্টি নয়।"),
        "fr": ("Votre identité est vérifiée", "Nous avons examiné votre document d'identité et le badge vérifié s'affiche sur votre compte. La vérification n'est pas une garantie de la plateforme pour une transaction."),
    },
    "kyc_rejected": {
        "ar": ("لم يكتمل توثيق الهوية", "لم نتمكن من اعتماد مستند الهوية. يمكنك المحاولة مجددًا من ملفك الشخصي بمستند واضح وسارٍ."),
        "en": ("Identity verification not completed", "We could not approve your identity document. You can try again from your profile with a clear, valid document."),
        "ur": ("شناخت کی تصدیق مکمل نہیں ہوئی", "ہم آپ کی شناختی دستاویز منظور نہیں کر سکے۔ آپ اپنے پروفائل سے واضح اور درست دستاویز کے ساتھ دوبارہ کوشش کر سکتے ہیں۔"),
        "hi": ("पहचान सत्यापन पूरा नहीं हुआ", "हम आपके पहचान दस्तावेज़ को स्वीकृत नहीं कर सके। आप अपनी प्रोफ़ाइल से स्पष्ट और वैध दस्तावेज़ के साथ फिर प्रयास कर सकते हैं।"),
        "bn": ("পরিচয় যাচাই সম্পন্ন হয়নি", "আমরা আপনার পরিচয় নথি অনুমোদন করতে পারিনি। আপনি আপনার প্রোফাইল থেকে স্পষ্ট ও বৈধ নথি দিয়ে আবার চেষ্টা করতে পারেন।"),
        "fr": ("Vérification d'identité non terminée", "Nous n'avons pas pu approuver votre document d'identité. Vous pouvez réessayer depuis votre profil avec un document clair et valide."),
    },
    "kyc_revoked": {
        "ar": ("تم إلغاء شارة الهوية الموثّقة", "أُلغيت شارة توثيق الهوية على حسابك. تواصل مع الدعم إن كنت ترى أن هذا خطأ."),
        "en": ("Verified badge removed", "The identity-verified badge on your account was removed. Contact support if you believe this is a mistake."),
        "ur": ("تصدیق شدہ بیج ہٹا دیا گیا", "آپ کے اکاؤنٹ پر شناخت تصدیق شدہ بیج ہٹا دیا گیا ہے۔ اگر آپ سمجھتے ہیں کہ یہ غلطی ہے تو سپورٹ سے رابطہ کریں۔"),
        "hi": ("सत्यापित बैज हटाया गया", "आपके खाते पर पहचान-सत्यापित बैज हटा दिया गया है। यदि आपको लगता है कि यह गलती है तो सहायता से संपर्क करें।"),
        "bn": ("যাচাইকৃত ব্যাজ সরানো হয়েছে", "আপনার অ্যাকাউন্টে পরিচয়-যাচাইকৃত ব্যাজ সরানো হয়েছে। এটি ভুল মনে হলে সহায়তার সঙ্গে যোগাযোগ করুন।"),
        "fr": ("Badge vérifié retiré", "Le badge d'identité vérifiée de votre compte a été retiré. Contactez l'assistance si vous pensez qu'il s'agit d'une erreur."),
    },
    "support_reply": {
        "ar": ("رد جديد من الدعم", "ردّ فريق الدعم على تذكرتك: {text}"),
        "en": ("New support reply", "Support replied to your ticket: {text}"),
        "ur": ("سپورٹ کا نیا جواب", "سپورٹ نے آپ کے ٹکٹ کا جواب دیا: {text}"),
        "hi": ("सहायता का नया जवाब", "सहायता ने आपके टिकट का जवाब दिया: {text}"),
        "bn": ("সাপোর্টের নতুন উত্তর", "সাপোর্ট আপনার টিকিটে উত্তর দিয়েছে: {text}"),
        "fr": ("Nouvelle réponse du support", "Le support a répondu à votre ticket : {text}"),
    },
    "listing_approved": {
        "ar": ("✅ تمت الموافقة على إعلانك", "«{title}» متاح الآن للجميع"),
        "en": ("✅ Your listing was approved", "“{title}” is now visible to everyone"),
        "ur": ("✅ آپ کا اشتہار منظور ہو گیا", "«{title}» اب سب کو نظر آ رہا ہے"),
        "hi": ("✅ आपका विज्ञापन स्वीकृत हो गया", "“{title}” अब सभी को दिख रहा है"),
        "bn": ("✅ আপনার বিজ্ঞাপন অনুমোদিত হয়েছে", "“{title}” এখন সবার কাছে দৃশ্যমান"),
        "fr": ("✅ Votre annonce a été approuvée", "« {title} » est maintenant visible par tous"),
    },
    # Batch3: {reason} is a stable rejection code localized via
    # REJECTION_REASON_LABELS in _send_user_notification.
    "listing_rejected": {
        "ar": ("❌ تم رفض إعلانك", "«{title}» — السبب: {reason}. يمكنك التعديل أو الاستئناف من إعلاناتي"),
        "en": ("❌ Your listing was rejected", "“{title}” — reason: {reason}. You can edit it or appeal from My Listings"),
        "ur": ("❌ آپ کا اشتہار مسترد ہو گیا", "«{title}» — وجہ: {reason}۔ آپ اسے بدل سکتے ہیں یا اپیل کر سکتے ہیں"),
        "hi": ("❌ आपका विज्ञापन अस्वीकृत हो गया", "“{title}” — कारण: {reason}। आप इसे बदल सकते हैं या अपील कर सकते हैं"),
        "bn": ("❌ আপনার বিজ্ঞাপন প্রত্যাখ্যাত হয়েছে", "“{title}” — কারণ: {reason}। আপনি এটি বদলাতে বা আপিল করতে পারেন"),
        "fr": ("❌ Votre annonce a été refusée", "« {title} » — raison : {reason}. Vous pouvez la modifier ou faire appel"),
    },
    "listing_offer": {
        "ar": ("عرض سعر جديد", "تم تقديم عرض بقيمة {amount} {currency} على إعلانك"),
        "en": ("New price offer", "An offer of {amount} {currency} was made on your listing"),
        "ur": ("نئی قیمت کی پیشکش", "آپ کے اشتہار پر {amount} {currency} کی پیشکش آئی ہے"),
        "hi": ("नया मूल्य प्रस्ताव", "आपके विज्ञापन पर {amount} {currency} का प्रस्ताव आया है"),
        "bn": ("নতুন দামের প্রস্তাব", "আপনার বিজ্ঞাপনে {amount} {currency} প্রস্তাব এসেছে"),
        "fr": ("Nouvelle offre de prix", "Une offre de {amount} {currency} a été faite sur votre annonce"),
    },
    "listing_offer_update": {
        "ar": ("تحديث على عرض السعر", "{message}"),
        "en": ("Price offer update", "{message}"),
        "ur": ("قیمت کی پیشکش میں تبدیلی", "{message}"),
        "hi": ("मूल्य प्रस्ताव अपडेट", "{message}"),
        "bn": ("দামের প্রস্তাবের আপডেট", "{message}"),
        "fr": ("Mise à jour de l'offre", "{message}"),
    },
    # Batch4 safe-meeting viewings: {title} listing, {place} public
    # place name, {when} UTC timestamp text.
    "viewing_proposed": {
        "ar": ("اقتراح موعد معاينة", "اقترح مشترٍ معاينة «{title}» في {place} بتاريخ {when}"),
        "en": ("Viewing proposed", "A buyer proposed viewing “{title}” at {place} on {when}"),
        "ur": ("معائنہ کی تجویز", "ایک خریدار نے «{title}» کا معائنہ {place} پر {when} کو تجویز کیا"),
        "hi": ("देखने का प्रस्ताव", "एक खरीदार ने «{title}» को {place} पर {when} को देखने का प्रस्ताव दिया"),
        "bn": ("দেখার প্রস্তাব", "একজন ক্রেতা «{title}» {place}-এ {when} তারিখে দেখার প্রস্তাব দিয়েছেন"),
        "fr": ("Visite proposée", "Un acheteur propose de voir « {title} » à {place} le {when}"),
    },
    "viewing_accepted": {
        "ar": ("تم قبول موعد المعاينة", "قُبل موعد معاينة «{title}» في {place} بتاريخ {when} — قابل في مكان عام"),
        "en": ("Viewing accepted", "The viewing of “{title}” at {place} on {when} was accepted — meet in a public place"),
        "ur": ("معائنہ قبول ہو گیا", "«{title}» کا معائنہ {place} پر {when} کو قبول ہو گیا — عوامی جگہ پر ملیں"),
        "hi": ("देखना स्वीकृत", "«{title}» को {place} पर {when} को देखना स्वीकृत हुआ — सार्वजनिक जगह पर मिलें"),
        "bn": ("দেখা গৃহীত", "«{title}» {place}-এ {when} তারিখে দেখা গৃহীত হয়েছে — প্রকাশ্য জায়গায় দেখা করুন"),
        "fr": ("Visite acceptée", "La visite de « {title} » à {place} le {when} est acceptée — rencontrez-vous dans un lieu public"),
    },
    "viewing_declined": {
        "ar": ("تم رفض موعد المعاينة", "رُفض اقتراح معاينة «{title}» في {place} بتاريخ {when}"),
        "en": ("Viewing declined", "The viewing proposal for “{title}” at {place} on {when} was declined"),
        "ur": ("معائنہ مسترد ہو گیا", "«{title}» کے معائنہ کی تجویز {place} پر {when} کو مسترد ہو گئی"),
        "hi": ("देखना अस्वीकृत", "«{title}» को {place} पर {when} को देखने का प्रस्ताव अस्वीकृत हुआ"),
        "bn": ("দেখা প্রত্যাখ্যাত", "«{title}» {place}-এ {when} তারিখে দেখার প্রস্তাব প্রত্যাখ্যাত হয়েছে"),
        "fr": ("Visite refusée", "La proposition de visite de « {title} » à {place} le {when} a été refusée"),
    },
    "viewing_cancelled": {
        "ar": ("أُلغي موعد المعاينة", "أُلغي موعد معاينة «{title}» في {place} بتاريخ {when}"),
        "en": ("Viewing cancelled", "The viewing of “{title}” at {place} on {when} was cancelled"),
        "ur": ("معائنہ منسوخ ہو گیا", "«{title}» کا معائنہ {place} پر {when} کو منسوخ ہو گیا"),
        "hi": ("देखना रद्द", "«{title}» को {place} पर {when} को देखना रद्द हुआ"),
        "bn": ("দেখা বাতিল", "«{title}» {place}-এ {when} তারিখে দেখা বাতিল হয়েছে"),
        "fr": ("Visite annulée", "La visite de « {title} » à {place} le {when} a été annulée"),
    },
    "viewing_completed": {
        "ar": ("اكتملت المعاينة", "سُجّلت معاينة «{title}» كمكتملة"),
        "en": ("Viewing completed", "The viewing of “{title}” was marked completed"),
        "ur": ("معائنہ مکمل ہو گیا", "«{title}» کا معائنہ مکمل درج ہو گیا"),
        "hi": ("देखना पूरा हुआ", "«{title}» का देखना पूरा दर्ज हुआ"),
        "bn": ("দেখা সম্পন্ন", "«{title}» দেখা সম্পন্ন হিসেবে নথিভুক্ত হয়েছে"),
        "fr": ("Visite terminée", "La visite de « {title} » est marquée comme terminée"),
    },
    "viewing_reminder": {
        "ar": ("تذكير بموعد المعاينة", "معاينة «{title}» في {place} بتاريخ {when} — قابل في مكان عام ولا تحوّل مبلغًا مقدمًا"),
        "en": ("Viewing reminder", "Viewing “{title}” at {place} on {when} — meet in a public place and never pay in advance"),
        "ur": ("معائنہ کی یاد دہانی", "«{title}» کا معائنہ {place} پر {when} کو ہے — عوامی جگہ پر ملیں اور پیشگی رقم نہ بھیجیں"),
        "hi": ("देखने की याद", "«{title}» को {place} पर {when} को देखना है — सार्वजनिक जगह पर मिलें और अग्रिम भुगतान न करें"),
        "bn": ("দেখার রিমাইন্ডার", "«{title}» {place}-এ {when} তারিখে দেখা — প্রকাশ্য জায়গায় দেখা করুন, অগ্রিম টাকা পাঠাবেন না"),
        "fr": ("Rappel de visite", "Visite de « {title} » à {place} le {when} — lieu public, aucun paiement à l'avance"),
    },
    # Final sweep A adjacent features: {title} only; payment
    # always stays offline between the parties.
    "bundle_offer": {
        "ar": ("عرض حزمة جديد", "عرض شراء حزمة بخصم على إعلاناتك منها «{title}» — الدفع خارج المنصة بين الطرفين"),
        "en": ("New bundle offer", "A discounted bundle offer on your listings including “{title}” — payment stays offline between the parties"),
        "ur": ("نیا بنڈل آفر", "آپ کے اشتہارات پر رعایتی بنڈل آفر بشمول «{title}»"),
        "hi": ("नया बंडل ऑफ़र", "आपके विज्ञापनों पर छूट वाला बंडल ऑफ़र «{title}» सहित"),
        "bn": ("নতুন বান্ডল অফার", "আপনার বিজ্ঞাপনে ছাড়ের বান্ডল অফার «{title}» সহ"),
        "fr": ("Nouvelle offre groupée", "Offre groupée avec remise sur vos annonces dont « {title} »"),
    },
    "bundle_update": {
        "ar": ("تحديث عرض الحزمة", "تحدّث عرض الحزمة الذي يشمل «{title}»"),
        "en": ("Bundle offer update", "The bundle offer including “{title}” was updated"),
        "ur": ("بنڈل آفر اپڈیٹ", "«{title}» سمیت بنڈل آفر اپڈیٹ ہوا"),
        "hi": ("बंडल ऑफ़र अपडेट", "«{title}» सहित बंडल ऑफ़र अपडेट हुआ"),
        "bn": ("বান্ডল অফার আপডেট", "«{title}» সহ বান্ডল অফার আপডেট হয়েছে"),
        "fr": ("Offre groupée mise à jour", "L'offre groupée incluant « {title} » a été mise à jour"),
    },
    "reservation_update": {
        "ar": ("تحديث حجز إعلان", "تحدّث حجز «{title}»"),
        "en": ("Listing reservation update", "The reservation for “{title}” was updated"),
        "ur": ("ریزرویشن اپڈیٹ", "«{title}» کی ریزرویشن اپڈیٹ ہوئی"),
        "hi": ("आरक्षण अपडेट", "«{title}» का आरक्षण अपडेट हुआ"),
        "bn": ("রিজার্ভেশন আপডেট", "«{title}»-এর রিজার্ভেশন আপডেট হয়েছে"),
        "fr": ("Réservation mise à jour", "La réservation de « {title} » a été mise à jour"),
    },
    "rental_update": {
        "ar": ("تحديث طلب إيجار", "تحدّث طلب إيجار «{title}»"),
        "en": ("Rental request update", "The rental request for “{title}” was updated"),
        "ur": ("کرایہ درخواست اپڈیٹ", "«{title}» کی کرایہ درخواست اپڈیٹ ہوئی"),
        "hi": ("किराया अनुरोध अपडेट", "«{title}» का किराया अनुरोध अपडेट हुआ"),
        "bn": ("ভাড়া অনুরোধ আপডেট", "«{title}»-এর ভাড়া অনুরোধ আপডেট হয়েছে"),
        "fr": ("Demande de location mise à jour", "La demande de location de « {title} » a été mise à jour"),
    },
    "deal_confirmation": {
        "ar": ("تأكيد سعر بيع", "تأكيد سعر بيع «{title}» بانتظار ردّك أو تحدّث"),
        "en": ("Sold-price confirmation", "The sold-price confirmation for “{title}” awaits your reply or was updated"),
        "ur": ("فروخت قیمت کی تصدیق", "«{title}» کی فروخت قیمت کی تصدیق آپ کے جواب کی منتظر ہے یا اپڈیٹ ہوئی"),
        "hi": ("बिक्री मूल्य पुष्टि", "«{title}» की बिक्री मूल्य पुष्टि आपके जवाब की प्रतीक्षा में है या अपडेट हुई"),
        "bn": ("বিক্রয় মূল্য নিশ্চিতকরণ", "«{title}»-এর বিক্রয় মূল্য নিশ্চিতকরণ আপনার উত্তরের অপেক্ষায় বা আপডেট হয়েছে"),
        "fr": ("Confirmation du prix de vente", "La confirmation du prix de vente de « {title} » attend votre réponse ou a été mise à jour"),
    },
    # Final sweep B trust-core remainder: {title} only where used.
    "delivery_pin": {
        "ar": ("رمز تسليم جاهز", "أنشأ الطرف الآخر رمز تسليم لصفقة «{title}» — أدخله عند الاستلام فقط"),
        "en": ("Delivery PIN ready", "The other party created a delivery PIN for “{title}” — enter it only at handover"),
        "ur": ("ڈیلیوری پن تیار ہے", "دوسرے فریق نے «{title}» کے لیے ڈیلیوری پن بنایا — صرف حوالگی پر درج کریں"),
        "hi": ("डिलीवरी पिन तैयार है", "दूसरे पक्ष ने «{title}» के लिए डिलीवरी पिन बनाया — केवल सौंपते समय डालें"),
        "bn": ("ডেলিভারি পিন প্রস্তুত", "অন্য পক্ষ «{title}»-এর জন্য ডেলিভারি পিন তৈরি করেছে — শুধু হস্তান্তরের সময় দিন"),
        "fr": ("Code de livraison prêt", "L'autre partie a créé un code de livraison pour « {title} » — saisissez-le uniquement à la remise"),
    },
    "delivery_confirmed": {
        "ar": ("تأكد التسليم", "تأكد تسليم «{title}» — يمكنك الآن التقييم الأعمى خلال أسبوعين"),
        "en": ("Delivery confirmed", "Delivery of “{title}” is confirmed — you can now leave a blind rating within two weeks"),
        "ur": ("حوالگی کی تصدیق ہو گئی", "«{title}» کی حوالگی کی تصدیق ہو گئی — اب دو ہفتوں میں خفیہ درجہ بندی کریں"),
        "hi": ("सौंपना पुष्ट हुआ", "«{title}» का सौंपना पुष्ट हुआ — अब दो सप्ताह में गुप्त रेटिंग दें"),
        "bn": ("হস্তান্তর নিশ্চিত", "«{title}»-এর হস্তান্তর নিশ্চিত — এখন দুই সপ্তাহে গোপন রেটিং দিন"),
        "fr": ("Livraison confirmée", "La livraison de « {title} » est confirmée — notez en aveugle sous deux semaines"),
    },
    "blind_rating_submitted": {
        "ar": ("تقييم أعمى بانتظارك", "قيّمك الطرف الآخر في صفقة «{title}» — يظهر التقييمان معًا بعد تقييمك أو انتهاء النافذة"),
        "en": ("Blind rating waiting", "The other party rated you for “{title}” — both ratings appear together after yours or at window end"),
        "ur": ("خفیہ درجہ بندی منتظر ہے", "دوسرے فریق نے «{title}» میں آپ کی درجہ بندی کی — دونوں ساتھ ظاہر ہوں گی"),
        "hi": ("गुप्त रेटिंग प्रतीक्षा में", "दूसरे पक्ष ने «{title}» में आपको रेट किया — दोनों रेटिंग साथ दिखेंगी"),
        "bn": ("গোপন রেটিং অপেক্ষমাণ", "অন্য পক্ষ «{title}»-এ আপনাকে রেটিং দিয়েছে — দুটি একসাথে দেখা যাবে"),
        "fr": ("Note en aveugle en attente", "L'autre partie vous a noté pour « {title} » — les deux notes apparaîtront ensemble"),
    },
    "blind_rating_revealed": {
        "ar": ("ظهر التقييم الأعمى", "ظهر تقييما صفقة «{title}» الآن"),
        "en": ("Blind ratings revealed", "The ratings for “{title}” are now visible"),
        "ur": ("خفیہ درجہ بندیاں ظاہر ہو گئیں", "«{title}» کی درجہ بندیاں اب نظر آ رہی ہیں"),
        "hi": ("गुप्त रेटिंग दिखीं", "«{title}» की रेटिंग अब दिख रही हैं"),
        "bn": ("গোপন রেটিং প্রকাশিত", "«{title}»-এর রেটিং এখন দেখা যাচ্ছে"),
        "fr": ("Notes révélées", "Les notes pour « {title} » sont maintenant visibles"),
    },
    "seriousness_appeal": {
        "ar": ("حُسم اعتراض سجل الجدية", "راجع نتيجة اعتراضك على سجل الجدية في صفحة الثقة"),
        "en": ("Seriousness appeal decided", "Check your seriousness-record appeal result on the trust page"),
        "ur": ("سنجیدگی اپیل کا فیصلہ ہو گیا", "ٹرسٹ صفحے پر اپیل کا نتیجہ دیکھیں"),
        "hi": ("गंभीरता अपील का निर्णय हुआ", "ट्रस्ट पेज पर अपील का परिणाम देखें"),
        "bn": ("গুরুত্ব আপিলের সিদ্ধান্ত হয়েছে", "ট্রাস্ট পেজে আপিলের ফলাফল দেখুন"),
        "fr": ("Appel sérieux tranché", "Consultez le résultat de votre appel sur la page confiance"),
    },
    "licence_update": {
        "ar": ("تحديث توثيق الترخيص", "تحدّثت حالة توثيق ترخيصك — راجع مستويات التوثيق"),
        "en": ("Licence verification update", "Your licence verification status changed — check your verification levels"),
        "ur": ("لائسنس تصدیق اپڈیٹ", "آپ کے لائسنس کی تصدیق کی حالت بدل گئی"),
        "hi": ("लाइसेंस सत्यापन अपडेट", "आपके लाइसेंस सत्यापन की स्थिति बदली"),
        "bn": ("লাইসেন্স যাচাই আপডেট", "আপনার লাইসেন্স যাচাইয়ের অবস্থা বদলেছে"),
        "fr": ("Vérification de licence", "Le statut de vérification de votre licence a changé"),
    },
    "seller_offer": {
        "ar": ("عرض خاص من البائع", "أرسل البائع عرض سعر خاصًا على «{title}» لأنك أبديت اهتمامًا به"),
        "en": ("Special seller offer", "The seller sent you a special price offer on “{title}” because you showed interest"),
        "ur": ("بیچنے والے کی خصوصی پیشکش", "بیچنے والے نے «{title}» پر آپ کو خصوصی قیمت کی پیشکش بھیجی"),
        "hi": ("विक्रेता का विशेष ऑफ़र", "विक्रेता ने «{title}» पर आपको विशेष मूल्य ऑफ़र भेजा"),
        "bn": ("বিক্রেতার বিশেষ অফার", "বিক্রেতা «{title}»-এ আপনাকে বিশেষ মূল্যের অফার পাঠিয়েছে"),
        "fr": ("Offre spéciale du vendeur", "Le vendeur vous a envoyé une offre de prix spéciale sur « {title} »"),
    },
    "seller_offer_update": {
        "ar": ("تحديث عرض البائع", "تحدّث عرض البائع على «{title}»"),
        "en": ("Seller offer update", "The seller offer on “{title}” was updated"),
        "ur": ("بیچنے والے کی پیشکش اپڈیٹ", "«{title}» پر پیشکش اپڈیٹ ہوئی"),
        "hi": ("विक्रेता ऑफ़र अपडेट", "«{title}» पर ऑफ़र अपडेट हुआ"),
        "bn": ("বিক্রেতার অফার আপডেট", "«{title}»-এর অফার আপডেট হয়েছে"),
        "fr": ("Offre du vendeur mise à jour", "L'offre sur « {title} » a été mise à jour"),
    },
    "offer_auto_rejected": {
        "ar": ("رُفض عرضك تلقائيًا", "عرضك على «{title}» أقل من الحد الأدنى الذي حدده البائع — جرّب مبلغًا أعلى"),
        "en": ("Offer auto-rejected", "Your offer on “{title}” is below the seller's minimum — try a higher amount"),
        "ur": ("آفر خودکار مسترد ہو گیا", "«{title}» پر آپ کا آفر بیچنے والے کی کم از کم حد سے کم ہے"),
        "hi": ("ऑफ़र स्वतः अस्वीकृत", "«{title}» पर आपका ऑफ़र विक्रेता की न्यूनतम सीमा से कम है"),
        "bn": ("অফার স্বয়ংক্রিয়ভাবে প্রত্যাখ্যাত", "«{title}»-এ আপনার অফার বিক্রেতার সর্বনিম্ন সীমার নিচে"),
        "fr": ("Offre rejetée automatiquement", "Votre offre sur « {title} » est sous le minimum du vendeur"),
    },
    "vacation_resumed": {
        "ar": ("انتهى وضع الإجازة", "عادت إعلاناتك الموقوفة للإجازة إلى الظهور"),
        "en": ("Vacation mode ended", "Your vacation-paused listings are visible again"),
        "ur": ("چھٹی موڈ ختم", "آپ کے روکے گئے اشتہارات دوبارہ نظر آ رہے ہیں"),
        "hi": ("छुट्टी मोड समाप्त", "आपके रोके गए विज्ञापन फिर दिख रहे हैं"),
        "bn": ("ছুটির মোড শেষ", "আপনার থামানো বিজ্ঞাপন আবার দেখা যাচ্ছে"),
        "fr": ("Mode vacances terminé", "Vos annonces mises en pause sont de nouveau visibles"),
    },
    "comment_new": {
        "ar": ("تعليق جديد على إعلانك", "{name}: {text}"),
        "en": ("New comment on your listing", "{name}: {text}"),
        "ur": ("آپ کے اشتہار پر نیا تبصرہ", "{name}: {text}"),
        "hi": ("आपके विज्ञापन पर नई टिप्पणी", "{name}: {text}"),
        "bn": ("আপনার বিজ্ঞাপনে নতুন মন্তব্য", "{name}: {text}"),
        "fr": ("Nouveau commentaire sur votre annonce", "{name} : {text}"),
    },
    "comment_reply": {
        "ar": ("رد جديد على تعليقك", "{name}: {text}"),
        "en": ("New reply to your comment", "{name}: {text}"),
        "ur": ("آپ کے تبصرے کا نیا جواب", "{name}: {text}"),
        "hi": ("आपकी टिप्पणी पर नया उत्तर", "{name}: {text}"),
        "bn": ("আপনার মন্তব্যের নতুন উত্তর", "{name}: {text}"),
        "fr": ("Nouvelle réponse à votre commentaire", "{name} : {text}"),
    },
    # Public Replies: seller notified on an approved question, asker on
    # an approved seller answer (pending content never notifies).
    "listing_question_new": {
        "ar": ("سؤال عام جديد على إعلانك", "{name}: {text}"),
        "en": ("New public question on your listing", "{name}: {text}"),
        "ur": ("آپ کے اشتہار پر نیا عوامی سوال", "{name}: {text}"),
        "hi": ("आपके विज्ञापन पर नया सार्वजनिक प्रश्न", "{name}: {text}"),
        "bn": ("আপনার বিজ্ঞাপনে নতুন প্রকাশ্য প্রশ্ন", "{name}: {text}"),
        "fr": ("Nouvelle question publique sur votre annonce", "{name} : {text}"),
    },
    "listing_question_answered": {
        "ar": ("أجاب البائع عن سؤالك", "{text}"),
        "en": ("The seller answered your question", "{text}"),
        "ur": ("بیچنے والے نے آپ کے سوال کا جواب دیا", "{text}"),
        "hi": ("विक्रेता ने आपके प्रश्न का उत्तर दिया", "{text}"),
        "bn": ("বিক্রেতা আপনার প্রশ্নের উত্তর দিয়েছেন", "{text}"),
        "fr": ("Le vendeur a répondu à votre question", "{text}"),
    },
    "incoming_call": {
        "ar": ("مكالمة واردة", "لديك مكالمة صوتية واردة"),
        "en": ("Incoming call", "You have an incoming voice call"),
        "ur": ("آنے والی کال", "آپ کو ایک صوتی کال آ رہی ہے"),
        "hi": ("आने वाली कॉल", "आपको एक वॉइस कॉल आ रही है"),
        "bn": ("ইনকামিং কল", "আপনার একটি ভয়েস কল আসছে"),
        "fr": ("Appel entrant", "Vous avez un appel vocal entrant"),
    },
    "abandoned_draft": {
        "ar": ("📝 أكمل إعلانك الآن", "{body}"),
        "en": ("📝 Finish your listing", "{body}"),
        "ur": ("📝 اپنا اشتہار مکمل کریں", "{body}"),
        "hi": ("📝 अपना विज्ञापन पूरा करें", "{body}"),
        "bn": ("📝 আপনার বিজ্ঞাপন শেষ করুন", "{body}"),
        "fr": ("📝 Terminez votre annonce", "{body}"),
    },
    "abandoned_draft_body_titled": {
        "ar": ("", "إعلانك «{title}» في انتظارك — أكمله الآن لتظهر للمشترين 🚀"),
        "en": ("", "Your listing “{title}” is waiting — finish it now to reach buyers 🚀"),
        "ur": ("", "آپ کا اشتہار «{title}» منتظر ہے — خریداروں تک پہنچنے کے لیے ابھی مکمل کریں 🚀"),
        "hi": ("", "आपका विज्ञापन “{title}” प्रतीक्षा कर रहा है — खरीदारों तक पहुँचने के लिए अभी पूरा करें 🚀"),
        "bn": ("", "আপনার বিজ্ঞাপন “{title}” অপেক্ষা করছে — ক্রেতাদের কাছে পৌঁছাতে এখনই শেষ করুন 🚀"),
        "fr": ("", "Votre annonce « {title} » vous attend — terminez-la pour toucher les acheteurs 🚀"),
    },
    "abandoned_draft_body_plain": {
        "ar": ("", "بدأت نشر إعلان ولم تكمله — أكمله الآن ليصل لآلاف المشترين 🚀"),
        "en": ("", "You started a listing and didn't finish — complete it now to reach thousands of buyers 🚀"),
        "ur": ("", "آپ نے اشتہار شروع کیا مگر مکمل نہیں کیا — ہزاروں خریداروں تک پہنچنے کے لیے ابھی مکمل کریں 🚀"),
        "hi": ("", "आपने विज्ञापन शुरू किया पर पूरा नहीं किया — हज़ारों खरीदारों तक पहुँचने के लिए अभी पूरा करें 🚀"),
        "bn": ("", "আপনি একটি বিজ্ঞাপন শুরু করে শেষ করেননি — হাজারো ক্রেতার কাছে পৌঁছাতে এখনই শেষ করুন 🚀"),
        "fr": ("", "Vous avez commencé une annonce sans la terminer — finissez-la pour toucher des milliers d'acheteurs 🚀"),
    },
    "abandoned_search_query": {
        "ar": ("🔎 لقد بحثت عن «{query}»", "يوجد لدينا الكثير من الإعلانات — حاول مرة أخرى وقد تجد أفضل صفقة لك 🛍️"),
        "en": ("🔎 You searched for “{query}”", "We have plenty of listings — try again and you may find your best deal 🛍️"),
        "ur": ("🔎 آپ نے «{query}» تلاش کیا تھا", "ہمارے پاس بہت سے اشتہارات ہیں — دوبارہ کوشش کریں، بہترین سودا مل سکتا ہے 🛍️"),
        "hi": ("🔎 आपने “{query}” खोजा था", "हमारे पास बहुत से विज्ञापन हैं — फिर कोशिश करें, सबसे अच्छा सौदा मिल सकता है 🛍️"),
        "bn": ("🔎 আপনি “{query}” খুঁজেছিলেন", "আমাদের কাছে অনেক বিজ্ঞাপন আছে — আবার চেষ্টা করুন, সেরা ডিল পেতে পারেন 🛍️"),
        "fr": ("🔎 Vous avez cherché « {query} »", "Nous avons de nombreuses annonces — réessayez, la meilleure affaire vous attend 🛍️"),
    },
    "abandoned_search_category": {
        "ar": ("🛍️ إعلانات جديدة في «{category}»", "تصفّح أحدث الإعلانات في الفئة التي تهمّك — قد تجد ما تبحث عنه بأفضل سعر."),
        "en": ("🛍️ New listings in “{category}”", "Browse the newest listings in the category you care about — you may find what you want at the best price."),
        "ur": ("🛍️ «{category}» میں نئے اشتہارات", "اپنی پسندیدہ قسم کے تازہ ترین اشتہارات دیکھیں — بہترین قیمت پر مطلوبہ چیز مل سکتی ہے۔"),
        "hi": ("🛍️ “{category}” में नए विज्ञापन", "अपनी पसंद की श्रेणी के नए विज्ञापन देखें — सबसे अच्छी कीमत पर मनचाही चीज़ मिल सकती है।"),
        "bn": ("🛍️ “{category}”-এ নতুন বিজ্ঞাপন", "আপনার পছন্দের ক্যাটাগরির নতুন বিজ্ঞাপন দেখুন — সেরা দামে কাঙ্ক্ষিত জিনিস পেতে পারেন।"),
        "fr": ("🛍️ Nouvelles annonces dans « {category} »", "Parcourez les dernières annonces de la catégorie qui vous intéresse — au meilleur prix."),
    },
    "moderation_flagged": {
        "ar": ("🚩 إعلان بانتظار المراجعة", "تم احتجاز إعلان «{title}» — السبب: {flags}"),
        "en": ("🚩 Listing awaiting review", "Listing “{title}” was held — reason: {flags}"),
        "ur": ("🚩 اشتہار جائزے کا منتظر ہے", "اشتہار «{title}» روک دیا گیا — وجہ: {flags}"),
        "hi": ("🚩 विज्ञापन समीक्षा की प्रतीक्षा में है", "विज्ञापन “{title}” रोका गया — कारण: {flags}"),
        "bn": ("🚩 বিজ্ঞাপন পর্যালোচনার অপেক্ষায়", "বিজ্ঞাপন “{title}” আটকানো হয়েছে — কারণ: {flags}"),
        "fr": ("🚩 Annonce en attente de révision", "L'annonce « {title} » a été retenue — raison : {flags}"),
    },
    "category_new_listing": {
        "ar": ("إعلان جديد في فئة تتابعها", "«{title}» — {price}"),
        "en": ("New listing in a category you follow", "“{title}” — {price}"),
        "ur": ("آپ کی فالو کردہ قسم میں نیا اشتہار", "«{title}» — {price}"),
        "hi": ("आपकी फ़ॉलो की गई श्रेणी में नया विज्ञापन", "“{title}” — {price}"),
        "bn": ("আপনার অনুসরণ করা ক্যাটাগরিতে নতুন বিজ্ঞাপন", "“{title}” — {price}"),
        "fr": ("Nouvelle annonce dans une catégorie suivie", "« {title} » — {price}"),
    },
    "price_alert": {
        "ar": ("🔔 تنبيه سعر", "«{title}» أصبح بسعر {price}"),
        "en": ("🔔 Price alert", "“{title}” is now {price}"),
        "ur": ("🔔 قیمت کی اطلاع", "«{title}» اب {price} پر ہے"),
        "hi": ("🔔 मूल्य अलर्ट", "“{title}” अब {price} पर है"),
        "bn": ("🔔 দামের সতর্কতা", "“{title}” এখন {price}"),
        "fr": ("🔔 Alerte prix", "« {title} » est maintenant à {price}"),
    },
    "job_application_new": {
        "ar": ("تقديم جديد على وظيفتك", "{name} قدّم على «{title}»"),
        "en": ("New application for your job", "{name} applied to “{title}”"),
        "ur": ("آپ کی ملازمت کے لیے نئی درخواست", "{name} نے «{title}» کے لیے درخواست دی"),
        "hi": ("आपकी नौकरी के लिए नया आवेदन", "{name} ने “{title}” के लिए आवेदन किया"),
        "bn": ("আপনার চাকরির জন্য নতুন আবেদন", "{name} “{title}”-এ আবেদন করেছেন"),
        "fr": ("Nouvelle candidature pour votre poste", "{name} a postulé à « {title} »"),
    },
    "job_application_status": {
        "ar": ("تحديث حالة تقديمك", "حالة تقديمك على «{title}»: {status}"),
        "en": ("Application status update", "Your application to “{title}” is now: {status}"),
        "ur": ("درخواست کی صورتحال میں تبدیلی", "«{title}» کے لیے آپ کی درخواست اب: {status}"),
        "hi": ("आवेदन स्थिति अपडेट", "“{title}” के लिए आपका आवेदन अब: {status}"),
        "bn": ("আবেদনের অবস্থা আপডেট", "“{title}”-এ আপনার আবেদন এখন: {status}"),
        "fr": ("Mise à jour de votre candidature", "Votre candidature à « {title} » est maintenant : {status}"),
    },
    "auction_outbid": {
        "ar": ("تم تجاوز مزايدتك", "مزايدة جديدة على «{title}» بقيمة {amount} {currency}"),
        "en": ("You've been outbid", "A new bid of {amount} {currency} on “{title}”"),
        "ur": ("آپ کی بولی سے آگے نکل گئے", "«{title}» پر {amount} {currency} کی نئی بولی"),
        "hi": ("आपकी बोली से आगे निकल गए", "“{title}” पर {amount} {currency} की नई बोली"),
        "bn": ("আপনার বিড ছাড়িয়ে গেছে", "“{title}”-এ {amount} {currency} নতুন বিড"),
        "fr": ("Vous avez été surenchéri", "Nouvelle enchère de {amount} {currency} sur « {title} »"),
    },
    "auction_won": {
        "ar": ("🎉 فزت بالمزاد", "فزت بـ«{title}» بقيمة {amount} {currency}"),
        "en": ("🎉 You won the auction", "You won “{title}” for {amount} {currency}"),
        "ur": ("🎉 آپ نیلامی جیت گئے", "آپ نے «{title}» {amount} {currency} میں جیتا"),
        "hi": ("🎉 आप नीलामी जीत गए", "आपने “{title}” {amount} {currency} में जीता"),
        "bn": ("🎉 আপনি নিলাম জিতেছেন", "আপনি “{title}” {amount} {currency}-এ জিতেছেন"),
        "fr": ("🎉 Vous avez gagné l'enchère", "Vous avez gagné « {title} » pour {amount} {currency}"),
    },
    "viewed_no_action": {
        "ar": ("👀 ما زلت مهتمًا؟", "«{title}» ما زال متاحًا — تواصل مع البائع قبل أن يُباع"),
        "en": ("👀 Still interested?", "“{title}” is still available — contact the seller before it sells"),
        "ur": ("👀 اب بھی دلچسپی ہے؟", "«{title}» اب بھی دستیاب ہے — بکنے سے پہلے بیچنے والے سے رابطہ کریں"),
        "hi": ("👀 अभी भी रुचि है?", "“{title}” अभी भी उपलब्ध है — बिकने से पहले विक्रेता से संपर्क करें"),
        "bn": ("👀 এখনও আগ্রহী?", "“{title}” এখনও পাওয়া যাচ্ছে — বিক্রি হওয়ার আগে বিক্রেতার সাথে যোগাযোগ করুন"),
        "fr": ("👀 Toujours intéressé ?", "« {title} » est toujours disponible — contactez le vendeur avant la vente"),
    },
    "new_message": {
        "ar": ("رسالة جديدة من {name}", "{preview}"),
        "en": ("New message from {name}", "{preview}"),
        "ur": ("{name} کا نیا پیغام", "{preview}"),
        "hi": ("{name} का नया संदेश", "{preview}"),
        "bn": ("{name}-এর নতুন বার্তা", "{preview}"),
        "fr": ("Nouveau message de {name}", "{preview}"),
    },
    "buy_request_response": {
        "ar": ("📩 رد جديد على طلب الشراء", "ردّ بائع على طلبك «{title}»: {message}"),
        "en": ("📩 New reply to your buy request", "A seller replied to “{title}”: {message}"),
        "ur": ("📩 خریداری کی درخواست کا نیا جواب", "ایک بیچنے والے نے «{title}» کا جواب دیا: {message}"),
        "hi": ("📩 आपके खरीद अनुरोध का नया उत्तर", "एक विक्रेता ने “{title}” का उत्तर दिया: {message}"),
        "bn": ("📩 আপনার কেনার অনুরোধের নতুন উত্তর", "একজন বিক্রেতা “{title}”-এর উত্তর দিয়েছেন: {message}"),
        "fr": ("📩 Nouvelle réponse à votre demande d'achat", "Un vendeur a répondu à « {title} » : {message}"),
    },
    "reengage": {
        "ar": ("اشتقنا لك 👋", "إعلانات جديدة وصفقات في بلدك بانتظارك — افتح الحراج بلس الآن."),
        "en": ("We miss you 👋", "New listings and deals in your country are waiting — open Haraj Plus now."),
        "ur": ("آپ کی یاد آئی 👋", "آپ کے ملک میں نئے اشتہارات اور سودے منتظر ہیں — ابھی حراج پلس کھولیں۔"),
        "hi": ("आपकी याद आई 👋", "आपके देश में नए विज्ञापन और सौदे प्रतीक्षा कर रहे हैं — अभी हराज प्लस खोलें।"),
        "bn": ("আপনাকে মিস করছি 👋", "আপনার দেশে নতুন বিজ্ঞাপন ও ডিল অপেক্ষা করছে — এখনই হারাজ প্লাস খুলুন।"),
        "fr": ("Vous nous manquez 👋", "De nouvelles annonces et offres dans votre pays vous attendent — ouvrez Haraj Plus."),
    },
    "ai_moderation_flagged": {
        "ar": ("🤖 AI رصد إعلاناً مشتبهاً", "درجة الخطر {score}% — {categories}"),
        "en": ("🤖 AI flagged a suspicious listing", "Risk score {score}% — {categories}"),
        "ur": ("🤖 AI نے مشتبہ اشتہار پکڑا", "خطرے کا اسکور {score}% — {categories}"),
        "hi": ("🤖 AI ने संदिग्ध विज्ञापन पकड़ा", "जोखिम स्कोर {score}% — {categories}"),
        "bn": ("🤖 AI সন্দেহজনক বিজ্ঞাপন ধরেছে", "ঝুঁকির স্কোর {score}% — {categories}"),
        "fr": ("🤖 L'IA a signalé une annonce suspecte", "Score de risque {score} % — {categories}"),
    },
    "auction_buy_now_seller": {
        "ar": ("⚡ بيع فوري!", "تم شراء «{title}» بسعر الشراء الفوري {amount} {currency} — تواصل مع المشتري لإتمام البيع مباشرة"),
        "en": ("⚡ Buy-now sale!", "“{title}” was bought at the buy-now price {amount} {currency} — contact the buyer to complete the sale directly"),
        "ur": ("⚡ فوری خریداری!", "«{title}» فوری قیمت {amount} {currency} پر خریدا گیا — فروخت مکمل کرنے کے لیے خریدار سے رابطہ کریں"),
        "hi": ("⚡ तुरंत खरीद बिक्री!", "“{title}” तुरंत-खरीद मूल्य {amount} {currency} पर खरीदा गया — बिक्री पूरी करने के लिए खरीदार से संपर्क करें"),
        "bn": ("⚡ তাৎক্ষণিক কেনা বিক্রি!", "“{title}” তাৎক্ষণিক দামে {amount} {currency}-এ কেনা হয়েছে — বিক্রি শেষ করতে ক্রেতার সাথে যোগাযোগ করুন"),
        "fr": ("⚡ Vente immédiate !", "« {title} » a été acheté au prix d'achat immédiat {amount} {currency} — contactez l'acheteur pour finaliser"),
    },
    "auction_buy_now_loser": {
        "ar": ("انتهى المزاد بشراء فوري", "اشترى مستخدم آخر «{title}» بسعر الشراء الفوري"),
        "en": ("Auction ended by buy-now", "Another user bought “{title}” at the buy-now price"),
        "ur": ("نیلامی فوری خریداری پر ختم ہوئی", "ایک اور صارف نے «{title}» فوری قیمت پر خریدا"),
        "hi": ("नीलामी तुरंत-खरीद से समाप्त हुई", "एक अन्य उपयोगकर्ता ने “{title}” तुरंत-खरीद मूल्य पर खरीदा"),
        "bn": ("নিলাম তাৎক্ষণিক কেনায় শেষ হয়েছে", "অন্য একজন ব্যবহারকারী “{title}” তাৎক্ষণিক দামে কিনেছেন"),
        "fr": ("Enchère terminée par achat immédiat", "Un autre utilisateur a acheté « {title} » au prix d'achat immédiat"),
    },
    "offer_accepted": {
        "ar": ("تم قبول عرضك", "{message}"), "en": ("Your offer was accepted", "{message}"),
        "ur": ("آپ کی پیشکش منظور ہو گئی", "{message}"), "hi": ("आपका प्रस्ताव स्वीकृत हो गया", "{message}"),
        "bn": ("আপনার প্রস্তাব গৃহীত হয়েছে", "{message}"), "fr": ("Votre offre a été acceptée", "{message}"),
    },
    "offer_rejected": {
        "ar": ("تم رفض العرض", "{message}"), "en": ("The offer was rejected", "{message}"),
        "ur": ("پیشکش مسترد ہو گئی", "{message}"), "hi": ("प्रस्ताव अस्वीकृत हो गया", "{message}"),
        "bn": ("প্রস্তাব প্রত্যাখ্যাত হয়েছে", "{message}"), "fr": ("L'offre a été refusée", "{message}"),
    },
    "offer_counter": {
        "ar": ("عرض مضاد جديد", "{message}"), "en": ("New counter-offer", "{message}"),
        "ur": ("نئی جوابی پیشکش", "{message}"), "hi": ("नया प्रति-प्रस्ताव", "{message}"),
        "bn": ("নতুন পাল্টা প্রস্তাব", "{message}"), "fr": ("Nouvelle contre-offre", "{message}"),
    },
    "price_drop": {
        "ar": ("💸 تخفيض في السعر -{pct}%", "تم تخفيض سعر «{title}» إلى {price}"),
        "en": ("💸 Price drop -{pct}%", "“{title}” dropped to {price}"),
        "ur": ("💸 قیمت میں کمی -{pct}%", "«{title}» کی قیمت {price} ہو گئی"),
        "hi": ("💸 कीमत में गिरावट -{pct}%", "“{title}” की कीमत {price} हो गई"),
        "bn": ("💸 দাম কমেছে -{pct}%", "“{title}”-এর দাম {price} হয়েছে"),
        "fr": ("💸 Baisse de prix -{pct} %", "« {title} » est passé à {price}"),
    },
    "price_drop_digest": {
        "ar": ("💸 {count} من إعلاناتك المتابَعة انخفض سعرها", "أكبر تخفيض -{top_pct}% خلال آخر ٢٤ ساعة — راجعها قبل أن تُباع"),
        "en": ("💸 {count} of your watched listings dropped in price", "Biggest drop -{top_pct}% in the last 24 hours — check them before they sell"),
        "ur": ("💸 آپ کے دیکھے گئے {count} اشتہارات کی قیمت کم ہوئی", "پچھلے 24 گھنٹوں میں سب سے بڑی کمی -{top_pct}% — بکنے سے پہلے دیکھ لیں"),
        "hi": ("💸 आपके देखे गए {count} विज्ञापनों की कीमत घटी", "पिछले 24 घंटों में सबसे बड़ी गिरावट -{top_pct}% — बिकने से पहले देखें"),
        "bn": ("💸 আপনার দেখা {count}টি বিজ্ঞাপনের দাম কমেছে", "গত ২৪ ঘণ্টায় সবচেয়ে বড় কমতি -{top_pct}% — বিক্রি হওয়ার আগে দেখুন"),
        "fr": ("💸 {count} de vos annonces suivies ont baissé de prix", "Plus forte baisse -{top_pct} % sur 24 h — consultez-les avant qu'elles ne partent"),
    },
    "seller_demand": {
        "ar": ("📈 طلب بلا عرض في فئتك", "بحث {count} مشترين عن «{term}» ولم يجدوا إعلانًا مطابقًا — انشر إعلانك ليصلوا إليك مباشرة"),
        "en": ("📈 Unmet demand in your category", "{count} buyers searched for “{term}” and found no matching listing — publish yours so they reach you directly"),
        "ur": ("📈 آپ کے زمرے میں غیر پوری طلب", "{count} خریداروں نے «{term}» تلاش کیا اور مماثل اشتہار نہ ملا — اپنا اشتہار شائع کریں تاکہ وہ براہ راست آپ تک پہنچیں"),
        "hi": ("📈 आपकी श्रेणी में अधूरी माँग", "{count} खरीदारों ने “{term}” खोजा और मिलता विज्ञापन नहीं मिला — अपना विज्ञापन प्रकाशित करें ताकि वे सीधे आप तक पहुँचें"),
        "bn": ("📈 আপনার বিভাগে অপূর্ণ চাহিদা", "{count} জন ক্রেতা «{term}» খুঁজেছেন কিন্তু মিল বিজ্ঞাপন পাননি — আপনার বিজ্ঞাপন প্রকাশ করুন যাতে তারা সরাসরি আপনার কাছে পৌঁছান"),
        "fr": ("📈 Demande non satisfaite dans votre catégorie", "{count} acheteurs ont cherché « {term} » sans trouver d'annonce correspondante — publiez la vôtre pour qu'ils vous joignent directement"),
    },
    # Phase 5 (5B) listing expiry lifecycle.
    "listing_expiring": {
        "ar": ("⏳ إعلانك يقترب من الانتهاء", "«{title}» ينتهي خلال {days} يوم — جدّده بضغطة واحدة ليبقى ظاهرًا"),
        "en": ("⏳ Your listing is about to expire", "“{title}” expires in {days} day(s) — renew in one tap to stay visible"),
        "ur": ("⏳ آپ کا اشتہار ختم ہونے والا ہے", "«{title}» {days} دن میں ختم ہوگا — ایک ٹیپ سے تجدید کریں"),
        "hi": ("⏳ आपका विज्ञापन समाप्त होने वाला है", "“{title}” {days} दिन में समाप्त होगा — एक टैप में नवीनीकृत करें"),
        "bn": ("⏳ আপনার বিজ্ঞাপন শেষ হতে চলেছে", "«{title}» {days} দিনে শেষ হবে — এক ট্যাপে নবায়ন করুন"),
        "fr": ("⏳ Votre annonce va expirer", "« {title} » expire dans {days} jour(s) — renouvelez en un toucher"),
    },
    "listing_expired": {
        "ar": ("⌛ انتهى إعلانك", "«{title}» لم يعد ظاهرًا للمشترين — جدّده بضغطة واحدة إذا كان ما يزال متاحًا"),
        "en": ("⌛ Your listing expired", "“{title}” is no longer visible to buyers — renew in one tap if it is still available"),
        "ur": ("⌛ آپ کا اشتہار ختم ہو گیا", "«{title}» اب خریداروں کو نظر نہیں آتا — اگر اب بھی دستیاب ہے تو ایک ٹیپ سے تجدید کریں"),
        "hi": ("⌛ आपका विज्ञापन समाप्त हो गया", "“{title}” अब खरीदारों को नहीं दिखता — यदि अभी भी उपलब्ध है तो एक टैप में नवीनीकृत करें"),
        "bn": ("⌛ আপনার বিজ্ঞাপন শেষ হয়েছে", "«{title}» এখন ক্রেতাদের কাছে দৃশ্যমান নয় — এখনও থাকলে এক ট্যাপে নবায়ন করুন"),
        "fr": ("⌛ Votre annonce a expiré", "« {title} » n'est plus visible — renouvelez en un toucher s'il est toujours disponible"),
    },
    "listing_stale_price": {
        "ar": ("🏷️ هل ما يزال السعر مناسبًا؟", "سعر «{title}» لم يتغير منذ فترة — أكّد توفره أو عدّل السعر لجذب المشترين"),
        "en": ("🏷️ Is the price still right?", "The price of “{title}” hasn't changed in a while — confirm availability or adjust it to attract buyers"),
        "ur": ("🏷️ کیا قیمت اب بھی درست ہے؟", "«{title}» کی قیمت کافی عرصے سے نہیں بدلی — دستیابی کی تصدیق کریں یا قیمت بدلیں"),
        "hi": ("🏷️ क्या कीमत अभी भी सही है?", "“{title}” की कीमत काफी समय से नहीं बदली — उपलब्धता की पुष्टि करें या कीमत बदलें"),
        "bn": ("🏷️ দাম কি এখনও ঠিক আছে?", "«{title}»-এর দাম অনেকদিন বদলায়নি — প্রাপ্যতা নিশ্চিত করুন বা দাম বদলান"),
        "fr": ("🏷️ Le prix est-il toujours juste ?", "Le prix de « {title} » n'a pas changé depuis longtemps — confirmez la disponibilité ou ajustez-le"),
    },
    # Remaining-items A: saved-search alerts (alerts_enabled dispatch).
    "saved_search_match": {
        "ar": ("🔎 إعلان جديد يطابق بحثك «{query}»", "«{title}» — {price}"),
        "en": ("🔎 New listing matching your search “{query}”", "“{title}” — {price}"),
        "ur": ("🔎 آپ کی تلاش «{query}» سے میل کھاتا نیا اشتہار", "«{title}» — {price}"),
        "hi": ("🔎 आपकी खोज “{query}” से मेल खाता नया विज्ञापन", "“{title}” — {price}"),
        "bn": ("🔎 আপনার খোঁজ “{query}”-এর সাথে মিলে যাওয়া নতুন বিজ্ঞাপন", "“{title}” — {price}"),
        "fr": ("🔎 Nouvelle annonce pour votre recherche « {query} »", "« {title} » — {price}"),
    },
    # Remaining-items A: car-document (استمارة/فحص/تأمين) expiry sweep.
    # {document} arrives as a stable key and is localized via
    # CAR_DOCUMENT_LABELS in _send_user_notification.
    "car_document_expiring": {
        "ar": ("🚗 {document} سيارتك يقترب من الانتهاء", "{car}: ينتهي {document} بتاريخ {expiry} — متبقٍ {days} يوم"),
        "en": ("🚗 Your car {document} is about to expire", "{car}: {document} expires on {expiry} — {days} day(s) left"),
        "ur": ("🚗 آپ کی گاڑی کا {document} ختم ہونے والا ہے", "{car}: {document} {expiry} کو ختم ہوگا — {days} دن باقی"),
        "hi": ("🚗 आपकी कार का {document} समाप्त होने वाला है", "{car}: {document} {expiry} को समाप्त होगा — {days} दिन शेष"),
        "bn": ("🚗 আপনার গাড়ির {document} শেষ হতে চলেছে", "{car}: {document} {expiry} তারিখে শেষ হবে — {days} দিন বাকি"),
        "fr": ("🚗 Le {document} de votre voiture va expirer", "{car} : {document} expire le {expiry} — plus que {days} jour(s)"),
    },
    "car_document_expired": {
        "ar": ("🚗 انتهى {document} سيارتك", "{car}: انتهى {document} بتاريخ {expiry} — جدّده في أقرب وقت"),
        "en": ("🚗 Your car {document} has expired", "{car}: {document} expired on {expiry} — renew it as soon as possible"),
        "ur": ("🚗 آپ کی گاڑی کا {document} ختم ہو گیا", "{car}: {document} {expiry} کو ختم ہو گیا — جلد تجدید کریں"),
        "hi": ("🚗 आपकी कार का {document} समाप्त हो गया", "{car}: {document} {expiry} को समाप्त हो गया — जल्द नवीनीकृत करें"),
        "bn": ("🚗 আপনার গাড়ির {document} শেষ হয়ে গেছে", "{car}: {document} {expiry} তারিখে শেষ হয়েছে — দ্রুত নবায়ন করুন"),
        "fr": ("🚗 Le {document} de votre voiture a expiré", "{car} : {document} a expiré le {expiry} — renouvelez-le dès que possible"),
    },
    # Batch3 seller-ops: appeal queue (admin), appeal decision
    # (seller), closed report loop (reporter), reconfirmation prompt.
    # {decision}/{status} arrive as stable codes localized via the
    # label dicts below in _send_user_notification.
    "listing_appeal_new": {
        "ar": ("⚖️ استئناف جديد على رفض إعلان", "«{title}» — بانتظار مراجعة الاستئناف"),
        "en": ("⚖️ New listing appeal", "“{title}” — an appeal is waiting for review"),
        "ur": ("⚖️ نئی اپیل", "«{title}» — اپیل جائزے کی منتظر ہے"),
        "hi": ("⚖️ नई अपील", "“{title}” — अपील समीक्षा की प्रतीक्षा में है"),
        "bn": ("⚖️ নতুন আপিল", "«{title}» — আপিল পর্যালোচনার অপেক্ষায়"),
        "fr": ("⚖️ Nouvel appel", "« {title} » — un appel attend examen"),
    },
    "listing_appeal_decided": {
        "ar": ("⚖️ نتيجة استئناف إعلانك", "«{title}» — {decision}"),
        "en": ("⚖️ Your listing appeal result", "“{title}” — {decision}"),
        "ur": ("⚖️ آپ کی اپیل کا نتیجہ", "«{title}» — {decision}"),
        "hi": ("⚖️ आपकी अपील का परिणाम", "“{title}” — {decision}"),
        "bn": ("⚖️ আপনার আপিলের ফলাফল", "«{title}» — {decision}"),
        "fr": ("⚖️ Résultat de votre appel", "« {title} » — {decision}"),
    },
    "report_status_update": {
        "ar": ("🛡️ تحديث على بلاغك", "حالة بلاغك الآن: {status}"),
        "en": ("🛡️ Update on your report", "Your report is now: {status}"),
        "ur": ("🛡️ آپ کی رپورٹ پر تازہ کاری", "آپ کی رپورٹ اب: {status}"),
        "hi": ("🛡️ आपकी रिपोर्ट पर अपडेट", "आपकी रिपोर्ट अब: {status}"),
        "bn": ("🛡️ আপনার রিপোর্টের আপডেট", "আপনার রিপোর্ট এখন: {status}"),
        "fr": ("🛡️ Mise à jour de votre signalement", "Votre signalement est maintenant : {status}"),
    },
    "listing_reconfirm_due": {
        "ar": ("✅ هل ما يزال إعلانك متاحًا؟", "«{title}» — أكّد توفره خلال {days} يوم ليبقى ظاهرًا للمشترين"),
        "en": ("✅ Is your listing still available?", "“{title}” — confirm within {days} day(s) to stay visible to buyers"),
        "ur": ("✅ کیا آپ کا اشتہار اب بھی دستیاب ہے؟", "«{title}» — {days} دن میں تصدیق کریں تاکہ خریداروں کو نظر آئے"),
        "hi": ("✅ क्या आपका विज्ञापन अभी भी उपलब्ध है?", "“{title}” — खरीदारों को दिखने के लिए {days} दिन में पुष्टि करें"),
        "bn": ("✅ আপনার বিজ্ঞাপন কি এখনও আছে?", "«{title}» — ক্রেতাদের কাছে থাকতে {days} দিনে নিশ্চিত করুন"),
        "fr": ("✅ Votre annonce est-elle toujours disponible ?", "« {title} » — confirmez sous {days} jour(s) pour rester visible"),
    },
    "listing_reconfirm_expired": {
        "ar": ("⌛ أُخفي إعلانك لعدم تأكيد التوفر", "«{title}» لم يعد ظاهرًا — جدّده بضغطة واحدة إذا كان ما يزال متاحًا"),
        "en": ("⌛ Listing hidden: availability not confirmed", "“{title}” is no longer visible — renew in one tap if it is still available"),
        "ur": ("⌛ دستیابی کی تصدیق نہ ہونے پر اشتہار چھپا", "«{title}» اب نظر نہیں آتا — اگر دستیاب ہے تو تجدید کریں"),
        "hi": ("⌛ उपलब्धता की पुष्टि न होने से विज्ञापन छिपा", "“{title}” अब नहीं दिखता — उपलब्ध हो तो नवीनीकृत करें"),
        "bn": ("⌛ প্রাপ্যতা নিশ্চিত না হওয়ায় বিজ্ঞাপন লুকানো", "«{title}» আর দেখা যাচ্ছে না — থাকলে নবায়ন করুন"),
        "fr": ("⌛ Annonce masquée : disponibilité non confirmée", "« {title} » n'est plus visible — renouvelez si toujours disponible"),
    },
    # Novel features: coin-stake meetup, scheduled price drop,
    # wanted-ads match. {amount} is earned Coins, never money.
    "stake_placed": {
        "ar": ("رهان جدية على موعد المعاينة", "حجز الطرف الآخر {amount} Coins على معاينة «{title}» — احجز نفس القدر لتأكيد جديتكما، ويُسترد كاملًا عند الحضور"),
        "en": ("Meetup stake placed", "The other party staked {amount} Coins on viewing “{title}” — match it to confirm, fully refunded on check-in"),
        "ur": ("ملاقات پر سنجیدگی کی ضمانت", "دوسرے فریق نے «{title}» کے معائنہ پر {amount} Coins رکھے — تصدیق کے لیے اتنے ہی رکھیں، حاضری پر مکمل واپسی"),
        "hi": ("मुलाकात पर गंभीरता की गारंटी", "दूसरे पक्ष ने «{title}» देखने पर {amount} Coins लगाए — पुष्टि के लिए उतने ही लगाएं, उपस्थिति पर पूर्ण वापसी"),
        "bn": ("সাক্ষাতে গুরুত্বের গ্যারান্টি", "অন্য পক্ষ «{title}» দেখায় {amount} Coins রেখেছেন — নিশ্চিত করতে সমপরিমাণ রাখুন, উপস্থিতিতে সম্পূর্ণ ফেরত"),
        "fr": ("Gage de sérieux déposé", "L'autre partie a déposé {amount} Coins pour la visite « {title} » — déposez le même montant, remboursé à l'arrivée"),
    },
    "stake_refunded": {
        "ar": ("استُرد رهان الجدية", "أُعيدت إليك {amount} Coins المحجوزة على معاينة «{title}»"),
        "en": ("Meetup stake refunded", "Your {amount} staked Coins for “{title}” were returned"),
        "ur": ("ضمانت واپس مل گئی", "«{title}» کے لیے رکھے گئے {amount} Coins واپس کر دیے گئے"),
        "hi": ("गारंटी वापस मिली", "«{title}» के लिए लगाए {amount} Coins वापस कर दिए गए"),
        "bn": ("গ্যারান্টি ফেরত পেয়েছেন", "«{title}»-এর জন্য রাখা {amount} Coins ফেরত দেওয়া হয়েছে"),
        "fr": ("Gage remboursé", "Vos {amount} Coins déposés pour « {title} » vous ont été rendus"),
    },
    "stake_pending_burn": {
        "ar": ("لم يُسجَّل حضورك في المعاينة", "رهانك {amount} Coins على «{title}» سيُحرق لصالح صندوق المجتمع ما لم تعترض خلال 48 ساعة"),
        "en": ("Check-in not recorded", "Your {amount} Coin stake on “{title}” will be burned to the community pool unless you dispute within 48 hours"),
        "ur": ("حاضری درج نہیں ہوئی", "«{title}» پر آپ کے {amount} Coins کمیونٹی فنڈ میں جل جائیں گے جب تک 48 گھنٹوں میں اعتراض نہ کریں"),
        "hi": ("उपस्थिति दर्ज नहीं हुई", "«{title}» पर आपके {amount} Coins सामुदायिक कोष में जल जाएंगे जब तक 48 घंटे में आपत्ति न करें"),
        "bn": ("উপস্থিতি রেকর্ড হয়নি", "«{title}»-এ আপনার {amount} Coins কমিউনিটি তহবিলে পুড়বে, 48 ঘণ্টার মধ্যে আপত্তি না করলে"),
        "fr": ("Arrivée non enregistrée", "Votre gage de {amount} Coins sur « {title} » sera brûlé au profit du fonds communautaire sauf contestation sous 48 h"),
    },
    "stake_burned": {
        "ar": ("حُرق رهان الجدية", "حُرق رهانك {amount} Coins على «{title}» لصالح صندوق المجتمع بسبب عدم الحضور"),
        "en": ("Meetup stake burned", "Your {amount} Coin stake on “{title}” was burned to the community pool for no-show"),
        "ur": ("ضمانت جل گئی", "عدم حاضری پر «{title}» کے {amount} Coins کمیونٹی فنڈ میں جل گئے"),
        "hi": ("गारंटी जल गई", "अनुपस्थिति पर «{title}» के {amount} Coins सामुदायिक कोष में जल गए"),
        "bn": ("গ্যারান্টি পুড়েছে", "অনুপস্থিতিতে «{title}»-এর {amount} Coins কমিউনিটি তহবিলে পুড়েছে"),
        "fr": ("Gage brûlé", "Votre gage de {amount} Coins sur « {title} » a été brûlé au profit du fonds communautaire pour absence"),
    },
    "price_drop_schedule": {
        "ar": ("انخفض سعر إعلانك تلقائيًا", "أصبح سعر «{title}» الآن {price} وفق جدولة التخفيض التي فعّلتها"),
        "en": ("Your listing price auto-dropped", "“{title}” is now {price} under your price-drop schedule"),
        "ur": ("آپ کے اشتہار کی قیمت خودکار کم ہوئی", "«{title}» اب {price} ہے آپ کے شیڈول کے مطابق"),
        "hi": ("आपके विज्ञापन की कीमत स्वतः घटी", "«{title}» अब {price} है आपके शेड्यूल के अनुसार"),
        "bn": ("আপনার বিজ্ঞাপনের দাম স্বয়ংক্রিয় কমেছে", "«{title}» এখন {price} আপনার সময়সূচি অনুযায়ী"),
        "fr": ("Prix de votre annonce baissé", "« {title} » est maintenant à {price} selon votre calendrier"),
    },
    "wanted_match": {
        "ar": ("🎯 إعلان جديد يطابق طلبك", "طلبك «{title}» — ظهر إعلان مطابق: «{listing}»"),
        "en": ("🎯 New listing matches your wanted ad", "Your request “{title}” — a matching listing appeared: “{listing}”"),
        "ur": ("🎯 نیا اشتہار آپ کی طلب سے میل کھاتا ہے", "آپ کی طلب «{title}» — میل کھاتا اشتہار: «{listing}»"),
        "hi": ("🎯 नया विज्ञापन आपकी मांग से मेल खाता है", "आपकी मांग «{title}» — मेल खाता विज्ञापन: «{listing}»"),
        "bn": ("🎯 নতুন বিজ্ঞাপন আপনার চাহিদার সাথে মেলে", "আপনার চাহিদা «{title}» — মিলে যাওয়া বিজ্ঞাপন: «{listing}»"),
        "fr": ("🎯 Nouvelle annonce pour votre demande", "Votre demande « {title} » — annonce correspondante : « {listing} »"),
    },
    # Novel round 2: {title} listing; haggle also {amount} counter.
    "deal_receipt": {
        "ar": ("إيصال صفقة", "إيصال صفقة «{title}» بانتظار تأكيدك أو تحدّث — أكّد السعر والحالة عند المقابلة"),
        "en": ("Deal receipt", "The deal receipt for “{title}” awaits your confirmation or was updated — confirm price and condition at the meetup"),
        "ur": ("سودا رسید", "«{title}» کی سودا رسید آپ کی تصدیق کی منتظر ہے یا اپڈیٹ ہوئی — ملاقات پر قیمت اور حالت کی تصدیق کریں"),
        "hi": ("सौदा रसीद", "«{title}» की सौदा रसीद आपकी पुष्टि की प्रतीक्षा में है या अपडेट हुई — मुलाकात पर मूल्य और स्थिति की पुष्टि करें"),
        "bn": ("চুক্তির রসিদ", "«{title}»-এর চুক্তির রসিদ আপনার নিশ্চিতকরণের অপেক্ষায় বা আপডেট হয়েছে — সাক্ষাতে দাম ও অবস্থা নিশ্চিত করুন"),
        "fr": ("Reçu de transaction", "Le reçu pour « {title} » attend votre confirmation ou a été mis à jour — confirmez prix et état lors de la rencontre"),
    },
    "inspection_checklist": {
        "ar": ("قائمة فحص مشتركة", "قائمة فحص «{title}» بانتظار توقيعك أو تحدّثت"),
        "en": ("Joint inspection checklist", "The inspection checklist for “{title}” awaits your signature or was updated"),
        "ur": ("مشترکہ معائنہ فہرست", "«{title}» کی معائنہ فہرست آپ کے دستخط کی منتظر ہے یا اپڈیٹ ہوئی"),
        "hi": ("संयुक्त निरीक्षण सूची", "«{title}» की निरीक्षण सूची आपके हस्ताक्षर की प्रतीक्षा में है या अपडेट हुई"),
        "bn": ("যৌথ পরিদর্শন তালিকা", "«{title}»-এর পরিদর্শন তালিকা আপনার স্বাক্ষরের অপেক্ষায় বা আপডেট হয়েছে"),
        "fr": ("Liste d'inspection commune", "La liste d'inspection de « {title} » attend votre signature ou a été mise à jour"),
    },
    "haggle_counter": {
        "ar": ("عرض مضاد تلقائي", "ردّ البائع تلقائيًا على عرضك في «{title}» بعرض مضاد {amount} — اقبله أو ارفضه"),
        "en": ("Automatic counter-offer", "The seller's structured haggle countered your offer on “{title}” at {amount} — accept or decline"),
        "ur": ("خودکار جوابی پیشکش", "«{title}» پر آپ کی پیشکش کا خودکار جواب {amount} ہے — قبول کریں یا رد کریں"),
        "hi": ("स्वचालित जवाबी प्रस्ताव", "«{title}» पर आपके प्रस्ताव का स्वचालित जवाब {amount} है — स्वीकार करें या अस्वीकार करें"),
        "bn": ("স্বয়ংক্রিয় পাল্টা প্রস্তাব", "«{title}»-এ আপনার প্রস্তাবের স্বয়ংক্রিয় পাল্টা প্রস্তাব {amount} — গ্রহণ বা প্রত্যাখ্যান করুন"),
        "fr": ("Contre-offre automatique", "La négociation structurée du vendeur a contre-proposé {amount} pour « {title} » — acceptez ou refusez"),
    },
    "haggle_declined": {
        "ar": ("عرضك أقل مما يقبله البائع", "شكرًا لعرضك على «{title}» — البائع لا يقبل هذا السعر، جرّب عرضًا أقرب للسعر المعلن"),
        "en": ("Below what the seller accepts", "Thanks for your offer on “{title}” — the seller cannot accept that price; try closer to the asking price"),
        "ur": ("بیچنے والے کی قبولیت سے کم", "«{title}» پر پیشکش کا شکریہ — بیچنے والا یہ قیمت قبول نہیں کر سکتا، مطلوبہ قیمت کے قریب کوشش کریں"),
        "hi": ("विक्रेता की स्वीकृति से कम", "«{title}» पर प्रस्ताव के लिए धन्यवाद — विक्रेता यह मूल्य स्वीकार नहीं कर सकता, मांगी कीमत के करीब प्रयास करें"),
        "bn": ("বিক্রেতার গ্রহণযোগ্যতার নিচে", "«{title}»-এ প্রস্তাবের জন্য ধন্যবাদ — বিক্রেতা এই দাম গ্রহণ করতে পারবেন না, চাওয়া দামের কাছাকাছি চেষ্টা করুন"),
        "fr": ("En dessous de ce que le vendeur accepte", "Merci pour votre offre sur « {title} » — le vendeur ne peut pas accepter ce prix ; essayez plus près du prix demandé"),
    },
    # Task B: publish prompt / periodic digest / viewed bought-found.
    "publish_prompt": {
        "ar": ("📣 انشر إعلانك مجاناً", "عندك شيء للبيع؟ انشر إعلانك الآن مجاناً ليصل لمشترين في بلدك"),
        "en": ("📣 Post your listing for free", "Have something to sell? Post it now for free to reach buyers in your country"),
        "ur": ("📣 اپنا اشتہار مفت لگائیں", "کچھ بیچنا ہے؟ ابھی مفت اشتہار لگائیں تاکہ آپ کے ملک کے خریدار دیکھیں"),
        "hi": ("📣 अपना विज्ञापन मुफ़्त लगाएँ", "कुछ बेचना है? अभी मुफ़्त विज्ञापन लगाएँ ताकि आपके देश के खरीदार देखें"),
        "bn": ("📣 বিনামূল্যে বিজ্ঞাপন দিন", "কিছু বিক্রি করবেন? এখনই বিনামূল্যে বিজ্ঞাপন দিন যাতে আপনার দেশের ক্রেতারা দেখেন"),
        "fr": ("📣 Publiez votre annonce gratuitement", "Quelque chose à vendre ? Publiez gratuitement pour toucher les acheteurs de votre pays"),
    },
    "periodic_digest": {
        "ar": ("📊 ملخص نشاط إعلاناتك", "خلال ٢٤ ساعة: {favorites} مفضلة جديدة، {offers} عرض سعر، {messages} رسالة غير مقروءة"),
        "en": ("📊 Your listings activity summary", "In 24 hours: {favorites} new favourites, {offers} price offers, {messages} unread messages"),
        "ur": ("📊 آپ کے اشتہارات کا خلاصہ", "٢٤ گھنٹوں میں: {favorites} نئے پسندیدہ، {offers} قیمت کی پیشکشیں، {messages} غیر پڑھے پیغامات"),
        "hi": ("📊 आपके विज्ञापनों का सारांश", "24 घंटे में: {favorites} नए पसंदीदा, {offers} मूल्य प्रस्ताव, {messages} अपठित संदेश"),
        "bn": ("📊 আপনার বিজ্ঞাপনের সারাংশ", "২৪ ঘণ্টায়: {favorites} নতুন পছন্দ, {offers} দামের প্রস্তাব, {messages} অপঠিত বার্তা"),
        "fr": ("📊 Résumé d'activité de vos annonces", "En 24 h : {favorites} nouveaux favoris, {offers} offres de prix, {messages} messages non lus"),
    },
    "viewed_bought_found": {
        "ar": ("هل اشتريت أو وجدت ما تبحث عنه؟", "شاهدت «{title}» — هل اشتريته أو وجدت بديلاً؟ إن لم تجد بعد، ما زال الإعلان متاحاً للتواصل مع البائع"),
        "en": ("Did you buy or find what you wanted?", "You viewed “{title}” — did you buy it or find an alternative? If not yet, it is still available to contact the seller"),
        "ur": ("کیا آپ نے خرید لیا یا مطلوبہ چیز مل گئی؟", "آپ نے «{title}» دیکھا تھا — خرید لیا یا متبادل مل گیا؟ اگر نہیں تو اشتہار اب بھی دستیاب ہے"),
        "hi": ("क्या आपने खरीदा या मनचाही चीज़ मिल गई?", "आपने «{title}» देखा था — खरीदा या विकल्प मिला? यदि नहीं, तो विज्ञापन अभी भी उपलब्ध है"),
        "bn": ("কিনেছেন বা কাঙ্ক্ষিত জিনিস পেয়েছেন?", "আপনি «{title}» দেখেছিলেন — কিনেছেন বা বিকল্প পেয়েছেন? না হলে বিজ্ঞাপনটি এখনও আছে"),
        "fr": ("Avez-vous acheté ou trouvé ce que vous cherchiez ?", "Vous avez vu « {title} » — acheté ou trouvé une alternative ? Sinon, l'annonce est toujours disponible"),
    },
}

EMAIL_STRINGS: dict = {
    "password_reset": {
        "ar": {"subject": "إعادة تعيين كلمة المرور - الحراج بلس",
               "greeting": "مرحباً {name} 👋",
               "body": "لقد طلبت إعادة تعيين كلمة المرور لحسابك. اضغط على الزر أدناه لإنشاء كلمة مرور جديدة. صلاحية الرابط <strong>ساعة واحدة</strong> فقط.",
               "button": "إعادة تعيين كلمة المرور",
               "ignore": "إذا لم تطلب ذلك، يمكنك تجاهل هذا البريد.",
               "copy_link": "أو انسخ الرابط:"},
        "en": {"subject": "Reset your password - Haraj Plus",
               "greeting": "Hello {name} 👋",
               "body": "You asked to reset your account password. Tap the button below to create a new one. The link is valid for <strong>one hour</strong> only.",
               "button": "Reset password",
               "ignore": "If you didn't request this, you can ignore this email.",
               "copy_link": "Or copy the link:"},
        "ur": {"subject": "پاس ورڈ دوبارہ ترتیب دیں - حراج پلس",
               "greeting": "السلام علیکم {name} 👋",
               "body": "آپ نے اپنے اکاؤنٹ کا پاس ورڈ دوبارہ ترتیب دینے کی درخواست کی ہے۔ نیا پاس ورڈ بنانے کے لیے نیچے والا بٹن دبائیں۔ لنک صرف <strong>ایک گھنٹے</strong> کے لیے کارآمد ہے۔",
               "button": "پاس ورڈ دوبارہ ترتیب دیں",
               "ignore": "اگر آپ نے یہ درخواست نہیں کی تو اس ای میل کو نظر انداز کر دیں۔",
               "copy_link": "یا لنک کاپی کریں:"},
        "hi": {"subject": "पासवर्ड रीसेट करें - हराज प्लस",
               "greeting": "नमस्ते {name} 👋",
               "body": "आपने अपने खाते का पासवर्ड रीसेट करने का अनुरोध किया है। नया पासवर्ड बनाने के लिए नीचे का बटन दबाएँ। लिंक केवल <strong>एक घंटे</strong> के लिए मान्य है।",
               "button": "पासवर्ड रीसेट करें",
               "ignore": "यदि आपने यह अनुरोध नहीं किया, तो इस ईमेल को अनदेखा कर सकते हैं।",
               "copy_link": "या लिंक कॉपी करें:"},
        "bn": {"subject": "পাসওয়ার্ড রিসেট করুন - হারাজ প্লাস",
               "greeting": "হ্যালো {name} 👋",
               "body": "আপনি আপনার অ্যাকাউন্টের পাসওয়ার্ড রিসেট করতে চেয়েছেন। নতুন পাসওয়ার্ড তৈরি করতে নিচের বোতামে চাপ দিন। লিঙ্কটি শুধুমাত্র <strong>এক ঘণ্টা</strong> বৈধ।",
               "button": "পাসওয়ার্ড রিসেট করুন",
               "ignore": "আপনি যদি এটি অনুরোধ না করে থাকেন, এই ইমেলটি উপেক্ষা করতে পারেন।",
               "copy_link": "অথবা লিঙ্কটি কপি করুন:"},
        "fr": {"subject": "Réinitialisez votre mot de passe - Haraj Plus",
               "greeting": "Bonjour {name} 👋",
               "body": "Vous avez demandé la réinitialisation du mot de passe de votre compte. Cliquez sur le bouton ci-dessous pour en créer un nouveau. Le lien n'est valable qu'<strong>une heure</strong>.",
               "button": "Réinitialiser le mot de passe",
               "ignore": "Si vous n'avez pas fait cette demande, ignorez cet e-mail.",
               "copy_link": "Ou copiez le lien :"},
    },
    "verify_email": {
        "ar": {"subject": "تأكيد بريدك الإلكتروني - الحراج بلس",
               "greeting": "مرحباً {name} 👋",
               "body": "أهلاً بك في الحراج بلس! اضغط على الزر أدناه لتأكيد بريدك الإلكتروني وتفعيل حسابك.",
               "button": "تأكيد البريد الإلكتروني",
               "ignore": "إذا لم تنشئ حسابًا لدينا، يمكنك تجاهل هذا البريد.",
               "copy_link": "أو انسخ الرابط:"},
        "en": {"subject": "Verify your email - Haraj Plus",
               "greeting": "Hello {name} 👋",
               "body": "Welcome to Haraj Plus! Tap the button below to verify your email and activate your account.",
               "button": "Verify email",
               "ignore": "If you didn't create an account with us, you can ignore this email.",
               "copy_link": "Or copy the link:"},
        "ur": {"subject": "اپنا ای میل تصدیق کریں - حراج پلس",
               "greeting": "السلام علیکم {name} 👋",
               "body": "حراج پلس میں خوش آمدید! اپنا ای میل تصدیق کرنے اور اکاؤنٹ فعال کرنے کے لیے نیچے والا بٹن دبائیں۔",
               "button": "ای میل تصدیق کریں",
               "ignore": "اگر آپ نے ہمارے پاس اکاؤنٹ نہیں بنایا تو اس ای میل کو نظر انداز کر دیں۔",
               "copy_link": "یا لنک کاپی کریں:"},
        "hi": {"subject": "अपना ईमेल सत्यापित करें - हराज प्लस",
               "greeting": "नमस्ते {name} 👋",
               "body": "हराज प्लस में आपका स्वागत है! अपना ईमेल सत्यापित करने और खाता सक्रिय करने के लिए नीचे का बटन दबाएँ।",
               "button": "ईमेल सत्यापित करें",
               "ignore": "यदि आपने हमारे पास खाता नहीं बनाया, तो इस ईमेल को अनदेखा कर सकते हैं।",
               "copy_link": "या लिंक कॉपी करें:"},
        "bn": {"subject": "আপনার ইমেল যাচাই করুন - হারাজ প্লাস",
               "greeting": "হ্যালো {name} 👋",
               "body": "হারাজ প্লাসে স্বাগতম! আপনার ইমেল যাচাই করতে এবং অ্যাকাউন্ট সক্রিয় করতে নিচের বোতামে চাপ দিন।",
               "button": "ইমেল যাচাই করুন",
               "ignore": "আপনি যদি আমাদের কাছে অ্যাকাউন্ট না তৈরি করে থাকেন, এই ইমেলটি উপেক্ষা করতে পারেন।",
               "copy_link": "অথবা লিঙ্কটি কপি করুন:"},
        "fr": {"subject": "Vérifiez votre e-mail - Haraj Plus",
               "greeting": "Bonjour {name} 👋",
               "body": "Bienvenue sur Haraj Plus ! Cliquez sur le bouton ci-dessous pour vérifier votre e-mail et activer votre compte.",
               "button": "Vérifier l'e-mail",
               "ignore": "Si vous n'avez pas créé de compte chez nous, ignorez cet e-mail.",
               "copy_link": "Ou copiez le lien :"},
    },
    "daily_digest": {
        "ar": {"subject": "📊 ملخصك اليومي - {views} مشاهدة إجمالية، {messages} رسالة لم تُقرأ",
               "heading": "📊 ملخص يومك على الحراج بلس", "greeting": "مرحباً {name}",
               "views": "مشاهدة إجمالية", "favorites": "مفضل اليوم",
               "messages": "رسالة لم تُقرأ", "followers": "متابع جديد",
               "top": "🔥 إعلاناتك الأكثر مشاهدة", "empty": "لا توجد إعلانات نشطة حالياً",
               "button": "عرض لوحة التحكم",
               "tip": "💡 نصيحة اليوم: حدّث صور إعلانك بصور عالية الجودة لزيادة المشاهدات بنسبة 3 أضعاف!",
               "unsubscribe": "إيقاف التنبيهات اليومية"},
        "en": {"subject": "📊 Your daily summary - {views} total views, {messages} unread messages",
               "heading": "📊 Your day on Haraj Plus", "greeting": "Hello {name}",
               "views": "total views", "favorites": "favorites today",
               "messages": "unread messages", "followers": "new followers",
               "top": "🔥 Your most viewed listings", "empty": "No active listings right now",
               "button": "View dashboard",
               "tip": "💡 Tip of the day: refresh your listing photos with high-quality images to triple views!",
               "unsubscribe": "Turn off daily digest"},
        "ur": {"subject": "📊 آپ کا روزانہ خلاصہ - {views} ملاحظات، {messages} نئے پیغامات",
               "heading": "📊 حراج پلس پر آپ کا دن", "greeting": "السلام علیکم {name}",
               "views": "کل ملاحظات", "favorites": "آج کے پسندیدہ",
               "messages": "غیر پڑھے پیغامات", "followers": "نئے فالوورز",
               "top": "🔥 آپ کے سب سے زیادہ دیکھے گئے اشتہارات", "empty": "اس وقت کوئی فعال اشتہار نہیں",
               "button": "ڈیش بورڈ دیکھیں",
               "tip": "💡 آج کی تجویز: اعلیٰ معیار کی تصاویر سے ملاحظات تین گنا بڑھائیں!",
               "unsubscribe": "روزانہ خلاصہ بند کریں"},
        "hi": {"subject": "📊 आपका दैनिक सारांश - {views} व्यू, {messages} नए संदेश",
               "heading": "📊 हराज प्लस पर आपका दिन", "greeting": "नमस्ते {name}",
               "views": "कुल व्यू", "favorites": "आज के पसंदीदा",
               "messages": "अपठित संदेश", "followers": "नए फ़ॉलोअर",
               "top": "🔥 आपके सबसे अधिक देखे गए विज्ञापन", "empty": "अभी कोई सक्रिय विज्ञापन नहीं",
               "button": "डैशबोर्ड देखें",
               "tip": "💡 आज की सलाह: उच्च-गुणवत्ता वाली तस्वीरों से व्यू तीन गुना बढ़ाएँ!",
               "unsubscribe": "दैनिक सारांश बंद करें"},
        "bn": {"subject": "📊 আপনার দৈনিক সারাংশ - {views} ভিউ, {messages} নতুন বার্তা",
               "heading": "📊 হারাজ প্লাসে আপনার দিন", "greeting": "হ্যালো {name}",
               "views": "মোট ভিউ", "favorites": "আজকের পছন্দ",
               "messages": "অপঠিত বার্তা", "followers": "নতুন অনুসরণকারী",
               "top": "🔥 আপনার সবচেয়ে বেশি দেখা বিজ্ঞাপন", "empty": "এখন কোনো সক্রিয় বিজ্ঞাপন নেই",
               "button": "ড্যাশবোর্ড দেখুন",
               "tip": "💡 আজকের পরামর্শ: উচ্চমানের ছবি দিয়ে ভিউ তিন গুণ বাড়ান!",
               "unsubscribe": "দৈনিক সারাংশ বন্ধ করুন"},
        "fr": {"subject": "📊 Votre résumé quotidien - {views} vues, {messages} nouveaux messages",
               "heading": "📊 Votre journée sur Haraj Plus", "greeting": "Bonjour {name}",
               "views": "vues totales", "favorites": "favoris aujourd'hui",
               "messages": "messages non lus", "followers": "nouveaux abonnés",
               "top": "🔥 Vos annonces les plus vues", "empty": "Aucune annonce active pour le moment",
               "button": "Voir le tableau de bord",
               "tip": "💡 Astuce du jour : des photos de qualité triplent les vues !",
               "unsubscribe": "Désactiver le résumé quotidien"},
    },
}

_DEFAULT_NAME = {
    "ar": "عزيزي المستخدم", "en": "there", "ur": "عزیز صارف",
    "hi": "प्रिय उपयोगकर्ता", "bn": "প্রিয় ব্যবহারকারী", "fr": "",
}


def render(template_id: str, language, **params) -> tuple:
    """Return (title, body) in the recipient language; ar fallback."""
    lang = normalize_language(language)
    if not isinstance(template_id, str):
        return ("", "")
    entry = TEMPLATES.get(template_id) or {}
    title, body = entry.get(lang) or entry.get("ar") or (template_id, "")
    safe = {k: (str(v) if isinstance(v, (str, int, float))
                and not isinstance(v, bool) else "")
            for k, v in params.items()}
    try:
        return title.format(**safe), body.format(**safe)
    except (KeyError, IndexError, ValueError):
        return title, body


def email_strings(kind: str, language, name: str = "") -> dict:
    lang = normalize_language(language)
    entry = (EMAIL_STRINGS.get(kind) or {}) if isinstance(kind, str) else {}
    strings = dict(entry.get(lang) or entry.get("ar") or {})
    display_name = (name.strip() if isinstance(name, str) else "") \
        or _DEFAULT_NAME.get(lang, "")
    if "greeting" in strings:
        strings["greeting"] = strings["greeting"].format(name=display_name).strip()
    strings["dir"] = "rtl" if lang in ("ar", "ur") else "ltr"
    strings["lang"] = lang
    return strings


CAR_DOCUMENT_LABELS = {
    "registration": {"ar": "استمارة", "en": "registration",
                     "ur": "رجسٹریشن", "hi": "पंजीकरण",
                     "bn": "রেজিস্ট্রেশন", "fr": "carte grise"},
    "inspection": {"ar": "فحص", "en": "inspection",
                   "ur": "معائنہ", "hi": "निरीक्षण",
                   "bn": "পরিদর্শন", "fr": "contrôle technique"},
    "insurance": {"ar": "تأمين", "en": "insurance",
                  "ur": "انشورنس", "hi": "बीमा",
                  "bn": "বীমা", "fr": "assurance"},
}

JOB_STATUS_LABELS = {
    "submitted": {"ar": "تم إرسال طلبك", "en": "application submitted",
                  "ur": "درخواست بھیج دی گئی", "hi": "आवेदन भेजा गया",
                  "bn": "আবেদন পাঠানো হয়েছে", "fr": "candidature envoyée"},
    "viewed": {"ar": "اطّلع صاحب العمل على طلبك", "en": "viewed by the employer",
               "ur": "آجر نے دیکھ لیا", "hi": "नियोक्ता ने देखा",
               "bn": "নিয়োগকর্তা দেখেছেন", "fr": "vue par l'employeur"},
    "shortlisted": {"ar": "أنت في القائمة المختصرة", "en": "shortlisted",
                    "ur": "مختصر فہرست میں شامل", "hi": "शॉर्टलिस्ट किया गया",
                    "bn": "সংক্ষিপ্ত তালিকায় আছেন", "fr": "présélectionné"},
    "rejected": {"ar": "لم يتم اختيارك لهذه الوظيفة", "en": "not selected",
                 "ur": "منتخب نہیں ہوئے", "hi": "चयन नहीं हुआ",
                 "bn": "নির্বাচিত হননি", "fr": "non retenu"},
    "hired": {"ar": "تم قبولك في الوظيفة", "en": "hired",
              "ur": "ملازمت مل گئی", "hi": "नौकरी मिल गई",
              "bn": "চাকরি পেয়েছেন", "fr": "embauché"},
}


# Batch3 stable-code labels (seller_ops enums). Rendered into
# notifications by _send_user_notification; clients get the code in
# extra_data and localize their own UI from the same keys.
REJECTION_REASON_LABELS = {
    "prohibited_content": {"ar": "محتوى محظور", "en": "prohibited content", "ur": "ممنوعہ مواد", "hi": "प्रतिबंधित सामग्री", "bn": "নিষিদ্ধ বিষয়বস্তু", "fr": "contenu interdit"},
    "stolen_or_counterfeit": {"ar": "مسروق أو مقلد", "en": "stolen or counterfeit", "ur": "چوری شدہ یا جعلی", "hi": "चोरी का या नकली", "bn": "চুরি বা নকল", "fr": "volé ou contrefait"},
    "fraud_suspected": {"ar": "اشتباه احتيال", "en": "suspected fraud", "ur": "فراڈ کا شبہ", "hi": "धोखाधड़ी का संदेह", "bn": "প্রতারণার সন্দেহ", "fr": "fraude suspectée"},
    "misleading_info": {"ar": "معلومات مضللة", "en": "misleading information", "ur": "گمراہ کن معلومات", "hi": "भ्रामक जानकारी", "bn": "বিভ্রান্তিকর তথ্য", "fr": "informations trompeuses"},
    "duplicate_listing": {"ar": "إعلان مكرر", "en": "duplicate listing", "ur": "نقلی اشتہار", "hi": "डुप्लिकेट विज्ञापन", "bn": "ডুপ্লিকেট বিজ্ঞাপন", "fr": "annonce en double"},
    "wrong_category": {"ar": "فئة غير صحيحة", "en": "wrong category", "ur": "غلط زمرہ", "hi": "गलत श्रेणी", "bn": "ভুল বিভাগ", "fr": "mauvaise catégorie"},
    "missing_required_info": {"ar": "معلومات مطلوبة ناقصة", "en": "missing required information", "ur": "ضروری معلومات نامکمل", "hi": "आवश्यक जानकारी अधूरी", "bn": "প্রয়োজনীয় তথ্য অসম্পূর্ণ", "fr": "informations requises manquantes"},
    "contact_info_in_listing": {"ar": "بيانات تواصل داخل الإعلان", "en": "contact details inside the listing", "ur": "اشتہار میں رابطے کی تفصیلات", "hi": "विज्ञापन में संपर्क विवरण", "bn": "বিজ্ঞাপনে যোগাযোগের তথ্য", "fr": "coordonnées dans l'annonce"},
    "price_manipulation": {"ar": "تلاعب بالسعر", "en": "price manipulation", "ur": "قیمت میں ہیرا پھیری", "hi": "कीमत में हेरफेर", "bn": "দাম কারসাজি", "fr": "manipulation du prix"},
    "license_missing": {"ar": "ترخيص مفقود", "en": "missing license", "ur": "لائسنس موجود نہیں", "hi": "लाइसेंस नहीं है", "bn": "লাইসেন্স নেই", "fr": "licence manquante"},
    "spam": {"ar": "محتوى مزعج", "en": "spam", "ur": "اسپام", "hi": "स्पैम", "bn": "স্প্যাম", "fr": "spam"},
    "other": {"ar": "سبب آخر — راجع ملاحظة الإدارة", "en": "another reason — see the admin note", "ur": "کوئی اور وجہ — انتظامی نوٹ دیکھیں", "hi": "कोई अन्य कारण — एडमिन नोट देखें", "bn": "অন্য কারণ — অ্যাডমিন নোট দেখুন", "fr": "autre raison — voir la note admin"},
}

REPORT_STATUS_LABELS = {
    "received": {"ar": "تم الاستلام", "en": "received", "ur": "موصول ہو گئی", "hi": "प्राप्त हुई", "bn": "গৃহীত হয়েছে", "fr": "reçu"},
    "under_review": {"ar": "قيد المراجعة", "en": "under review", "ur": "جائزے میں", "hi": "समीक्षा में", "bn": "পর্যালোচনায়", "fr": "en cours d'examen"},
    "action_taken": {"ar": "تم اتخاذ إجراء", "en": "action taken", "ur": "کارروائی ہو گئی", "hi": "कार्रवाई हुई", "bn": "ব্যবস্থা নেওয়া হয়েছে", "fr": "mesure prise"},
    "no_violation": {"ar": "لا مخالفة", "en": "no violation found", "ur": "کوئی خلاف ورزی نہیں", "hi": "कोई उल्लंघن نہیں", "bn": "কোনো লঙ্ঘন নেই", "fr": "aucune violation"},
    "closed": {"ar": "مغلق", "en": "closed", "ur": "بند", "hi": "बंद", "bn": "বন্ধ", "fr": "fermé"},
}

APPEAL_DECISION_LABELS = {
    "approved": {"ar": "قُبل الاستئناف وأُعيد الإعلان للمراجعة", "en": "appeal approved — listing returned to review", "ur": "اپیل منظور — اشتہار جائزے میں واپس", "hi": "अपील स्वीकृत — विज्ञापन समीक्षा में वापस", "bn": "আপিল গৃহীত — বিজ্ঞাপন পর্যালোচনায় ফিরেছে", "fr": "appel accepté — annonce remise en examen"},
    "denied": {"ar": "رُفض الاستئناف وبقي قرار الرفض", "en": "appeal denied — the rejection stands", "ur": "اپیل مسترد — انکار برقرار", "hi": "अपील अस्वीकृत — अस्वीकृति बरकरار", "bn": "আপিল প্রত্যাখ্যাত — প্রত্যাখ্যান বহাল", "fr": "appel refusé — le refus est maintenu"},
}
