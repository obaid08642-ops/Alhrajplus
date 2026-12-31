#!/usr/bin/env python3
"""Touch-target guard (Task C): interactive targets >= 44px.

Standard: Apple HIG 44pt / WCAG 2.5.5 (AAA) 44px; Material asks
48dp, 44 is the floor both platforms accept. Two halves:

- Web: there is no per-component size to scan reliably (Tailwind
  classes compose), so the contract is the coarse-pointer floor in
  frontend/src/index.css -- buttons/role=button/form fields get
  min-height 44px on touch devices, and icon-only buttons get a
  hit-area expansion so absolutely-positioned card buttons reach
  44px without visually overlapping their neighbours. This guard
  fails if that block is removed or shrunk.
- Mobile: resolve each TouchableOpacity/Pressable/TextInput's
  referenced StyleSheet style; an explicit height/minHeight below
  44 is a violation unless hitSlop compensates
  (height + 2*hitSlop >= 44). Styles with no explicit height
  (text + padding) are not flagged -- their height is content-led.
  Icon glyph styles inside a larger touchable are not flagged
  because only styles referenced BY the touchable are resolved.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MIN_TARGET = 44


def _tag_end(s: str, start: int) -> int:
    depth = 0
    i = start
    while i < len(s):
        c = s[i]
        if c == "{":
            depth += 1
        elif c == "}":
            depth -= 1
        elif c == ">" and depth == 0:
            return i
        i += 1
    return len(s) - 1


def _style_dims(s: str) -> dict:
    out = {}
    for m in re.finditer(r"(\w+):\s*\{([^{}]*)\}", s):
        dims = {}
        for key in ("height", "width", "minHeight", "minWidth"):
            mm = re.search(rf"\b{key}:\s*(\d+(?:\.\d+)?)", m.group(2))
            if mm:
                dims[key] = float(mm.group(1))
        if dims:
            out[m.group(1)] = dims
    return out


def _hit_slop(opening: str) -> float:
    m = re.search(r"hitSlop=\{(\d+(?:\.\d+)?)\}", opening)
    if m:
        return float(m.group(1))
    m = re.search(r"hitSlop=\{\{([^}]*)\}\}", opening)
    if m:
        vals = [float(x) for x in re.findall(r":\s*(\d+(?:\.\d+)?)",
                                             m.group(1))]
        return min(vals) if vals else 0.0
    return 0.0


def mobile_violations(root: Path = ROOT) -> list[str]:
    out = []
    files = list((root / "mobile/src").rglob("*.js")) + \
        [root / "mobile/App.js"]
    for f in files:
        if not f.exists():
            continue
        s = f.read_text(errors="ignore")
        styles = _style_dims(s)
        for m in re.finditer(
                r"<(TouchableOpacity|Pressable|TextInput)\b", s):
            opening = s[m.start():_tag_end(s, m.end()) + 1]
            refs = re.findall(r"\b(?:styles|s)\.(\w+)", opening)
            dims = [styles[r] for r in refs if r in styles]
            inline = {k: float(v) for k, v in re.findall(
                r"\b(height|width|minHeight|minWidth):\s*(\d+)", opening)}
            if inline:
                dims.append(inline)
            if not dims:
                continue
            height = max([d.get("minHeight", 0) for d in dims]
                         + [d.get("height", 0) for d in dims])
            if height and height + 2 * _hit_slop(opening) < MIN_TARGET:
                line = s[:m.start()].count("\n") + 1
                out.append(
                    f"{f.relative_to(root)}:{line} {m.group(1)} "
                    f"style={','.join(refs) or 'inline'} "
                    f"height={height:g} hitSlop={_hit_slop(opening):g} "
                    f"< {MIN_TARGET}px touch target")
    return out


def web_violations(root: Path = ROOT) -> list[str]:
    css_path = root / "frontend/src/index.css"
    css = css_path.read_text(errors="ignore") if css_path.exists() else ""
    import re as _re
    problems = []
    if "@media (pointer: coarse)" not in css:
        problems.append("frontend/src/index.css missing coarse-pointer block (@media (pointer: coarse))")
    for prop, label in (("min-height", "min-height floor"),
                        ("min-width", "min-width floor (icon buttons)")):
        vals = [int(v) for v in _re.findall(prop + r":\s*(\d+)px", css)]
        if not vals or max(vals) < 44:
            problems.append(f"frontend/src/index.css missing >=44px {label}")
    return problems


def main() -> int:
    violations = web_violations() + mobile_violations()
    for v in violations:
        print("FAIL", v)
    print(f"touch targets: {len(violations)} violation(s)")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
