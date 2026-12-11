"""Overnight queue: live-infra seam, short-video probe, possession
OCR hook, licence queue contract, dialect pack, translation audit."""
import json
import pathlib
import shutil
import struct
import subprocess
import sys

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
import adjacent_features as adj  # noqa: E402
import live_infra  # noqa: E402
import media_probe  # noqa: E402
import possession_ocr  # noqa: E402
import trust_sweep as ts  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parents[2]
SERVER = (ROOT / "backend" / "server.py").read_text(encoding="utf-8")


# ---------------------------------------------------------- 1. live infra

def test_live_flag_off_is_not_configured():
    st = live_infra.status({})
    assert st["state"] == "disabled"
    assert st["streaming"] == "not_configured"
    assert st["camera_live"] is False
    assert adj.room_public_block({})["streaming"] == "not_configured"
    assert adj.room_public_block(
        {"live_room": {"status": "live"}})["streaming"] \
        == "not_configured"


def test_live_flag_on_missing_legs_fails_closed():
    env = {"LIVE_CAMERA_ENABLED": "1",
           "LIVE_INGEST_PROVIDER": "vendor-x"}
    st = live_infra.status(env)
    assert st["state"] == "misconfigured"
    assert st["streaming"] == "not_configured"
    assert set(st["missing_required_legs"]) == {"cdn", "moderation"}


def test_live_fully_named_still_null_adapters():
    env = {"LIVE_CAMERA_ENABLED": "1",
           "LIVE_INGEST_PROVIDER": "a", "LIVE_CDN_PROVIDER": "b",
           "LIVE_MODERATION_PROVIDER": "c"}
    st = live_infra.status(env)
    assert st["state"] == "configured"
    # Public label stays honest until a real adapter exists.
    assert live_infra.public_streaming_label(env) \
        == "not_configured"
    # Naming providers never fabricates a stream: adapters refuse.
    assert st["camera_live"] is False
    with pytest.raises(live_infra.LiveNotConfigured):
        live_infra.adapters(env)["ingest"].create_publish_session(
            listing_id="l1", country_code="SA", seller_id="u1")
    with pytest.raises(live_infra.LiveNotConfigured):
        live_infra.adapters(env)["moderation"].kill(
            "s1", reason="test")


# ------------------------------------------------------ 2. licence queue

def test_licence_queue_contract_in_server():
    assert '@api.get("/admin/licence-verifications")' in SERVER
    assert '@api.get("/admin/live-infra")' in SERVER
    # Masked only: queue selects declared block, exposes masked,
    # and the hash field name never appears in the queue payload.
    queue_src = SERVER.split("admin_licence_queue")[1].split(
        "@api.get(\"/admin/live-infra\")")[0]
    assert "number_masked" in queue_src
    assert "number_hash" not in queue_src
    # Reject is recorded distinctly from pending; new declaration
    # clears the review outcome.
    assert '"status": "approved" if body.verified else "rejected"' \
        in SERVER
    assert SERVER.count('"licence_review": None') >= 2


# --------------------------------------------------- 3. duration probe

def _mp4_bytes(timescale=1000, duration=45000, version=0):
    if version == 1:
        body = b"\x01\x00\x00\x00" + b"\x00" * 16 \
            + struct.pack(">I", timescale) \
            + struct.pack(">Q", duration)
    else:
        body = b"\x00\x00\x00\x00" + b"\x00" * 8 \
            + struct.pack(">I", timescale) \
            + struct.pack(">I", duration)
    mvhd = struct.pack(">I", len(body) + 8) + b"mvhd" + body
    moov = struct.pack(">I", len(mvhd) + 8) + b"moov" + mvhd
    ftyp = struct.pack(">I", 16) + b"ftypisom\x00\x00\x00\x00"
    return ftyp + moov


def test_mp4_mvhd_parser_v0_v1():
    assert media_probe.parse_mp4_duration(_mp4_bytes()) == 45.0
    assert media_probe.parse_mp4_duration(
        _mp4_bytes(timescale=600, duration=54000, version=1)) == 90.0
    assert media_probe.parse_mp4_duration(b"not a video") is None
    assert media_probe.parse_mp4_duration(b"") is None


def _webm_bytes(duration_ticks=30000.0, scale=1_000_000):
    def elem(eid, payload):
        return eid + bytes([0x80 | len(payload)]) + payload
    info = elem(b"\x2a\xd7\xb1", scale.to_bytes(3, "big")) \
        + elem(b"\x44\x89", struct.pack(">d", duration_ticks))
    return b"\x1a\x45\xdf\xa3" + b"\x00" * 8 + info


def test_webm_duration_parser():
    assert media_probe.parse_webm_duration(_webm_bytes()) == 30.0
    assert media_probe.parse_container_duration(
        _webm_bytes())[1] == "webm_duration"


def test_ffprobe_runner_and_host_allowlist():
    class Proc:
        returncode = 0
        stdout = json.dumps({"format": {"duration": "12.34"}})
    seen = {}

    def runner(cmd, **kw):
        seen["cmd"] = cmd
        return Proc()
    url = "https://res.cloudinary.com/demo/video/upload/v1/x.mp4"
    assert media_probe.ffprobe_duration(
        url, runner=runner, which=lambda _: "/usr/bin/ffprobe") \
        == 12.34
    assert seen["cmd"][-1] == url
    # SSRF boundary: non-allowlisted / non-https never probed.
    for bad in ("https://evil.example/x.mp4",
                "http://res.cloudinary.com/x.mp4",
                "https://user:pw@res.cloudinary.com/x.mp4",
                "file:///etc/passwd", "", None):
        assert media_probe.probe_url_duration(bad)[2] \
            == "not_probeable"


def test_probe_never_raises_on_broken_client_env(monkeypatch):
    # Regression (smoke): httpx.Client() itself raised on a
    # malformed proxy env and 500'd listing creation. Probing
    # must degrade to "unavailable", never break posting.
    import types
    fake = types.SimpleNamespace(
        Client=lambda **kw: (_ for _ in ()).throw(
            ValueError("Invalid port")))
    monkeypatch.setitem(sys.modules, "httpx", fake)
    url = "https://res.cloudinary.com/demo/video/upload/v1/x.mp4"
    assert media_probe.probe_url_duration(
        url, which=lambda _: None) == (None, None, "unavailable")


def test_enforce_measured_replaces_and_bounds():
    block = {"enabled": True, "duration_seconds": 10.0,
             "duration_declared": True, "poster_url": None}
    out = media_probe.enforce_measured(
        block, videos=["https://res.cloudinary.com/x.mp4"],
        probe=lambda u: (45.0, "ffprobe", "measured"))
    assert out["duration_seconds"] == 45.0
    assert out["duration_declared"] is False
    assert out["duration_source"] == "ffprobe"
    with pytest.raises(ValueError):
        media_probe.enforce_measured(
            block, videos=["https://res.cloudinary.com/x.mp4"],
            probe=lambda u: (120.0, "ffprobe", "measured"))
    # Unmeasured keeps the declaration, labelled.
    out = media_probe.enforce_measured(
        block, videos=["https://res.cloudinary.com/x.mp4"],
        probe=lambda u: (None, None, "unavailable"))
    assert out["duration_declared"] is True
    assert out["duration_probe"] == "unavailable"
    # Required mode fails closed.
    with pytest.raises(ValueError):
        media_probe.enforce_measured(
            block, videos=["https://res.cloudinary.com/x.mp4"],
            env={"SHORT_VIDEO_PROBE_REQUIRED": "1"},
            probe=lambda u: (None, None, "unavailable"))
    # Off mode never probes.
    out = media_probe.enforce_measured(
        block, videos=[], env={"SHORT_VIDEO_PROBE": "off"},
        probe=lambda u: (_ for _ in ()).throw(AssertionError))
    assert out["duration_probe"] == "disabled"


@pytest.mark.skipif(not shutil.which("ffmpeg")
                    or not shutil.which("ffprobe"),
                    reason="ffmpeg/ffprobe not installed")
def test_real_ffprobe_measures_generated_clip(tmp_path):
    clip = tmp_path / "clip.mp4"
    subprocess.run(
        ["ffmpeg", "-y", "-f", "lavfi", "-i",
         "color=c=black:s=64x64:d=3", "-pix_fmt", "yuv420p",
         str(clip)], capture_output=True, check=True, timeout=60)
    seconds = media_probe.ffprobe_duration(str(clip))
    assert seconds is not None and 2.5 <= seconds <= 3.5
    # Pure parser agrees on the real container too.
    parsed = media_probe.parse_mp4_duration(clip.read_bytes())
    assert parsed is not None and 2.5 <= parsed <= 3.5


# ------------------------------------------------------ 4. possession OCR

class _FakeOcr:
    name = "fake"

    def __init__(self, text):
        self.text = text
        self.seen = []

    def extract_text(self, photo_url):
        self.seen.append(photo_url)
        return self.text


def test_ocr_no_provider_is_honest_unavailable():
    out = possession_ocr.evaluate(
        "https://res.cloudinary.com/p.jpg", "ABC234", env={})
    assert out == {"status": "unavailable", "provider": "none",
                   "platform_ocr_verified": False}
    # Plain-http provider URL is refused (photos never go there).
    assert isinstance(possession_ocr.provider_from_env(
        {"POSSESSION_OCR_URL": "http://ocr.example/x"}),
        possession_ocr.NullOcrProvider)


def test_ocr_match_is_local_and_only_match_verifies():
    fake = _FakeOcr("code: a b c-2 3 4 !")
    out = possession_ocr.evaluate(
        "https://res.cloudinary.com/p.jpg", "ABC234", provider=fake)
    assert out["status"] == "matched"
    assert out["platform_ocr_verified"] is True
    out = possession_ocr.evaluate(
        "https://res.cloudinary.com/p.jpg", "ABC234",
        provider=_FakeOcr("ZZZZZZ"))
    assert out["status"] == "not_matched"
    assert out["platform_ocr_verified"] is False
    out = possession_ocr.evaluate(
        "https://res.cloudinary.com/p.jpg", "ABC234",
        provider=_FakeOcr(None))
    assert out["status"] == "unavailable"


def test_possession_badge_ocr_basis():
    from datetime import datetime, timedelta, timezone
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    base = {"photo_url": "https://x/p.jpg",
            "completed_at": now.isoformat(),
            "badge_expires_at": (now + timedelta(days=7)).isoformat()}
    legacy = ts.possession_public_block({"possession": base}, now)
    assert legacy["platform_ocr_verified"] is False
    assert legacy["basis"] == "seller_photo_with_one_time_code"
    matched = ts.possession_public_block({"possession": {
        **base, "ocr": {"status": "matched", "provider": "fake",
                        "platform_ocr_verified": True}}}, now)
    assert matched["platform_ocr_verified"] is True
    assert matched["basis"] == "seller_photo_ocr_code_matched"
    # A forged/inconsistent record cannot verify.
    forged = ts.possession_public_block({"possession": {
        **base, "ocr": {"status": "not_matched",
                        "platform_ocr_verified": True}}}, now)
    assert forged["platform_ocr_verified"] is False


# ------------------------------------------- 5+6. dialect + translation

def test_dialect_pack_in_sync():
    proc = subprocess.run(
        [sys.executable, "tools/gen_dialect_review_pack.py",
         "--check"], cwd=ROOT, capture_output=True, text=True)
    assert proc.returncode == 0, proc.stdout + proc.stderr
    pack = (ROOT / "docs" / "DIALECT-NATIVE-REVIEW-AR.md").read_text(
        encoding="utf-8")
    assert "سياكل" in pack and "دراجة (عجلة)" in pack


def test_translation_quality_guard():
    proc = subprocess.run(
        [sys.executable, "tools/audit_translation_quality.py"],
        cwd=ROOT, capture_output=True, text=True)
    assert proc.returncode == 0, proc.stdout + proc.stderr
