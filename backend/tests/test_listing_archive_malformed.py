"""Malformed archive config must fall back, never mint 1 day."""
from listing_archive import _bounded_int, grace_days


def test_bool_or_fractional_grace_falls_back_to_default():
    # bool is an int subclass; 1.9 truncates: both minted a 1-day grace
    # window (archiving 89 days early) instead of the 90-day default.
    assert _bounded_int(True, 90, 0, 3650) == 90
    assert _bounded_int(1.9, 90, 0, 3650) == 90
    assert grace_days({"LISTING_ARCHIVE_GRACE_DAYS": True}) == 90
    assert grace_days({"LISTING_ARCHIVE_GRACE_DAYS": 1.9}) == 90
    # Non-mapping env crashed on .get before the fix.
    assert grace_days(["LISTING_ARCHIVE_GRACE_DAYS=1"]) == 90
    # Healthy values unchanged.
    assert _bounded_int(30, 90, 0, 3650) == 30
    assert _bounded_int(30.0, 90, 0, 3650) == 30
    assert _bounded_int("30", 90, 0, 3650) == 30
    assert grace_days({"LISTING_ARCHIVE_GRACE_DAYS": "45"}) == 45
    assert grace_days({}) == 90
