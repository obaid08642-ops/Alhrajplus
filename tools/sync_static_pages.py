#!/usr/bin/env python3
"""Sync backend STATIC_PAGES from the web legal pages (Phase 7 closure).

The web pages (frontend/src/pages/StaticPages.js) are the legal text of
record; mobile renders GET /api/static-pages/{slug} (?lang=ar|en). Before
this tool the backend copy was a stale 5-line summary, so mobile users
saw different (and partly false) Terms/Privacy than web users, and the
Refunds/Coins page did not exist on mobile at all.

Usage:
    python3 tools/sync_static_pages.py           # rewrite the block
    python3 tools/sync_static_pages.py --check   # fail if out of sync

The generated block lives between the STATIC_PAGES markers in
backend/server.py. Arabic is copied verbatim from the web tr("...")
strings; English comes from frontend/src/auto_translations.json (the
same table the web UI renders), so both platforms show identical text.
About/Contact have no web section arrays; their Arabic mirrors the web
copy and English is composed from the same translation table.

The same pages are also generated into
workers/src/static-pages-content.ts: production mobile traffic hits
the Worker (api.shaary.net), whose seo_static_pages table only ever
held the refunds row, so terms/privacy/safety/about/contact answered
404 and mobile fell back to a one-line summary (privacy-policies
slice, 2027-01-01). The Worker serves this code copy (a longer
country DB row still wins for Arabic) and honours ?lang=en.
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "frontend" / "src" / "pages" / "StaticPages.js"
TABLE = ROOT / "frontend" / "src" / "auto_translations.json"
SERVER = ROOT / "backend" / "server.py"
WORKERS_CONTENT = ROOT / "workers" / "src" / "static-pages-content.ts"
BEGIN = "# --- BEGIN generated STATIC_PAGES (tools/sync_static_pages.py) ---"
END = "# --- END generated STATIC_PAGES ---"

PAGES = {  # slug -> (web component, Arabic title)
    "terms": ("TermsPage", "الشروط والأحكام"),
    "privacy": ("PrivacyPage", "سياسة الخصوصية"),
    "refunds": ("RefundsPage", "سياسة المجانية وعدم الدفع"),
    "safety": ("SafetyPage", "مركز السلامة"),
}
CONTACT_AR = "للاستفسار عن هذه السياسة راسلنا على: contact@shaary.net"


def _tr_strings(text: str) -> list[str]:
    return [json.loads(f'"{m}"')
            for m in re.findall(r'tr\("((?:[^"\\]|\\.)*)"\)', text)]


def _component(text: str, name: str) -> str:
    start = text.index(f"export function {name}()")
    nxt = text.find("\nexport function ", start + 1)
    return text[start:nxt if nxt != -1 else len(text)]


def _page_body(component: str, table: dict, lang: str) -> str:
    strings = _tr_strings(component)
    # Layout: [section heading, section body, ...] pairs inside the
    # sections array, then intro/title/contact strings in the JSX.
    # The sections array is the only place pairs appear in order, so
    # split the component at the array end marker.
    array = component.split("];", 1)[0]
    pairs = _tr_strings(array)
    assert len(pairs) % 2 == 0, "section heading/body pairs unbalanced"
    jsx = component.split("];", 1)[1]
    jsx_strings = _tr_strings(jsx)
    intro = jsx_strings[2] if len(jsx_strings) > 2 else ""

    def render(s: str) -> str:
        if lang == "ar":
            return s
        entry = table.get(s) or {}
        if not entry.get(lang):
            raise SystemExit(f"missing {lang} translation for: {s[:60]}...")
        return entry[lang]

    date_match = re.search(r"آخر تحديث.{0,10}(\d{4}-\d{2}-\d{2})", component)
    updated = date_match.group(1) if date_match else "2026-12-10"
    parts = [render(intro), f"{render('آخر تحديث')}: {updated}"]
    for i in range(0, len(pairs), 2):
        parts.append(f"{render(pairs[i])}\n{render(pairs[i + 1])}")
    parts.append(render(CONTACT_AR.rsplit(": ", 1)[0] + ":")
                 + " contact@shaary.net")
    return "\n\n".join(parts)


def build_pages() -> dict:
    web = WEB.read_text(encoding="utf-8")
    table = json.loads(TABLE.read_text(encoding="utf-8"))
    pages = {}
    for slug, (component, title_ar) in PAGES.items():
        comp = _component(web, component)
        pages[slug] = {
            "title": title_ar,
            "body": _page_body(comp, table, "ar"),
            "title_en": table[title_ar]["en"],
            "body_en": _page_body(comp, table, "en"),
        }
    # About/Contact: Arabic mirrors the web copy; English from the table
    # where the sentence exists there, else a faithful manual rendering.
    def en(s: str) -> str:
        return (table.get(s) or {}).get("en", s)

    about_lines = [
        "شاري هي منصة بيع وشراء عربية حديثة لدول الخليج، مدعومة بالذكاء الاصطناعي لجعل عملية البيع والشراء أسرع وأذكى وأكثر أماناً.",
        "نهدف إلى ربط البائعين والمشترين في الخليج العربي عبر تجربة فاخرة وسلسة، مع ميزات حصرية مثل:",
        "• اقتراح السعر بالذكاء الاصطناعي",
        "• عارض صور احترافي وفيديو",
        "• شات مباشر بكل الوسائط",
        "• خرائط وإعلانات قريبة منك",
        "• 5+ لغات لخدمة كل المقيمين",
        "الإصدار 1.5 — 2026",
    ]
    pages["about"] = {
        "title": "عن شاري",
        "body": "\n\n".join(about_lines[:2]) + "\n" + "\n".join(about_lines[2:]),
        "title_en": en("عن شاري"),
        "body_en": "\n\n".join(en(x) for x in about_lines[:2]) + "\n"
                   + "\n".join("• " + en(x[2:]) for x in about_lines[2:-1])
                   + "\n" + en(about_lines[-1]),
    }
    contact_ar = ("للأعمال والإعلان وطلبات الشراكة:\n\n"
                  "📧 contact@shaary.net\n"
                  "📧 support@shaary.net\n"
                  "🌐 الموقع: shaary.net\n\n"
                  "💬 آلية التواصل: نرد على رسائلكم خلال 24-48 ساعة.")
    contact_en = ("For business, advertising and partnership requests:\n\n"
                  "📧 contact@shaary.net\n"
                  "📧 support@shaary.net\n"
                  "🌐 Website: shaary.net\n\n"
                  "💬 We reply to your messages within 24-48 hours.")
    pages["contact"] = {
        "title": "تواصل معنا", "body": contact_ar,
        "title_en": en("تواصل معنا"), "body_en": contact_en,
    }
    return pages


def render_block(pages: dict) -> str:
    lines = [BEGIN, "STATIC_PAGES = {"]
    for slug in ("terms", "privacy", "refunds", "safety", "about", "contact"):
        page = pages[slug]
        lines.append(f"    {slug!r}: {{")
        for key in ("title", "body", "title_en", "body_en"):
            lines.append(f"        {key!r}: {page[key]!r},")
        lines.append("    },")
    lines.append("}")
    lines.append(END)
    return "\n".join(lines)


def render_workers_ts(pages: dict) -> str:
    payload = {
        slug: {
            "title": pages[slug]["title"],
            "body": pages[slug]["body"],
            "title_en": pages[slug]["title_en"],
            "body_en": pages[slug]["body_en"],
        }
        for slug in ("terms", "privacy", "refunds", "safety",
                     "about", "contact")
    }
    return (
        "// GENERATED by tools/sync_static_pages.py from the web legal\n"
        "// pages (frontend/src/pages/StaticPages.js) — do not edit by\n"
        "// hand; edit the web copy and re-run the sync tool. Arabic is\n"
        "// the legal text of record; English is the same translation\n"
        "// table the web UI renders. Served by GET\n"
        "// /api/static-pages/{slug} in phase7-seo.ts so mobile shows\n"
        "// the complete policy, never a truncated summary.\n"
        "export interface StaticPageContent {\n"
        "  title: string;\n"
        "  body: string;\n"
        "  title_en: string;\n"
        "  body_en: string;\n"
        "}\n"
        "export const STATIC_PAGES_CONTENT: Record<string, "
        "StaticPageContent> = "
        + json.dumps(payload, ensure_ascii=False, indent=2)
        + ";\n"
    )


def main() -> int:
    pages = build_pages()
    workers_ts = render_workers_ts(pages)
    if "--check" in sys.argv:
        current_ts = (WORKERS_CONTENT.read_text(encoding="utf-8")
                      if WORKERS_CONTENT.exists() else "")
        if current_ts != workers_ts:
            print("workers static-pages content out of sync — run "
                  "python3 tools/sync_static_pages.py")
            return 1
    else:
        WORKERS_CONTENT.write_text(workers_ts, encoding="utf-8")
    block = render_block(pages)
    server = SERVER.read_text(encoding="utf-8")
    if BEGIN in server and END in server:
        current = server[server.index(BEGIN):server.index(END) + len(END)]
        if "--check" in sys.argv:
            if current != block:
                print("STATIC_PAGES out of sync — run "
                      "python3 tools/sync_static_pages.py")
                return 1
            print("STATIC_PAGES in sync with web legal pages "
                  f"({len(build_pages())} pages, ar+en)")
            return 0
        SERVER.write_text(server.replace(current, block), encoding="utf-8")
    else:
        # First run: replace the hand-maintained dict (from the
        # STATIC_PAGES assignment to its closing brace at column 0).
        match = re.search(r"^STATIC_PAGES = \{.*?^\}\n", server,
                          flags=re.M | re.S)
        if not match:
            print("STATIC_PAGES block not found in backend/server.py")
            return 1
        if "--check" in sys.argv:
            print("STATIC_PAGES not generated yet — run "
                  "python3 tools/sync_static_pages.py")
            return 1
        SERVER.write_text(server[:match.start()] + block + "\n"
                          + server[match.end():], encoding="utf-8")
    print("STATIC_PAGES regenerated from web legal pages (ar+en, "
          "incl. refunds)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
