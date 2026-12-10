"""Phase 5 slice 5A: «ملف سيارتي» car file.

Locks: owner-only + country isolation, plate/VIN/cost/receipt never in
public or sell payloads, share opt-in/revoke, document reminders,
sell-from-file prefill, trust block only for owner's own file.
"""
import asyncio
from datetime import date, timedelta

import pytest

import car_files as cf


def run(coro):
    return asyncio.run(coro)


class _Cursor:
    def __init__(self, rows):
        self.rows = rows

    async def to_list(self, length=None):
        return [dict(r) for r in self.rows[:length]]


class _Coll:
    def __init__(self):
        self.rows = []

    @staticmethod
    def _match(doc, query):
        return all(doc.get(k) == v for k, v in query.items())

    async def find_one(self, query, projection=None):
        for row in self.rows:
            if self._match(row, query):
                return dict(row)
        return None

    def find(self, query):
        return _Cursor([r for r in self.rows if self._match(r, query)])

    async def insert_one(self, doc):
        self.rows.append(dict(doc))

    async def update_one(self, query, update):
        for row in self.rows:
            if self._match(row, query):
                row.update(update.get("$set") or {})

    async def delete_one(self, query):
        self.rows = [r for r in self.rows if not self._match(r, query)]


def _car_payload(**over):
    base = {"brand": "toyota", "model": "camry", "trim": "gle",
            "year": 2021, "mileage_km": 85000, "transmission": "automatic",
            "fuel_type": "petrol", "plate": "ABC-1234", "vin": "JT1234567890",
            "documents": {"registration": {"expiry": "2099-01-01"},
                          "inspection": {"expiry": "2099-01-01"},
                          "insurance": {"expiry": "2020-01-01"}}}
    base.update(over)
    return base


def test_create_list_isolation_and_validation():
    coll = _Coll()
    car = run(cf.create_car(coll, "u1", "SA", _car_payload()))
    assert car["brand"] == "toyota" and car["plate"] == "ABC-1234"
    assert len(run(cf.list_cars(coll, "u1", "SA"))) == 1
    assert run(cf.list_cars(coll, "u1", "EG")) == []
    assert run(cf.list_cars(coll, "u2", "SA")) == []
    with pytest.raises(cf.CarFileError) as exc:
        run(cf.get_car(coll, "u2", car["id"], "SA"))
    assert exc.value.status == 404
    with pytest.raises(cf.CarFileError):
        run(cf.create_car(coll, "u1", "SA", {"brand": "x"}))
    with pytest.raises(cf.CarFileError):
        run(cf.create_car(coll, "u1", "SA", _car_payload(year=1800)))
    # smuggled server fields dropped
    car2 = run(cf.create_car(coll, "u1", "SA",
                             _car_payload(user_id="hacker", status="x")))
    assert car2["user_id"] == "u1" and "status" not in car2


def test_records_mileage_and_reminders():
    coll = _Coll()
    soon = (date.today() + timedelta(days=10)).isoformat()
    car = run(cf.create_car(coll, "u1", "SA", _car_payload(
        documents={"insurance": {"expiry": soon},
                   "registration": {"expiry": "2020-01-01"}})))
    car = run(cf.add_record(coll, "u1", car["id"], "SA", {
        "kind": "service", "date": "2026-01-05", "title": "تغيير زيت",
        "mileage_km": 90000, "cost": 350, "currency": "SAR",
        "receipt_url": "https://x/r.jpg"}))
    assert car["mileage_km"] == 90000  # odometer advanced
    car = run(cf.add_record(coll, "u1", car["id"], "SA", {
        "kind": "accident", "date": "2025-06-01", "title": "صدمة خلفية",
        "severity": "minor", "mileage_km": 80000}))
    assert car["mileage_km"] == 90000  # never goes back
    kinds = {(r["type"], r.get("document"), r["status"])
             for r in car["reminders"]}
    assert ("document", "insurance", "expiring") in kinds
    assert ("document", "registration", "expired") in kinds
    assert car["summary"]["accident_history"] == "minor"
    assert car["summary"]["last_service_date"] == "2026-01-05"
    rec_id = car["records"][0]["id"]
    car = run(cf.delete_record(coll, "u1", car["id"], "SA", rec_id))
    assert len(car["records"]) == 1


def test_share_public_report_strips_private():
    coll = _Coll()
    car = run(cf.create_car(coll, "u1", "SA", _car_payload()))
    car = run(cf.add_record(coll, "u1", car["id"], "SA", {
        "kind": "service", "title": "صيانة دورية", "cost": 500,
        "receipt_url": "https://x/r.jpg"}))
    with pytest.raises(cf.CarFileError):
        run(cf.public_report(coll, car["id"], "anything"))  # not shared yet
    car = run(cf.set_share(coll, "u1", car["id"], "SA", True))
    token = car["share"]["token"]
    assert token
    report = run(cf.public_report(coll, car["id"], token))
    blob = str(report)
    assert "ABC-1234" not in blob and "JT1234567890" not in blob
    assert "receipt" not in blob and "cost" not in blob
    assert report["owner_reported"] is True
    with pytest.raises(cf.CarFileError):
        run(cf.public_report(coll, car["id"], "wrong-token"))
    run(cf.set_share(coll, "u1", car["id"], "SA", False))
    with pytest.raises(cf.CarFileError):
        run(cf.public_report(coll, car["id"], token))  # revoked


def test_sell_draft_and_trust_block():
    coll = _Coll()
    car = run(cf.create_car(coll, "u1", "SA", _car_payload()))
    for i in range(3):
        car = run(cf.add_record(coll, "u1", car["id"], "SA", {
            "kind": "service", "date": f"2025-0{i + 1}-01",
            "title": f"صيانة {i}"}))
    payload = cf.sell_draft_payload(coll.rows[0])
    assert payload["category"] == "cars"
    assert payload["subcategory"] == "cars_used"
    assert payload["custom_fields"]["car_file_id"] == car["id"]
    assert payload["custom_fields"]["service_history"] == "documented"
    assert payload["custom_fields"]["accident_history"] == "none"
    assert "ABC-1234" not in str(payload) and "JT1234567890" not in str(payload)

    listing = {"user_id": "u1", "country_code": "SA",
               "custom_fields": {"car_file_id": car["id"]}}
    trust = run(cf.trust_summary_for_listing(coll, listing))
    assert trust["service_records_count"] == 3 and trust["owner_reported"]
    # borrowed file id / wrong country shows nothing
    assert run(cf.trust_summary_for_listing(
        coll, {**listing, "user_id": "u2"})) is None
    assert run(cf.trust_summary_for_listing(
        coll, {**listing, "country_code": "EG"})) is None
    assert run(cf.trust_summary_for_listing(
        coll, {"user_id": "u1", "country_code": "SA",
               "custom_fields": {}})) is None
