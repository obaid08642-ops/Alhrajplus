#!/usr/bin/env python3
"""Generate docs/DIALECT-NATIVE-REVIEW-AR.md — every dialect
override in the product, listed for native-speaker review.

Sources (single source of truth, read live from the code):
* backend/taxonomy.py AR_COUNTRY_OVERRIDES (per-country labels)
* backend/taxonomy.py SEARCH_SYNONYMS_AR (search synonyms)
* backend/taxonomy.py _DETAIL_GROUP_TITLE_DIALECT (section titles)

The pack is generated, never hand-edited: a reviewer marks the
verdict column in their copy; accepted corrections land in
taxonomy.py and this file is regenerated. ``--check`` fails when
the committed pack drifts from the code, so no override can ship
unlisted.

Usage: python3 tools/gen_dialect_review_pack.py [--check]
"""
from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
import taxonomy as tx  # noqa: E402

OUT = ROOT / "docs" / "DIALECT-NATIVE-REVIEW-AR.md"
COUNTRY_NAMES = {
    "EG": "مصر", "SA": "السعودية", "KW": "الكويت", "AE": "الإمارات",
    "QA": "قطر", "BH": "البحرين", "OM": "عُمان",
}


def _generic_label(address: str) -> str:
    nodes = tx._resolve_override_targets(address)
    labels = {(n.get("labels") or {}).get("ar", "") for n in nodes}
    labels.discard("")
    return " / ".join(sorted(labels)) or "—"


def render() -> str:
    overrides = tx.AR_COUNTRY_OVERRIDES
    synonyms = tx.SEARCH_SYNONYMS_AR
    detail = tx._DETAIL_GROUP_TITLE_DIALECT
    rows = sum(len(v) for v in overrides.values())
    per_country = Counter(
        cc for v in overrides.values() for cc in v)
    lines = [
        "# حزمة مراجعة اللهجات للناطقين الأصليين — Alhrajplus",
        "",
        "> مولّدة آليًا من الكود (`tools/gen_dialect_review_pack.py`) —",
        "> لا تُحرَّر يدويًا. المراجع الناطق الأصلي يعلّم عمود الحكم",
        "> في نسخته؛ التصحيحات المقبولة تدخل `backend/taxonomy.py`",
        "> ثم تُعاد توليد هذه الحزمة. `--check` يفشل عند أي انحراف،",
        "> فلا يخرج تجاوز لهجي غير مدرج هنا.",
        "",
        "## كيف تُراجَع",
        "",
        "لكل صف: هل الكلمة هي ما يقوله أهل الدولة فعلًا عند الشراء",
        "والبيع؟ الحكم: «صحيح» / «الأصح: …» / «غير مستخدم». انتبه",
        "خصوصًا للكلمات ذات المعنى المختلف بين الدول (مثال: سيكل",
        "دراجة هوائية في الخليج ودراجة نارية عند البعض، مقابل",
        "دراجة (عجلة) في مصر)، ولأي كلمة قد تُفهم بمعنى مسيء أو",
        "مضحك محليًا. المرادفات البحثية لا تظهر للمستخدم؛ يكفي أن",
        "تكون كلمات بحث حقيقية.",
        "",
        "## الحصر",
        "",
        f"- تجاوزات تسمية حسب الدولة: {len(overrides)} عنوانًا، "
        f"{rows} صف دولة "
        f"({ '، '.join(f'{COUNTRY_NAMES.get(cc, cc)} {n}' for cc, n in sorted(per_country.items())) }).",
        f"- مرادفات بحث عربية: {len(synonyms)} عنوانًا، "
        f"{sum(len(v) for v in synonyms.values())} مرادفًا.",
        f"- عناوين أقسام تفصيلية باللهجة: {len(detail)} مجموعات، "
        f"{sum(len(v) for v in detail.values())} صف دولة.",
        "",
        "## ١) تجاوزات التسمية حسب الدولة",
        "",
        "| العنوان | التسمية العامة | الدولة | التسمية باللهجة | حكم الناطق الأصلي |",
        "|---|---|---|---|---|",
    ]
    for address in sorted(overrides):
        generic = _generic_label(address)
        for cc in sorted(overrides[address]):
            lines.append(
                f"| `{address}` | {generic} | "
                f"{COUNTRY_NAMES.get(cc, cc)} ({cc}) | "
                f"{overrides[address][cc]} |  |")
    lines += [
        "",
        "## ٢) مرادفات البحث العربية",
        "",
        "| العنوان | التسمية العامة | المرادفات | حكم الناطق الأصلي |",
        "|---|---|---|---|",
    ]
    for address in sorted(synonyms):
        lines.append(
            f"| `{address}` | {_generic_label(address)} | "
            f"{'، '.join(synonyms[address])} |  |")
    lines += [
        "",
        "## ٣) عناوين الأقسام التفصيلية باللهجة",
        "",
        "| الفئة / القسم | الدولة | العنوان باللهجة | حكم الناطق الأصلي |",
        "|---|---|---|---|",
    ]
    for (category, group) in sorted(detail):
        for cc in sorted(detail[(category, group)]):
            lines.append(
                f"| `{category}` / `{group}` | "
                f"{COUNTRY_NAMES.get(cc, cc)} ({cc}) | "
                f"{detail[(category, group)][cc]} |  |")
    lines += [
        "",
        "## ما لا تغطيه هذه الحزمة",
        "",
        "- ترجمات ur/hi/bn/fr: مدققة آليًا ضد البدائل الإنجليزية",
        "  وU+FFFD (`tools/audit_translation_quality.py`)، ومراجعتها",
        "  البشرية بند مالك منفصل.",
        "- أسماء المدن والأحياء: بيانات مواقع، لا لهجات واجهة.",
        "",
    ]
    return "\n".join(lines)


def main() -> int:
    text = render()
    if "--check" in sys.argv:
        current = OUT.read_text(encoding="utf-8") \
            if OUT.exists() else ""
        if current != text:
            print("dialect review pack drifted from taxonomy.py — "
                  "regenerate: python3 "
                  "tools/gen_dialect_review_pack.py")
            return 1
        print("dialect review pack in sync with taxonomy.py")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} "
          f"({len(text.splitlines())} lines)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
