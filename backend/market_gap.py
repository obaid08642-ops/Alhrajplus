"""Market-gap radar (admin feature, audit 2026-12-23 clauses 12/13/17).

Competitor lesson (Dubizzle Cars performance recommendations, OpenSooq
listing statistics, Haraj follow-up demand): admins/sellers act on
unmet demand, not raw totals. This pure scorer ranks supply gaps per
(country, category, city) from data the platform already collects:
zero-result searches + open buy requests (demand) vs active listings
(supply). Direct classifieds only: no payments/escrow/shipping/guarantee;
the output is an admin action queue (recruit sellers / seed category /
fix synonyms), never a promise to users. Small samples are suppressed
(min_demand) so one search cannot fabricate a "gap".
"""
import math


def _num(v):
    return int(v) if isinstance(v, (int, float)) and not isinstance(v, bool) \
        and v == v and v > 0 else 0


def score_gaps(demand_rows, supply_rows, min_demand=5, limit=50):
    """demand_rows: [{country_code, category, city, zero_searches,
    buy_requests}]; supply_rows: [{country_code, category, city,
    active_listings}]. Returns ranked rows with score + action."""
    supply = {}
    for r in supply_rows or []:
        key = (r.get("country_code"), r.get("category"), r.get("city") or "")
        supply[key] = supply.get(key, 0) + _num(r.get("active_listings"))
    out = []
    for r in demand_rows or []:
        zero = _num(r.get("zero_searches"))
        wanted = _num(r.get("buy_requests"))
        demand = zero + 3 * wanted  # a buy request is explicit intent
        if demand < min_demand:
            continue
        key = (r.get("country_code"), r.get("category"), r.get("city") or "")
        active = supply.get(key, 0)
        # log demand, discounted by existing supply; zero supply = max gap
        score = round(math.log1p(demand) * 10 / (1 + math.log1p(active)), 2)
        if active == 0:
            action = "seed_supply"      # recruit sellers in this cell
        elif zero >= 3 * max(1, wanted):
            action = "fix_synonyms"     # demand exists, search misses it
        else:
            action = "grow_supply"
        out.append({
            "country_code": key[0], "category": key[1], "city": key[2],
            "zero_searches": zero, "buy_requests": wanted,
            "demand": demand, "active_listings": active,
            "gap_score": score, "action": action,
        })
    out.sort(key=lambda x: (-x["gap_score"], -x["demand"]))
    return out[: max(1, min(int(limit or 50), 200))]
