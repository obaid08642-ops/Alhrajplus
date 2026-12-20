"""Non-finite probe values are no measurement, never "measured"."""
import struct
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import media_probe as mp

try:
    import adjacent_features  # noqa: F401  (real module in repo)
except ImportError:  # standalone stage copy
    import types
    _stub = types.ModuleType("adjacent_features")
    _stub.SHORT_VIDEO_MAX_SECONDS = 90
    sys.modules["adjacent_features"] = _stub


def _webm(value, size=8):
    raw = struct.pack(">d" if size == 8 else ">f", value)
    return (b"\x1a\x45\xdf\xa3" + b"\x44\x89"
            + bytes([0x80 | size]) + raw + b"\x00" * 8)


def test_webm_nonfinite_duration_is_unmeasured():
    for bad in (float("inf"), float("-inf"), float("nan")):
        assert mp.parse_webm_duration(_webm(bad)) is None
        assert mp.parse_webm_duration(_webm(bad, size=4)) is None
        assert mp.parse_container_duration(_webm(bad)) == (None, None)
    # Normal values unchanged (30000 ticks x 1ms default scale).
    assert mp.parse_webm_duration(_webm(30000.0)) == 30.0


def test_ffprobe_nonfinite_duration_is_unmeasured():
    class Proc:
        returncode = 0
        stdout = '{"format": {"duration": "inf"}}'

    assert mp.ffprobe_duration(
        "https://res.cloudinary.com/x.mp4",
        runner=lambda *a, **k: Proc(),
        which=lambda name: "/bin/ffprobe") is None
    Proc.stdout = '{"format": {"duration": "1e400"}}'
    assert mp.ffprobe_duration(
        "https://res.cloudinary.com/x.mp4",
        runner=lambda *a, **k: Proc(),
        which=lambda name: "/bin/ffprobe") is None
    Proc.stdout = '{"format": {"duration": "42.5"}}'
    assert mp.ffprobe_duration(
        "https://res.cloudinary.com/x.mp4",
        runner=lambda *a, **k: Proc(),
        which=lambda name: "/bin/ffprobe") == 42.5


def test_enforce_nonfinite_measurement_keeps_declaration_labelled():
    block = {"duration_seconds": 30}
    out = mp.enforce_measured(
        block, videos=["https://res.cloudinary.com/x.webm"],
        env={}, probe=lambda u: (float("nan"), "webm_duration",
                                 "measured"))
    assert out["duration_seconds"] == 30
    assert out["duration_probe"] == "unavailable"
