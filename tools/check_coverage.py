#!/usr/bin/env python3
"""Workers coverage gate (U-094.8): run the Workers suite under Node's
test coverage and fail below the committed line-coverage threshold.
Threshold is a ratchet set from the S24 measurement, not a target
invented in advance; raising it is welcome, lowering needs a reason
in the same change.
"""
from __future__ import annotations

import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
# S24 measurement placeholder; finalized from the gate run in the
# S24 report (see docs/backend-truth/SOURCE-OF-TRUTH.md).
LINE_THRESHOLD = 90.0  # S24 measured 92.84% lines


def main() -> int:
    proc = subprocess.run(
        ["node", "--experimental-test-coverage", "--test", "test/*.test.mjs"],
        cwd=ROOT / "workers", capture_output=True, text=True)
    out = proc.stdout + proc.stderr
    m = re.search(r"all files\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)\s*\|\s*([\d.]+)", out)
    tests = re.search(r"ℹ tests (\d+).*?ℹ pass (\d+).*?ℹ fail (\d+)", out, re.S)
    if tests:
        print(f"workers tests: {tests.group(2)}/{tests.group(1)} pass, "
              f"{tests.group(3)} fail")
    if not m:
        print("FAIL coverage summary not found in test output")
        print(out[-2000:])
        return 1
    line, branch, func = (float(m.group(i)) for i in (1, 2, 3))
    print(f"workers coverage: lines {line:.2f}% branches {branch:.2f}% "
          f"functions {func:.2f}% (threshold lines >={LINE_THRESHOLD}%)")
    if proc.returncode != 0:
        print("FAIL workers test suite failed under coverage")
        for line in out.splitlines():
            if line.startswith("✖") or "failing tests" in line:
                print(line)
        return 1
    if line < LINE_THRESHOLD:
        print("FAIL line coverage below threshold")
        return 1
    print("OK coverage gate")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
