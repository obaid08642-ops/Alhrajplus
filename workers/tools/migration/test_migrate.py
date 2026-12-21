#!/usr/bin/env python3
"""Gate tests: disposable seeded data only. Run: python3 test_migrate.py"""
import json, sqlite3, subprocess, sys, tempfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).parent))
from migrate import parse_map, migrate, checksum, disposition

HERE = Path(__file__).parent
MAP = HERE.parents[1] / "docs/schema-map.md"
SCHEMA = HERE.parents[1] / "migrations/0001_core.sql"
fails = []
def check(name, cond):
    print(("PASS " if cond else "FAIL ") + name)
    if not cond: fails.append(name)

mapping = parse_map(MAP.read_text())
check("map has 143 rows (140 prod + 3 documented)", len(mapping) == 143)
check("ephemeral disposition", disposition(mapping["google_oauth_states"]["target"]) == "ephemeral_skip")
check("retired disposition", disposition(mapping["draft_listings"]["target"]) == "retired")
check("sampled disposition", disposition(mapping["analytics_events"]["target"]) == "sampled")

dump = {
 "users": [{"_id":"u1","country_code":"EG","name":"أحمد","email":"A@X.com","created_at":1700000000},
           {"_id":"u2","country_code":"SA","name":"سارة","created_at":1700000000},
           {"_id":"u3","name":"بلا دولة","created_at":1700000000}],
 "listings": [{"_id":"l1","country_code":"EG","seller_id":"u1","category_id":"c-eg","city_id":"city-eg",
               "title":"دراجة هوائية","price":1500,"currency":"EGP","status":"active","created_at":1700000000},
              {"_id":"l2","country_code":"XX","seller_id":"u1","category_id":"c","city_id":"x",
               "title":"دولة مجهولة","created_at":1700000000}],
 "coins_ledger": [{"_id":"k1","country_code":"EG","user_id":"u1","delta":50,"balance_after":50,
                   "reason":"publish_listing","created_at":1700000000}],
 "google_oauth_states": [{"_id":"s1"}], "draft_listings": [{"_id":"d1"}],
 "analytics_events": [{"_id":f"a{i}"} for i in range(20)],
 "mystery_coll": [{"_id":"m1"}],
}
report, sql, quarantine, unmapped = migrate(dump, mapping)
check("unmapped flagged", unmapped == ["mystery_coll"])
check("country-less user quarantined, not defaulted", report["users"]["quarantined"] == 1)
check("unknown-country listing quarantined", report["listings"]["quarantined"] == 1)
check("ephemeral not migrated", report["google_oauth_states"]["migrated"] == 0)
check("retired not migrated", report["draft_listings"]["migrated"] == 0)
check("sampled 10%", report["analytics_events"]["migrated"] == 2)
check("checksum stable", checksum(dump["users"]) == checksum(list(reversed(dump["users"]))))
check("price minor units", any("150000" in s for s in sql))

# Apply to disposable sqlite with real 0001 schema + rollback snapshot test.
with tempfile.TemporaryDirectory() as td:
    db = Path(td) / "d1.db"; con = sqlite3.connect(db)
    con.executescript(SCHEMA.read_text())
    con.execute("INSERT INTO countries(code,name_ar,name_en,currency_code,phone_code,created_at,updated_at) VALUES('EG','مصر','Egypt','EGP','+20',0,0),('SA','السعودية','Saudi','SAR','+966',0,0)")
    con.execute("INSERT INTO categories(id,country_code,slug,name_ar,created_at,updated_at) VALUES('c-eg','EG','bikes','دراجات',0,0)")
    con.execute("INSERT INTO locations(id,country_code,level,slug,name_ar,created_at,updated_at) VALUES('city-eg','EG','city','cairo','القاهرة',0,0)")
    con.commit()
    snap = Path(td) / "pre-cutover.db"
    con.backup(sqlite3.connect(snap)); con.close()
    # users+coins only (listings FK needs seeded taxonomy: documented in runbook)
    con = sqlite3.connect(db)
    for stmt in sql: con.execute(stmt)
    con.commit()
    check("users migrated 2", con.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 2)
    check("listings migrated 1 (EG only)", con.execute("SELECT COUNT(*) FROM listings WHERE country_code='EG'").fetchone()[0] == 1)
    check("coins migrated 1", con.execute("SELECT COUNT(*) FROM coins_ledger").fetchone()[0] == 1)
    check("email normalized", con.execute("SELECT email FROM users WHERE id='u1'").fetchone()[0] == "a@x.com")
    con.close()
    # Rollback: restore pre-cutover snapshot, verify empty again.
    src = sqlite3.connect(snap); dst = sqlite3.connect(db); src.backup(dst); dst.close(); src.close()
    con = sqlite3.connect(db)
    check("rollback restores pre-cutover state", con.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0)
    con.close()

# CLI safety refusals
r = subprocess.run([sys.executable, str(HERE/"migrate.py"), "--dump", "mongodb+srv://prod/x", "--map", str(MAP)],
                   capture_output=True, text=True)
check("production source refused", r.returncode != 0 and "REFUSED" in (r.stdout + r.stderr))
r = subprocess.run([sys.executable, str(HERE/"migrate.py"), "--dump", "/dev/null", "--map", str(MAP),
                    "--apply-sqlite", "/tmp/x.db"], capture_output=True, text=True)
check("apply without --disposable refused", "REFUSED" in (r.stdout + r.stderr))

print(f"\n{ 'ALL PASS' if not fails else 'FAILURES: ' + str(fails)}")
sys.exit(1 if fails else 0)
