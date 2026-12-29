"""Task C: observability gaps -- structured logs, request ids,
health/metrics shape, and the no-secrets rules around all three."""
import asyncio
import json
import logging

import observability as obs
import server


# --------------------------------------------------------------- redaction
def test_redact_dsn_bearer_kv_and_jwt():
    msg = ("mongo mongodb+srv://user:p4ss@cluster.example/db "
           "Authorization: Bearer abcdefgh12345678 "
           "password=hunter2 api_key: sk-live-123 "
           "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0."
           "SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c end")
    out = obs.redact_text(msg)
    for secret in ("p4ss", "abcdefgh12345678", "hunter2",
                   "sk-live-123", "eyJhbGciOiJIUzI1NiJ9"):
        assert secret not in out
    assert "cluster.example" in out  # host stays diagnosable


def test_redact_keeps_ordinary_text():
    assert obs.redact_text("[perf] GET /api/listings 200 12ms") == \
        "[perf] GET /api/listings 200 12ms"


# --------------------------------------------------------------- logging
def _record(msg="hello", **extra):
    rec = logging.LogRecord("haraj_plus", logging.WARNING, __file__, 1,
                            msg, (), None)
    for k, v in extra.items():
        setattr(rec, k, v)
    return rec


def test_json_formatter_structured_and_redacted():
    line = obs.JsonLogFormatter().format(_record(
        "slow token=abc123secret", event="http_request",
        request_id="req-12345678", method="GET", path="/api/listings",
        status=503, duration_ms=812.0, payload={"no": "smuggling"}))
    data = json.loads(line)  # one line, parseable
    assert data["level"] == "warning"
    assert data["event"] == "http_request"
    assert data["request_id"] == "req-12345678"
    assert data["status"] == 503 and data["duration_ms"] == 812.0
    assert "abc123secret" not in line
    assert "payload" not in data  # allowlisted fields only


def test_configure_logging_format_selection():
    assert obs.configure_logging({"LOG_FORMAT": "json"}) == "json"
    assert obs.configure_logging({"LOG_FORMAT": "text"}) == "text"
    assert obs.configure_logging({"APP_ENV": "test"}) == "text"
    assert obs.configure_logging({"APP_ENV": "production"}) == "json"
    assert obs.configure_logging({}) == "json"
    # restore the test-env default for other suites
    obs.configure_logging({"APP_ENV": "test"})


# --------------------------------------------------------------- request id
def test_request_id_validation():
    assert obs.valid_request_id("abc-12345678") == "abc-12345678"
    for bad in ("", "short", "has space in it......", "a" * 65,
                "evil\r\nX-Injected: 1", None, 123):
        assert obs.valid_request_id(bad) is None
        assert obs.resolve_request_id(bad) != bad


# --------------------------------------------------------------- health
def test_health_payload_shape_and_version_allowlist():
    payload = obs.health_payload(
        "ok", uptime_s=61.9, env={"RENDER_GIT_COMMIT": "a" * 40,
                                  "JWT_SECRET": "must-not-appear"})
    assert payload["status"] == "ok" and payload["uptime"] == 61
    assert payload["version"] == "a" * 12  # sha truncated
    assert "must-not-appear" not in json.dumps(payload)
    assert payload["time"].endswith("Z")
    # a secret-shaped version value is refused, not echoed
    assert obs.build_version({"GIT_SHA": "p@ss word!"}) == "unknown"
    assert obs.build_version({}) == "unknown"


def test_health_root_http_structured_with_request_id():
    from fastapi.testclient import TestClient
    client = TestClient(server.app, raise_server_exceptions=False)
    r = client.get("/health", headers={"X-Request-ID": "trace-12345678"})
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok" and "version" in body
    assert "time" in body and "uptime" in body
    assert r.headers["x-request-id"] == "trace-12345678"
    # invalid incoming id is replaced, never reflected
    r2 = client.get("/health", headers={"X-Request-ID": "bad id!"})
    assert r2.headers["x-request-id"] != "bad id!"
    assert obs.valid_request_id(r2.headers["x-request-id"])
    # minted when absent
    r3 = client.get("/health")
    assert obs.valid_request_id(r3.headers["x-request-id"])


# --------------------------------------------------------------- metrics
def test_status_class_and_histogram_buckets():
    assert obs.status_class(200) == "2xx"
    assert obs.status_class(429) == "4xx"
    assert obs.status_class(503) == "5xx"
    assert obs.status_class(999) == "unknown"
    assert obs.latency_bucket(10) == "le_10"
    assert obs.latency_bucket(501) == "le_1000"
    assert obs.latency_bucket(99999) == "gt_5000"


def test_track_metric_records_status_method_histogram():
    before = (server._METRICS["requests_total"],
              dict(server._METRICS.get("status_classes", {})),
              dict(server._METRICS.get("methods", {})))
    server._track_metric("/api/listings/abcdef0123456789abcdef",
                         429, 42.0, "POST")
    assert server._METRICS["requests_total"] == before[0] + 1
    assert server._METRICS["status_classes"]["4xx"] == \
        before[1].get("4xx", 0) + 1
    assert server._METRICS["methods"]["POST"] == \
        before[2].get("POST", 0) + 1
    assert server._METRICS["latency_histogram_ms"]["le_50"] >= 1
    # id-bearing segment collapsed, never stored raw
    assert not any("abcdef0123456789abcdef" in p
                   for p in server._METRICS["by_path"])


def test_metrics_payload_shape():
    payload = asyncio.run(server._metrics_endpoint())
    for key in ("version", "started_at", "in_flight", "status_classes",
                "methods", "latency_histogram_ms", "uptime_s",
                "requests_total", "errors_total", "slow_total",
                "slow_total_gt_500ms", "latency_ms", "top_paths"):
        assert key in payload, key
    assert payload["started_at"].endswith("Z")
    # no config/secret material in the ops payload
    blob = json.dumps(payload).lower()
    for needle in ("mongodb", "jwt_secret", "password", "api_key"):
        assert needle not in blob


# S06: the no-payments gate is outermost (410 before auth/rate
# limits); perf/correlation runs next so every other rejection
# from inner middleware is still counted + correlated.
def test_perf_middleware_is_outermost():
    names = [m.cls.__name__ for m in server.app.user_middleware]
    assert names[0] == "_NoPaymentsGateMiddleware", names
    assert names[1] == "_PerfMiddleware", names


def test_nonfinite_status_and_uptime_never_crash():
    import math
    assert obs.status_class(math.inf) == "unknown"
    assert obs.status_class(-math.inf) == "unknown"
    assert obs.status_class(math.nan) == "unknown"
    assert obs.status_class(200) == "2xx"
    for bad in (math.inf, -math.inf, math.nan):
        payload = obs.health_payload("ok", uptime_s=bad)
        assert "uptime" not in payload
    assert obs.health_payload("ok", uptime_s=12.9)["uptime"] == 12


def test_malformed_env_and_metrics_never_crash_or_mint():
    # Non-mapping env / non-string values crashed build_version,
    # health_payload and configure_logging with AttributeError.
    for bad_env in ("junk", 123, [("GIT_SHA", "abc")], True):
        assert obs.build_version(bad_env) == "unknown"
        assert obs.health_payload("ok", env=bad_env)["version"] == "unknown"
    assert obs.build_version({"GIT_SHA": 123}) == "unknown"
    assert obs.build_version({"GIT_SHA": True}) == "unknown"
    # A later valid key still wins over an earlier malformed one.
    assert obs.build_version(
        {"GIT_SHA": 123, "APP_VERSION": "1.2.3"}) == "1.2.3"
    assert obs.configure_logging("junk") == "json"
    assert obs.configure_logging({"LOG_FORMAT": 123}) == "json"
    assert obs.configure_logging({"APP_ENV": 123}) == "json"
    obs.configure_logging({"APP_ENV": "test"})  # restore test default
    # Bool uptime minted 1s; fractional status minted a class;
    # garbage/NaN/negative latency crashed or minted a fast bucket.
    assert "uptime" not in obs.health_payload("ok", uptime_s=True)
    assert obs.status_class(True) == "unknown"
    assert obs.status_class(200.9) == "unknown"
    assert obs.status_class(200.0) == "2xx"
    for bad in ("junk", None, True, float("nan"), -5):
        assert obs.latency_bucket(bad) == "gt_5000"
    # Healthy behaviour unchanged.
    assert obs.build_version({"GIT_SHA": "abc123def4567890"}) == "abc123def456"
    assert obs.health_payload("ok", uptime_s=61.9)["uptime"] == 61
    assert obs.latency_bucket(42) == "le_50"
    assert obs.latency_bucket(float("inf")) == "gt_5000"
