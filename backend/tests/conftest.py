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
    yield
    server = sys.modules.get("server")
    if server is not None and hasattr(server, "_LISTINGS_CACHE"):
        server._LISTINGS_CACHE.clear()
