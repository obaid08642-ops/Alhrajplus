#!/usr/bin/env python3
"""Accessibility-label guard (batch-4 remainder).

Fails when:
- a mobile TouchableOpacity/Pressable has no visible <Text> child
  and no accessibilityLabel (icon-only controls are invisible to
  screen readers), or
- a web input/select/textarea has no aria-label/aria-labelledby,
  is not wrapped in a <label>, and has no id matched by an htmlFor.

Text-bearing touchables and label-wrapped fields already expose an
accessible name, so they pass. The one allowlisted case renders its
text through a variable the static scan cannot see.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]

# (file, snippet) -> why the accessible name exists despite the scan
ALLOWLIST = {
    ("mobile/src/screens/WorkflowScreens.js", "{card}"):
        "support-ticket card body is a JSX variable containing <Text>",
}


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


def mobile_violations() -> list[str]:
    out = []
    files = list((ROOT / "mobile/src").rglob("*.js")) + [ROOT / "mobile/App.js"]
    for f in files:
        s = f.read_text(errors="ignore")
        for m in re.finditer(r"<(TouchableOpacity|Pressable)\b", s):
            end = _tag_end(s, m.end())
            opening = s[m.start():end + 1]
            if opening.rstrip().endswith("/>"):
                continue
            close = s.find(f"</{m.group(1)}>", end)
            body = s[end:close] if close > 0 else ""
            if "accessibilityLabel" in opening:
                continue
            if "<Text" in body or re.search(r"\{t\(|\{tr\(", body):
                continue
            rel = str(f.relative_to(ROOT))
            if any(rel == af and snippet in body
                   for (af, snippet) in ALLOWLIST):
                continue
            line = s[:m.start()].count("\n") + 1
            out.append(f"{rel}:{line} icon-only touchable without "
                       f"accessibilityLabel")
    return out


def html_for_values(s: str) -> set[str]:
    """Ids named by htmlFor, quoted (htmlFor="x"), template
    (htmlFor={`x-${y}`}) or bare expression (htmlFor={x}). The quoted
    form was previously never captured, so correctly labelled fields
    were flagged."""
    out = set()
    for m in re.finditer(
            r'htmlFor=(?:"([^"]+)"|\{`([^`]+)`\}|\{([^}]+)\})', s):
        out.add(next(g for g in m.groups() if g is not None).strip())
    return out


def is_test_file(path: str) -> bool:
    return "/__tests__/" in path or path.endswith(".test.js")


def in_comment_line(s: str, pos: int) -> bool:
    """True when the match sits on a // or block-comment line, e.g. a
    comment mentioning a <select> element."""
    line_start = s.rfind("\n", 0, pos) + 1
    prefix = s[line_start:pos].lstrip()
    return prefix.startswith("//") or prefix.startswith("*")


def web_violations() -> list[str]:
    out = []
    for f in (ROOT / "frontend/src").rglob("*.js"):
        if is_test_file(str(f.relative_to(ROOT))):
            continue
        s = f.read_text(errors="ignore")
        fors = html_for_values(s)
        for m in re.finditer(r"<(input|select|textarea)\b", s):
            if in_comment_line(s, m.start()):
                continue
            end = _tag_end(s, m.end())
            tag = s[m.start():end + 1]
            if "aria-label" in tag or "aria-labelledby" in tag:
                continue
            if re.search(r'type="(hidden|checkbox|radio|file)"', tag):
                continue
            idm = re.search(r'id=\{`([^`]+)`\}|id="([^"]+)"', tag)
            if idm:
                value = idm.group(1) or idm.group(2)
                if any(value.split("${")[0] in x for x in fors):
                    continue
            before = s[max(0, m.start() - 1500):m.start()]
            if before.rfind("<label") > before.rfind("</label>"):
                continue
            line = s[:m.start()].count("\n") + 1
            out.append(f"{f.relative_to(ROOT)}:{line} form field "
                       f"without an accessible name")
    return out


def main() -> int:
    violations = mobile_violations() + web_violations()
    for v in violations:
        print("FAIL", v)
    print(f"a11y labels: {len(violations)} violation(s)")
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
