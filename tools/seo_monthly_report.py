#!/usr/bin/env python3
"""SEO S6: dated monthly report (Arabic markdown) from local data only.

S6 acceptance is a *dated report + executed decisions, no thin-page
accumulation*. This generator assembles every number that can be
derived from data already in the repo / exported by the owner, and
says «لا بيانات بعد» (with the exact unblock step) for the rest —
GSC/Bing/CWV-field numbers are never invented, estimated, or carried
over from a previous month.

Sources (auto-discovered under ``data/seo/`` unless overridden):

* Keyword registry — ``backend/keywords.py`` census + validation
  (always available; it is code + evidence file).
* Landing gate — thresholds from ``backend/seo_surfaces.py`` always;
  indexable/thin/empty counts only when a landing inventory export
  exists (``--landing-inventory``, default
  ``data/seo/landing_inventory.json``): a JSON list of
  ``{"url", "page_type", "count", "distinct_sellers"}`` rows exported
  from production. Thin rows become the prune list.
* Speed budget / bundle — ``tools/check_speed_budget.py`` evaluation
  (lab/source signals; field CWV stays owner-blocked until real
  traffic + CrUX/GSC access).
* IndexNow notification log — ``--indexnow-log`` (default
  ``data/seo/indexnow_log.jsonl``): outbox export rows as stored by
  ``backend/seo_submitter.py``.
* Indexing times — ``--events`` (default
  ``data/seo/indexing_events.jsonl``) + the IndexNow log + optional
  ``--access-log`` files, via ``tools/check_indexing_times.py``.
* Crawler reach — ``--crawler-log`` access-log export(s) via
  ``seo_surfaces.summarize_crawler_logs`` (the
  ``tools/check_crawler_logs.py`` output format); absent = owner-side.
* AI citation — latest filled run sheet in
  ``data/seo/citation_runs/*.csv`` scored by
  ``tools/citation_measure.py``; absent/invalid = not run yet.
* Quotas — ``tools/check_seo_quotas.py`` over
  ``data/seo/seo_quotas.json`` (+ usage/IndexNow log when present).
* GSC / Bing Webmaster / field CWV — no local source exists until S0
  (domain + consoles). The report carries the owner export steps and
  empty tables to fill, marked as blocked, not as zeros.

Decisions section: derived only from data present above (thin prune
list, missing retrieval bots, speed failures, quota flags, keyword
candidates still awaiting evidence). «توسيع الفائزين» requires
GSC/citation data; without it the report says so instead of naming
winners. A decision-log table (template) closes the report — S6
acceptance needs the decisions *executed* and logged there.

Usage:
    python3 tools/seo_monthly_report.py [--date YYYY-MM-DD]
        [--out PATH | --stdout] [--json-out PATH]
        [--indexnow-log F] [--events F] [--access-log F ...]
        [--crawler-log F ...] [--landing-inventory F]
        [--citation-sheet F] [--quota-usage F]
    Default out: docs/seo-monthly/SEO-MONTHLY-<date>.md
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import sys
from collections import Counter
from datetime import date, datetime, time, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
sys.path.insert(0, str(ROOT / "tools"))
import seo_surfaces as seo  # noqa: E402
import keywords as kw  # noqa: E402
import check_indexing_times as idx  # noqa: E402
import check_seo_quotas as quotas  # noqa: E402
import check_speed_budget as speed  # noqa: E402
import citation_measure as citation  # noqa: E402

DATA = ROOT / "data" / "seo"
NO_DATA = "لا بيانات بعد"


def _existing(path):
    return Path(path) if path and Path(path).is_file() else None


def _lines(path):
    return Path(path).read_text(encoding="utf-8",
                                 errors="replace").splitlines()


def keyword_section():
    rows = kw.load_registry()
    summary = kw.registry_summary(rows)
    problems, warnings = kw.validate_registry(rows)
    return {"summary": summary, "problems": problems,
            "warnings_count": len(warnings)}


def landing_section(inventory_path):
    thresholds = {pt: {"min_listings": seo.landing_threshold(pt),
                       "min_sellers": seo.landing_min_sellers(pt)}
                  for pt in seo.LANDING_MIN_LISTINGS}
    section = {"thresholds": thresholds, "inventory": None}
    path = _existing(inventory_path)
    if path is None:
        return section
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except ValueError:
        rows = None
    if isinstance(rows, dict):
        rows = rows.get("rows")
    by_state, by_type, thin, problems = Counter(), {}, [], []
    if not isinstance(rows, list):
        # A malformed export is a named problem, never an empty
        # inventory that reads as "no thin pages" (zero-fill).
        problems.append("inventory: not a JSON list (or {rows: [...]})")
        rows = []
    elif not rows:
        problems.append(
            "inventory: empty export — no landing data, not proof "
            "of zero thin pages")
    seen = set()
    for i, row in enumerate(rows):
        if not isinstance(row, dict):
            problems.append(f"row {i}: not an object")
            continue
        page_type = row.get("page_type")
        if page_type not in seo.LANDING_MIN_LISTINGS:
            problems.append(f"row {i}: unknown page_type {page_type!r}")
            continue
        count, sellers = row.get("count"), row.get("distinct_sellers")
        def _bad(value):
            return value is not None and (
                isinstance(value, bool)
                or not isinstance(value, (int, float))
                or value != value or value == float("inf")
                or value < 0 or int(value) != value)
        if _bad(count) or _bad(sellers) or count is None:
            problems.append(
                f"row {i}: count/distinct_sellers must be "
                f"non-negative integers, got {count!r}/{sellers!r}")
            continue
        key = (str(row.get("url") or ""), page_type)
        if key in seen:
            problems.append(f"row {i}: duplicate url+page_type {key}")
            continue
        seen.add(key)
        verdict = seo.landing_gate(
            page_type, int(count),
            int(sellers) if sellers is not None else None)
        by_state[verdict["state"]] += 1
        by_type.setdefault(page_type, Counter())[verdict["state"]] += 1
        if verdict["state"] != "indexable":
            thin.append({"url": row.get("url") or "(no url)",
                         "page_type": page_type,
                         "count": row.get("count"),
                         "state": verdict["state"],
                         "reasons": verdict["reasons"]})
    section["inventory"] = {
        "source": str(path), "rows": len(rows),
        "by_state": dict(by_state),
        "by_type": {k: dict(v) for k, v in sorted(by_type.items())},
        "thin": thin, "problems": problems}
    return section


def citation_section(sheet_path):
    path = _existing(sheet_path)
    if sheet_path and path is None:
        # Explicit sheet missing: never silently substitute the
        # latest run sheet — that reports another month's numbers.
        return {"source": None,
                "input_problem": f"citation sheet not found: {sheet_path}"}
    if path is None:
        runs = sorted((DATA / "citation_runs").glob("*.csv")) \
            if (DATA / "citation_runs").is_dir() else []
        path = runs[-1] if runs else None
    if path is None:
        return {"source": None}
    with open(path, encoding="utf-8", newline="") as fh:
        rows = list(csv.DictReader(fh))
    problems = citation.validate_rows(rows)
    if problems:
        return {"source": str(path), "problems": problems[:20],
                "problems_count": len(problems)}
    return {"source": str(path), "score": citation.score(rows)}


def collect(args, report_date):
    # An explicitly named input that does not exist is an operator
    # error to name in the report — silently falling back to
    # "no data" (or to a default file) hides a typo'd export path.
    input_problems = []
    def _resolve(explicit, default, label):
        if explicit:
            found = _existing(explicit)
            if found is None:
                input_problems.append(f"{label} not found: {explicit}")
            return found
        return _existing(default)
    indexnow_path = _resolve(args.indexnow_log,
                             DATA / "indexnow_log.jsonl",
                             "indexnow log")
    events_path = _resolve(args.events,
                           DATA / "indexing_events.jsonl",
                           "indexing events")
    as_of = datetime.combine(report_date, time.max,
                             tzinfo=timezone.utc)
    events, problems, indexnow_summary = [], [], None
    if events_path:
        loaded, probs = idx.load_events(_lines(events_path),
                                        as_of=as_of)
        events += loaded
        problems += probs
    if indexnow_path:
        loaded, indexnow_summary, probs = idx.load_indexnow_log(
            _lines(indexnow_path), as_of=as_of)
        events += loaded
        problems += probs
    for path in args.access_log or []:
        if not _existing(path):
            input_problems.append(f"access log not found: {path}")
            continue
        loaded, _stats = idx.crawl_events_from_access_log(
            _lines(path), as_of=as_of)
        events += loaded
    crawler = None
    if args.crawler_log:
        lines = []
        for path in args.crawler_log:
            if not _existing(path):
                input_problems.append(f"crawler log not found: {path}")
                continue
            lines += _lines(path)
        if lines:
            crawler = seo.summarize_crawler_logs(lines)
    config, quota_problems = quotas.load_config()
    usage, daily, largest = {}, None, None
    if args.quota_usage:
        if _existing(args.quota_usage):
            usage, probs = quotas.load_usage(_lines(args.quota_usage))
            quota_problems += probs
        else:
            input_problems.append(
                f"quota usage not found: {args.quota_usage}")
    if indexnow_path:
        daily, largest, probs = quotas.usage_from_indexnow(
            _lines(indexnow_path))
        quota_problems += probs
    landing_path = args.landing_inventory or \
        DATA / "landing_inventory.json"
    if args.landing_inventory and not _existing(args.landing_inventory):
        input_problems.append(
            f"landing inventory not found: {args.landing_inventory}")
    citation = citation_section(args.citation_sheet)
    if citation.get("input_problem"):
        input_problems.append(citation["input_problem"])
    return {
        "input_problems": input_problems,
        "date": report_date.isoformat(),
        "keywords": keyword_section(),
        "landing": landing_section(landing_path),
        "speed": speed.evaluate(ROOT),
        "indexnow": ({"source": str(indexnow_path), **indexnow_summary}
                     if indexnow_path else None),
        "indexing": (idx.analyze(events) if events else None),
        "indexing_problems": problems,
        "crawler": crawler,
        "citation": citation,
        "quotas": quotas.evaluate(config, usage=usage,
                                   as_of=report_date,
                                   indexnow_daily=daily,
                                   indexnow_largest_batch=largest),
        "quota_problems": quota_problems,
    }


def _cell(value):
    # Exported URLs/names must not break (or inject rows into) the
    # markdown tables.
    return str(value).replace("|", "\\|").replace("\n", " ") \
        .replace("\r", " ")


def _table(headers, rows):
    lines = ["| " + " | ".join(headers) + " |",
             "|" + "---|" * len(headers)]
    lines += ["| " + " | ".join(_cell(c) for c in row) + " |"
              for row in rows]
    return lines


def decisions(data):
    """Only decisions the present data can actually support."""
    out = []
    inv = data["landing"]["inventory"]
    if inv and not inv["rows"]:
        out.append("قرار التقليم معلّق: جرد الهبوط فارغ/غير صالح — "
                   "الفراغ ليس دليل غياب الرقيق.")
    elif inv and inv["thin"]:
        out.append(f"تقليم/إخفاء {len(inv['thin'])} صفحة هبوط رقيقة/"
                   "فارغة من الفهرسة (القائمة في قسم بوابة الهبوط) — "
                   "لا تراكم صفحات رقيقة.")
    elif inv:
        out.append("لا صفحات هبوط رقيقة في الجرد الحالي — لا تقليم.")
    else:
        out.append("قرار التقليم معلّق: لا جرد هبوط إنتاجي بعد "
                   "(يُصدَّر بعد S0/النشر) — لا يُدّعى غياب الرقيق.")
    if data["crawler"] and data["crawler"]["retrieval_missing"]:
        out.append("زواحف استرجاع لم تصل أصلًا: "
                   + ", ".join(data["crawler"]["retrieval_missing"])
                   + " — فحص WAF/robots قبل أي توسع محتوى.")
    if data["speed"]["failures"]:
        out.append("إصلاح تراجع السرعة: "
                   + ", ".join(f["check"]
                               for f in data["speed"]["failures"]) + ".")
    flagged = [name for name, e in data["quotas"]["providers"].items()
               if e["status"] != "ok"]
    if flagged:
        out.append("حصص تحتاج تحققًا/مراقبة: " + ", ".join(flagged)
                   + " (التفاصيل في قسم الحصص).")
    cand = data["keywords"]["summary"]["by_status"].get("candidate", 0)
    if cand:
        out.append(f"تحديث الكلمات/العناقيد: {cand} مرشحًا بلا دليل "
                   "منشور بعد — لا نشر بلا دليل (قاعدة S2)؛ الأولوية "
                   "لعناقيد SA/EG عند توفر دليل بحث حقيقي.")
    measurable = any(
        stats for entry in (data["indexing"] or {}).get(
            "engines", {}).values()
        for key, stats in entry.items()
        if key.endswith(("_to_crawl", "_to_index")) and stats)
    if data["citation"].get("score") or measurable:
        out.append("توسيع الفائزين يُبنى على أرقام الاستشهاد/الفهرسة "
                   "أعلاه فقط؛ ما لا رقم له لا يُوسَّع.")
    else:
        out.append("لا قرار «توسيع فائزين» هذا الشهر: لا بيانات "
                   "GSC/استشهاد بعد — التوسع بلا قياس تخمين.")
    return out


def render(data):
    d = data["date"]
    L = [f"# تقرير SEO الشهري — {d}", "",
         "> S6 تحسين مستمر: كل رقم هنا مصدره ملف/كود مذكور بجانبه؛ "
         f"ما لا مصدر له مكتوب «{NO_DATA}» مع خطوة فتحه، لا صفرًا "
         "ولا تقديرًا.", ""]
    L += [f"> ⚠ مشكلة مدخلات: {p}" for p in
          data.get("input_problems") or []]
    if data.get("input_problems"):
        L += [""]
    # Keywords
    kwd = data["keywords"]
    s = kwd["summary"]
    L += ["## 1) سجل الكلمات والعناقيد (من الكود وملف الأدلة)", "",
          f"- إجمالي الصفوف: {s['rows']} · حسب الحالة: "
          f"{s['by_status']} · حسب الدليل: {s['by_evidence_class']}",
          f"- حسب الدولة: {s['by_country']}",
          f"- مشاكل تحقق: {len(kwd['problems'])} · تحذيرات "
          f"(تصادم مرشحين): {kwd['warnings_count']}"]
    L += [f"  - مشكلة: {p}" for p in kwd["problems"][:10]]
    L += ["", "## 2) بوابة صفحات الهبوط (منع تراكم الرقيق)", ""]
    L += _table(["نوع الصفحة", "حد الإعلانات", "حد البائعين"],
                [[pt, v["min_listings"], v["min_sellers"]]
                 for pt, v in data["landing"]["thresholds"].items()])
    inv = data["landing"]["inventory"]
    if inv is None:
        L += ["", f"- جرد الإنتاج: {NO_DATA} — يُصدَّر "
              "`data/seo/landing_inventory.json` من الإنتاج بعد "
              "S0/النشر، وعندها تُحسب القابلة للفهرسة/الرقيقة/"
              "الفارغة وتخرج قائمة التقليم تلقائيًا."]
    else:
        L += ["", f"- مصدر الجرد: `{inv['source']}` · صفوف: "
              f"{inv['rows']} · حسب الحالة: {inv['by_state']}",
              f"- حسب النوع: {inv['by_type']}"]
        if inv["thin"]:
            L += ["", "### قائمة التقليم (رقيق/فارغ — تُخفى من "
                  "الفهرسة أو تُدمج)", ""]
            L += _table(["الرابط", "النوع", "العدد", "الحالة",
                         "الأسباب"],
                        [[t["url"], t["page_type"], t["count"],
                          t["state"], "; ".join(t["reasons"])]
                         for t in inv["thin"]])
        L += [f"- مشكلة جرد: {p}" for p in inv["problems"]]
    # Speed / CWV
    sp = data["speed"]
    bundle = sp["measured"].get("bundle")
    L += ["", "## 3) السرعة وCWV", ""]
    if bundle:
        L += [f"- حزمة (lab، من البناء الحالي): entry JS gzip "
              f"{bundle['entry_js_gzip_kb']}KB / سقف "
              f"{sp['budgets']['entry_js_gzip_kb_max']}KB · إجمالي JS "
              f"gzip {bundle['total_js_gzip_kb']}KB / سقف "
              f"{sp['budgets']['total_js_gzip_kb_max']}KB · chunks "
              f"{bundle['chunk_count']}"]
    else:
        L += [f"- حزمة: {NO_DATA} (لا بناء إنتاجي محلي) — "
              "`frontend/build` غائب."]
    L += [f"- صور lazy: {sp['measured']['images']['img_lazy_pct']}% · "
          f"أبعاد: {sp['measured']['images']['img_dimensions_pct']}% · "
          f"خطوط: {sp['measured']['head']['font_family_count']} "
          f"عائلات/{sp['measured']['head']['font_weight_count']} وزنًا",
          f"- فشل ميزانية: {sp['failures'] or 'لا شيء'} · تخطيات: "
          f"{sp['skipped'] or 'لا شيء'}",
          f"- CWV ميداني (CrUX/GSC لكل قالب/دولة واتجاهه): {NO_DATA} "
          "— يحتاج حركة حقيقية + وصول GSC بعد S0؛ أرقام lab أعلاه "
          "ليست بديلًا ميدانيًا."]
    # IndexNow + indexing times
    L += ["", "## 4) الإشعارات وزمن الفهرسة (من سجلاتنا)", ""]
    if data["indexnow"] and data["indexnow"]["rows"]:
        n = data["indexnow"]
        L += [f"- IndexNow (`{n['source']}`): صفوف {n['rows']} · "
              f"حسب الحالة {n['by_status']} · حسب المحفز "
              f"{n['by_trigger']} · روابط {n['urls']} · سُلّم "
              f"{n['delivered_urls']}"]
    else:
        L += [f"- سجل IndexNow: {NO_DATA} — يُصدَّر outbox الإنتاج "
              "إلى `data/seo/indexnow_log.jsonl` (صف لكل حدث كما في "
              "`backend/seo_submitter.py`)."]
    indexing = data["indexing"]
    if not indexing or not indexing["engines"]:
        L += [f"- زمن نشر→إشعار→زحف لكل محرك: {NO_DATA} — يحتاج "
              "`data/seo/indexing_events.jsonl` و/أو سجل وصول "
              "(الصيغة في `tools/check_indexing_times.py`). النطاقات "
              "المرجعية في الخطة لا تُعرض هنا كأرقامنا."]
    else:
        L += [f"- مسارات: شوهد {indexing['paths_seen']} · نُشر "
              f"{indexing['published_paths']} · أُشعر "
              f"{indexing['notified_paths']} · بلا نشر "
              f"{indexing['paths_without_publish']}", ""]
        rows = []
        for engine, entry in indexing["engines"].items():
            for key in ("publish_to_crawl", "notify_to_crawl",
                        "publish_to_index"):
                stats = entry.get(key)
                if stats:
                    rows.append([engine, key, stats["n"],
                                 stats["median_hours"],
                                 stats["p90_hours"],
                                 stats["within"].get("24h"),
                                 entry["published_not_crawled"]])
        L += _table(["المحرك", "الفاصل", "n", "وسيط (ساعة)",
                     "p90 (ساعة)", "خلال 24h %", "منشور لم يُزحف"],
                    rows or [["—", NO_DATA, "—", "—", "—", "—", "—"]])
        L += [f"- شذوذ توقيت: {a}" for a in indexing["anomalies"]]
    L += [f"- مشكلة سجل: {p}" for p in data["indexing_problems"]]
    # Crawler reach
    L += ["", "## 5) وصول الزواحف (سجل وصول المالك)", ""]
    if data["crawler"] is None:
        L += [f"- {NO_DATA} — السجلات عند الاستضافة/CDN؛ يُصدَّر سجل "
              "وصول ويُمرَّر `--crawler-log` (أو يُفحص مباشرة: "
              "`python3 tools/check_crawler_logs.py access.log`)."]
    else:
        c = data["crawler"]
        L += [f"- أسطر: {c['total_lines']} (قُبل {c['parsed_lines']}) · "
              f"استرجاع وصل: {c['retrieval_seen']} · لم يصل: "
              f"{c['retrieval_missing']}",
              f"- تدريب خدم محتوى 200 رغم ai-train=no: "
              f"{c['training_served_200'] or 'لا شيء'}"]
        L += _table(["البوت", "الفئة", "ضربات", "مسارات فريدة",
                     "أول ظهور", "آخر ظهور"],
                    [[bot, e["class"], e["hits"], e["unique_paths"],
                      e["first_seen"], e["last_seen"]]
                     for bot, e in sorted(c["bots"].items())])
    # Citation
    L += ["", "## 6) استشهاد AI", ""]
    cit = data["citation"]
    if cit.get("score"):
        h = cit["score"]["headline"]
        L += [f"- مصدر: `{cit['source']}` · صفوف "
              f"{cit['score']['rows']} · مُستشهد {h['cited']}/"
              f"{h['asked_with_surface']} ({h['cited_pct']}%) · مستوى "
              f"إعلان {h['listing_pct']}% · هبوط {h['landing_pct']}% · "
              f"ذكر علامة فقط {h['brand_only']} · متوسط أول موضع "
              f"{h['mean_first_position']}"]
    elif cit.get("source"):
        L += [f"- ورقة `{cit['source']}` غير صالحة للتسجيل: "
              f"{cit['problems_count']} مشكلة (أولها: "
              f"{cit['problems'][0] if cit['problems'] else '—'}) — "
              "لا تُحسب أرقام من ورقة ناقصة."]
    else:
        L += [f"- {NO_DATA} — لم يُشغَّل قياس الاستشهاد بعد (النطاق/"
              "الاسم S0 غير محسوم؛ خط الأساس يُقاس أول شهر بعد "
              "S0+S1 حيًّا ومفهرسًا، انظر docs/SEO-S4-CITATION-AR.md)."]
    # GSC / Bing
    L += ["", "## 7) GSC وBing Webmaster", "",
          f"- {NO_DATA} (محجوب بالمالك/S0): لا نطاق نهائي ولا وصول "
          "وحدات تحكم بعد. عند الفتح يُصدَّر شهريًا: الاستعلامات/"
          "الصفحات (نقرات، ظهور، CTR، موضع) + تغطية الفهرسة + "
          "CWV الميداني، وتُملأ الجداول التالية من التصدير نفسه لا "
          "من الذاكرة.", ""]
    L += _table(["المصدر", "نقرات", "ظهور", "CTR", "متوسط موضع",
                 "صفحات مفهرسة"],
                [["Google (GSC)", "—", "—", "—", "—", "—"],
                 ["Bing (Webmaster)", "—", "—", "—", "—", "—"]])
    # Quotas
    L += ["", "## 8) حصص Bing/Yandex/Indexing API", ""]
    L += _table(["المزود", "الحالة", "الحد/الفترة", "آخر تحقق",
                 "أقصى استخدام مرصود", "أين يُتحقق"],
                [[name, e["status"],
                  (f"{e['limit']}/{e['period']}"
                   if e["limit"] is not None
                   else f"غير متحقق/{e['period']}"),
                  e["verified_on"] or "—",
                  (f"{e['observed_max']} ({e['usage_pct']}%)"
                   if e["observed_max"] is not None else NO_DATA),
                  e["verify_where"] or "—"]
                 for name, e in data["quotas"]["providers"].items()])
    L += [f"- مشكلة حصص: {p}" for p in data["quota_problems"]]
    # Decisions + log
    L += ["", "## 9) قرارات هذا الشهر (من البيانات أعلاه فقط)", ""]
    L += [f"{i}. {text}" for i, text in enumerate(decisions(data), 1)]
    L += ["", "## 10) سجل القرارات المنفذة (قالب — يُملأ عند التنفيذ)",
          "",
          "> قبول S6 الدوري = تقرير مؤرخ + قرارات منفذة. كل قرار "
          "أعلاه يُسجَّل هنا بتاريخ تنفيذه ودليله؛ القرار غير المنفذ "
          "يبقى مفتوحًا في تقرير الشهر التالي.", ""]
    L += _table(["التاريخ", "القرار", "البيانات المستند إليها",
                 "التنفيذ (PR/رابط/إجراء)", "الحالة"],
                [["—", "—", "—", "—", "مفتوح"]])
    L += ["", "## 11) محجوب بالمالك (لا يُخترع له رقم)", "",
          "- S0: الاسم/النطاق النهائي + حسابات GSC/Bing/Yandex + "
          "القياس — يفتح الأقسام 4–8 بأرقام حقيقية.",
          "- تصدير دوري من الإنتاج: IndexNow outbox، جرد الهبوط، "
          "سجل الوصول، أحداث النشر (الصيغ في أدوات S6).", ""]
    return "\n".join(L)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(
        description="dated Arabic SEO monthly report from local data")
    parser.add_argument("--date", default=date.today().isoformat())
    parser.add_argument("--out", help="output markdown path")
    parser.add_argument("--stdout", action="store_true")
    parser.add_argument("--json-out", help="also write collected data JSON")
    parser.add_argument("--indexnow-log")
    parser.add_argument("--events")
    parser.add_argument("--access-log", action="append", default=[])
    parser.add_argument("--crawler-log", action="append", default=[])
    parser.add_argument("--landing-inventory")
    parser.add_argument("--citation-sheet")
    parser.add_argument("--quota-usage")
    args = parser.parse_args(argv)
    try:
        report_date = date.fromisoformat(args.date)
    except ValueError:
        parser.error("--date must be YYYY-MM-DD")
    if report_date > date.today():
        parser.error("--date cannot be in the future — a monthly "
                     "report measures the past, it does not pre-date "
                     "its numbers")
    data = collect(args, report_date)
    text = render(data)
    if args.json_out:
        Path(args.json_out).write_text(
            json.dumps(data, ensure_ascii=False, indent=2, default=str),
            encoding="utf-8")
    if args.stdout:
        print(text)
        return 0
    out = Path(args.out) if args.out else \
        ROOT / "docs" / "seo-monthly" / f"SEO-MONTHLY-{args.date}.md"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(text, encoding="utf-8")
    print(f"wrote {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
