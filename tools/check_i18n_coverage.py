#!/usr/bin/env python3
"""Fail when a tr()/t() key used in web or mobile source is missing from
its dictionary (such keys silently fall back to Arabic in every other
language), when a canonical entry lacks a language, or when a translation
drops/adds a {placeholder} relative to its Arabic source key.

Companion to check_i18n_guard.py, which only inspects newly added lines.
Arabic is the source language (the key itself), so the five dictionary
languages are en/ur/hi/bn/fr.
"""
import glob
import json
import re
import sys

LANGS = ["en", "ur", "hi", "bn", "fr"]
ARABIC = re.compile(r"[\u0600-\u06ff]")
CALL = re.compile(r"""\b(?:tr|t|_)\(\s*(["'])((?:\\.|(?!\1).)*?)\1""")
PLACEHOLDER = re.compile(r"\{(\w+)\}")


def used_keys(patterns):
    used = {}
    for pattern in patterns:
        for f in glob.glob(pattern, recursive=True):
            if "__tests__" in f or f.endswith(".test.js") or "/i18n/" in f:
                continue
            if f.endswith("I18nContext.js"):
                continue
            for m in CALL.finditer(open(f, encoding="utf-8", errors="ignore").read()):
                key = m.group(2).strip()
                if key and ARABIC.search(key):
                    used.setdefault(key, f)
    return used


def mobile_dictionary(lang):
    body = open(f"mobile/src/i18n/{lang}.js", encoding="utf-8").read()
    entries = {}
    for line in body.splitlines():
        line = line.strip().rstrip(",")
        if line.startswith('"'):
            try:
                entries.update(json.loads("{" + line + "}"))
            except Exception:
                pass
    return entries


def main():
    problems = []
    table = json.load(open("frontend/src/auto_translations.json", encoding="utf-8"))

    # Canonical table: every entry complete, placeholders preserved.
    for key, entry in table.items():
        for lang in LANGS:
            value = entry.get(lang) if isinstance(entry, dict) else None
            if not value:
                problems.append(f"canonical {key!r} missing {lang}")
            elif set(PLACEHOLDER.findall(key)) != set(PLACEHOLDER.findall(value)):
                problems.append(f"canonical {key!r} {lang} placeholder mismatch: {value!r}")

    web_used = used_keys(["frontend/src/**/*.js"])
    for key, f in sorted(web_used.items()):
        if key not in table:
            problems.append(f"web key missing from table: {key!r} (first used in {f})")

    mobile_used = used_keys(["mobile/App.js", "mobile/src/**/*.js"])
    dictionaries = {lang: mobile_dictionary(lang) for lang in LANGS}
    for key, f in sorted(mobile_used.items()):
        for lang in LANGS:
            if key not in dictionaries[lang]:
                problems.append(f"mobile key missing from {lang}: {key!r} (first used in {f})")
    for lang in LANGS:
        for key, value in dictionaries[lang].items():
            if set(PLACEHOLDER.findall(key)) != set(PLACEHOLDER.findall(value)):
                problems.append(f"mobile {lang} placeholder mismatch: {key!r} -> {value!r}")

    if problems:
        print(f"i18n coverage: {len(problems)} problem(s):")
        for problem in problems[:200]:
            print(f"  {problem}")
        return 1
    print(
        f"i18n coverage OK: {len(web_used)} web keys, {len(mobile_used)} mobile keys, "
        f"{len(table)} canonical entries x {len(LANGS)} languages, placeholders preserved."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
