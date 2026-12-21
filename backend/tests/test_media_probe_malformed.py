"""Malformed shapes must never crash media probing (posting path).

Proven on main before the fix: probe_mode with a huge-int env value
crashed ValueError (4300-digit str limit) and a non-mapping env
crashed AttributeError, breaking probe_url_duration's documented
"never raises"; parse_mp4/webm_duration crashed TypeError on str
data; enforce_measured crashed on videos=123 / short_video="x" /
huge-int measured seconds (OverflowError in math.isfinite), probed
the 1-char URL "h" for a bare-string videos value, and labelled
seconds=True as a measured 1-second duration.
"""
import sys
import types

import media_probe as m

sys.modules.setdefault(
    "adjacent_features",
    types.SimpleNamespace(SHORT_VIDEO_MAX_SECONDS=90))


def test_probe_mode_malformed_env_fails_soft():
    assert m.probe_mode({"SHORT_VIDEO_PROBE": 10 ** 5000}) == "best_effort"
    assert m.probe_mode({"SHORT_VIDEO_PROBE": True}) == "best_effort"
    assert m.probe_mode(123) == "best_effort"
    assert m.probe_mode({"SHORT_VIDEO_PROBE": "off"}) == "off"
    assert m.probe_mode({"SHORT_VIDEO_PROBE_REQUIRED": "1"}) == "required"
    assert m.probe_mode({}) == "best_effort"


def test_probe_url_never_raises_on_malformed_env():
    assert m.probe_url_duration(
        "https://res.cloudinary.com/x.mp4",
        env={"SHORT_VIDEO_PROBE": 10 ** 5000},
        which=lambda _b: None,
        client=types.SimpleNamespace(
            stream=lambda *a, **k: (_ for _ in ()).throw(OSError()))
        ) == (None, None, "unavailable")


def test_parsers_reject_non_bytes():
    assert m.parse_mp4_duration("x" * 100) is None
    assert m.parse_webm_duration("x" * 100) is None
    assert m.parse_container_duration(123) == (None, None)
    assert m.parse_mp4_duration(b"") is None


def test_enforce_malformed_shapes():
    unavailable = lambda u: (None, None, "unavailable")
    block = {"duration_seconds": 10}
    assert m.enforce_measured(block, videos=123,
                              probe=unavailable)["duration_probe"] \
        == "unavailable"
    assert m.enforce_measured("x", videos=[], probe=unavailable) == "x"
    seen = []
    m.enforce_measured(
        block, videos="https://res.cloudinary.com/x.mp4",
        probe=lambda u: (seen.append(u), (None, None, "unavailable"))[1])
    assert seen == ["https://res.cloudinary.com/x.mp4"]
    for bad in (10 ** 400, True, "30"):
        out = m.enforce_measured(
            block, videos=["https://a"],
            probe=lambda u, b=bad: (b, "ffprobe", "measured"))
        assert out["duration_probe"] == "unavailable", bad
        assert out["duration_seconds"] == 10


def test_enforce_healthy_unchanged():
    out = m.enforce_measured(
        {"duration_seconds": 10}, videos=["https://a"],
        probe=lambda u: (30.0, "ffprobe", "measured"))
    assert out["duration_seconds"] == 30.0
    assert out["duration_probe"] == "measured"
    assert m.url_probeable("https://res.cloudinary.com/x.mp4") is True
    assert m.url_probeable("https://evil.example/x.mp4") is False
