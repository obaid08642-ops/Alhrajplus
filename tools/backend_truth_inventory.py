#!/usr/bin/env python3
"""S24 inventory: Python retirement (U-111/U-114), tools (U-104),
claim docs (U-105), data duplication (U-117).

Generates docs/backend-truth/inventory.md from the repo as it stands;
--check fails on drift so counts cannot silently rot. Decisions are
declared here, counts are measured.
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "backend-truth" / "inventory.md"

# Tools that rewrite sources in bulk: manual-only, never CI, run only
# with a clean tree + review of the diff (U-104 destructive guard).
DESTRUCTIVE = {
    "scripts/add_web_i18n_entries.py", "scripts/ensure_tr_import.py",
    "scripts/extract_arabic.py", "scripts/translate_strings.py",
    "scripts/wrap_arabic_with_tr.py", "scripts/wrap_js_calls.py",
    "tools/i18n_mobile.py", "tools/i18n_source.py",
    "tools/split_translations.py", "tools/sync_site_domain.py",
    "tools/sync_static_pages.py", "tools/gen_category_icons.py",
    "tools/generate_brand_assets.py",
}
# Guards wired into the S24 gate set / ready CI workflow.
GUARDS = {
    "tools/check_wiring.py", "tools/route_table_index.py",
    "tools/backend_truth_inventory.py", "tools/check_secrets.py",
    "tools/check_migration_numbers.py", "tools/check_i18n_guard.py",
    "tools/check_design_tokens.py", "tools/check_seo_guard.py",
    "tools/check_speed_budget.py", "tools/check_touch_targets.py",
    "tools/check_a11y_labels.py", "tools/check_deploy_env.py",
    "tools/check_keyword_map.py", "tools/check_llms_txt.py",
}


def classify_tool(rel: str) -> str:
    name = Path(rel).name
    if rel in DESTRUCTIVE:
        return "manual-destructive (clean tree + diff review, never CI)"
    if rel in GUARDS:
        return "guard (S24 gate set / ready CI)"
    # Live/staging probes first: scripts/test_live_*.py are network
    # probes against a named base, not unit tests, despite the
    # test_ prefix (which also makes pytest discovery dangerous;
    # they now refuse to run without an explicit base argument).
    if "smoke" in name or "staging" in name or "live" in name:
        return "staging/live probe (manual, owner environment)"
    if name.startswith("test_"):
        return "guard unit test"
    if name.startswith("check_") or name.startswith("audit_"):
        return "check (manual/CI-ready, not in S24 gate set)"
    if name.startswith(("load_", "bench_")):
        return "load tool (staging only, never production)"
    return "manual utility (documented here, no CI)"


def render() -> str:
    backend = sorted(p.name for p in (ROOT / "backend").glob("*.py"))
    decorators = 0
    by_kind: dict[str, int] = {}
    for p in (ROOT / "backend").glob("*.py"):
        for m in re.finditer(
                r"@(\w+)\.(get|post|put|patch|delete|websocket|api_route)",
                p.read_text(errors="ignore")):
            decorators += 1
            by_kind[m.group(2)] = by_kind.get(m.group(2), 0) + 1
    tools = sorted(
        str(p.relative_to(ROOT))
        for base in ("tools", "scripts")
        for p in (ROOT / base).glob("*.py"))
    docs_md = [p for p in ROOT.rglob("*.md")
               if "node_modules" not in p.parts]
    claim_dirs = {}
    for d in ("docs", "audit_artifacts", "test_reports"):
        claim_dirs[d] = len(list((ROOT / d).rglob("*.md"))) \
            if (ROOT / d).exists() else 0
    root_md = len(list(ROOT.glob("*.md")))
    other_md = len(docs_md) - root_md - sum(claim_dirs.values())

    def md5(rel: str) -> str:
        f = ROOT / rel
        return hashlib.md5(f.read_bytes()).hexdigest()[:8] if f.exists() else "-"

    lines = [
        "# جرد S24 — تقاعد Python وأدوات ووثائق وازدواج (مولّد آليًا)",
        "",
        "التوليد/الفحص: `python3 tools/backend_truth_inventory.py --write|--check`.",
        "",
        "## U-114: فرق مسارات Python",
        "",
        f"- Decorators مقاسة الآن في `backend/*.py`: **{decorators}** "
        f"({', '.join(f'{k}={v}' for k, v in sorted(by_kind.items()))}).",
        "- عقود `workers/contracts/routes.json` التاريخية: **611** "
        "(609 + reveal-contact + market-gap، 2026-12-24).",
        "- الفرق مفسَّر: العقود لقطة 2026-12-24 من server/locations/kyc فقط، "
        "بينما العدّ الحالي يشمل كل وحدات backend/*.py وما أُضيف بعد اللقطة؛ "
        "و`api_route` الواحد يخدم GET+HEAD. اللقطات موسومة تاريخية في "
        "`workers/contracts/README.md` ولا تُقرأ كحقيقة حالية — الحقيقة هي "
        "فهرس Workers U-101.",
        "- أداة ترحيل Mongo→D1 (`workers/tools/migration/migrate.py`): "
        "**لا تُستعمل على إنتاج** قبل تجربة على نسخة غير إنتاج بعدّات وبصمات "
        "(S25/U-066)؛ وجودها لا يعني أن ترحيلًا حدث.",
        "",
        "## U-111: وحدات Python — قرار لكل وحدة",
        "",
        f"الوحدات: {len(backend)}. القرار الموحد: **متقاعدة مع Python/Mongo** — "
        "لا عميل ويب/موبايل عليها (حارس التوصيل U-065 يفحص Workers فقط)، "
        "لا نشر لها (Render/Cloud Run/Firebase معطلة/مؤرشفة)، والكود باقٍ "
        "أرشيفًا مرجعيًا بلا حذف أعمى حتى قرار حذف مالك بعد إثبات حي. "
        "وحدات الأمان (`chat_safety.py`/`chat_blocking.py`) سطح أمان متقاعد: "
        "نظيرها الحي في Workers (chat/content-flags) هو المعتمد، ولا يُعاد "
        "تفعيل Python لأي منها. أي فجوة سلوك تظهر تُبنى في Workers ببندها، "
        "لا بإحياء وحدة Python.",
        "",
        ", ".join(f"`{m}`" for m in backend),
        "",
        "## U-104: أدوات tools/scripts",
        "",
        f"الأدوات: {len(tools)}. كل أداة مصنفة: حارس مربوط، اختبار حارس، "
        "فحص يدوي/جاهز CI، مسبار staging، أداة حمل (staging فقط)، أو "
        "مدمّرة يدوية (شجرة نظيفة + مراجعة diff، أبدًا CI). قوائم سماح "
        "wiring/seo مراجعة في S24: wiring أُعيد بناؤها على Workers "
        "(`tools/wiring_allowlist.json`) والقديمة مؤرشفة.",
        "",
        "| الأداة | التصنيف |",
        "|---|---|",
    ]
    for t in tools:
        lines.append(f"| `{t}` | {classify_tool(t)} |")
    lines += [
        "",
        "## U-105: وثائق ادعاء الإغلاق",
        "",
        f"- ملفات Markdown في الريبو: {len(docs_md)} "
        f"(docs/={claim_dirs['docs']} ملفًا، جذر={root_md}، "
        f"audit_artifacts/={claim_dirs['audit_artifacts']}، "
        f"test_reports/={claim_dirs['test_reports']}، "
        f"أخرى={other_md}).",
        "- القاعدة الحاكمة من S24: **لا وثيقة ادعاء إغلاق/جاهزية قديمة "
        "دليلٌ حالي**. الدليل الحالي الوحيد: بوابات مشغّلة بأرقام على "
        "commit بعينه + فهرس U-101 + حارس توصيل U-065 + سجل البنود عند "
        "المالك. `DEPLOYMENT.md` موسوم منسوخًا في رأسه؛ بقية وثائق "
        "الإغلاق التاريخية تُقرأ كأرشيف بتاريخها لا كحالة. أي ادعاء "
        "DONE جديد بلا بوابة مشغّلة = ادعاء كاذب ممنوع.",
        "",
        "## U-117: ازدواج مصادر البيانات/الترجمة",
        "",
        f"- `data/EG.txt` md5={md5('data/EG.txt')} = "
        f"`backend/data/EG.txt` md5={md5('backend/data/EG.txt')} (نسخة مطابقة).",
        f"- `data/egypt_master.json` md5={md5('data/egypt_master.json')} ≠ "
        f"`backend/data/egypt_master.json` md5={md5('backend/data/egypt_master.json')} "
        "(متباعدان — لا يُعتمد أيٌّ منهما مصدر إنتاج).",
        "- مصدر الحقيقة المعلن: بيانات المواقع/الفئات الحية في D1 "
        "(هجرات/بذور Workers)؛ ملفات data/ وbackend/data أرشيف مصدر "
        "تاريخي، وتراخيص/إسناد OSM/GeoNames بند U-106/S25. ترجمات الويب: "
        "`frontend/src/i18n`؛ الموبايل: `mobile/src/i18n`؛ أي نسخة أخرى "
        "مولّدة أو أرشيف لا تُحرَّر يدويًا.",
        "",
    ]
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    text = render()
    if "--write" in argv:
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(text, encoding="utf-8")
        print(f"wrote {OUT.relative_to(ROOT)}")
        return 0
    if not OUT.exists() or OUT.read_text(encoding="utf-8") != text:
        print("FAIL inventory drift; run --write and review")
        return 1
    print("OK backend-truth inventory")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
