"""Reaudit 2026-12-12 gaps: pure logic + indexing layers + taxonomy."""
import asyncio
import pathlib
import sys
from datetime import datetime, timezone

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import reaudit_gaps as rg  # noqa: E402
import seo_submitter as seo  # noqa: E402
import taxonomy as tax  # noqa: E402

NOW = datetime(2026, 12, 12, tzinfo=timezone.utc)
SERVER = (pathlib.Path(__file__).resolve().parents[1]
          / "server.py").read_text(encoding="utf-8")


def test_finance_calculator_illustrative():
    out = rg.finance_calculator(price=120000, down_payment=20000,
                                months=12, annual_rate_pct=0)
    assert out["illustrative"] is True
    assert out["monthly_payment"] == round(100000 / 12, 2)
    assert out["total_interest"] == 0
    out2 = rg.finance_calculator(price=100000, months=60,
                                 annual_rate_pct=10)
    assert out2["monthly_payment"] > 100000 / 60
    for bad in ({"price": 0}, {"price": 100, "down_payment": 100},
                {"price": 100, "months": 0},
                {"price": 100, "annual_rate_pct": 101}):
        with pytest.raises(ValueError):
            rg.finance_calculator(**bad)


def test_price_trend_gate():
    rows = ([{"price": 100 + i, "user_id": f"u{i % 3}",
              "created_at": "2026-11-05"} for i in range(6)]
            + [{"price": 999, "user_id": "solo",
                "created_at": "2026-12-01"}])
    out = rg.price_trend_series(rows, months=2, now=NOW)
    nov, dec = out["series"]
    assert nov["gated"] is False and nov["median_price"] == 102.5
    assert dec["gated"] is True and dec["median_price"] is None
    assert out["basis"] == "asking_prices"


def test_bulk_csv_xml_preview_and_duplicates():
    rows = rg.parse_bulk_feed(csv_text=(
        "external_id,title,description,price,category,city\n"
        "a1,سيارة نظيفة,وصف كافٍ للسيارة,50000,cars,الرياض\n"
        "a1,مكرر,وصف آخر كافٍ,10,cars,جدة\n"
        ",بلا معرف,وصف,10,cars,جدة\n"))
    preview = rg.bulk_preview(rows)
    assert preview["valid"] == 1 and preview["invalid"] == 2
    assert preview["duplicate_external_ids"] == ["a1"]
    xml_rows = rg.parse_bulk_feed(xml_text=(
        "<feed><listing><external_id>x1</external_id>"
        "<title>هاتف</title><description>وصف الهاتف</description>"
        "<price>900</price><category>phones</category>"
        "</listing></feed>"))
    assert rg.bulk_preview(xml_rows)["valid"] == 1
    with pytest.raises(ValueError):
        rg.parse_bulk_feed(xml_text="<!DOCTYPE x [<!ENTITY e 'v'>]><feed/>")
    # XXE / entity-expansion variants must all fail closed, whatever
    # the casing or spacing (defusedxml backs the textual reject).
    for hostile in (
            "<!doctype x [<!entity e SYSTEM 'file:///etc/passwd'>]>"
            "<feed><listing><title>&e;</title></listing></feed>",
            "<!DOCTYPE x [<!ENTITY % p '<!ENTITY e \"v\">'> %p;]>"
            "<feed/>",
            "<! DOCTYPE x [<! ENTITY e 'v'>]><feed/>",
            "<?xml version='1.0'?><!DOCTYPE lolz [<!ENTITY lol 'lol'>"
            "<!ENTITY lol2 '&lol;&lol;&lol;'>]><feed>&lol2;</feed>"):
        with pytest.raises(ValueError):
            rg.parse_bulk_feed(xml_text=hostile)
    with pytest.raises(ValueError):
        rg.parse_bulk_feed(csv_text="a,b", rows=[])


def test_multi_location_and_bundle_preset():
    assert rg.parse_multi_locations("الرياض, جدة,الرياض") == ["الرياض", "جدة"]
    with pytest.raises(ValueError):
        rg.parse_multi_locations(",".join(str(i) for i in range(11)))
    tiers = rg.validate_bundle_preset({"2": 5, "3": 10, "5": 15})
    assert rg.bundle_preset_discount(tiers, 4) == 10
    assert rg.bundle_preset_discount(tiers, 1) is None
    with pytest.raises(ValueError):
        rg.validate_bundle_preset({"2": 20, "3": 10})


def test_share_pack_and_trade_in():
    pack = rg.share_pack(url="https://example.com/listing/x",
                         title="سيارة", price_text="50000")
    assert pack["qr_payload"].endswith("/listing/x")
    assert "wa.me" in pack["links"]["whatsapp"]
    diff = rg.trade_in_difference(listing_price=80000, trade_in_value=30000)
    assert diff["estimated_difference"] == 50000


def test_auto_reply_intent_and_render():
    assert rg.is_availability_question("لسه متاح؟")
    assert rg.is_availability_question("is it available?")
    assert not rg.is_availability_question("كم آخر سعر؟")
    out = rg.render_auto_reply(
        "نعم {title} بسعر {price} في {city} {unknown}",
        {"title": "سيارة", "price": 10, "city": "جدة"})
    assert out == "نعم سيارة بسعر 10 في جدة"
    with pytest.raises(ValueError):
        rg.validate_auto_reply(enabled=True, template="قصير")


def test_collections_entity_fal():
    assert rg.validate_collection(title="أثاث الشقة")["title"]
    capsule = rg.entity_capsule(
        [{"price": 100, "user_id": "a"}] * 3)
    assert capsule["gated"] is True
    rows = [{"price": 100 + i, "user_id": f"u{i % 2}"} for i in range(6)]
    assert rg.entity_capsule(rows)["median_asking_price"] == 102.5
    updates, warnings = rg.validate_fal_full({
        "fal_license_type": "brokerage", "ad_license_number": "١٢٣٤٥",
        "fal_expiry_date": "2020-01-01", "deed_number": "98765"})
    assert updates["ad_license_number"] == "12345"
    assert warnings == ["fal_expired_declared"]
    with pytest.raises(ValueError):
        rg.validate_fal_full({"fal_license_type": "nope"})
    view = rg.fal_public_view({"agent_license": "12345"})
    assert view["verified"] is False


def test_showcase_schedule_series():
    assert rg.validate_showcase(["a", "a", "b"]) == ["a", "b"]
    with pytest.raises(ValueError):
        rg.validate_showcase([str(i) for i in range(11)])
    with pytest.raises(ValueError):
        rg.validate_schedule("2020-01-01T00:00:00Z", now=NOW)
    series = rg.daily_series(
        [{"kind": "impressions", "created_at": "2026-12-12T01:00:00"}],
        days=3, now=NOW)
    assert series[-1]["impressions"] == 1
    assert series[0]["impressions"] == 0


def test_indexing_layers_fail_closed_without_keys():
    env = {}
    assert seo.indexing_layers_status(env)["bing_submit_url_batch"][
        "configured"] is False
    for coro in (
            seo.submit_bing_batch(["https://www.shaary.net/listing/x"],
                                  "www.shaary.net", env=env),
            seo.submit_yandex_recrawl(
                ["https://www.shaary.net/listing/x"],
                "www.shaary.net", env=env),
            seo.submit_google_job_urls(
                ["https://www.shaary.net/listing/x"],
                "www.shaary.net", env=env)):
        out = asyncio.run(coro)
        assert out["status"] == "disabled" and out["submitted"] == 0


def test_google_indexing_refuses_non_listing_urls():
    out = asyncio.run(seo.submit_google_job_urls(
        ["https://www.shaary.net/about"], "www.shaary.net",
        env={}, token="t"))
    assert out["status"] == "skipped"


def test_ev_and_fal_taxonomy_fields():
    car_keys = {f["key"] for f in tax._FIELDS["cars"]}
    assert {"ev_battery_health", "ev_battery_capacity_kwh",
            "ev_charging_port", "ev_fast_charge_minutes",
            "ev_battery_warranty_until"} <= car_keys
    re_fields = {f["key"]: f for f in tax._FIELDS["realestate"]}
    for key in ("fal_license_type", "fal_expiry_date",
                "ad_license_number", "deed_number", "plan_number",
                "property_boundaries"):
        assert re_fields[key].get("countries") == ["SA"]
    assert "developer_name" in re_fields


def test_server_wiring_contract():
    for marker in ("/seller/bulk-import/preview",
                   "/seller/bulk-import/commit",
                   "/tools/finance-calculator", "/market/price-trend",
                   "/search/multi-location", "/seller/bundle-preset",
                   "/share-pack", "/trade-in", "/seller/auto-reply",
                   "/collections", "/entities/{kind}/{slug}",
                   "/seller/analytics", "/seller/showcase",
                   "/seller/scheduled-renew", "/cron/indexing-layers",
                   "/feed.xml", "/feed.atom", "_maybe_auto_reply",
                   "_record_impressions"):
        assert marker in SERVER, marker
    # Owner model: no payment/escrow surface in the new section.
    section = SERVER.split("Reaudit 2026-12-12 gaps (docs/")[1]
    assert "escrow" not in section.lower().replace(
        "no payments /\n# escrow", "")
