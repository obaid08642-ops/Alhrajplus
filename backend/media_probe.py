"""Server-side short-video duration probe.

Before this module the 90s short-video bound was enforced only on
the client-DECLARED duration. Now the server measures the real
file when it can and enforces the same bound on the measurement:

1. ffprobe (when the binary exists) against the media URL — the
   host allowlist below is the SSRF boundary; ffprobe never sees
   an arbitrary user URL.
2. Pure-Python container parsers (MP4/MOV ``mvhd``, WebM EBML
   ``Duration``) over fetched head/tail ranges when ffprobe is
   absent. No third-party dependency either way.

Honesty contract: a measured duration replaces the declared one
and is labelled with its source; when no probe can measure, the
declared value stands LABELLED declared (never silently upgraded
to "measured"). ``SHORT_VIDEO_PROBE_REQUIRED=1`` flips that to
fail-closed for deployments that would rather refuse than trust
a declaration. ``SHORT_VIDEO_PROBE=off`` disables probing.
"""
from __future__ import annotations

import json
import math
import os
import shutil
import struct
import subprocess
from urllib.parse import urlparse

# Same boundary as the media-hash fetcher in server.py: uploaded
# media lives on Cloudinary; anything else is not probed.
ALLOWED_HOSTS = {"res.cloudinary.com"}
PROBE_TIMEOUT_SECONDS = 5
_RANGE_BYTES = 2 * 1024 * 1024


def _env_flag(env, name) -> str:
    # Stored/imported env shapes are untrusted: only a real mapping
    # with real string values counts. str() on a huge int crashes
    # (4300-digit limit) and a non-mapping has no .get — probing
    # must never break posting, so anything else is unset.
    if not isinstance(env, dict):
        try:
            env = dict(env)
        except Exception:
            return ""
    value = env.get(name)
    return value.strip().lower() if isinstance(value, str) else ""


def probe_mode(env=None) -> str:
    env = os.environ if env is None else env
    if _env_flag(env, "SHORT_VIDEO_PROBE") in ("off", "0", "false", "no"):
        return "off"
    if _env_flag(env, "SHORT_VIDEO_PROBE_REQUIRED") \
            in ("1", "true", "yes", "on"):
        return "required"
    return "best_effort"


def url_probeable(url) -> bool:
    try:
        parsed = urlparse(str(url or ""))
    except ValueError:
        return False
    return (parsed.scheme == "https"
            and parsed.netloc.lower() in ALLOWED_HOSTS
            and not parsed.username and not parsed.password)


# ---------------------------------------------------------- pure parsers

def parse_mp4_duration(data: bytes):
    """Seconds from an MP4/MOV ``mvhd`` box, or None.

    Walks top-level boxes (moov may sit at head or tail, so the
    caller may pass either range); inside moov, scans for mvhd.
    Version 0: 32-bit timescale/duration; version 1: 64-bit.
    """
    if not isinstance(data, (bytes, bytearray)) or len(data) < 16:
        return None
    idx = data.find(b"mvhd")
    while idx != -1:
        body = idx + 4
        if body + 4 <= len(data):
            version = data[body]
            try:
                if version == 1 and body + 32 <= len(data):
                    timescale = struct.unpack(
                        ">I", data[body + 20:body + 24])[0]
                    duration = struct.unpack(
                        ">Q", data[body + 24:body + 32])[0]
                elif version == 0 and body + 20 <= len(data):
                    timescale = struct.unpack(
                        ">I", data[body + 12:body + 16])[0]
                    duration = struct.unpack(
                        ">I", data[body + 16:body + 20])[0]
                else:
                    timescale = duration = 0
            except struct.error:
                timescale = duration = 0
            if timescale and duration:
                return duration / timescale
        idx = data.find(b"mvhd", idx + 4)
    return None


def _ebml_vint(data, pos):
    """(value, next_pos) for an EBML variable-length int, or
    (None, pos). Length marker bits are stripped for sizes; for
    element IDs the caller reads raw bytes instead."""
    if pos >= len(data):
        return None, pos
    first = data[pos]
    if first == 0:
        return None, pos
    length = 1
    mask = 0x80
    while not (first & mask):
        length += 1
        mask >>= 1
        if length > 8:
            return None, pos
    if pos + length > len(data):
        return None, pos
    value = first & (mask - 1)
    for i in range(1, length):
        value = (value << 8) | data[pos + i]
    return value, pos + length


def parse_webm_duration(data: bytes):
    """Seconds from a WebM/Matroska Segment Info Duration, or
    None. Duration is in TimestampScale units (default 1ms)."""
    if not isinstance(data, (bytes, bytearray)) or len(data) < 16:
        return None
    scale = 1_000_000  # ns per tick, Matroska default
    duration_ticks = None
    # Element IDs: TimestampScale 0x2AD7B1, Duration 0x4489.
    for element_id, is_scale in ((b"\x2a\xd7\xb1", True),
                                 (b"\x44\x89", False)):
        start = 0
        while True:
            idx = data.find(element_id, start)
            if idx == -1:
                break
            size, pos = _ebml_vint(data, idx + len(element_id))
            if size is None or size > 8 or pos + size > len(data):
                start = idx + 1
                continue
            raw = data[pos:pos + size]
            if is_scale:
                scale = int.from_bytes(raw, "big") or scale
            elif size == 4:
                duration_ticks = struct.unpack(">f", raw)[0]
            elif size == 8:
                duration_ticks = struct.unpack(">d", raw)[0]
            if duration_ticks is not None and not is_scale:
                break
            start = idx + 1
    if duration_ticks is None or not math.isfinite(duration_ticks) \
            or duration_ticks <= 0:
        return None
    seconds = duration_ticks * scale / 1e9
    return seconds if math.isfinite(seconds) and seconds > 0 else None


def parse_container_duration(data: bytes):
    """(seconds, source) from raw bytes, or (None, None)."""
    seconds = parse_mp4_duration(data)
    if seconds and math.isfinite(seconds):
        return seconds, "mp4_mvhd"
    seconds = parse_webm_duration(data)
    if seconds and math.isfinite(seconds):
        return seconds, "webm_duration"
    return None, None


# --------------------------------------------------------------- ffprobe

def ffprobe_duration(url, *, runner=None, which=None):
    """Seconds via ffprobe, or None. ``runner``/``which`` are
    injectable for tests; production uses subprocess/shutil."""
    which = which or shutil.which
    binary = which("ffprobe")
    if not binary:
        return None
    runner = runner or subprocess.run
    try:
        proc = runner(
            [binary, "-v", "error", "-show_entries",
             "format=duration", "-of", "json", "--", url],
            capture_output=True, text=True,
            timeout=PROBE_TIMEOUT_SECONDS)
    except Exception:
        return None
    if getattr(proc, "returncode", 1) != 0:
        return None
    try:
        payload = json.loads(proc.stdout or "{}")
        raw = payload["format"]["duration"]
        if isinstance(raw, bool):
            return None
        seconds = float(raw)
    except (ValueError, KeyError, TypeError, OverflowError):
        return None
    return seconds if math.isfinite(seconds) and seconds > 0 else None


# ------------------------------------------------------------- fetching

def _fetch_ranges(url, *, client=None):
    """Head + tail bytes for the pure parsers. Range requests
    keep this bounded; a server ignoring Range still caps at
    _RANGE_BYTES read. Returns list[bytes] (possibly empty)."""
    chunks = []
    headers_list = [{"Range": f"bytes=0-{_RANGE_BYTES - 1}"},
                    {"Range": f"bytes=-{_RANGE_BYTES}"}]
    if client is None:
        try:
            import httpx
            client = httpx.Client(timeout=PROBE_TIMEOUT_SECONDS,
                                  follow_redirects=False)
        except Exception:
            # e.g. a malformed proxy env: probing degrades to
            # "unavailable", it must never break posting.
            return chunks
        own = True
    else:
        own = False
    try:
        for headers in headers_list:
            try:
                with client.stream("GET", url,
                                   headers=headers) as resp:
                    if resp.status_code not in (200, 206):
                        continue
                    buf = b""
                    for part in resp.iter_bytes():
                        buf += part
                        if len(buf) >= _RANGE_BYTES:
                            break
                    chunks.append(buf[:_RANGE_BYTES])
            except Exception:
                continue
    finally:
        if own:
            client.close()
    return chunks


def probe_url_duration(url, *, env=None, runner=None, which=None,
                       client=None):
    """(seconds|None, source|None, status).

    status: "measured" | "unavailable" | "disabled" |
    "not_probeable". Never raises — probing must not break
    posting; enforcement policy lives in the caller.
    """
    mode = probe_mode(env)
    if mode == "off":
        return None, None, "disabled"
    if not url_probeable(url):
        return None, None, "not_probeable"
    try:
        seconds = ffprobe_duration(url, runner=runner, which=which)
        if seconds:
            return round(seconds, 1), "ffprobe", "measured"
        for chunk in _fetch_ranges(url, client=client):
            seconds, source = parse_container_duration(chunk)
            if seconds:
                return round(seconds, 1), source, "measured"
    except Exception:
        return None, None, "unavailable"
    return None, None, "unavailable"


def _finite(value) -> bool:
    try:
        return math.isfinite(value)
    except (OverflowError, TypeError, ValueError):
        return False


def enforce_measured(short_video: dict, *, videos, env=None,
                     probe=None) -> dict:
    """Apply the probe to a validated short_video block.

    ``probe`` is injectable (tests); default probes the first
    video URL. Measured > limit raises ValueError (same message
    family as the declared bound); measured within limit replaces
    the declaration; unmeasured keeps the declaration labelled,
    unless probe mode is "required" (fail closed).
    """
    from adjacent_features import SHORT_VIDEO_MAX_SECONDS
    if not isinstance(short_video, dict) or not short_video:
        return short_video
    mode = probe_mode(env)
    if mode == "off":
        return {**short_video, "duration_probe": "disabled"}
    # A bare string is one URL, not an iterable of 1-char URLs;
    # any other non-list/tuple shape simply has no probeable URL.
    if isinstance(videos, str):
        videos = [videos]
    elif not isinstance(videos, (list, tuple)):
        videos = []
    url = next((v for v in videos
                if isinstance(v, str) and v), None)
    probe = probe or (lambda u: probe_url_duration(u, env=env))
    seconds, source, status = probe(url)
    if status == "measured" and (
            isinstance(seconds, bool)
            or not isinstance(seconds, (int, float))
            or not _finite(seconds)):
        # A non-finite "measurement" is no measurement: never
        # label the declaration measured, never raise the
        # over-limit message for it.
        seconds, source, status = None, None, "unavailable"
    if status == "measured" and seconds is not None:
        if not (1 <= seconds <= SHORT_VIDEO_MAX_SECONDS):
            raise ValueError(
                "short_video.duration_seconds: الفيديو القصير حتى "
                f"{SHORT_VIDEO_MAX_SECONDS} ثانية "
                f"(المقاس {seconds})")
        return {**short_video,
                "duration_seconds": seconds,
                "duration_declared": False,
                "duration_source": source,
                "duration_probe": "measured"}
    if mode == "required":
        raise ValueError(
            "short_video: تعذر قياس مدة الفيديو على الخادم — "
            "أعد الرفع أو جرّب صيغة أخرى")
    return {**short_video, "duration_probe": status}
