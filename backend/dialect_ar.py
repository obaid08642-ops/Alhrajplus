"""Dynamic Arabic dialect layer — backend mirror of frontend dialect.js.

Canonical UI/notification Arabic is Gulf-leaning; taxonomy labels already
switch per country, but server-rendered Arabic strings did not, so Egypt
saw جوال/سوم/الممشى and the Gulf saw موبايل/فابريكا. Rewrite only rendered
text for lang="ar", keyed by country. Brand name is protected; unknown
country returns the neutral source (never guess a dialect).
"""
import re

GULF_COUNTRIES = ("SA", "AE", "KW", "QA", "BH", "OM")
_EG_PHRASES = [
    ("رقم الجوال", "رقم الموبايل"), ("على السوم", "قابل للتفاوض"),
    ("للسوم", "للتفاوض"), ("الممشى (كم)", "العداد (كم)"),
    ("مشكلة في القير", "مشكلة في الفتيس"),
]
_EG_WORDS = [
    ("جوالات", "موبايلات"), ("جوالك", "موبايلك"), ("الجوال", "الموبايل"),
    ("جوال", "موبايل"), ("الممشى", "العداد"), ("القير", "الفتيس"),
    ("سياكل", "دراجات (عجل)"), ("سيكل", "دراجة (عجلة)"),
    ("دبابات", "موتوسيكلات"), ("دباب", "موتوسيكل"),
    ("وانيت", "بيك أب / ربع نقل"), ("كفرات", "كاوتش"),
    ("تقبيل", "تنازل"), ("استراحة", "شاليه"), ("موتر", "عربية"),
]
_GULF_PHRASES = [("بيانات الموبايل", "بيانات الجوال"),
                 ("رقم الموبايل", "رقم الجوال"),
                 ("دراجة (عجلة)", "سيكل")]
_GULF_WORDS = [
    ("موبايلات", "جوالات"), ("موبايل", "جوال"), ("فابريكا", "وكالة"),
    ("كاوتش", "كفرات"), ("فتيس", "قير"), ("تلاجة", "ثلاجة"),
    ("أسانسير", "مصعد"), ("ميكروباص", "باص"), ("أتوبيس", "باص"),
    ("انتريه", "مجلس"), ("سواقين", "سائقين"), ("صنايعية", "فنيين"),
    ("نقاشة", "دهانات"), ("كسر زيرو", "شبه جديد"),
    ("دلوقتي", "الحين"), ("عايز", "تبغى"), ("علشان", "عشان"),
    ("كده", "كذا"),
]
_PROTECTED = ("الحراج بلس", "Haraj Plus")
_AR = "\u0600-\u06ff"


def _apply(text, phrases, words):
    held = []
    for name in _PROTECTED:
        if name in text:
            held.append(name)
            text = text.replace(name, "\x01%d\x01" % (len(held) - 1))
    for src, dst in phrases:
        text = text.replace(src, dst)
    for src, dst in words:
        text = re.sub(r"(^|[^%s])(و|ف|ب|ل)?%s(?![%s])"
                      % (_AR, re.escape(src), _AR),
                      lambda m: m.group(1) + (m.group(2) or "") + dst, text)
    for i, name in enumerate(held):
        text = text.replace("\x01%d\x01" % i, name)
    return text


def dialectize(text, country):
    if not isinstance(text, str) or not text:
        return text
    cc = str(country or "").upper().strip()
    if cc == "EG":
        return _apply(text, _EG_PHRASES, _EG_WORDS)
    if cc in GULF_COUNTRIES:
        return _apply(text, _GULF_PHRASES, _GULF_WORDS)
    return text
