#!/usr/bin/env python3
"""S25 R2 media manifest + checksum verification (U-066).

R2 has no server-side content hash the restore can trust blindly, so a
backup records its own manifest: every object key, byte size and
SHA-256. Two input modes:

  --dir <path>     hash a local mirror directory (restore drill, or a
                   downloaded bucket copy); keys are relative paths.
  --listing <json> hash nothing: ingest an `aws s3api list-objects-v2`
                   / rclone lsjson style listing [{key, size, etag}]
                   and record it, so a later mirror can be diffed
                   against what production claimed to hold. ETags are
                   recorded as-is and labelled untrusted (multipart
                   ETags are not content MD5s).

`verify --dir <path> --manifest <json>` re-hashes the mirror and
diffs: missing, extra, size-changed and hash-changed objects are each
listed; exit 1 on any difference. This is the byte-level proof the
restore runbook requires before media is declared recovered, and the
same diff proves erasure: after an account sweep, its keys must show
up as missing against the pre-sweep manifest.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path


def hash_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def manifest_from_dir(root: Path) -> dict:
    objects = []
    for path in sorted(p for p in root.rglob("*") if p.is_file()):
        objects.append({
            "key": path.relative_to(root).as_posix(),
            "bytes": path.stat().st_size,
            "sha256": hash_file(path),
        })
    return {"format": 1, "source": "local-mirror", "objects": objects,
            "total_objects": len(objects),
            "total_bytes": sum(o["bytes"] for o in objects)}


def manifest_from_listing(listing: list) -> dict:
    objects = []
    for entry in listing:
        if not isinstance(entry, dict):
            continue
        key = entry.get("key") or entry.get("Key") or entry.get("Path")
        size = entry.get("size", entry.get("Size"))
        if not isinstance(key, str) or not isinstance(size, int):
            continue
        objects.append({
            "key": key, "bytes": size,
            "etag_untrusted": entry.get("etag") or entry.get("ETag"),
        })
    objects.sort(key=lambda o: o["key"])
    return {"format": 1, "source": "bucket-listing", "objects": objects,
            "total_objects": len(objects),
            "total_bytes": sum(o["bytes"] for o in objects)}


def diff(expected: dict, actual: dict) -> dict:
    exp = {o["key"]: o for o in expected["objects"]}
    act = {o["key"]: o for o in actual["objects"]}
    result = {
        "missing": sorted(set(exp) - set(act)),
        "extra": sorted(set(act) - set(exp)),
        "size_changed": sorted(
            k for k in set(exp) & set(act)
            if exp[k]["bytes"] != act[k]["bytes"]),
        "hash_changed": sorted(
            k for k in set(exp) & set(act)
            if exp[k].get("sha256") and act[k].get("sha256")
            and exp[k]["sha256"] != act[k]["sha256"]),
    }
    result["ok"] = not any(result[k] for k in
                           ("missing", "extra", "size_changed", "hash_changed"))
    return result


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("manifest")
    p.add_argument("--dir")
    p.add_argument("--listing")
    p.add_argument("--out", required=True)
    p = sub.add_parser("verify")
    p.add_argument("--dir", required=True)
    p.add_argument("--manifest", required=True)
    args = parser.parse_args(argv)

    if args.cmd == "manifest":
        if bool(args.dir) == bool(args.listing):
            print("manifest: exactly one of --dir/--listing", file=sys.stderr)
            return 2
        if args.dir:
            manifest = manifest_from_dir(Path(args.dir))
        else:
            manifest = manifest_from_listing(
                json.loads(Path(args.listing).read_text(encoding="utf-8")))
        Path(args.out).write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8")
        print(json.dumps({"total_objects": manifest["total_objects"],
                          "total_bytes": manifest["total_bytes"],
                          "source": manifest["source"]}))
        return 0

    expected = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
    actual = manifest_from_dir(Path(args.dir))
    result = diff(expected, actual)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
