#!/usr/bin/env python3
"""Design-consistency ratchet (proactive design audit 2026-12-31).

Why this exists: the identity tokens are unified (check_design_
tokens.py passes, colours are tokenised almost everywhere), yet the
owner still sees an inconsistent design. The audit denominators
explain it -- screens hand-roll what the shared system already
defines:

- web: 853 <button> in 125 files vs 17 uses of ui/Button; 70/853
  carried a hover: class; text-xs/sm/base (Tailwind default scale,
  not the 11/13/15 brief scale) x2189; off-token rounded-* x1666;
  font-black x337; 116 files import lucide directly (280 distinct
  icons) vs 19 through ui/Icon.
- mobile: 750 TouchableOpacity vs 3 ui/Button; off-scale fontSize
  x435; off-token borderRadius x115; off-scale icon size x138;
  fontWeight 800/900 x563; 59 files import lucide directly.

Fixing all of that is a visual migration that needs owner approval
per surface, so this guard does two things instead:

1. Structural: the systemic state layer added 2026-12-31 must not
   be removed (hover/disabled/pressed/placeholder tokens and rules,
   primitive disabled+pressed states, icon-name parity web/mobile,
   palette-driven mobile stack header, shadow tokens instead of
   the 60%-black media overlay used as a shadow colour).
2. Ratchet: the hand-rolled counts above are baselines. They may
   shrink as surfaces migrate; any increase fails. Lower a baseline
   in the same commit that migrates a surface.

Usage: python3 tools/check_design_consistency.py
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# Baselines measured on origin/main f0bcf198 (#726) + the systemic
# fixes in this slice. Ratchet only: never raise these.
BASELINES = {
    "web_buttons_no_hover": 691,      # JSX-aware scan 2027-01-02: naive regex said 817 (tag truncated at =>); true count 691/912, baseline ratcheted down from 780
    # 2026-12-31 rebind: tailwind.config.js maps xs/sm/base/lg/xl/2xl
    # to the owner scale 12/14/16/20/20/26 (2027-01-01 bigger type) and the rounded scale to
    # the identity radius set, so the old class-name counts (2189 /
    # 1578) now resolve on-token. These two metrics therefore count
    # only what still resolves off-scale: display text-3xl+ and
    # arbitrary text-[Npx]/rounded-[Npx] outside the token sets.
    # structural() asserts the config bindings so the rebind cannot
    # silently revert while the counts stay low.
    "web_text_offscale": 24,          # text-3xl+ display sizes
    "web_rounded_offtoken": 0,        # arbitrary rounded-[Npx] off-set
    "web_font_black": 194,            # was 337; small text -> bold
    "web_lucide_direct_files": 69,    # was 116; 47 files via ui/Icon
    "web_glow_shadow": 0,             # shadow-[var(--primary|accent)]
    "web_shadow_token_opacity": 0,    # shadow-<token>/NN: Tailwind emits no rule
    "web_bg_black_overlay": 0,        # bg-black/50|60 vs --overlay
    "web_emoji_code": 25,             # outside i18n dictionaries
    "mob_fontsize_offscale": 40,      # not 12/14/16/20/26 (hero >26 ok; owner scale 2027-01-01)
    "mob_radius_offtoken": 115,       # not 12/16/20/22/24/28/32/999
    "mob_icon_offscale": 36,         # not 16/18/20/22/26/30/32/36/40/44/48
    "mob_weight_800_900": 312,  # was 563; <=15px -> 700 (-1 guard fix)
    "mob_touchable_opacity": 717,  # -9 guard fix: new surfaces on Pressable
    "mob_lucide_direct_files": 59,
}

MOBILE_FONT_OFF = {11, 13, 15, 17, 18, 19, 21, 22, 23, 24, 25}
MOBILE_RADIUS_OFF = {4, 6, 8, 9, 10, 14, 15, 18, 21}
MOBILE_ICON_OFF = {10, 11, 12, 13, 14, 15, 17, 19, 21, 23, 24, 25, 27, 28, 29, 31, 34}


def _load(root: Path, base: str) -> dict[Path, str]:
    out = {}
    for p in (root / base).rglob("*"):
        if (p.is_file() and p.suffix in (".js", ".jsx")
                and "test" not in p.name and "__tests__" not in str(p)):
            out[p] = p.read_text(errors="ignore")
    return out


def _button_opening_tags(text: str) -> list[str]:
    """Full <button ...> opening tags, JSX-aware.

    A naive <button[^>]*> regex truncates the tag at the first '>'
    inside an attribute expression -- onClick={() => ...} is the
    common case -- so a hover: class later in the same tag was
    invisible and the no-hover count was inflated by ~127 (817
    reported vs 690 real on the post-#755 tree). Scan instead with
    brace depth and quote tracking; a '>' only ends the tag at
    depth 0 outside quotes. Template literals are treated as
    quotes, so ${...} inside className cannot end the tag either.
    """
    tags: list[str] = []
    i = 0
    while True:
        m = re.search(r"<button\b", text[i:])
        if not m:
            return tags
        start = i + m.start()
        j = start + len("<button")
        depth = 0
        quote = ""
        while j < len(text):
            c = text[j]
            if quote:
                if c == quote and text[j - 1] != "\\":
                    quote = ""
            elif c in "\"'`":
                quote = c
            elif c == "{":
                depth += 1
            elif c == "}":
                depth -= 1
            elif c == ">" and depth == 0:
                break
            j += 1
        tags.append(text[start:j + 1])
        i = j + 1


def metrics(root: Path = ROOT) -> dict[str, int]:
    web = _load(root, "frontend/src")
    mob = _load(root, "mobile/src")
    wt = "\n".join(web.values())
    mt = "\n".join(mob.values())
    buttons = [tag for t in web.values()
               for tag in _button_opening_tags(t)]
    return {
        "web_buttons_no_hover":
            sum(1 for b in buttons if "hover:" not in b),
        "web_text_offscale":
            len(re.findall(r"\btext-(?:3xl|4xl|5xl|6xl|7xl)\b", wt))
            + sum(1 for v in re.findall(r"text-\[(\d+)px\]", wt)
                  if int(v) not in (12, 14, 16, 20, 26)),
        "web_rounded_offtoken":
            sum(1 for v in
                re.findall(r"rounded(?:-[a-z]{1,2})?-\[(\d+)px\]", wt)
                if int(v) not in (12, 16, 20, 22, 24, 28, 32, 999)),
        "web_font_black": len(re.findall(r"\bfont-black\b", wt)),
        "web_lucide_direct_files":
            sum(1 for t in web.values() if 'from "lucide-react"' in t),
        "web_glow_shadow":
            len(re.findall(r"shadow-\[var\(--(?:primary|accent)\)\]", wt)),
        "web_shadow_token_opacity":
            len(re.findall(
                r"shadow-(?:card|raised|sheet|dialog)/\d+", wt)),
        "web_bg_black_overlay": len(re.findall(r"\bbg-black/", wt)),
        "web_emoji_code": sum(
            len(re.findall(r"[\U0001F300-\U0001FAFF]", t))
            for p, t in web.items() if "i18n" not in str(p)),
        "mob_fontsize_offscale": sum(
            1 for v in re.findall(r"fontSize:\s*(\d+)", mt)
            if int(v) in MOBILE_FONT_OFF),
        "mob_radius_offtoken": sum(
            1 for v in re.findall(r"borderRadius:\s*(\d+)", mt)
            if int(v) in MOBILE_RADIUS_OFF),
        "mob_icon_offscale": sum(
            1 for v in re.findall(r"size=\{(\d+)\}", mt)
            if int(v) in MOBILE_ICON_OFF),
        "mob_weight_800_900":
            len(re.findall(r"fontWeight:\s*[\"'](?:800|900)[\"']", mt)),
        "mob_touchable_opacity":
            len(re.findall(r"<TouchableOpacity\b", mt)),
        "mob_lucide_direct_files":
            sum(1 for t in mob.values() if "lucide-react-native" in t),
    }


def _icon_names(text: str) -> set[str]:
    m = re.search(r"const ICONS = \{(.*?)\n\};", text, re.S)
    if not m:
        return set()
    return set(re.findall(r"(\w+):", m.group(1)))


def structural(root: Path = ROOT) -> list[str]:
    problems: list[str] = []

    def read(rel: str) -> str:
        p = root / rel
        return p.read_text(errors="ignore") if p.exists() else ""

    css = read("frontend/src/index.css")
    for needle, label in [
        ("--state-disabled-opacity", "disabled-opacity token"),
        ("--state-pressed-opacity", "pressed-opacity token"),
        ("--shadow-card", "shadow-card token"),
        ("--shadow-sheet", "shadow-sheet token"),
        ("--icon-md", "icon-size token"),
        ("@media (hover: hover) and (pointer: fine)", "hover-capable rule"),
        (':where(button:disabled, [aria-disabled="true"])',
         "consistent disabled rule"),
        (":not(:disabled):not([aria-disabled=\"true\"]):active",
         "disabled buttons must not take the press transform"),
        ("::placeholder", "placeholder token colour"),
        (".shaary-btn[data-variant=\"primary\"]", "primitive hover fill"),
        ("@keyframes shaary-spin", "single spinner keyframes"),
        ("forced-colors: active", "forced-colors focus ring"),
    ]:
        if needle not in css:
            problems.append(f"frontend/src/index.css missing {label}")
    # Var-opacity classes (bg-[var(--x)]/NN etc.) get NO Tailwind
    # rule; each distinct class used in web src must carry an
    # explicit color-mix rule in index.css or it renders nothing.
    web = _load(root, "frontend/src")
    used = set()
    for t in web.values():
        for m in re.finditer(
                r"((?:[a-z-]+:)*)(?:bg|border|ring|text)"
                r"-\[var\(--[a-z0-9-]+\)\]/\d+", t):
            used.add(m.group(0))
    for cls in sorted(used):
        sel = "." + (cls.replace(":", "\\:").replace("[", "\\[")
                     .replace("]", "\\]").replace("(", "\\(")
                     .replace(")", "\\)").replace("/", "\\/"))
        if sel not in css:
            problems.append(
                f"var-opacity class {cls} has no color-mix rule "
                "in frontend/src/index.css (Tailwind emits none)")
    # State/shadow tokens must exist in BOTH themes.
    for token in ("--state-disabled-opacity", "--shadow-card",
                  "--shadow-dialog"):
        if css.count(token + ":") < 2:
            problems.append(
                f"frontend/src/index.css {token} not defined for "
                "both :root and .dark")

    web_prim = read("frontend/src/components/ui/primitives.js")
    for needle, label in [
        ("shaary-btn", "Button hover class"),
        ("shaary-chip", "Chip hover class"),
        ("useId", "field ids must not derive from label text"),
        ("aria-describedby", "field error/hint association"),
        ("BUTTON_SIZES", "button size scale"),
    ]:
        if needle not in web_prim:
            problems.append(f"web ui/primitives missing {label}")
    if "<style>" in web_prim:
        problems.append(
            "web ui/primitives injects a per-instance <style> again")

    tw = read("frontend/tailwind.config.js")
    for needle, label in [
        ("xs: ['12px'", "text-xs rebound to 12px label"),
        ("sm: ['14px'", "text-sm rebound to 14px small"),
        ("base: ['16px'", "text-base rebound to 16px body"),
        ("lg: ['20px'", "text-lg rebound to 20px h2"),
        ("'2xl': ['26px'", "text-2xl rebound to 26px h1"),
        ("DEFAULT: '12px'", "bare rounded rebound to 12px"),
        ("'2xl': '20px'", "rounded-2xl rebound to card radius"),
        ("'3xl': '28px'", "rounded-3xl rebound to sheet radius"),
        ("full: '999px'", "rounded-full rebound to pill"),
    ]:
        if needle not in tw:
            problems.append(f"frontend/tailwind.config.js missing {label}")

    mob_theme = read("mobile/src/theme.js")
    for needle, label in [
        ("typeScale", "mobile type scale"),
        ("iconSize", "mobile icon scale"),
        ("disabledOpacity", "mobile disabled state token"),
        ("pressedOpacity", "mobile pressed state token"),
    ]:
        if needle not in mob_theme:
            problems.append(f"mobile theme missing {label}")

    mob_prim = read("mobile/src/components/ui/primitives.js")
    if mob_prim.count("pressed") < 5:
        problems.append(
            "mobile ui/primitives lost pressed states "
            "(Button/Chip/Tabs/Select/Header)")
    if "stateTokens.disabledOpacity" not in mob_prim:
        problems.append("mobile ui/primitives lost disabled state token")

    # Icon-name parity: same names, same glyphs, both platforms.
    web_icons = _icon_names(read("frontend/src/components/ui/Icon.js"))
    mob_icons = _icon_names(read("mobile/src/components/ui/Icon.js"))
    if web_icons != mob_icons:
        problems.append(
            "ui/Icon name parity broken: "
            f"web-only={sorted(web_icons - mob_icons)} "
            f"mobile-only={sorted(mob_icons - web_icons)}")

    # Shared surfaces must not use the 60%-black media overlay as a
    # shadow colour (it read as a heavy black halo on every card).
    for rel in ("frontend/src/components/ui/feedback.js",
                "frontend/src/components/ui/ListingCard.js",
                "frontend/src/components/ui/primitives.js"):
        if "var(--media-overlay)" in read(rel) and "boxShadow" in read(rel):
            for line in read(rel).splitlines():
                if "boxShadow" in line and "media-overlay" in line:
                    problems.append(
                        f"{rel} uses --media-overlay as shadow colour")

    # Mobile stack header must follow the palette (it was hard-wired
    # to light tokens: white bar in dark mode on every stack screen)
    # and the tint must be navActive, not raw primary (2.87:1).
    app = read("mobile/App.js")
    if "palette.navActive" not in app or "palette.surface" not in app:
        problems.append(
            "mobile/App.js stack header not palette-driven")
    if "colors.surface" in app or "headerTintColor: colors.primary" in app:
        problems.append(
            "mobile/App.js stack header regressed to static light tokens")
    for hex_value in ("#FEF3C7", "#92400E"):
        if hex_value in app:
            problems.append(
                f"mobile/App.js hand hex {hex_value} back "
                "(use warning tokens)")
    return problems


def main() -> int:
    problems = structural()
    current = metrics()
    for key, baseline in BASELINES.items():
        value = current.get(key, 0)
        status = "ok" if value <= baseline else "OVER"
        print(f"consistency {key}: {value} <= baseline {baseline} {status}")
        if value > baseline:
            problems.append(
                f"{key} grew {baseline} -> {value}; migrate through "
                "the shared primitives/tokens instead of hand-rolling, "
                "or lower another baseline in the same commit")
    for problem in problems:
        print("FAIL", problem)
    print(f"design consistency: {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
