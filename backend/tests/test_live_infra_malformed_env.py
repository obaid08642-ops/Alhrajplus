"""live_infra malformed-env tests (fail-closed honest label).

A malformed config must never claim camera streaming is configured:
non-string provider values are unset, not stringified into provider
names; a non-string flag never enables; a non-mapping env reads as
disabled instead of crashing.
"""
import live_infra as li

FULL = {"LIVE_CAMERA_ENABLED": "1", "LIVE_INGEST_PROVIDER": "ing",
        "LIVE_CDN_PROVIDER": "cdn", "LIVE_MODERATION_PROVIDER": "mod"}


def test_valid_config_unchanged():
    assert li.status(env=dict(FULL))["state"] == "configured"
    assert li.status(env={})["state"] == "disabled"
    env = {"LIVE_CAMERA_ENABLED": " yes ", "LIVE_INGEST_PROVIDER": " ing "}
    st = li.status(env=env)
    assert st["state"] == "misconfigured"
    assert st["providers"]["ingest"] == "ing"
    assert st["missing_required_legs"] == ["cdn", "moderation"]
    assert li.public_streaming_label(env=dict(FULL)) == "not_configured"


def test_non_string_providers_never_configure():
    for bad in (True, 123, b"mod", ["x"], {"a": 1}, object()):
        env = dict(FULL, LIVE_INGEST_PROVIDER=bad,
                   LIVE_CDN_PROVIDER=bad, LIVE_MODERATION_PROVIDER=bad)
        st = li.status(env=env)
        assert st["state"] == "misconfigured", bad
        assert st["streaming"] == "not_configured", bad
        assert st["missing_required_legs"] == [
            "ingest", "cdn", "moderation"], bad


def test_non_string_flag_never_enables_and_bad_env_is_disabled():
    for bad in (1, True, b"1", ["1"]):
        assert li.flag_enabled({"LIVE_CAMERA_ENABLED": bad}) is False
    for bad_env in (["LIVE_CAMERA_ENABLED=1"], "1", 42):
        st = li.status(env=bad_env)
        assert st["state"] == "disabled"
        assert st["streaming"] == "not_configured"
        assert st["camera_live"] is False
