#!/usr/bin/env python3
"""Design-token parity guard.

Audit P1 context: the frontend carries two token systems in
`frontend/src/index.css` — the app's own hex palette (`--primary`,
`--bg`, `--border`, …), used directly by most components, and the shadcn
HSL variables (`--primary-shad`, `--background`, `--border-shad`, …) that
Tailwind utilities compile against. The shadcn block was copied from a
template palette and drifted: e.g. light `--primary-shad` was 13 points
lighter than `--primary`, and `--primary-foreground` contradicted
`--primary-fg` (navy text vs white text on the same blue).

Rule: for every mapped pair below, in both `:root` and `.dark`, the HSL
variable must equal the hex variable converted to HSL (tolerance 1 per
component, for rounding). Unmapped shadcn variables (radius, font stacks,
foregrounds with no custom counterpart) are intentionally excluded.

Phase 6 slice 6A additions:
- Mobile parity: mobile/src/theme.js (light) and the darkColors block in
  mobile/src/ThemeContext.js must equal the web :root/.dark hex tokens for
  every mapped pair below.
- Hardcoded brand-hex census (warn only): brand hex values typed directly
  in web/mobile source instead of tokens. Count is printed so it can only
  shrink visibly; token definition files are exempt. Remaining hits are
  mostly intentional always-dark identity surfaces (admin sidebar, splash).

Usage: python3 tools/check_design_tokens.py   (exit 1 on drift)
"""
from __future__ import annotations

import colorsys
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CSS = ROOT / "frontend" / "src" / "index.css"
MOBILE_THEME = ROOT / "mobile" / "src" / "theme.js"
MOBILE_CONTEXT = ROOT / "mobile" / "src" / "ThemeContext.js"

# mobile theme key -> web hex variable (light :root and dark .dark alike)
MOBILE_PAIRS = {
    "primary": "primary",
    "primaryHover": "primary-hover",
    "primaryFg": "primary-fg",
    "accent": "accent",
    "info": "info",
    "secondary": "secondary",
    "bg": "bg",
    "surface": "surface",
    "surfaceElevated": "surface-elevated",
    "text": "text",
    "textMuted": "text-muted",
    "border": "border",
    "success": "success",
    "warning": "warning",
    "danger": "danger",
    "navBg": "nav-bg",
    "brandNavy": "brand-navy",
    "brandGold": "brand-gold",
    "brandSky": "brand-sky",
}
BRAND_HEX = ["#4FB6E6", "#2196D9", "#D4AF37", "#0A1128"]
TOKEN_FILES = {"frontend/src/index.css", "mobile/src/theme.js",
               "mobile/src/ThemeContext.js"}

# shadcn HSL variable  <-  canonical hex variable
PAIRS = {
    "background": "bg",
    "foreground": "text",
    "card": "surface",
    "card-foreground": "text",
    "popover": "surface",
    "popover-foreground": "text",
    "primary-shad": "primary",
    "primary-foreground": "primary-fg",
    "secondary-shad": "secondary",
    "muted": "surface-elevated",
    "muted-foreground": "text-muted",
    "accent-shad": "accent",
    "destructive": "danger",
    "border-shad": "border",
    "input": "border",
    "ring": "focus-ring",
}


def hex_to_hsl(hex_value: str) -> tuple[int, int, int]:
    h = hex_value.lstrip("#")
    r, g, b = (int(h[i : i + 2], 16) / 255 for i in (0, 2, 4))
    hue, light, sat = colorsys.rgb_to_hls(r, g, b)
    return round(hue * 360), round(sat * 100), round(light * 100)


def parse_block(css: str, selector: str) -> dict[str, str]:
    match = re.search(re.escape(selector) + r"\s*\{(.*?)\n    \}", css, re.S)
    if not match:
        raise SystemExit(f"block {selector} not found in {CSS}")
    return dict(re.findall(r"--([\w-]+):\s*([^;]+);", match.group(1)))


def main() -> int:
    css = CSS.read_text(encoding="utf-8")
    problems: list[str] = []
    for selector in (":root", ".dark"):
        tokens = parse_block(css, selector)
        for hsl_name, hex_name in PAIRS.items():
            hex_value = tokens.get(hex_name, "").strip()
            hsl_value = tokens.get(hsl_name, "").strip()
            if not hex_value.startswith("#"):
                problems.append(f"{selector}: --{hex_name} missing or not hex ({hex_value!r})")
                continue
            m = re.fullmatch(r"(\d+)\s+(\d+)%\s+(\d+)%", hsl_value)
            if not m:
                problems.append(f"{selector}: --{hsl_name} missing or not HSL ({hsl_value!r})")
                continue
            actual = tuple(int(x) for x in m.groups())
            expected = hex_to_hsl(hex_value)
            if any(abs(a - e) > 1 for a, e in zip(actual, expected)):
                problems.append(
                    f"{selector}: --{hsl_name} is {actual} but --{hex_name} "
                    f"({hex_value}) converts to {expected}"
                )
    # Mobile parity: light colors object + darkColors overrides.
    mobile_light = dict(re.findall(
        r'^\s*(\w+):\s*"(#[0-9A-Fa-f]{6})",',
        MOBILE_THEME.read_text(encoding="utf-8"), re.M))
    dark_block = re.search(r"const darkColors = \{(.*?)\n\};",
                           MOBILE_CONTEXT.read_text(encoding="utf-8"), re.S)
    mobile_dark = {**mobile_light, **dict(re.findall(
        r'^\s*(\w+):\s*"(#[0-9A-Fa-f]{6})",',
        dark_block.group(1) if dark_block else "", re.M))}
    for selector, mobile in ((":root", mobile_light), (".dark", mobile_dark)):
        tokens = parse_block(css, selector)
        for mobile_key, hex_name in MOBILE_PAIRS.items():
            expected = tokens.get(hex_name, "").strip().upper()
            actual = mobile.get(mobile_key, "").upper()
            if actual != expected:
                problems.append(
                    f"mobile {selector}: {mobile_key} is {actual or 'missing'} "
                    f"but web --{hex_name} is {expected}")

    for problem in problems:
        print(f"tokens: {problem}")
    print(f"tokens: {len(PAIRS)} mapped pairs x 2 themes, "
          f"{len(MOBILE_PAIRS)} mobile pairs x 2 themes, "
          f"{len(problems)} drift(s)")

    # Warn-only census of hardcoded brand hex outside token definitions.
    census = 0
    for base in ("frontend/src", "mobile/src"):
        for path in (ROOT / base).rglob("*"):
            if path.suffix not in (".js", ".jsx", ".css"):
                continue
            rel = str(path.relative_to(ROOT))
            if rel in TOKEN_FILES:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore").upper()
            census += sum(text.count(h) for h in BRAND_HEX)
    print(f"tokens: {census} hardcoded brand-hex occurrence(s) outside "
          f"token files (warn only; use var(--primary)/colors.* instead)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
