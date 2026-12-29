"""Phase 4 slice 4S: hub isolation, city pages, typed schema, controls
enforcement, analytics emission points, notification localization."""
import asyncio
import pathlib

import notification_i18n as ni
import seo_surfaces as seo
import server


# ---- hub country resolution -------------------------------------------
def test_hub_country_precedence():
    assert seo.hub_country("EG", {"cf-ipcountry": "SA"}, "KW") == "EG"
    assert seo.hub_country(None, {"cf-ipcountry": "EG"}, "KW") == "EG"
    assert seo.hub_country(None, {"x-vercel-ip-country": "QA"}, "KW") == "QA"
    assert seo.hub_country(None, {}, "KW") == "KW"
    assert seo.hub_country("XX", {"cf-ipcountry": "US"}, None) == "SA"
    assert seo.hub_country(None, None, None) == "SA"


def test_category_hub_html_is_single_market():
    category = server._category_definition("phones")
    eg = server._category_seo_html(
        category, 12, [], "EG", distinct_sellers=4,
        capsule={"distinct_local_text": True, "text_ar": "حقائق"})
    assert "موبايلات وتابلت" in eg
    assert "في مصر" in eg
    assert "canonical\" href=\"https://www.shaary.net/category/phones?country_code=EG\"" in eg
    # Hreflang only to indexable country hubs (S1 re-review): with no
    # per-country counts supplied, only this hub (count=12, S3 gate) is claimed;
    # ar-SA appears when SA is passed as indexable.
    assert 'hreflang="ar-EG"' in eg and 'hreflang="x-default"' in eg
    assert 'hreflang="ar-SA"' not in eg
    both = server._category_seo_html(
        category, 12, [], "EG", indexable_countries=["EG", "SA"],
        distinct_sellers=4,
        capsule={"distinct_local_text": True, "text_ar": "حقائق"})
    assert 'hreflang="ar-SA"' in both
    # Cross-country body links follow the hreflang rule: only
    # indexable hubs are linked (S3 closure: thin hubs are
    # 404/noindex for bots, linking them wastes crawl).
    assert "country_code=SA" not in eg
    assert "country_code=SA" in both


# ---- typed structured data --------------------------------------------
def _schema(listing):
    return server._listing_seo_schema(
        listing, "https://www.shaary.net",
        "https://www.shaary.net/listing/x")


def test_job_posting_schema_complete():
    schema = _schema({
        "id": "j1", "title": "محاسب", "description": "وصف الوظيفة",
        "category": "jobs", "city": "الرياض", "country_code": "SA",
        "created_at": "2026-12-01T00:00:00+00:00", "images": [],
        "custom_fields": {
            "job_title": "محاسب عام", "company_name": "شركة الأفق",
            "employment_type": "full_time", "workplace_type": "on_site",
            "salary_min": 5000, "salary_max": 7000,
            "salary_period": "monthly", "salary_currency": "SAR",
            "application_deadline": "2027-01-15", "vacancies": 2,
        }})
    assert schema["@type"] == "JobPosting"
    assert schema["employmentType"] == "FULL_TIME"
    assert schema["validThrough"] == "2027-01-15"
    assert schema["datePosted"] == "2026-12-01"
    assert schema["hiringOrganization"]["name"] == "شركة الأفق"
    assert schema["jobLocation"]["address"]["addressLocality"] == "الرياض"
    assert schema["jobLocation"]["address"]["addressCountry"] == "SA"
    salary = schema["baseSalary"]
    assert salary["currency"] == "SAR"
    assert salary["value"]["minValue"] == 5000
    assert salary["value"]["maxValue"] == 7000
    assert salary["value"]["unitText"] == "MONTH"
    assert schema["totalJobOpenings"] == 2
    assert "offers" not in schema


def test_job_posting_remote_and_legacy_employment():
    schema = _schema({
        "id": "j2", "title": "مصمم", "description": "عن بعد",
        "category": "jobs", "city": "القاهرة", "country_code": "EG",
        "created_at": "2026-12-01T00:00:00+00:00", "images": [],
        "custom_fields": {"employment_type": "دوام جزئي",
                          "workplace_type": "remote"}})
    assert schema["employmentType"] == "PART_TIME"
    assert schema["jobLocationType"] == "TELECOMMUTE"
    assert schema["applicantLocationRequirements"]["name"] == "EG"
    assert "baseSalary" not in schema  # never invented


def test_vehicle_schema():
    schema = _schema({
        "id": "c1", "title": "كامري 2024", "description": "نظيفة",
        "category": "cars", "price": 95000, "currency_code": "SAR",
        "city": "الرياض", "country_code": "SA", "images": [],
        "custom_fields": {"brand": "toyota", "model": "camry",
                          "year": 2024, "kilometers": 22000,
                          "fuel": "petrol", "transmission": "automatic"}})
    assert schema["@type"] == "Vehicle"
    assert schema["vehicleModelDate"] == "2024"
    assert schema["mileageFromOdometer"]["value"] == 22000
    assert schema["offers"]["price"] == 95000


def test_real_estate_schema():
    schema = _schema({
        "id": "r1", "title": "شقة في المعادي", "description": "واسعة",
        "category": "realestate", "price": 2500000, "currency_code": "EGP",
        "city": "القاهرة", "district": "المعادي", "country_code": "EG",
        "created_at": "2026-12-01T00:00:00+00:00", "images": [],
        "custom_fields": {"rooms": 3, "bathrooms": 2, "area_m2": 145,
                          "deal_type": "sale"}})
    assert schema["@type"] == "RealEstateListing"
    assert schema["about"]["numberOfRooms"] == 3
    assert schema["about"]["floorSize"]["value"] == 145
    assert schema["about"]["address"]["addressCountry"] == "EG"
    assert schema["offers"]["priceCurrency"] == "EGP"


def test_price_mode_offer_honesty():
    base = {"id": "p1", "title": "طاولة", "description": "خشب",
            "category": "furniture", "city": "جدة", "country_code": "SA",
            "currency_code": "SAR", "images": []}
    free = _schema({**base, "price": 0,
                    "custom_fields": {"price_mode": "free"}})
    assert free["offers"]["price"] == 0
    on_request = _schema({**base, "price": 0,
                          "custom_fields": {"price_mode": "on_request"}})
    assert "offers" not in on_request
    negotiable = _schema({**base, "price": 500,
                          "custom_fields": {"price_mode": "negotiable"}})
    assert negotiable["offers"]["price"] == 500
    assert seo.price_text_ar({**base, "price": 0,
                              "custom_fields": {"price_mode": "free"}}) == "مجاني"
    assert "قابل للتفاوض" in seo.price_text_ar(
        {**base, "price": 500, "custom_fields": {"price_mode": "negotiable"}})


# ---- city landing pages ------------------------------------------------
_NODE = {"id": "sa-ruh", "name_ar": "الرياض", "country_code": "SA",
         "level": "adm2", "parent_id": "sa-central"}


def _city_listing(i):
    return {"id": f"l{i}", "slug": f"listing-{i}", "title": f"إعلان {i}",
            "price": 100 * i, "currency": "ر.س", "city": "الرياض",
            "custom_fields": {}}


def test_city_html_index_threshold_and_links():
    url_of = lambda l: f"https://www.shaary.net/listing/{l['slug']}"
    thin = seo.city_seo_html("https://www.shaary.net", _NODE, 2,
                             [_city_listing(1)], url_of)
    assert 'content="noindex, follow"' in thin
    rich = seo.city_seo_html(
        "https://www.shaary.net", _NODE, 25,
        [_city_listing(i) for i in range(1, 4)], url_of,
        category_links=[("سيارات في الرياض",
                         "https://www.shaary.net/city/sa-ruh/cars")],
        sibling_links=[("إعلانات جدة",
                        "https://www.shaary.net/city/sa-jed")],
        distinct_sellers=5,
        capsule={"distinct_local_text": True, "text_ar": "حقائق"})
    assert 'content="index, follow' in rich
    assert "إعلانات الرياض" in rich and "25" in rich
    assert "/city/sa-ruh/cars" in rich and "/city/sa-jed" in rich
    assert '"@type": "CollectionPage"' in rich
    assert "100 ر.س" in rich  # price in raw HTML


def test_city_category_html_canonical():
    url_of = lambda l: f"https://www.shaary.net/listing/{l['slug']}"
    html = seo.city_seo_html(
        "https://www.shaary.net", _NODE, 9, [_city_listing(1)], url_of,
        category={"key": "cars", "name_ar": "السيارات"})
    assert "إعلانات السيارات في الرياض" in html
    assert "/city/sa-ruh/cars" in html
    assert "category/cars?country_code=SA" in html


# ---- sitemap hub rows --------------------------------------------------
class _AggCursor:
    def __init__(self, rows):
        self.rows = rows

    async def to_list(self, length=None):
        return self.rows


class _AggListings:
    def __init__(self, rows):
        self.rows = rows

    def aggregate(self, pipeline):
        return _AggCursor(self.rows)


class _AggDB:
    def __init__(self, rows):
        self.listings = _AggListings(rows)


def test_sitemap_hub_rows_thresholds():
    rows = [
        {"_id": {"category": "cars", "country": "SA", "city_id": "sa-ruh"}, "n": 10,
         "sellers": ["a", "b", "c", "d"]},
        {"_id": {"category": "phones", "country": "SA", "city_id": "sa-ruh"}, "n": 2,
         "sellers": ["a", "b"]},
        {"_id": {"category": "cars", "country": "EG", "city_id": "eg-cai"}, "n": 1},
        {"_id": {"category": "bogus", "country": "SA", "city_id": "sa-ruh"}, "n": 99},
    ]
    previous = server.db
    server.db = _AggDB(rows)
    try:
        out = {row["path"]: (row["priority"], row["lastmod"])
           for row in asyncio.run(server._sitemap_hub_rows())}
    finally:
        server.db = previous
    assert "/category/cars?country_code=SA" in out
    # S3 gate: country-category/city >=10, city-category >=8;
    # EG cars has 1 listing and stays out of the sitemap.
    assert "/category/cars?country_code=EG" not in out
    assert "/city/sa-ruh" in out            # 12 total >= 10
    assert "/city/sa-ruh/cars" in out       # 10 >= 8
    assert "/city/sa-ruh/phones" not in out  # 2 < 8 thin
    assert "/city/eg-cai" not in out         # 1 < 10 thin


# ---- controls enforcement ----------------------------------------------
class _SettingsDB:
    def __init__(self, docs):
        self.docs = docs
        self.settings = self

    async def find_one(self, query, projection=None):
        value = self.docs.get(query.get("_key"))
        return {"value": value} if value is not None else None


def test_site_control_value_reads_stored_document():
    previous = server.db
    server.db = _SettingsDB({"site_controls_countries": {"disabled": ["QA"]}})
    try:
        value = asyncio.run(server._site_control_value("countries"))
        missing = asyncio.run(server._site_control_value("catalog"))
    finally:
        server.db = previous
    assert value == {"disabled": ["QA"]}
    assert missing == {}


def test_controls_enforcement_wired_in_create_and_categories():
    source = pathlib.Path(server.__file__).read_text(encoding="utf-8")
    assert "_country_disabled(effective_cc" in source
    assert "_moderation_needs_review(_mod_user, _mod_settings)" in source
    assert '"approved_listings_count": _approved_count' in source
    assert "_apply_catalog_overrides(localized, overrides)" in source
    assert "النشر متوقف مؤقتًا في دولتك" in source


# ---- analytics emission points -----------------------------------------
# S06: free events stay wired; economy events are never emitted.
def test_analytics_emission_points_wired():
    source = pathlib.Path(server.__file__).read_text(encoding="utf-8")
    import re
    for event in ("search", "contact_seller", "listing_created",
                  "listing_published", "favorite_added", "report_submitted",
                  "signup_completed", "login_completed", "auction_bid",
                  "share_created", "share_opened"):
        assert re.search(rf'_analytics_event\(\s*"{event}"', source), event
    for event in ("referral_registered", "referral_qualified",
                  "boost_purchased", "boost_expired", "coins_earned",
                  "coins_spent", "share_qualified"):
        assert not re.search(
            rf'_analytics_event\(\s*"{event}"', source), event
    # client-emitted events stay client-side (no double counting)
    assert '_analytics_event("listing_view"' not in source
    assert '_analytics_event("chat_started"' not in source


def test_templates_cover_all_languages():
    for template_id, entry in ni.TEMPLATES.items():
        assert set(entry) == set(ni.LANGUAGES), template_id
    for kind, entry in ni.EMAIL_STRINGS.items():
        assert set(entry) == set(ni.LANGUAGES), kind


def test_render_by_language_with_arabic_fallback():
    title, _ = ni.render("listing_approved", "en", title="Car")
    assert "approved" in title
    title_ar, _ = ni.render("listing_approved", "xx", title="سيارة")
    assert "الموافقة" in title_ar
    title_fr, body_fr = ni.render("auction_outbid", "fr", title="X",
                                  amount=5, currency="SAR")
    assert "surenchéri" in title_fr and "5" in body_fr


def test_email_strings_direction_and_subject():
    en = ni.email_strings("password_reset", "en", "Nayf")
    assert en["dir"] == "ltr" and "Reset" in en["subject"]
    ar = ni.email_strings("verify_email", "ar", "")
    assert ar["dir"] == "rtl" and "تأكيد" in ar["subject"]


class _NotifDB:
    def __init__(self, language):
        self.language = language
        self.inserted = []
        self.users = self
        self.notifications = self

    async def find_one(self, query, projection=None):
        return {"language": self.language}

    async def insert_one(self, doc):
        self.inserted.append(doc)


def test_send_user_notification_renders_recipient_language(monkeypatch):
    fake = _NotifDB("en")
    previous = server.db
    server.db = fake

    async def fake_push(*args, **kwargs):
        return {"expo": 0, "web": 0}
    monkeypatch.setattr(server, "_send_push", fake_push)
    try:
        asyncio.run(server._send_user_notification(
            "u1", ntype="listing_approved", url="/listing/x",
            template="listing_approved", params={"title": "Car"}))
    finally:
        server.db = previous
    doc = fake.inserted[0]
    assert "approved" in doc["title"]
    assert doc["language"] == "en" and doc["template"] == "listing_approved"


def test_send_user_notification_legacy_text_unchanged(monkeypatch):
    fake = _NotifDB("fr")
    previous = server.db
    server.db = fake

    async def fake_push(*args, **kwargs):
        return {"expo": 0, "web": 0}
    monkeypatch.setattr(server, "_send_push", fake_push)
    try:
        asyncio.run(server._send_user_notification(
            "u1", "عنوان الأدمن", "نص كما كُتب", "admin_broadcast", "/"))
    finally:
        server.db = previous
    assert fake.inserted[0]["title"] == "عنوان الأدمن"
