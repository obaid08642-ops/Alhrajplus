#!/usr/bin/env python3
"""Guard against new duplicate D1 migration numbers.

Historical duplicates are frozen by exact filename (see
workers/migrations/README.md): D1/Wrangler tracks applied migrations
by filename, so renaming an applied file re-runs it. This guard
therefore allows only the documented frozen pairs and fails on any
other duplicate prefix, any malformed name, and any new file reusing
a frozen prefix. It also prints the next free number.
"""
from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

# Exact frozen historical pairs. Adding a name here requires the
# documented live-record correction plan in the migrations README;
# it is never a shortcut for claiming a number twice.
FROZEN = {
    "0002": {"0002_country_isolation.sql", "0002_mfa.sql"},
    "0027": {"0027_groupa_auth_search.sql", "0027_scale_indexes.sql"},
    "0050": {
        "0050_call_busy_per_user.sql",
        "0050_retention_sweep_indexes.sql",
    },
}
NAME = re.compile(r"^(\d{4})_[a-z0-9_]+\.sql$")


def check(directory: Path) -> tuple[list[str], int]:
    errors: list[str] = []
    by_prefix: dict[str, set[str]] = defaultdict(set)
    highest = -1
    for path in sorted(directory.glob("*.sql")):
        match = NAME.match(path.name)
        if not match:
            errors.append(f"malformed migration name: {path.name}")
            continue
        prefix = match.group(1)
        by_prefix[prefix].add(path.name)
        highest = max(highest, int(prefix))
    for prefix, names in sorted(by_prefix.items()):
        if len(names) <= 1:
            continue
        if names == FROZEN.get(prefix):
            continue
        errors.append(
            f"duplicate migration number {prefix}: {', '.join(sorted(names))}"
        )
    return errors, highest + 1


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "directory",
        nargs="?",
        default="workers/migrations",
        help="migrations directory (default: workers/migrations)",
    )
    args = parser.parse_args()
    directory = Path(args.directory)
    if not directory.is_dir():
        print(f"migration guard failed: no such directory: {directory}")
        return 1
    errors, next_free = check(directory)
    if errors:
        print("migration guard failed:")
        for error in errors:
            print(f"  {error}")
        return 1
    print(
        "migration guard passed: no new duplicate numbers; "
        f"next free number is {next_free:04d}."
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
