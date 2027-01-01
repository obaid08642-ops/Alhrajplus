#!/usr/bin/env python3
"""Fail if a real-looking secret value is committed in tracked files.

Scans `git ls-files` (or paths given as arguments) for:
  - PEM private-key blocks with a real base64 body
  - high-confidence provider token shapes (GitHub/AWS/Google/Slack/
    Stripe/OpenAI-style/Resend/Telegram/SendGrid/npm/GitLab), in any
    file including code -- a real token pasted into a fixture is
    still a leak, and these shapes have no synthetic lookalikes here
  - assignments to *_PRIVATE_KEY / *_SECRET / *_TOKEN / *_PASSWORD
    names carrying a long literal value

Placeholders (..., xxx, example, <...>, ${...}, env lookups) are not
flagged. Findings print file:line and the rule only — never the value.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

PEM = re.compile(
    r"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----(?:\\n|\s)*"
    r"([A-Za-z0-9+/=\\n\s]{40,}?)"
    r"(?:\\n|\s)*-----END (?:[A-Z ]+ )?PRIVATE KEY-----"
)
ASSIGN = re.compile(
    r"\b([A-Z][A-Z0-9_]*(?:PRIVATE_KEY|_SECRET|_TOKEN|_PASSWORD|_API_KEY))\b"
    r"\s*[:=]\s*[\"']?([^\s\"'`,;]{20,})"
)
PLACEHOLDER = re.compile(
    r"(\.\.\.|xxx|example|changeme|your[-_]|placeholder|redacted|"
    r"^<|^\$\{|process\.env|os\.environ|getenv|^\*+$|^-+$)",
    re.IGNORECASE,
)
SKIP_SUFFIXES = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".pdf", ".zip",
    ".gz", ".woff", ".woff2", ".ttf", ".otf", ".mp4", ".lock",
}
SKIP_NAMES = {"package-lock.json", "yarn.lock", "pnpm-lock.yaml"}


CONFIG_SUFFIXES = {".md", ".yaml", ".yml", ".toml", ".txt", ".sh", ".env"}

# Provider token shapes: prefix + length make false positives on
# ordinary identifiers/prose negligible. Values are never printed.
TOKEN_SHAPES = [
    ("github-token", re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b")),
    ("aws-access-key-id", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("google-api-key", re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b")),
    ("slack-token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    ("stripe-key", re.compile(r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b")),
    ("openai-style-key", re.compile(r"\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b")),
    ("resend-key", re.compile(r"\bre_[A-Za-z0-9]{20,}\b")),
    ("telegram-bot-token", re.compile(r"\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b")),
    ("sendgrid-key", re.compile(r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b")),
    ("npm-token", re.compile(r"\bnpm_[A-Za-z0-9]{30,}\b")),
    ("gitlab-token", re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b")),
]


def findings_in_text(text: str, path: str = "") -> list[tuple[int, str]]:
    out: list[tuple[int, str]] = []
    for m in PEM.finditer(text) if "PRIVATE KEY-----" in text else []:
        body = re.sub(r"[^A-Za-z0-9+/=]", "", m.group(1))
        if len(body) >= 40 and not PLACEHOLDER.search(body):
            out.append((text.count("\n", 0, m.start()) + 1, "pem-private-key"))
    for rule, shape in TOKEN_SHAPES:
        for m in shape.finditer(text):
            if PLACEHOLDER.search(m.group(0)):
                continue
            out.append((text.count("\n", 0, m.start()) + 1, rule))
    # Assignment rule applies to docs/config, where a literal value is a
    # leak; code/test fixtures use synthetic values by design. PEM and
    # provider-token rules above apply everywhere.
    suffix = Path(path).suffix.lower()
    if path and suffix not in CONFIG_SUFFIXES and not Path(path).name.startswith(".env"):
        return out
    for i, line in enumerate(text.splitlines(), 1):
        if not any(k in line for k in ("PRIVATE_KEY", "_SECRET", "_TOKEN", "_PASSWORD", "_API_KEY")):
            continue
        for m in ASSIGN.finditer(line):
            value = m.group(2)
            if PLACEHOLDER.search(value):
                continue
            # Secret-manager references, not values: NAME=NAME:latest, $$VAR
            if value.endswith(":latest") or "$" in value:
                continue
            # Shell env expansion ${NAME:?...} is a reference, not a value.
            if "${" + m.group(1) in line:
                continue
            # A PEM header as the value is covered by the PEM rule.
            if value.startswith("-----BEGIN"):
                continue
            out.append((i, f"secret-assignment:{m.group(1)}"))
    return out


def tracked_files(root: Path) -> list[Path]:
    try:
        names = subprocess.run(
            ["git", "ls-files"], cwd=root, capture_output=True,
            text=True, timeout=60, check=True,
        ).stdout.splitlines()
    except Exception:
        names = [str(p.relative_to(root)) for p in root.rglob("*") if p.is_file()]
    return [root / n for n in names]


def main(argv: list[str]) -> int:
    root = Path.cwd()
    paths = [Path(a) for a in argv] or tracked_files(root)
    bad = 0
    scanned = 0
    for path in paths:
        if path.suffix.lower() in SKIP_SUFFIXES or path.name in SKIP_NAMES:
            continue
        if ".git" in path.parts or "node_modules" in path.parts:
            continue
        try:
            if path.stat().st_size > 1_500_000:
                continue
            text = path.read_text(encoding="utf-8", errors="strict")
        except (OSError, UnicodeDecodeError):
            continue
        scanned += 1
        for line, rule in findings_in_text(text, str(path)):
            bad += 1
            print(f"{path}:{line}: {rule} (value redacted)")
    print(f"check_secrets: scanned {scanned} files, {bad} finding(s)")
    return 1 if bad else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
