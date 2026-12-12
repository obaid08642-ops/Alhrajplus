"""Coins balance simulation guards (Axis A reaudit 2026-12-12)."""
import importlib.util
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "coins_balance_sim",
    Path(__file__).resolve().parents[2] / "tools" / "coins_balance_sim.py")
sim = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sim)


def test_farmer_capped_and_featured_share_under_inventory_cap():
    r = sim.simulate()
    assert r["cohorts"]["farmer_max"]["monthly_earn"] == 600
    assert r["worst_case_featured_share_pct"] < r["inventory_cap_pct"]


def test_casual_earnings_honest_bound():
    # 2 approved listings/month = 10 coins: below feature_1h (15).
    # Welcome coins (one-off) cover the first feature; recurring
    # casual featuring needs a 3rd listing or share-opens. This
    # pins the finding so a constants change updates it loudly.
    r = sim.simulate()
    assert r["cohorts"]["casual"]["monthly_earn"] == 10
    assert r["cohorts"]["active"]["feature_24h_per_month"] >= 1
