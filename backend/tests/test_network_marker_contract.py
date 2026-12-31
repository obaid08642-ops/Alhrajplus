"""Guard for the ``network`` marker list in conftest.py.

The 20 legacy suites in NETWORK_TEST_FILES call a running backend
over HTTP and are skipped by default. This contract keeps that list
honest: every listed file must still exist (a deleted suite must be
a deliberate, reviewed removal from the list, not a silent loss),
must still be a live-server suite, and no unlisted suite may quietly
become one. It also locks the POST90 retirements whose tests were
removed with their surfaces, so the coverage that replaced them
cannot be dropped unnoticed.
"""
import os
import re

from conftest import NETWORK_TEST_FILES, all_routes

TESTS_DIR = os.path.dirname(os.path.abspath(__file__))


def _read(name):
    with open(os.path.join(TESTS_DIR, name), encoding="utf-8") as fh:
        return fh.read()


def test_network_list_is_exactly_the_20_live_server_suites():
    assert len(NETWORK_TEST_FILES) == 20
    for name in sorted(NETWORK_TEST_FILES):
        assert os.path.isfile(os.path.join(TESTS_DIR, name)), name
        src = _read(name)
        assert "REACT_APP_BACKEND_URL" in src, name
        assert "TestClient" not in src, name


def test_no_unlisted_suite_targets_a_live_server():
    # Suites may mention the env var (e.g. source-contract checks);
    # what makes a suite "network" is issuing real HTTP requests to
    # it. Flag any unlisted file doing both.
    for name in sorted(os.listdir(TESTS_DIR)):
        if not name.startswith("test_") or not name.endswith(".py"):
            continue
        if name in NETWORK_TEST_FILES or name == os.path.basename(__file__):
            continue
        src = _read(name)
        if "REACT_APP_BACKEND_URL" in src and re.search(
                r"(?<![\w.])requests\.(get|post|put|patch|delete|request|Session)\b", src):
            raise AssertionError(
                f"{name} calls a live server but is not in "
                "NETWORK_TEST_FILES (conftest.py)")


def test_post90_retired_surfaces_stay_retired():
    # geo/search|districts|cities and the duplicate ai price-suggest
    # endpoint were retired POST90; their tests were removed with
    # them and replaced by these locks plus locations-core country
    # isolation (test_locations_core) and the surviving suggest
    # endpoint's country tests (test_price_suggest_country).
    import server
    for name in ("geo_search", "geo_districts", "geo_cities",
                 "_geo_overpass_rows", "ai_price_suggest"):
        assert not hasattr(server, name), name
    paths = {r.path for r in all_routes(server.app)}
    assert "/api/geo/search" not in paths
    assert "/api/geo/districts" not in paths
    assert "/api/geo/cities" not in paths
