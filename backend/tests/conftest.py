"""Shared test bootstrap.

Network regression suites intentionally target a running backend. This default
prevents module collection from crashing when the developer has not supplied a
URL; the test output will then clearly show connection failures until the local
mock/test server or staging URL is started.
"""
import os
import sys

import pytest

os.environ.setdefault("REACT_APP_BACKEND_URL", "http://127.0.0.1:8000")

# Startup refuses repository-known JWT/admin defaults outside an explicit
# dev/test environment (fail-closed); the test suite is exactly that.
os.environ.setdefault("APP_ENV", "test")

# The 20 legacy regression suites below call a *running* backend over
# HTTP (REACT_APP_BACKEND_URL) instead of importing the app in-process.
# Without a live server every one of them fails with connection-refused,
# which says nothing about the code and drowns real failures in the
# default run. They are therefore tagged with the ``network`` marker
# (registered in backend/pytest.ini) and skipped unless explicitly
# selected, e.g. ``pytest -m network`` against a local/staging server,
# or RUN_NETWORK_TESTS=1. The list is centralised here so the suites
# themselves stay untouched; a suite that stops needing a live server
# should be removed from this set, and a new live-server suite added.
NETWORK_TEST_FILES = frozenset({
    "test_haraj_plus.py",
    "test_iteration3_features.py",
    "test_iteration4_features.py",
    "test_iteration5_deals.py",
    "test_iteration6_features.py",
    "test_iteration7_x_oauth.py",
    "test_iteration8_snap_push.py",
    "test_iteration9_search.py",
    "test_iteration11_features.py",
    "test_iter12_features.py",
    "test_iter13_regression.py",
    "test_iter14_trip_egypt.py",
    "test_iter15_trip_ads.py",
    "test_iter16_features.py",
    "test_iter17_seo.py",
    "test_iter18_search.py",
    "test_iter19_push.py",
    "test_iter20_chat_ws.py",
    "test_iter21_i18n_categories.py",
    "test_new_features.py",
})


def all_routes(app):
    """Every effective route, flattening included routers.

    FastAPI >= 0.133 keeps include_router() entries as nested
    _IncludedRouter objects in all_routes(app) instead of flattening
    them (starlette 1.3.1 security upgrade); older versions
    flattened. Walk original_router recursively so route-contract
    tests see the same effective surface on either version.
    Paths already carry their full prefix in this codebase.
    """
    out = []
    seen = set()
    def walk(routes):
        for route in routes or ():
            if id(route) in seen:
                continue
            seen.add(id(route))
            original = getattr(route, "original_router", None)
            if original is not None:
                walk(getattr(original, "routes", ()))
            elif hasattr(route, "path"):
                out.append(route)
    walk(getattr(app, "routes", ()))
    return out

def pytest_collection_modifyitems(config, items):
    markexpr = config.option.markexpr or ""
    run_network = (
        os.environ.get("RUN_NETWORK_TESTS") == "1"
        or "network" in markexpr.replace("not network", "")
    )
    skip_network = pytest.mark.skip(
        reason="network suite: needs a running backend; "
               "run with -m network (REACT_APP_BACKEND_URL set)"
    )
    for item in items:
        if os.path.basename(str(item.fspath)) in NETWORK_TEST_FILES:
            item.add_marker(pytest.mark.network)
            if not run_network:
                item.add_marker(skip_network)



def _clear_phase_b_state(server):
    # Phase B: fleet dedupe + batched counters are process-wide;
    # without clearing, a view/click/ad counted in one suite
    # dedupes the same event in the next (combined-run failure).
    gate = getattr(server, "_DEDUPE_GATE", None)
    if gate is not None:
        gate.clear_local()
    batcher = getattr(server, "_COUNTER_BATCHER", None)
    if batcher is not None:
        batcher._mem.clear()
        batcher._events_since_flush = 0
    seller_batcher = getattr(server, "_SELLER_EVENT_BATCHER", None)
    if seller_batcher is not None:
        # POST90 coalesced seller events are process-wide too: a
        # buffered impression must not flush into the next suite.
        seller_batcher._buffer.clear()
        seller_batcher._seen_ids.clear()
        seller_batcher._buffered_events = 0
    seen = getattr(server, "_LISTING_EVENT_SEEN", None)
    if isinstance(seen, dict):
        seen.clear()
    ad_seen = getattr(server, "_AD_EVENT_SEEN", None)
    if isinstance(ad_seen, dict):
        ad_seen.clear()

@pytest.fixture(autouse=True)
def _clear_listings_cache_between_tests():
    """The in-process listings cache is keyed by URL only; suites
    that swap in a fresh mock DB otherwise read a previous suite's
    cached payload (batch-1 re-review: hide-mute + trust-filter
    suites failed combined, passed alone). Only touches the cache
    when a suite already imported the server module."""
    server = sys.modules.get("server")
    if server is not None and hasattr(server, "_LISTINGS_CACHE"):
        server._LISTINGS_CACHE.clear()
        # Load-ladder caches: same cross-suite staleness hazard.
        for _name in ("_SELLER_SIGNALS_CACHE", "_CATEGORIES_CACHE"):
            _cache = getattr(server, _name, None)
            if isinstance(_cache, dict):
                _cache.clear()
        _clear_phase_b_state(server)
    yield
    server = sys.modules.get("server")
    if server is not None and hasattr(server, "_LISTINGS_CACHE"):
        server._LISTINGS_CACHE.clear()
        for _name in ("_SELLER_SIGNALS_CACHE", "_CATEGORIES_CACHE"):
            _cache = getattr(server, _name, None)
            if isinstance(_cache, dict):
                _cache.clear()
        _clear_phase_b_state(server)
