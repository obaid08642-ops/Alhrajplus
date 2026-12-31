#!/usr/bin/env python3
"""Translation quality guard for ur/hi/bn/fr (web canonical table).

Fails on:
* a value identical to English that is not on the allowlist
  (proper nouns, units, brand names and true French cognates are
  legitimately identical; everything else is an untranslated
  English fallback seeded by scripts/add_web_i18n_entries.py's
  old behaviour),
* U+FFFD replacement characters anywhere,
* empty/missing language values,
* placeholder ({...}) sets that differ from the Arabic source,
* Arabic-script fragments inside en/fr/hi/bn values (wrong-language
  leftovers from machine translation; Urdu legitimately uses the
  script). Found 2026-12-31: Hindi values carrying Urdu words and
  Arabic units (كم/كجم/ر.س) inside English/French/Hindi/Bengali.

Usage: python3 tools/audit_translation_quality.py [--report]
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLE = ROOT / "frontend" / "src" / "auto_translations.json"
LANGS = ["ur", "hi", "bn", "fr"]

# Identical-to-English values that are correct as-is, per language.
# "*" applies to every language. Keep this list justified: a new
# entry means "this really is the same word/name in that language".
ALLOW_SAME_AS_EN = {
    "*": {
        "App Store", "AppGallery", "Google Play", "P95 API (ms)",
        "SEO", "د", "م²", "كم", "س", "ر.س", "واتساب",
    },
    # Language autonym: the English value itself is the Urdu name.
    "ur": {"اردو 🇵🇰"},
    "hi": set(),
    "bn": set(),
    # French: place names, cognates spelled identically, and
    # loanwords standard in French product UI.
    "fr": {
        "الإصدار 1.5 — 2026", "إسطنبول صبيحة", "الدار البيضاء",
        "إزعاج / سبام", "خدمة", "طوكيو ناريتا", "طوكيو هانيدا",
        "باريس أورلي", "رسائل (24س)", "نيويورك JFK", "إسلام آباد",
        "شاري", "كوالالمبور", "لوس أنجلوس", "الإشعارات",
        "هونغ كونغ", "آل مكتوم", "أمستردام", "المالديف",
        "بنغلاديش", "سريلانكا", "أنطاليا", "إجراءات", "إسطنبول",
        "الخرطوم", "الفلبين", "باكستان", "بنغالور", "خدمات 🔧",
        "كولومبو", "مانشستر", "الدمام", "الدوحة", "بانكوك",
        "تشيناي", "تورنتو", "جاكرتا", "شنغهاي", "شيكاغو",
        "طرابلس", "كراتشي", "ملبورن", "مومباي", "ميلانو",
        "نيروبي", "واشنطن", "أربيل", "أنقرة", "إزمير", "إيران",
        "الوصف", "باريس", "برلين", "التواصل", "جازان", "رسالة",
        "زيورخ", "سيدني", "صلالة", "عمّان", "عُمان", "فرنسا",
        "كينيا", "لاغوس", "لاهور", "ماليه", "مدريد", "مراكش",
        "ميامي", "ميونخ", "أبها", "بالي", "تبوك", "تونس",
        "دلهي", "روما", "الصور", "صورة", "عادي", "كندا",
        "بلس", "دكا", "عدن", "قطر",
        "الوصف (Meta Description)", "ستوري", "أدمن", "إجراء",
        "حادث", "القائمة", "الحد الأدنى", "المحادثة",
        "عمليات الترويج", "قصص", "خط العرض", "إيقاف مؤقت",
        # True French cognates: Options / Question / Page.
        "خيارات", "سؤال", "صفحة",
        # minute / Tokyo / New York are spelled identically in French.
        "دقيقة", "طوكيو", "نيويورك",
        "اختبار", "خط الطول", "اقتراحات", "الأدمن", "الإجراء",
        "التاريخ", "التطعيم", "الجلسات", "المصدر", "النقاط",
        "جلسة", "خدمات", "مستند", "معرض الأعمال", "ناقل الحركة",
        "نشطة", "الوضع", "المصادر", "عاجل", "المسافة (كم)",
        "✓ الوصف", "صور",
        # Mobile dictionaries: brands/models and words spelled
        # identically in French (Messages, Aviation, Assistant,
        # Installation, Mobile, Table, Villa, Photo...).
        "آيفون", "الرسائل", "الطيران", "المساعد", "ايفون", "بي ام",
        "تركيب", "تويوتا", "جوال", "رسالة...", "سامسونج", "طاولة",
        "عباية", "فيلا", "كامري", "كرولا", "مرسيدس", "موبايل",
        "نيسان", "هوندا", "💬 واتساب", "📷 صورة",
    },
}


ARABIC_SCRIPT = re.compile(r"[\u0600-\u06FF]")
# Keys whose non-Arabic values legitimately keep an Arabic glyph:
# "د" is a one-letter currency/minute abbreviation shown as-is.
ALLOW_ARABIC_SCRIPT = {"د", "اردو 🇵🇰"}  # + Urdu language autonym


def audit(table: dict) -> list[str]:
    problems = []
    for key, entry in table.items():
        if "\ufffd" in key:
            problems.append(f"U+FFFD in source key {key!r}")
        if not isinstance(entry, dict):
            problems.append(f"entry not a language map: {key!r}")
            continue
        placeholders = set(re.findall(r"\{[^}]+\}", key))
        for lang in ["en", *LANGS]:
            value = entry.get(lang)
            if not isinstance(value, str) or not value.strip():
                problems.append(f"{lang} missing/empty: {key!r}")
                continue
            if "\ufffd" in value:
                problems.append(f"U+FFFD in {lang}: {key!r}")
            if set(re.findall(r"\{[^}]+\}", value)) != placeholders:
                problems.append(
                    f"placeholder mismatch {lang}: {key!r}")
            if lang != "ur" and key not in ALLOW_ARABIC_SCRIPT \
                    and ARABIC_SCRIPT.search(value):
                problems.append(
                    f"Arabic script in {lang}: {key!r} -> {value!r}")
        english = entry.get("en")
        for lang in LANGS:
            if entry.get(lang) == english and english \
                    and key not in ALLOW_SAME_AS_EN["*"] \
                    and key not in ALLOW_SAME_AS_EN[lang]:
                problems.append(
                    f"{lang} English fallback: {key!r} -> "
                    f"{english!r}")
    return problems


def audit_mobile() -> list[str]:
    """Mobile per-language dictionaries carry the same fallback risk;
    canonical sync covers shared keys, mobile-only keys are
    checked here against the same allowlist."""
    problems = []
    tables = {}
    for lang in ["en"] + LANGS:
        path = ROOT / "mobile" / "src" / "i18n" / f"{lang}.js"
        src = path.read_text(encoding="utf-8")
        if "\ufffd" in src:
            problems.append(f"U+FFFD in mobile/src/i18n/{lang}.js")
        table = {}
        for line in src.splitlines():
            line = line.strip().rstrip(",")
            if not line.startswith('"'):
                continue
            try:
                table.update(json.loads("{" + line + "}"))
            except Exception:
                continue
        tables[lang] = table
    for lang in ["en", "fr", "hi", "bn"]:
        for key, value in tables[lang].items():
            if key not in ALLOW_ARABIC_SCRIPT \
                    and ARABIC_SCRIPT.search(value):
                problems.append(
                    f"mobile Arabic script in {lang}: {key!r}")
    for key, english in tables["en"].items():
        for lang in LANGS:
            value = tables[lang].get(key)
            if value == english and english \
                    and key not in ALLOW_SAME_AS_EN["*"] \
                    and key not in ALLOW_SAME_AS_EN[lang]:
                problems.append(
                    f"mobile {lang} English fallback: {key!r}")
    return problems

def main() -> int:
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    problems = audit(table) + audit_mobile()
    if "--report" in sys.argv or problems:
        for problem in problems:
            print(problem)
    if problems:
        print(f"translation quality: {len(problems)} problem(s)")
        return 1
    print(f"translation quality OK: {len(table)} keys x "
          f"{len(LANGS)} languages, no English fallbacks / "
          "U+FFFD / placeholder drift.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
