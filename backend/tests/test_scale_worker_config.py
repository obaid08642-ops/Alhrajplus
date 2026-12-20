"""Malformed worker env/payload numbers must not crash or un-bound
the scale worker (bare int() on env killed the pressure/archive
tasks silently and crashed startup on garbage concurrency)."""
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

import scale_worker as sw  # noqa: E402


def test_bounded_int_malformed_reads_as_default():
    for bad in ("garbage", "inf", float("inf"), float("nan"),
                [1], {"a": 1}, True, None, "9" * 5000):
        assert sw._bounded_int(bad, 8, 1, 256) == 8


def test_bounded_int_clamps_and_preserves_ordinary():
    assert sw._bounded_int("16", 8, 1, 256) == 16
    assert sw._bounded_int(8, 8, 1, 256) == 8
    assert sw._bounded_int("9" * 400, 8, 1, 256) == 256
    assert sw._bounded_int(-5, 60, 0, 86400) == 0
    assert sw._bounded_int(0, 3600, 0, 604800) == 0  # 0 still disables


def test_env_int_defaults(monkeypatch):
    monkeypatch.delenv("JOB_WORKER_CONCURRENCY", raising=False)
    assert sw._env_int("JOB_WORKER_CONCURRENCY", 8, 1, 256) == 8
    monkeypatch.setenv("JOB_WORKER_CONCURRENCY", "garbage")
    assert sw._env_int("JOB_WORKER_CONCURRENCY", 8, 1, 256) == 8
    monkeypatch.setenv("JOB_WORKER_CONCURRENCY", "32")
    assert sw._env_int("JOB_WORKER_CONCURRENCY", 8, 1, 256) == 32
