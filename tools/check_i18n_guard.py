#!/usr/bin/env python3
"""Fail only on newly-added Arabic UI literals that bypass i18n helpers.

Legacy content is intentionally not reclassified by this guard.  It inspects
added lines in a Git range, so teams can reduce the existing inventory
incrementally without allowing new untranslated UI copy.
"""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys

ARABIC = re.compile(r"[\u0600-\u06ff]")
TRANSLATED = re.compile(r"\b(?:t|tr)\s*\(")
ALLOW = re.compile(r"i18n-(?:data|allow)")
# Only the five generated chunks are exempt, at their exact path: a
# hand-written auto_xx.json (or one under mobile/src) is not a dictionary.
CHUNK_FILE = re.compile(r"^frontend/src/i18n/auto_(?:en|ur|hi|bn|fr)\.json$")
# Same exact-path rule for the mobile per-language dictionaries: only the
# five generated files under mobile/src/i18n/ are exempt, nothing else.
MOBILE_DICTIONARY_FILE = re.compile(r"^mobile/src/i18n/(?:en|ur|hi|bn|fr)\.js$")


# Test fixtures assert on Arabic source copy; they are not shipped UI.
TEST_FILE = re.compile(r"(?:^|/)(?:__tests__/[^/]+\.js|[^/]+\.test\.js)$")
# Exact-path internal design-system showcases (web route is
# /__design-preview with NoIndexSEO): their Arabic is sample data
# demonstrating components, not product copy. A lookalike path is
# not exempt.
DESIGN_PREVIEW_FILE = re.compile(
    r"^(?:frontend/src/pages/DesignPreviewPage\.js"
    r"|mobile/src/components/ui/DesignPreviewScreen\.js)$")


def is_dictionary_file(path: str) -> bool:
    return (
        path.endswith("I18nContext.js")
        or path.endswith("auto_translations.json")
        or bool(CHUNK_FILE.search(path))
        or bool(MOBILE_DICTIONARY_FILE.search(path))
    )


def is_violation(path: str, line: str) -> bool:
    return bool(
        ARABIC.search(line)
        and not is_dictionary_file(path)
        and not TEST_FILE.search(path)
        and not DESIGN_PREVIEW_FILE.search(path)
        and not TRANSLATED.search(line)
        and not ALLOW.search(line)
    )


def added_source_lines(base: str) -> list[tuple[str, int, str]]:
    # `git diff BASE` includes the current worktree, making the rule useful
    # before committing as well as in CI where BASE is the merge baseline.
    root = subprocess.run(["git", "rev-parse", "--show-toplevel"], check=True, text=True, capture_output=True).stdout.strip()
    cmd = ["git", "diff", "--unified=0", base, "--", "frontend/src", "mobile/src"]
    result = subprocess.run(cmd, cwd=root, check=True, text=True, capture_output=True)
    current_file = ""
    current_line = 0
    found: list[tuple[str, int, str]] = []
    for raw in result.stdout.splitlines():
        if raw.startswith("+++ b/"):
            current_file = raw[6:]
            continue
        if raw.startswith("@@"):
            match = re.search(r"\+(\d+)(?:,\d+)?", raw)
            current_line = int(match.group(1)) if match else 0
            continue
        if raw.startswith("+") and not raw.startswith("+++"):
            line = raw[1:]
            if is_violation(current_file, line):
                found.append((current_file, current_line, line.strip()))
            current_line += 1
        elif raw and not raw.startswith("-"):
            current_line += 1
    # `git diff` never shows untracked files, so a brand-new source file
    # full of Arabic literals passed locally (CI catches it only after
    # commit). Scan untracked files under the guarded trees too; in CI
    # there are none, so this is a no-op there.
    untracked = subprocess.run(
        ["git", "ls-files", "--others", "--exclude-standard", "--", "frontend/src", "mobile/src"],
        cwd=root, check=True, text=True, capture_output=True,
    ).stdout.splitlines()
    for rel in untracked:
        try:
            lines = open(os.path.join(root, rel), encoding="utf-8", errors="ignore").read().splitlines()
        except OSError:
            continue
        for number, line in enumerate(lines, 1):
            if is_violation(rel, line):
                found.append((rel, number, line.strip()))
    return found


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default=os.environ.get("I18N_GUARD_BASE", "HEAD"), help="Git revision used as the approved baseline")
    args = parser.parse_args()
    violations = added_source_lines(args.base)
    if not violations:
        print("i18n guard passed: no new untranslated Arabic UI literals.")
        return 0
    print("i18n guard failed. Wrap visible copy in t()/tr(), or add an explicit i18n-data allow comment:")
    for path, line, text in violations:
        print(f"{path}:{line}: {text}")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
