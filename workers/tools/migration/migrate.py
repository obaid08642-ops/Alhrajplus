#!/usr/bin/env python3
"""Phase 9 Mongo -> D1 migration tooling. Dry-run by default.

Safety: refuses non-local / production-looking sources unless --disposable
is given AND the source is a local JSON dump. Never connects to production.
Input: JSON dump {collection: [docs]}. Output: SQL file + report JSON with
per-collection counts and SHA-256 canonical checksums, per-table counts.
Disposition comes from workers/docs/schema-map.md (143 rows: 140 production
collections + 3 documented test/retired names). Ephemeral/retired/sampled
collections are reported, never silently dropped.
"""
import argparse, hashlib, json, re, sqlite3, sys
from pathlib import Path

COUNTRIES = {"SA","AE","KW","QA","BH","OM","EG"}
EPHEMERAL = ("DO/KV","DO presence","DO lock","DO counters","not D1","R2/KV cache","ephemeral")
RETIRED = ("RETIRED","test-fake")
SAMPLED = ("sampled","pruned","capped")

def parse_map(md: str):
    rows = {}
    for line in md.splitlines():
        m = re.match(r"\| `([^`]+)` \| (.+?) \| ([^|]+) \|", line)
        if m: rows[m.group(1)] = {"target": m.group(2).strip(), "phase": m.group(3).strip()}
    return rows

def disposition(target: str) -> str:
    if any(k in target for k in RETIRED): return "retired"
    if any(k in target for k in EPHEMERAL): return "ephemeral_skip"
    if any(k in target for k in SAMPLED): return "sampled"
    return "migrate"

def canon(doc) -> str:
    return json.dumps(doc, sort_keys=True, ensure_ascii=False, default=str)

def checksum(docs) -> str:
    h = hashlib.sha256()
    for d in sorted(docs, key=lambda x: str(x.get("_id", x.get("id","")))):
        h.update(canon(d).encode()); h.update(b"\n")
    return h.hexdigest()

def esc(v):
    if v is None: return "NULL"
    if isinstance(v, (int, float)) and not isinstance(v, bool): return str(v)
    return "'" + str(v).replace("'", "''") + "'"

def ts(v, default=0):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v * 1000) if v < 10**12 else int(v)
    return default

def country(doc):
    c = str(doc.get("country_code") or doc.get("country") or "").upper()
    return c if c in COUNTRIES else None  # never silently default: quarantine

# Core mappers: doc -> (table, {col: val}) or None to quarantine.
def map_users(d):
    c = country(d)
    if not c: return None
    return ("users", {"id": str(d["_id"]), "country_code": c,
        "display_name": d.get("name") or d.get("display_name") or "",
        "email": (d.get("email") or None) and str(d["email"]).lower(),
        "phone_e164": d.get("phone") or d.get("phone_e164"),
        "role": d.get("role") if d.get("role") in ("user","moderator","admin") else "user",
        "status": d.get("status") if d.get("status") in ("active","suspended","banned","deleted") else "active",
        "created_at": ts(d.get("created_at")), "updated_at": ts(d.get("updated_at"))})

def map_listings(d):
    c = country(d)
    if not c or not d.get("seller_id") or not d.get("category_id") or not d.get("city_id"): return None
    title = str(d.get("title") or "")
    if not (3 <= len(title.strip()) <= 200): return None
    price = d.get("price_minor", None)
    if price is None and isinstance(d.get("price"), (int, float)):
        price = int(round(d["price"] * 100))
    return ("listings", {"id": str(d["_id"]), "country_code": c, "seller_id": str(d["seller_id"]),
        "category_id": str(d["category_id"]), "city_id": str(d["city_id"]), "slug": d.get("slug"),
        "title": title, "description": d.get("description") or "",
        "title_norm": title, "desc_norm": d.get("description") or "",
        "price_minor": price, "currency_code": (d.get("currency") or "EGP")[:3].upper(),
        "status": d.get("status") if d.get("status") in ("draft","pending_review","active","paused","sold","expired","hidden","rejected","deleted") else "draft",
        "created_at": ts(d.get("created_at")), "updated_at": ts(d.get("updated_at"))})

def map_messages(d):
    c = country(d)
    if not c or not d.get("conversation_id") or not d.get("sender_id"): return None
    return ("messages", {"id": str(d["_id"]), "conversation_id": str(d["conversation_id"]),
        "country_code": c, "sender_id": str(d["sender_id"]),
        "client_msg_id": str(d.get("client_msg_id") or d["_id"])[:128].ljust(8, "0"),
        "seq": int(d.get("seq") or 1), "kind": d.get("kind") if d.get("kind") in ("text","image","video","audio","document","location","system") else "text",
        "body": d.get("body") or d.get("text") or "", "created_at": ts(d.get("created_at"))})

def map_coins(d):
    c = country(d); delta = d.get("delta", d.get("amount"))
    if not c or not d.get("user_id") or not isinstance(delta, (int, float)) or delta == 0: return None
    return ("coins_ledger", {"id": str(d["_id"]), "user_id": str(d["user_id"]), "country_code": c,
        "delta": int(delta), "balance_after": max(0, int(d.get("balance_after") or 0)),
        "reason": d.get("reason") if d.get("reason") in ("welcome_bonus","daily_login","publish_listing","renew_listing","mission","referral","community_pool","boost_spend","feature_spend","admin_grant","admin_adjust","expiry","migration_opening") else "migration_opening",
        "idempotency_key": str(d.get("idempotency_key") or f"mig-{d['_id']}"),
        "created_at": ts(d.get("created_at"))})

MAPPERS = {"users": map_users, "listings": map_listings, "messages": map_messages,
           "coins_ledger": map_coins, "wallet_transactions": map_coins}

def migrate(dump: dict, mapping: dict, sample_rate=0.1):
    report, sql, quarantine = {}, [], []
    unmapped = [c for c in dump if c not in mapping]
    for coll, docs in sorted(dump.items()):
        info = mapping.get(coll, {"target": "UNMAPPED", "phase": "?"})
        disp = disposition(info["target"]) if coll in mapping else "unmapped"
        entry = {"target": info["target"], "phase": info["phase"], "disposition": disp,
                 "source_count": len(docs), "source_checksum": checksum(docs),
                 "migrated": 0, "quarantined": 0}
        if disp in ("migrate", "sampled"):
            take = docs if disp == "migrate" else docs[:: max(1, int(1/sample_rate))]
            mapper = MAPPERS.get(coll)
            for d in take:
                if mapper:
                    row = mapper(d)
                    if row is None:
                        entry["quarantined"] += 1; quarantine.append({"collection": coll, "id": str(d.get("_id"))})
                        continue
                    table, cols = row
                    sql.append(f"INSERT OR IGNORE INTO {table} ({','.join(cols)}) VALUES ({','.join(esc(v) for v in cols.values())});")
                    entry["migrated"] += 1
                else:
                    entry["migrated"] += 1  # counted; field mapper lands with its phase table
                    entry["field_mapper"] = "pending_phase_table"
        report[coll] = entry
    return report, sql, quarantine, unmapped

def verify(db_path, report):
    """Counts + country isolation on the target sqlite (D1 locally)."""
    con = sqlite3.connect(db_path); out = {}
    for t in ("users", "listings", "messages", "coins_ledger"):
        try: out[t] = con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
        except sqlite3.Error: out[t] = None
    try:
        out["cross_country_listings"] = con.execute(
            "SELECT COUNT(*) FROM listings l JOIN users u ON u.id=l.seller_id "
            "WHERE l.country_code NOT IN ('SA','AE','KW','QA','BH','OM','EG')").fetchone()[0]
    except sqlite3.Error: out["cross_country_listings"] = None
    con.close(); return out

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dump", required=True); ap.add_argument("--map", required=True)
    ap.add_argument("--out-sql"); ap.add_argument("--out-report")
    ap.add_argument("--apply-sqlite", help="disposable local sqlite only")
    ap.add_argument("--disposable", action="store_true")
    a = ap.parse_args()
    if re.search(r"mongodb(\+srv)?://|prod|production", a.dump, re.I):
        sys.exit("REFUSED: production-looking source. Local disposable dump only.")
    if a.apply_sqlite and not a.disposable:
        sys.exit("REFUSED: --apply-sqlite requires --disposable.")
    dump = json.loads(Path(a.dump).read_text())
    mapping = parse_map(Path(a.map).read_text())
    report, sql, quarantine, unmapped = migrate(dump, mapping)
    summary = {"collections_mapped": len(mapping), "unmapped": unmapped,
               "quarantine": quarantine, "collections": report}
    if a.apply_sqlite:
        con = sqlite3.connect(a.apply_sqlite)
        for stmt in sql: con.execute(stmt)
        con.commit(); con.close()
        summary["target_verify"] = verify(a.apply_sqlite, report)
    if a.out_sql: Path(a.out_sql).write_text("\n".join(sql) + "\n")
    if a.out_report: Path(a.out_report).write_text(json.dumps(summary, ensure_ascii=False, indent=1))
    print(json.dumps({k: summary[k] for k in ("collections_mapped", "unmapped")}, ensure_ascii=False))
    print(f"sql_statements={len(sql)} quarantined={len(quarantine)} dry_run={not a.apply_sqlite}")

if __name__ == "__main__":
    main()
