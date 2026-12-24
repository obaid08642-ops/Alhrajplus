#!/usr/bin/env python3
"""Fail when a tr("...") key used in the web source is missing from the
canonical translation table (such keys silently fall back to Arabic in
every other language). Companion to check_i18n_guard.py, which only
inspects newly added lines."""
import json, re, glob, sys

table = json.load(open("frontend/src/auto_translations.json"))
used = {}
for f in glob.glob("frontend/src/**/*.js", recursive=True):
    if "auto_translations" in f or "__tests__" in f:
        continue
    for m in re.finditer(r'\btr\("([^"]+)"\)', open(f).read()):
        used.setdefault(m.group(1).strip(), f)
missing = {k: f for k, f in used.items() if k and k not in table}
if missing:
    print(f"i18n coverage: {len(missing)} used key(s) missing from the table:")
    for k, f in sorted(missing.items()):
        print(f"  {k!r}  (first used in {f})")
    sys.exit(1)
print(f"i18n coverage OK: {len(used)} used keys, all present in the table.")
