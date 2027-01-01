#!/usr/bin/env python3
"""Synthetic tests for check_secrets — no real secret values anywhere."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from check_secrets import findings_in_text  # noqa: E402


def pem(body: str) -> str:
    head = "-----BEGIN " + "PRIVATE KEY-----"
    tail = "-----END " + "PRIVATE KEY-----"
    return f"{head}\\n{body}\\n{tail}"


def main() -> int:
    cases = [
        # Synthetic PEM with a long base64-shaped body must fail.
        (pem("QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVphYmNkZWZnaGlqa2xtbm9w"), "doc.md", True),
        # Placeholder PEM must pass.
        (pem("..."), "doc.md", False),
        # Literal secret assignment in docs must fail.
        ("VAPID_" + "PRIVATE_KEY=" + "A" * 43, "doc.md", True),
        # Placeholder / env reference / secret-manager ref must pass.
        ("VAPID_" + "PRIVATE_KEY=<REDACTED-rotate-immediately>", "doc.md", False),
        ("ADMIN_" + "PASSWORD=${ADMIN_PASSWORD:?required}", "run.sh", False),
        ("--set-secrets=JWT_" + "SECRET=JWT_SECRET:latest", "build.yaml", False),
        # Provider token shapes flag everywhere, code included
        # (values built by concatenation so this file stays clean).
        ("gh" + "p_" + "A" * 24, "fixture.test.mjs", True),
        ("AK" + "IA" + "B" * 16, "src/app.ts", True),
        ("AI" + "za" + "C" * 33, "src/app.ts", True),
        ("re" + "_" + "D" * 24, "src/app.ts", True),
        ("123456789" + ":AA" + "E" * 33, "src/app.ts", True),
        ("sk" + "-" + "F" * 24, "doc.md", True),
        # Ordinary identifiers/prose must not flag.
        ("const restore_point = 'recovery';", "src/app.ts", False),
        ("see sk-123 short example", "doc.md", False),
        # Synthetic assignment in code fixtures is out of assignment scope.
        ("const X_" + "SECRET = '" + "B" * 40 + "';", "fixture.test.mjs", False),
    ]
    failed = 0
    for text, path, should_flag in cases:
        got = bool(findings_in_text(text, path))
        ok = got == should_flag
        print(("PASS" if ok else "FAIL"), path, "flagged" if got else "clean")
        failed += 0 if ok else 1
    print(f"test_check_secrets: {len(cases) - failed}/{len(cases)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
