"""Phone secrecy on FastAPI listing detail (2026-12-22, tightened
2026-12-23).

Pure-helper tests: no server import, no DB. The two detail handlers
(GET /listings/{id}, GET /listings/by-slug/{slug}) both route through
phone_privacy.apply_detail_phone_privacy. Law: the number never
rides the detail payload to a non-owner (guest OR signed-in); it
leaves only via POST /listings/{id}/reveal-contact (auth + country
isolation + rate limit + audit). Owner/self view is unchanged.
"""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from phone_privacy import apply_detail_phone_privacy  # noqa: E402

ACCOUNT_FULL = "+201000000001"
ACCOUNT_LOCAL = "01000000001"
CUSTOM = "+201111111111"


def _run(item_over=None, seller_over=None, viewer=None):
    item = {"id": "l1", "user_id": "seller1", "show_phone": True,
            "contact_hidden": False, "contact_phone": ACCOUNT_FULL,
            "contact_phone_source": "account"}
    item.update(item_over or {})
    seller = {"id": "seller1", "phone": ACCOUNT_LOCAL,
              "phone_full": ACCOUNT_FULL}
    seller.update(seller_over or {})
    apply_detail_phone_privacy(item, seller, viewer)
    return item, seller


def test_guest_never_gets_full_or_local_phone():
    item, seller = _run(viewer=None)
    assert seller["phone_full"] is None
    assert seller["phone"] is None
    assert item["contact_phone"] is None
    assert seller["has_phone"] is True
    assert seller["phone_reveal_requires_auth"] is True


def test_guest_custom_number_also_hidden():
    item, seller = _run(
        {"contact_phone": CUSTOM, "contact_phone_source": "custom"},
        viewer=None)
    assert seller["phone_full"] is None
    assert seller["phone"] is None
    assert item["contact_phone"] is None
    assert seller["has_phone"] is True


def test_signed_in_non_owner_gets_no_number_in_detail():
    # Direct call/WhatsApp must go through reveal-contact; a signed-in
    # detail payload carrying the number bypassed that gate entirely.
    item, seller = _run(viewer={"id": "buyer1"})
    assert seller["phone_full"] is None
    assert seller["phone"] is None
    assert item["contact_phone"] is None
    assert seller["has_phone"] is True
    assert seller["phone_reveal_requires_auth"] is False
    assert seller["phone_reveal_available"] is True


def test_owner_self_view_unchanged_when_shown():
    item, seller = _run(viewer={"id": "seller1"})
    assert seller["phone_full"] == ACCOUNT_FULL


def test_signed_in_custom_number_also_only_via_reveal():
    item, seller = _run(
        {"contact_phone": CUSTOM, "contact_phone_source": "custom"},
        viewer={"id": "buyer1"})
    assert seller["phone_full"] is None
    assert seller["phone"] is None
    assert item["contact_phone"] is None
    assert seller["has_phone"] is True


def test_show_phone_false_hides_from_everyone():
    for viewer in (None, {"id": "buyer1"}, {"id": "seller1"}):
        item, seller = _run({"show_phone": False}, viewer=viewer)
        assert seller["phone_full"] is None
        assert seller["phone"] is None
        assert seller["has_phone"] is False
        assert seller["phone_reveal_requires_auth"] is False


def test_contact_hidden_hides_from_everyone():
    for viewer in (None, {"id": "buyer1"}):
        item, seller = _run({"contact_hidden": True}, viewer=viewer)
        assert seller["phone_full"] is None
        assert seller["has_phone"] is False


def test_malformed_show_phone_fails_closed():
    for bad in ("false", "true", 0, None, [], {}):
        item, seller = _run({"show_phone": bad}, viewer={"id": "buyer1"})
        assert seller["phone_full"] is None, bad


def test_missing_show_phone_keeps_historical_default_for_owner():
    item, seller = _run(viewer={"id": "seller1"})
    del item["show_phone"]
    seller = {"id": "seller1", "phone": ACCOUNT_LOCAL,
              "phone_full": ACCOUNT_FULL}
    apply_detail_phone_privacy(item, seller, {"id": "seller1"})
    assert seller["phone_full"] == ACCOUNT_FULL
    # ...and a signed-in non-owner still gets flags only.
    seller = {"id": "seller1", "phone": ACCOUNT_LOCAL,
              "phone_full": ACCOUNT_FULL}
    apply_detail_phone_privacy(item, seller, {"id": "buyer1"})
    assert seller["phone_full"] is None
    assert seller["has_phone"] is True


def test_guest_without_any_number_advertises_nothing():
    item, seller = _run({"contact_phone": None},
                        {"phone": None, "phone_full": None}, viewer=None)
    assert seller["has_phone"] is False
    assert seller["phone_reveal_requires_auth"] is False


def test_missing_seller_is_safe():
    item = {"show_phone": True, "contact_hidden": False,
            "contact_phone": ACCOUNT_FULL}
    apply_detail_phone_privacy(item, None, None)
    assert item["contact_phone"] is None


def test_owner_custom_number_wins_without_account_local():
    item, seller = _run(
        {"contact_phone": CUSTOM, "contact_phone_source": "custom"},
        viewer={"id": "seller1"})
    assert seller["phone_full"] == CUSTOM
    assert seller["phone"] is None


def test_reveal_phone_resolution():
    from phone_privacy import contact_phone_for_reveal
    item = {"id": "l1", "user_id": "seller1", "show_phone": True,
            "contact_hidden": False, "contact_phone": CUSTOM,
            "contact_phone_source": "custom"}
    seller = {"id": "seller1", "phone": ACCOUNT_LOCAL,
              "phone_full": ACCOUNT_FULL}
    assert contact_phone_for_reveal(item, seller) == CUSTOM
    item["contact_phone_source"] = "account"
    assert contact_phone_for_reveal(item, seller) == ACCOUNT_FULL
    item["show_phone"] = False
    assert contact_phone_for_reveal(item, seller) is None
    assert contact_phone_for_reveal(
        item, seller, is_owner=True) == ACCOUNT_FULL
    item["show_phone"] = "false"
    assert contact_phone_for_reveal(item, seller) is None
    item["show_phone"] = True
    item["contact_hidden"] = True
    assert contact_phone_for_reveal(item, seller) is None
    assert contact_phone_for_reveal(
        item, {"phone_full": "123"}) is None
