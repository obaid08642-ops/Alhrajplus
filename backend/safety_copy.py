"""Task B: canonical safety-warning copy (legal wording), one source
for backend payloads; web/mobile components mirror these strings via
their i18n tables (tr()/t() Arabic source + translations).

Core legal position, stated identically everywhere:
the platform is an intermediary connecting the parties only, is not
a party to the sale, does not receive/hold/transfer deal money, and
is not responsible for deals between users; never transfer a
deposit/money to a stranger; pay only at a public meeting after
inspecting the item.
"""
from __future__ import annotations

LANGUAGES = ("ar", "en", "ur", "hi", "bn", "fr")

# Short notice for detail / chat / posting surfaces.
NOTICE = {
    "ar": "تنبيه سلامة: لا تحوّل عربوناً أو أي مبلغ لشخص لا تعرفه أبداً، وادفع فقط عند المقابلة في مكان عام بعد معاينة السلعة. المنصة وسيط لربط الطرفين فقط، وليست طرفاً في البيع ولا تستلم أو تحتفظ بأموال الصفقات ولا تتحمّل مسؤولية الصفقات بين المستخدمين.",
    "en": "Safety notice: never transfer a deposit or any money to a stranger, and pay only at a public meeting after inspecting the item. The platform is only an intermediary connecting the parties; it is not a party to the sale, does not receive or hold deal money, and is not responsible for deals between users.",
    "ur": "حفاظتی نوٹ: کسی اجنبی کو کبھی پیشگی رقم نہ بھیجیں، اور ادائیگی صرف عوامی مقام پر ملاقات اور چیز دیکھنے کے بعد کریں۔ پلیٹ فارم صرف دونوں فریقوں کو ملانے والا واسطہ ہے، فروخت کا فریق نہیں، سودے کی رقم وصول یا محفوظ نہیں کرتا اور صارفین کے سودوں کا ذمہ دار نہیں۔",
    "hi": "सुरक्षा सूचना: किसी अजनबी को कभी अग्रिम राशि न भेजें, और भुगतान केवल सार्वजनिक स्थान पर मिलकर वस्तु देखने के बाद करें। प्लेटफ़ॉर्म केवल दोनों पक्षों को जोड़ने वाला मध्यस्थ है, बिक्री का पक्ष नहीं है, सौदे का पैसा न लेता है न रखता है और उपयोगकर्ताओं के सौदों के लिए ज़िम्मेदार नहीं है।",
    "bn": "নিরাপত্তা নোটিশ: অপরিচিত কাউকে কখনো অগ্রিম টাকা পাঠাবেন না, এবং প্রকাশ্য স্থানে দেখা করে পণ্য দেখার পরই অর্থ দিন। প্ল্যাটফর্ম শুধু দুই পক্ষকে সংযুক্ত করার মাধ্যম, বিক্রির পক্ষ নয়, লেনদেনের টাকা গ্রহণ বা সংরক্ষণ করে না এবং ব্যবহারকারীদের লেনদেনের জন্য দায়ী নয়।",
    "fr": "Avis de sécurité : ne transférez jamais d'acompte ni d'argent à un inconnu, et payez uniquement lors d'une rencontre en lieu public après inspection de l'article. La plateforme est seulement un intermédiaire reliant les parties ; elle n'est pas partie à la vente, ne reçoit ni ne conserve l'argent des transactions et n'est pas responsable des accords entre utilisateurs.",
}

# Full legal paragraph for the safety centre / terms surfaces.
LEGAL = {
    "ar": "دور المنصة وحدود مسؤوليتها: المنصة وسيط إلكتروني لعرض الإعلانات وربط البائعين بالمشترين فقط، وليست طرفاً في أي عملية بيع أو شراء، ولا تستلم ثمن أي سلعة ولا تحتفظ به ولا تحوّله، ولا تقدّم خدمة دفع أو حجز أموال أو ضماناً للصفقات. تتم الصفقة والدفع والتسليم مباشرة بين الطرفين وعلى مسؤوليتهما وحدهما، ولا تتحمّل المنصة مسؤولية أي مبلغ يُحوَّل خارجها أو أي اتفاق يتم بين المستخدمين. لا تحوّل عربوناً أو رسوم شحن أو أي مبلغ لشخص لا تعرفه قبل معاينة السلعة واستلامها، وقابل الطرف الآخر في مكان عام وادفع عند المقابلة فقط.",
    "en": "Role of the platform and limits of its responsibility: the platform is an electronic intermediary that displays listings and connects sellers with buyers only. It is not a party to any sale or purchase, does not receive, hold, or transfer the price of any item, and provides no payment, escrow, or transaction-guarantee service. The deal, payment, and handover take place directly between the parties and at their sole responsibility; the platform is not responsible for any amount transferred outside it or any agreement made between users. Never transfer a deposit, shipping fees, or any amount to a stranger before inspecting and receiving the item; meet in a public place and pay only at the meeting.",
}


def notice_payload(language: str = "ar") -> dict:
    # Fail closed on malformed stored/query language values: a non-string
    # (e.g. a huge JSON int) must not crash str() nor mint a language;
    # real strings keep the existing behaviour ("en-US" -> "en").
    lang = language.strip().lower()[:2] if isinstance(language, str) else "ar"
    if lang not in LANGUAGES:
        lang = "ar"
    return {"code": "intermediary_safety_notice", "language": lang,
            "text": NOTICE[lang], "text_ar": NOTICE["ar"],
            "text_en": NOTICE["en"], "safety_url": "/safety"}
