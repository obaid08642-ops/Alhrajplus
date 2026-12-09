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

Usage: python3 tools/check_design_tokens.py   (exit 1 on drift)
"""
from __future__ import annotations

import colorsys
import re
import sys
from pathlib import Path

CSS = Path(__file__).resolve().parents[1] / "frontend" / "src" / "index.css"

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
    for problem in problems:
        print(f"tokens: {problem}")
    print(f"tokens: {len(PAIRS)} mapped pairs x 2 themes, {len(problems)} drift(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
