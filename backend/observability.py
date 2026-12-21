"""Structured, secret-safe observability primitives (Task C).

Pure stdlib. Three jobs:

1. Logging: one-line JSON in production (``LOG_FORMAT=json``; text in
   dev/test unless overridden) so log platforms can index level /
   event / request_id / status / duration_ms instead of regexing
   prose. Every rendered message passes through :func:`redact_text`
   first -- provider error bodies, DSNs and bearer tokens have been
   logged verbatim by call sites before, and a formatter-level scrub
   is the one place that covers all of them.
2. Request correlation: validate-or-mint ``X-Request-ID`` values.
   Incoming ids are attacker-controlled, so only a conservative
   charset/length is echoed back or written to logs.
3. Health/metrics payload helpers: build version (non-secret env
   only), ISO timestamps, status classes and latency histogram
   buckets shared by /health, /health/ready and /api/_metrics.

Nothing here reads or returns secret values: version comes from a
fixed allowlist of build-metadata env names, and redaction only ever
removes text.
"""
from __future__ import annotations

import json
import logging
import math
import os
import re
import secrets
from datetime import datetime, timezone
from typing import Mapping, Optional

# ---------------------------------------------------------------------------
# Redaction
# ---------------------------------------------------------------------------
_REDACTIONS = (
    # scheme://user:pass@host (mongo/postgres/redis DSNs)
    (re.compile(r"([a-zA-Z][a-zA-Z0-9+.-]*://)[^/@\s:]+:[^/@\s]+@"),
     r"\1***:***@"),
    # Authorization: Bearer/Basic <value>
    (re.compile(r"(?i)\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}"),
     r"\1 ***"),
    # key=value / key: value / "key": "value" for secret-ish keys
    (re.compile(
        r"(?i)\b(password|passwd|secret|client_secret|token|access_token|"
        r"refresh_token|id_token|api[_-]?key|authorization|cookie|"
        r"set-cookie|private[_-]?key|dsn)\b(\s*[:=]\s*|\s*\"\s*:\s*\")"
        r"\"?[^\s\"',}\]]+"),
     r"\1\2***"),
    # JWTs anywhere (three base64url segments, header starts eyJ)
    (re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\."
                r"[A-Za-z0-9_-]{8,}\b"),
     "***jwt***"),
)


def redact_text(text: object) -> str:
    """Scrub credential-shaped substrings from a log message."""
    out = "" if text is None else str(text)
    for pattern, repl in _REDACTIONS:
        out = pattern.sub(repl, out)
    return out


# ---------------------------------------------------------------------------
# Request ids
# ---------------------------------------------------------------------------
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{7,63}$")


def valid_request_id(value: object) -> Optional[str]:
    """Return the incoming id iff it is safe to echo/log, else None."""
    if isinstance(value, str) and _REQUEST_ID_RE.match(value):
        return value
    return None


def new_request_id() -> str:
    return secrets.token_hex(16)


def resolve_request_id(incoming: object) -> str:
    return valid_request_id(incoming) or new_request_id()


# ---------------------------------------------------------------------------
# Build / health helpers
# ---------------------------------------------------------------------------
_VERSION_ENV_KEYS = ("GIT_SHA", "RENDER_GIT_COMMIT", "SOURCE_VERSION",
                     "APP_VERSION", "BUILD_SHA")
_VERSION_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def _env_str(env: object, key: str) -> str:
    """Env value iff env is a mapping and the value is a string.

    A malformed env (bare string/int, or non-string values from a
    hand-built config dict) must fail closed, never crash the
    health endpoint / logging setup that consult it.
    """
    if not isinstance(env, Mapping):
        return ""
    value = env.get(key)
    return value if isinstance(value, str) else ""


def build_version(env: Optional[Mapping[str, str]] = None) -> str:
    """Non-secret build identifier for health payloads.

    Only fixed build-metadata names are consulted and the value must
    look like a sha/version, so a mis-set env var cannot turn the
    public health endpoint into a config leak.
    """
    env = os.environ if env is None else env
    for key in _VERSION_ENV_KEYS:
        value = _env_str(env, key).strip()
        if value and _VERSION_RE.match(value):
            return value[:12] if len(value) > 12 and all(
                c in "0123456789abcdefABCDEF" for c in value) else value
    return "unknown"


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def health_payload(status: str, *, uptime_s: Optional[float] = None,
                   checks: Optional[dict] = None,
                   env: Optional[Mapping[str, str]] = None) -> dict:
    """Structured health body; legacy keys (status/checks) preserved."""
    payload = {"status": status, "service": "haraj-plus-backend",
               "version": build_version(env), "time": utc_now_iso()}
    if uptime_s is not None and not isinstance(uptime_s, bool):
        try:
            payload["uptime"] = int(uptime_s)
        except (TypeError, ValueError, OverflowError):
            pass  # non-finite/garbage uptime: omit, never crash health
    if checks is not None:
        payload["checks"] = checks
    return payload


# ---------------------------------------------------------------------------
# Metrics helpers
# ---------------------------------------------------------------------------
LATENCY_BUCKETS_MS = (10, 25, 50, 100, 250, 500, 1000, 2500, 5000)


def status_class(status: int) -> str:
    if isinstance(status, bool) or (
            isinstance(status, float) and not status.is_integer()):
        return "unknown"  # True/200.9 must not mint a status class
    try:
        code = int(status)
    except (TypeError, ValueError, OverflowError):
        return "unknown"
    return f"{code // 100}xx" if 100 <= code <= 599 else "unknown"


def latency_bucket(duration_ms: float) -> str:
    if isinstance(duration_ms, bool) or not isinstance(
            duration_ms, (int, float)) or math.isnan(duration_ms) \
            or duration_ms < 0:
        # Garbage/negative/NaN duration: never crash metrics and
        # never mint a fast bucket; gt_5000 keeps the histogram
        # key set unchanged and stays visible as slow.
        return "gt_5000"
    for bound in LATENCY_BUCKETS_MS:
        if duration_ms <= bound:
            return f"le_{bound}"
    return "gt_5000"


def empty_latency_histogram() -> dict:
    hist = {f"le_{b}": 0 for b in LATENCY_BUCKETS_MS}
    hist["gt_5000"] = 0
    return hist


# ---------------------------------------------------------------------------
# Logging formatters / configuration
# ---------------------------------------------------------------------------
# LogRecord attributes a caller may attach via extra={...} and that
# belong in the structured line. Anything else stays out, so a stray
# extra cannot smuggle payloads into logs.
_STRUCTURED_FIELDS = ("event", "request_id", "method", "path", "status",
                      "duration_ms", "error_type")


class JsonLogFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "time": datetime.fromtimestamp(
                record.created, timezone.utc).strftime(
                    "%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z",
            "level": record.levelname.lower(),
            "logger": record.name,
            "message": redact_text(record.getMessage()),
        }
        for field in _STRUCTURED_FIELDS:
            value = getattr(record, field, None)
            if value is not None:
                payload[field] = (redact_text(value)
                                  if isinstance(value, str) else value)
        if record.exc_info and record.exc_info[0] is not None:
            payload["error_type"] = record.exc_info[0].__name__
            payload["exception"] = redact_text(
                self.formatException(record.exc_info))
        return json.dumps(payload, ensure_ascii=False, default=str)


class RedactingTextFormatter(logging.Formatter):
    """Human-readable dev format with the same secret scrub."""

    def format(self, record: logging.LogRecord) -> str:
        return redact_text(super().format(record))


_DEV_ENVS = {"dev", "development", "test", "local"}
_HANDLER_MARKER = "_haraj_observability_handler"


def configure_logging(env: Optional[Mapping[str, str]] = None) -> str:
    """Install one root handler; returns the active format name.

    ``LOG_FORMAT=json|text`` wins; otherwise JSON outside an explicit
    dev/test environment (structured by default where logs are
    shipped to a platform) and text locally. Idempotent: re-imports
    and test suites must not stack duplicate handlers.
    """
    env = os.environ if env is None else env
    requested = _env_str(env, "LOG_FORMAT").strip().lower()
    if requested in ("json", "text"):
        fmt_name = requested
    else:
        runtime = (_env_str(env, "APP_ENV")
                   or _env_str(env, "ENVIRONMENT")).strip().lower()
        fmt_name = "text" if runtime in _DEV_ENVS else "json"
    formatter = (JsonLogFormatter() if fmt_name == "json" else
                 RedactingTextFormatter(
                     "%(asctime)s %(levelname)s %(name)s %(message)s"))
    # Root INFO must not turn on chatty third-party request logs
    # (httpx logs full URLs; pymongo logs connection detail).
    for noisy in ("httpx", "httpcore", "pymongo", "motor"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    root = logging.getLogger()
    for handler in root.handlers:
        if getattr(handler, _HANDLER_MARKER, False):
            handler.setFormatter(formatter)
            return fmt_name
    handler = logging.StreamHandler()
    handler.setFormatter(formatter)
    setattr(handler, _HANDLER_MARKER, True)
    root.addHandler(handler)
    if root.level == logging.WARNING:  # stdlib default: info was lost
        root.setLevel(logging.INFO)
    return fmt_name
