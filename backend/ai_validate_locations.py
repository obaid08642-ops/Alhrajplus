"""ai_validate_locations.py — AI-assisted hierarchy verification for the
Geonames-backed `locations` collection.

For each governorate, gather:
  • its adm2 cities (id, name, lat, lng, population)
  • its adm3 districts/neighborhoods currently assigned to those cities or
    directly to the governorate.
Send the snapshot to Gemini Flash with a strict JSON-only prompt asking the
model to flag any district that is mapped under the wrong city according to
real-world Egyptian administrative knowledge — and to suggest the correct
parent. We apply the suggestions back to the records BEFORE inserting.

Designed as an OPTIONAL final pass after `link_parents()`. If the LLM is
unreachable (no `EMERGENT_LLM_KEY`, network error, quota), we silently
skip — the haversine output is still production-quality.
"""
import asyncio
import json
import math
import os
import re
from typing import Dict, List, Optional


def _valid_id(value) -> bool:
    """A real record id: a non-bool int (Geonames) or a non-empty string.
    Bool is rejected explicitly — True == 1 would collide with a real id,
    and containers are unhashable and crashed the indexing below."""
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return True
    return isinstance(value, str) and bool(value.strip())


def _name(record: Dict, lang: str) -> str:
    names = record.get("names")
    if not isinstance(names, dict):
        return ""
    value = names.get(lang)
    return value if isinstance(value, str) else ""


def _population(record: Dict):
    """Finite, non-negative, capped population for sorting/payload; any
    malformed value (bool/str/huge-int/non-finite) counts as 0 instead of
    crashing the sort or the JSON payload (4300-digit str limit)."""
    value = record.get("population")
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return 0
    if isinstance(value, float) and not math.isfinite(value):
        return 0
    if value < 0:
        return 0
    return min(value, 10 ** 12)


def _move_id(value) -> Optional[int]:
    """An LLM-supplied move id: a real non-bool int, or a short digit
    string. Bool must never become district 1, and a huge digit string
    must not abort the remaining moves."""
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str):
        text = value.strip()
        if text.isdigit() and len(text) <= 18:
            return int(text)
    return None


async def ai_validate_egypt(records: List[Dict], max_gov: Optional[int] = None) -> Dict[str, int]:
    """Mutate `records` in place: re-parent any adm3 row that the LLM
    identifies as belonging to a different adm2 city in the same governorate.

    Returns a stats dict: `{'governorates_audited', 'moves_applied', 'skipped'}`."""
    # This pass is optional and must never crash the caller: malformed
    # input (non-list records, non-dict rows, missing/unhashable/bool ids,
    # bad names/population/parent links) is skipped, not raised.
    if not isinstance(records, (list, tuple)):
        print("[ai-validate] records is not a list — skipping AI pass")
        return {"governorates_audited": 0, "moves_applied": 0, "skipped": 0}
    total = len(records)
    rows = [r for r in records if isinstance(r, dict) and _valid_id(r.get("_id"))]

    api_key = os.environ.get("EMERGENT_LLM_KEY", "").strip()
    if not api_key:
        print("[ai-validate] EMERGENT_LLM_KEY not set — skipping AI pass")
        return {"governorates_audited": 0, "moves_applied": 0, "skipped": total}

    try:
        from emergentintegrations.llm.chat import LlmChat, UserMessage
    except ImportError:
        print("[ai-validate] emergentintegrations not installed — skipping")
        return {"governorates_audited": 0, "moves_applied": 0, "skipped": total}

    # Index for quick id → record updates (first row wins on duplicate ids,
    # so a later duplicate cannot hijack an LLM move).
    by_id: Dict = {}
    for r in rows:
        by_id.setdefault(r["_id"], r)

    # Group adm2 cities + adm3 districts by governorate.
    govs: Dict = {}  # gov_id → {name, cities: [...], districts: [...]}
    for r in rows:
        if r.get("country") != "EG":
            continue
        if r.get("level") == "adm1":
            govs.setdefault(r["_id"], {"name": _name(r, "ar") or _name(r, "en"),
                                       "cities": [], "districts": []})
    for r in rows:
        if r.get("country") != "EG":
            continue
        if r.get("level") == "adm2":
            # adm2's parent is the governorate.
            gid = r.get("parent_id")
            if _valid_id(gid) and gid in govs:
                govs[gid]["cities"].append(r)
        elif r.get("level") == "adm3":
            # Find the gov it sits under (climb via parent chain — adm3 parent is adm2 or adm1).
            parent_id = r.get("parent_id")
            p = by_id.get(parent_id) if _valid_id(parent_id) else None
            if p and p.get("level") == "adm1":
                gid = p["_id"]
            elif p and p.get("level") == "adm2":
                gid = p.get("parent_id")
            else:
                continue
            if _valid_id(gid) and gid in govs:
                govs[gid]["districts"].append(r)

    moves = 0
    audited = 0
    gov_ids = list(govs.keys())
    if max_gov is not None:
        # Only a real positive int limits the pass; bool/str/float/negative
        # fail closed (audit none) instead of crashing the slice or
        # silently meaning 1 / all-but-last.
        if isinstance(max_gov, bool) or not isinstance(max_gov, int) or max_gov <= 0:
            gov_ids = []
        else:
            gov_ids = gov_ids[:min(max_gov, len(gov_ids))]

    for gid in gov_ids:
        g = govs[gid]
        if not g["cities"] or not g["districts"]:
            continue
        if len(g["districts"]) < 2:
            continue  # nothing meaningful to verify
        # Build compact JSON payload (keep tokens low).
        cities_lite = [
            {"id": c["_id"], "name": _name(c, "en"), "ar": _name(c, "ar"), "pop": _population(c)}
            for c in sorted(g["cities"], key=lambda x: -_population(x))[:25]
        ]
        districts_lite = [
            {"id": d["_id"], "name": _name(d, "en"), "ar": _name(d, "ar"),
             "current_parent": d.get("parent_id") if _valid_id(d.get("parent_id")) else None}
            for d in g["districts"][:60]
        ]
        prompt = (
            f"You are an expert on Egyptian administrative geography.\n"
            f"GOVERNORATE: {g['name']} (id={gid}).\n\n"
            f"CITIES under this governorate (each has `id`):\n{json.dumps(cities_lite, ensure_ascii=False)}\n\n"
            f"DISTRICTS / NEIGHBOURHOODS currently mapped under this governorate or its cities:\n"
            f"{json.dumps(districts_lite, ensure_ascii=False)}\n\n"
            f"For each district, decide which CITY id it ACTUALLY belongs to "
            f"based on real Egyptian geography. If a district is correctly "
            f"parented already (current_parent matches the right city id) — DO NOT include it.\n\n"
            f"Output STRICT JSON only (no markdown), shape:\n"
            f'{{"moves": [{{"district_id": <int>, "new_parent_id": <int>}}, ...]}}\n'
            f"Only include moves you are HIGHLY confident about. Up to 30 moves max."
        )

        try:
            chat = LlmChat(
                api_key=api_key,
                session_id=f"loc-validate-{gid}",
                system_message="You output only valid JSON. No explanations.",
            ).with_model("gemini", "gemini-2.5-flash")
            # send_message (non-streaming) is appropriate here — one-shot batch.
            resp_text = await chat.send_message(UserMessage(text=prompt))
            if not isinstance(resp_text, str):
                resp_text = str(resp_text)
            # Strip ```json fences if any.
            cleaned = re.sub(r"^```(?:json)?|```$", "", resp_text.strip(), flags=re.MULTILINE).strip()
            parsed = json.loads(cleaned)
            audited += 1
            raw_moves = parsed.get("moves") if isinstance(parsed, dict) else None
            if not isinstance(raw_moves, list):
                raw_moves = []
            for m in raw_moves[:30]:
                if not isinstance(m, dict):
                    continue
                did, npid = _move_id(m.get("district_id")), _move_id(m.get("new_parent_id"))
                if did is None or npid is None:
                    continue
                if did in by_id and npid in by_id:
                    new_parent = by_id[npid]
                    # Only an adm3 district may move, and only to an adm2
                    # in the SAME governorate.
                    if by_id[did].get("level") != "adm3":
                        continue
                    if new_parent.get("level") == "adm2" and new_parent.get("parent_id") == gid:
                        if by_id[did].get("parent_id") != npid:
                            by_id[did]["parent_id"] = npid
                            moves += 1
            print(f"[ai-validate] gov={g['name'][:25]:30} cities={len(cities_lite):3} districts={len(districts_lite):3} → moves={len(raw_moves)}")
        except Exception as e:
            print(f"[ai-validate] gov={g['name'][:25]:30} → SKIP ({type(e).__name__}: {str(e)[:60]})")

    return {"governorates_audited": audited, "moves_applied": moves, "skipped": total - moves}


# ---------------------------------------------------------------------------
# CLI entry: usable as `python ai_validate_locations.py EG /app/data/EG.txt`.
# ---------------------------------------------------------------------------
async def _main():
    from dotenv import load_dotenv
    load_dotenv(os.path.join(os.path.dirname(__file__), ".env"))
    from motor.motor_asyncio import AsyncIOMotorClient
    from locations import parse_geonames_file, link_parents

    if len(__import__("sys").argv) < 3:
        print("usage: python ai_validate_locations.py EG /path/to/EG.txt")
        return
    cc = __import__("sys").argv[1].upper()
    path = __import__("sys").argv[2]
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        raw = f.read()
    records = parse_geonames_file(raw, cc)
    link_parents(records)
    print(f"[ai-validate] starting AI pass on {len(records)} {cc} records…")
    stats = await ai_validate_egypt(records)
    print(f"[ai-validate] DONE → {stats}")
    # Wipe + insert.
    client = AsyncIOMotorClient(os.environ["MONGO_URL"])
    db = client[os.environ.get("DB_NAME", "test_database")]
    await db.locations.delete_many({"country": cc})
    await db.locations.insert_many(records, ordered=False)
    print(f"[ai-validate] inserted {len(records)} into MongoDB")
    client.close()


if __name__ == "__main__":
    asyncio.run(_main())
