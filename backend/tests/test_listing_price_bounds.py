"""Listing price/title bounds: create and edit enforce the same rules.

A negative price was accepted on create and edit (and games
cheapest-first sorting); an edit could also bypass the create-time
title/description length rules.
"""
import pytest
from pydantic import ValidationError

import server


def _listing(**over):
    body = dict(title="سيارة للبيع", description="وصف كافٍ للإعلان", category="cars", city="الرياض")
    body.update(over)
    return server.ListingIn(**body)


def test_create_rejects_negative_price():
    with pytest.raises(ValidationError):
        _listing(price=-500)


def test_create_rejects_absurd_price():
    with pytest.raises(ValidationError):
        _listing(price=10**15)


def test_create_accepts_free_and_normal_prices():
    assert _listing(price=0).price == 0
    assert _listing(price=25000).price == 25000
    assert _listing().price is None


def test_edit_rejects_negative_price():
    with pytest.raises(ValidationError):
        server.ListingUpdateIn(price=-1)


def test_edit_title_description_parity_with_create():
    with pytest.raises(ValidationError):
        server.ListingUpdateIn(title="ab")
    with pytest.raises(ValidationError):
        server.ListingUpdateIn(description="x" * 4001)
    ok = server.ListingUpdateIn(title="عنوان صحيح", price=100)
    assert ok.price == 100
