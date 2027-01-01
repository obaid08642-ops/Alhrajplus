#!/usr/bin/env python3
"""Shaary identity token guard (batch 1, Phase 4 S22/S23).

Enforces, exit 1 on any drift:
- Web hex tokens (frontend/src/index.css :root/.dark) equal the brief
  values exactly for the identity core, and shadcn HSL mirrors match.
- Mobile tokens (mobile/src/theme.js colors/darkColors) equal web.
- Contrast floors: black-on-orange, black-on-lime, black-on-notify,
  active-icon primary-strong >=3:1, primary-text >=4.5:1 on bg,
  dark chat bubble off-white on #7A3D12, focus ring >=3:1.
- No legacy sky/navy/gold hex and no gradient() in token files
  (index.css, tailwind.config.js, mobile theme/ThemeContext,
  design_guidelines.json).
- Server theme defaults (workers THEME_DEFAULTS, backend
  seed_data.DEFAULT_THEME) carry identity values + name شاري, and the
  legacy-rejection guard exists in workers + both clients.
- design_guidelines.json name is شاري and its colors match tokens.

Warn-only census: hardcoded identity brand hex outside token files
(should only shrink as batches 2-5 migrate pages). Test files are
excluded: their literals pin the token values asserted against
manifest/workers/seed, they render nothing.

Usage: python3 tools/check_design_tokens.py
"""
from __future__ import annotations

import colorsys
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CSS = ROOT / "frontend" / "src" / "index.css"
MOBILE_THEME = ROOT / "mobile" / "src" / "theme.js"

IDENTITY = {
    ":root": {
        "bg": "#F5F5F7", "surface": "#FFFFFF", "text": "#161616",
        "text-muted": "#5F5F66", "border": "#E5E5EA", "primary": "#FF6A00",
        "primary-tint": "#FFB88A", "on-primary": "#161616",
        "lime": "#C6F432", "on-lime": "#161616", "notify": "#F4544A",
        "on-notify": "#161616", "danger": "#C62828", "success": "#1B7F4B",
        "primary-strong": "#C24E00", "primary-text": "#B34700",
        "category-bg": "#FFF1E6", "bubble-own": "#FFB88A",
        "on-bubble-own": "#161616", "focus-ring": "#C24E00",
        "nav-active": "#C24E00", "on-danger": "#FFFFFF",
        "on-success": "#FFFFFF", "on-warning": "#FFFFFF",
        "on-media": "#FFFFFF", "danger-bg": "#FDECEA",
        "success-bg": "#EAF6EF", "warning-bg": "#FFF4D6",
    },
    ".dark": {
        "bg": "#0F0F10", "surface": "#1C1C1E", "text": "#F5F5F7",
        "text-muted": "#A1A1A8", "border": "#2C2C2E", "primary": "#FF7A1A",
        "primary-tint": "#7A3D12", "on-primary": "#161616",
        "lime": "#C6F432", "on-lime": "#161616", "notify": "#F4544A",
        "on-notify": "#161616", "danger": "#FF6B6B", "success": "#4CC38A",
        "primary-strong": "#FF7A1A", "primary-text": "#FF7A1A",
        "bubble-own": "#7A3D12", "on-bubble-own": "#F5F5F7",
        "focus-ring": "#FF7A1A", "nav-active": "#FF7A1A",
        "on-danger": "#161616", "on-success": "#161616",
        "on-warning": "#161616", "on-media": "#FFFFFF",
        "danger-bg": "#3A1714", "success-bg": "#12301F",
        "warning-bg": "#33270A",
    },
}

SHAD_PAIRS = {
    "background": "bg", "foreground": "text", "card": "surface",
    "card-foreground": "text", "popover": "surface",
    "popover-foreground": "text", "primary-shad": "primary",
    "primary-foreground": "primary-fg", "secondary-shad": "secondary",
    "secondary-foreground": "secondary-fg", "muted": "surface-sunken",
    "muted-foreground": "text-muted", "accent-shad": "accent",
    "accent-foreground": "accent-fg", "destructive": "danger",
    "border-shad": "border", "input": "border", "ring": "focus-ring",
}

# mobile key -> web token
MOBILE_PAIRS = {
    "primary": "primary", "primaryHover": "primary-hover",
    "primaryStrong": "primary-strong", "primaryText": "primary-text",
    "primaryTint": "primary-tint", "categoryBg": "category-bg",
    "primaryFg": "primary-fg", "onPrimary": "on-primary",
    "lime": "lime", "onLime": "on-lime", "notify": "notify",
    "onNotify": "on-notify", "accent": "accent", "info": "info",
    "focusRing": "focus-ring", "bg": "bg", "surface": "surface",
    "surfaceElevated": "surface-elevated", "text": "text",
    "textMuted": "text-muted", "border": "border",
    "success": "success", "danger": "danger", "warning": "warning",
    "navBg": "nav-bg", "navActive": "nav-active",
    "navInactive": "nav-inactive-fg", "secondary": "secondary",
    "bubbleOwn": "bubble-own", "onBubbleOwn": "on-bubble-own",
    "brandOrange": "brand-orange", "brandBlack": "brand-black",
    "onDanger": "on-danger", "onSuccess": "on-success",
    "onWarning": "on-warning", "onMedia": "on-media",
    "brandLime": "brand-lime", "dangerBg": "danger-bg",
    "successBg": "success-bg", "warningBg": "warning-bg",
}

LEGACY_HEX = ["#89CFF0", "#6DAEE0", "#0A1128", "#D4AF37", "#4FB6E6",
              "#2196D9", "#0F1B3A", "#0F1A35", "#151E32", "#6CC2EE",
              "#E8C547", "#0B6FA4"]
TOKEN_FILES = ["frontend/src/index.css", "frontend/tailwind.config.js",
               "mobile/src/theme.js", "design_guidelines.json"]
BRAND_HEX = ["#FF6A00", "#FF7A1A", "#C6F432", "#F4544A"]


def hex_to_hsl(hex_value: str) -> tuple[int, int, int]:
    h = hex_value.lstrip("#")
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    hue, light, sat = colorsys.rgb_to_hls(r, g, b)
    return round(hue * 360), round(sat * 100), round(light * 100)


def luminance(hex_value: str) -> float:
    h = hex_value.lstrip("#")
    channels = []
    for i in (0, 2, 4):
        c = int(h[i:i + 2], 16) / 255
        channels.append(c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4)
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2]


def contrast(a: str, b: str) -> float:
    la, lb = luminance(a), luminance(b)
    return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)


def parse_block(css: str, selector: str) -> dict[str, str]:
    match = re.search(re.escape(selector) + r"\s*\{(.*?)\n    \}", css, re.S)
    if not match:
        raise SystemExit(f"block {selector} not found in {CSS}")
    return dict(re.findall(r"--([\w-]+):\s*([^;]+);", match.group(1)))


def parse_js_object(text: str, name: str) -> dict[str, str]:
    match = re.search(r"export const " + name + r" = \{(.*?)\n\};", text, re.S)
    if not match:
        return {}
    return dict(re.findall(r'^\s*(\w+):\s*"(#[0-9A-Fa-f]{6})",',
                           match.group(1), re.M))


def main() -> int:
    problems: list[str] = []
    css = CSS.read_text(encoding="utf-8")
    blocks = {sel: parse_block(css, sel) for sel in (":root", ".dark")}

    for selector, expected_map in IDENTITY.items():
        tokens = blocks[selector]
        for name, expected in expected_map.items():
            actual = tokens.get(name, "").strip().upper()
            if actual != expected:
                problems.append(
                    f"{selector}: --{name} is {actual or 'missing'}, "
                    f"identity requires {expected}")

    for selector, tokens in blocks.items():
        for hsl_name, hex_name in SHAD_PAIRS.items():
            hex_value = tokens.get(hex_name, "").strip()
            hsl_value = tokens.get(hsl_name, "").strip()
            if not hex_value.startswith("#"):
                problems.append(f"{selector}: --{hex_name} missing/not hex")
                continue
            m = re.fullmatch(r"(\d+)\s+(\d+)%\s+(\d+)%", hsl_value)
            if not m:
                problems.append(f"{selector}: --{hsl_name} missing/not HSL")
                continue
            actual = tuple(int(x) for x in m.groups())
            expected = hex_to_hsl(hex_value)
            if any(abs(a - e) > 1 for a, e in zip(actual, expected)):
                problems.append(
                    f"{selector}: --{hsl_name} {actual} != --{hex_name} "
                    f"({hex_value}) -> {expected}")

    mobile_text = MOBILE_THEME.read_text(encoding="utf-8")
    mobile = {":root": parse_js_object(mobile_text, "colors"),
              ".dark": parse_js_object(mobile_text, "darkColors")}
    for selector, palette in mobile.items():
        tokens = blocks[selector]
        for mobile_key, hex_name in MOBILE_PAIRS.items():
            expected = tokens.get(hex_name, "").strip().upper()
            actual = palette.get(mobile_key, "").upper()
            if actual != expected:
                problems.append(
                    f"mobile {selector}: {mobile_key} is "
                    f"{actual or 'missing'} but web --{hex_name} is {expected}")

    # Contrast floors (WCAG): (fg token, bg token, floor, selector)
    contrast_checks = [
        ("on-primary", "primary", 4.5, ":root"),
        ("on-primary", "primary", 4.5, ".dark"),
        ("on-lime", "lime", 4.5, ":root"),
        ("on-notify", "notify", 4.5, ":root"),
        ("primary-strong", "bg", 3.0, ":root"),
        ("primary-strong", "surface", 3.0, ":root"),
        ("primary-text", "bg", 4.5, ":root"),
        ("primary-text", "surface", 4.5, ":root"),
        ("focus-ring", "bg", 3.0, ":root"),
        ("focus-ring", "surface", 3.0, ":root"),
        ("on-bubble-own", "bubble-own", 4.5, ":root"),
        ("on-bubble-own", "bubble-own", 4.5, ".dark"),
        ("text", "bg", 4.5, ":root"), ("text", "bg", 4.5, ".dark"),
        ("text-muted", "bg", 4.5, ":root"),
        ("text-muted", "bg", 4.5, ".dark"),
        ("danger", "surface", 4.5, ":root"),
        ("success", "surface", 4.5, ":root"),
        ("on-danger", "danger", 4.5, ":root"),
        ("on-danger", "danger", 4.5, ".dark"),
        ("on-success", "success", 4.5, ":root"),
        ("on-success", "success", 4.5, ".dark"),
        ("on-warning", "warning", 4.5, ":root"),
        ("on-warning", "warning", 4.5, ".dark"),
        ("danger", "danger-bg", 4.5, ":root"),
        ("danger", "danger-bg", 4.5, ".dark"),
        ("success", "success-bg", 4.5, ":root"),
        ("success", "success-bg", 4.5, ".dark"),
        ("warning", "warning-bg", 4.5, ":root"),
        ("warning", "warning-bg", 4.5, ".dark"),
        # Always-dark surfaces: on-media-* must stay readable on
        # brand-black in BOTH themes (theme-flipping tokens collapse
        # there; dark on-danger is black-on-black).
        ("on-media", "brand-black", 4.5, ":root"),
        ("on-media", "brand-black", 4.5, ".dark"),
        ("on-media-muted", "brand-black", 4.5, ":root"),
        ("on-media-muted", "brand-black", 4.5, ".dark"),
        ("on-media-accent", "brand-black", 4.5, ":root"),
        ("on-media-accent", "brand-black", 4.5, ".dark"),
        ("on-media-danger", "brand-black", 4.5, ":root"),
        ("on-media-danger", "brand-black", 4.5, ".dark"),
        ("on-media-warning", "brand-black", 4.5, ":root"),
        ("on-media-warning", "brand-black", 4.5, ".dark"),
        ("on-media-success", "brand-black", 4.5, ":root"),
        ("on-media-success", "brand-black", 4.5, ".dark"),
    ]
    ratios = []
    for fg, bg, floor, selector in contrast_checks:
        tokens = blocks[selector]
        ratio = contrast(tokens[fg].strip(), tokens[bg].strip())
        ratios.append(f"{selector} {fg}/{bg} {ratio:.2f}>={floor}")
        if ratio < floor:
            problems.append(
                f"contrast {selector}: {fg} on {bg} is {ratio:.2f}, "
                f"floor {floor}")

    for rel in TOKEN_FILES:
        text = (ROOT / rel).read_text(encoding="utf-8")
        upper = text.upper()
        for legacy in LEGACY_HEX:
            if legacy in upper:
                problems.append(f"{rel}: legacy hex {legacy} present")
        if re.search(r"(linear|radial|conic)-gradient\s*\(", text):
            problems.append(f"{rel}: gradient() present (identity: solid only)")

    # Server defaults + legacy guard presence.
    workers = (ROOT / "workers/src/phase5-admin.ts").read_text(encoding="utf-8")
    seed = (ROOT / "backend/seed_data.py").read_text(encoding="utf-8")
    for label, text in (("workers THEME_DEFAULTS", workers),
                        ("backend DEFAULT_THEME", seed)):
        for needle in ("#FF6A00", "#E65F00", "#161616", "#C6F432",
                       "-apple-system", "system-ui"):
            if needle not in text:
                problems.append(f"{label}: missing identity value {needle}")
        for legacy in ("#89CFF0", "#D4AF37"):
            if legacy in text:
                problems.append(f"{label}: legacy value {legacy} present")
    if "LEGACY_THEME_COLORS" not in workers:
        problems.append("workers: legacy theme guard missing")
    for rel in ("frontend/src/contexts/ThemeContext.js",
                "mobile/src/ThemeContext.js"):
        if "LEGACY_THEME_COLORS" not in (ROOT / rel).read_text(encoding="utf-8"):
            problems.append(f"{rel}: legacy theme guard missing")

    guidelines = json.loads(
        (ROOT / "design_guidelines.json").read_text(encoding="utf-8"))
    if guidelines.get("project_name") != "شاري":
        problems.append("design_guidelines.json: project_name is not شاري")
    for mode, selector in (("light", ":root"), ("dark", ".dark")):
        for name, value in guidelines.get("colors", {}).get(mode, {}).items():
            expected = blocks[selector].get(name, "").strip().upper()
            if str(value).upper() != expected:
                problems.append(
                    f"design_guidelines {mode}.{name}={value} != {expected}")

    for problem in problems:
        print(f"tokens: {problem}")
    print(f"tokens: identity {sum(len(v) for v in IDENTITY.values())} exact, "
          f"shadcn {len(SHAD_PAIRS)}x2, mobile {len(MOBILE_PAIRS)}x2, "
          f"contrast {len(contrast_checks)} checks, "
          f"{len(problems)} problem(s)")
    print("tokens: contrast " + "; ".join(ratios))

    census = 0
    exempt = set(TOKEN_FILES) | {"mobile/src/ThemeContext.js",
                                 "frontend/src/contexts/ThemeContext.js"}
    for base in ("frontend/src", "mobile/src"):
        for path in (ROOT / base).rglob("*"):
            if path.suffix not in (".js", ".jsx", ".css"):
                continue
            if "__tests__" in path.parts:
                continue
            if str(path.relative_to(ROOT)) in exempt:
                continue
            text = path.read_text(encoding="utf-8", errors="ignore").upper()
            census += sum(text.count(h) for h in BRAND_HEX)
    print(f"tokens: {census} hardcoded identity brand-hex occurrence(s) "
          f"outside token files (warn only)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
