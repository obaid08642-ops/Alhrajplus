#!/usr/bin/env python3
"""ASO metadata gate: store field limits + honesty rules.

Validates mobile/store-metadata.json against Apple App Store / Google
Play limits and the direct-classifieds model (no payments, escrow,
shipping or guarantee may be promised in store copy). Name/domain are
owner-deferred; this only checks the code-side metadata file.
Exit 1 with one line per violation.
"""
import json
import pathlib
import sys

LIMITS = {"name": 30, "subtitle": 30, "promotional_text": 170,
          "short_description": 80, "full_description": 4000}
# i18n-data: Arabic below is forbidden-phrase data, not UI copy.
FORBIDDEN = ["escrow", "ضمان الشراء", "دفع آمن", "شحن مجاني", "secure payment",
             "buyer protection", "money-back"]
PLACEHOLDERS = ["REPLACE", "TODO", "example.com", "lorem"]


def main(path: str) -> int:
    data = json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    errors = []
    locales = data.get("locales") or {}
    for lang in data.get("supported_languages", []):
        if lang not in locales:
            errors.append(f"{lang}: missing locale")
    for lang, loc in locales.items():
        for field, limit in LIMITS.items():
            value = loc.get(field, "")
            if field in ("name", "short_description", "full_description") and not value:
                errors.append(f"{lang}.{field}: empty")
            if len(value) > limit:
                errors.append(f"{lang}.{field}: {len(value)} > {limit}")
        kw = ",".join(loc.get("keywords", []))
        if not kw:
            errors.append(f"{lang}.keywords: empty")
        if len(kw) > 100:  # Apple keyword field, commas included
            errors.append(f"{lang}.keywords: {len(kw)} > 100")
        blob = " ".join(str(loc.get(f, "")) for f in LIMITS)
        for bad in FORBIDDEN + PLACEHOLDERS:
            if bad.lower() in blob.lower():
                errors.append(f"{lang}: forbidden/placeholder text {bad!r}")
    for e in errors:
        print(e)
    print(f"aso-metadata: {'FAIL' if errors else 'OK'} ({len(locales)} locales)")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1] if len(sys.argv) > 1 else "mobile/store-metadata.json"))
