"""Hard loopback guard for the local Python load harnesses.

tools/load_burst.py and tools/load_http.py are documented "local
only, never production", but LOAD_BASE / LOAD_MONGO were accepted
verbatim: pointing either at a production host (or a production
Mongo, which the seed step writes to) ran the full load/seed with
no refusal. This guard is the Python counterpart of
workers/loadtest/lib/guard.js (S33A): loopback only, no override,
host-confusion spellings (userinfo, trailing dot, percent-encoding,
numeric-IP forms such as 2130706433 / 0177.0.0.1 / 127.1) refused.
Staging load belongs to the k6 suite, not these harnesses.
"""
import ipaddress
import os
from urllib.parse import urlsplit

FORBIDDEN_OVERRIDES = (
    "ALLOW_PROD", "ALLOW_PRODUCTION", "ALLOW_PROD_E2E", "ALLOW_LOAD",
    "ALLOW_LOADTEST", "ALLOW_TARGET", "ALLOW_HOST", "ALLOW_ANY_HOST",
)


def _fail(message):
    raise ValueError("LOADTEST GUARD: " + message)


def assert_no_override(env=None):
    source = os.environ if env is None else env
    for name in FORBIDDEN_OVERRIDES:
        value = source.get(name)
        if value not in (None, "", "0", "false"):
            _fail(
                f"{name} is set, but load tests have no production "
                "override. Unset it; these harnesses are loopback only."
            )


def _is_loopback_host(hostname):
    if hostname == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(hostname)
    except ValueError:
        return False
    # Canonical spelling only: rejects 127.1, 0177.0.0.1, 2130706433
    # (the last two do not parse as ip_address at all; 127.1 does not
    # either, but keep the canonical check for IPv6 forms).
    return ip.is_loopback and str(ip) == hostname


def _check_authority(raw, label, schemes):
    if not isinstance(raw, str) or not raw.strip():
        _fail(f"{label} is required (no production default)")
    value = raw.strip()
    if any(c.isspace() or ord(c) < 0x20 or c == "\\" for c in value):
        _fail(f"{label} contains whitespace, control characters or backslashes")
    if "#" in value:
        _fail(f"{label} must not contain a fragment")
    parts = urlsplit(value)
    if parts.scheme.lower() not in schemes:
        _fail(f"{label} must start with " + " or ".join(s + "://" for s in schemes))
    if "@" in parts.netloc:
        _fail(f"{label} must not contain userinfo (@): refusing "
              "credential-style host confusion")
    if "%" in parts.netloc:
        _fail(f"{label} must not contain percent-encoding in the host")
    return value, parts


def assert_loopback_http_base(raw, label="LOAD_BASE", env=None):
    """Return the normalised loopback origin, or raise ValueError."""
    assert_no_override(env)
    value, parts = _check_authority(raw, label, ("http", "https"))
    if parts.path not in ("", "/") or parts.query:
        _fail(f"{label} must be an origin only (scheme://host[:port]), "
              "no path or query")
    hostname = parts.hostname  # lowercased, brackets stripped
    if not hostname:
        _fail(f"{label} has no host")
    if hostname.endswith("."):
        _fail(f"{label} host must not end with a dot (trailing-dot hosts "
              "resolve to the same production name)")
    try:
        port = parts.port
    except ValueError:
        _fail(f"{label} has a malformed port")
    if not _is_loopback_host(hostname):
        _fail(f"refusing non-loopback host {hostname}: these harnesses "
              "are local only; staging load belongs to the k6 suite "
              "(workers/loadtest). Load tests never run on production.")
    authority = f"[{hostname}]" if ":" in hostname else hostname
    return (f"{parts.scheme.lower()}://{authority}"
            + (f":{port}" if port else ""))


def assert_loopback_mongo_uri(raw, label="LOAD_MONGO", env=None):
    """Return the URI unchanged iff every host in it is loopback.

    The seed steps write to this database, so a production Mongo URI
    is as dangerous as a production HTTP target. mongodb+srv (DNS
    discovery) and credential userinfo are refused outright; the
    documented local prereqs need neither.
    """
    assert_no_override(env)
    value, parts = _check_authority(raw, label, ("mongodb",))
    if not parts.netloc:
        _fail(f"{label} has no host")
    for hostport in parts.netloc.split(","):
        host = hostport
        if host.startswith("["):
            close = host.find("]")
            if close == -1:
                _fail(f"{label} has a malformed IPv6 host")
            hostname, tail = host[1:close].lower(), host[close + 1:]
            if tail and not (tail.startswith(":") and tail[1:].isdigit()):
                _fail(f"{label} has a malformed port")
        else:
            hostname, sep, port = host.rpartition(":")
            if sep and port.isdigit():
                hostname = hostname.lower()
            elif sep:
                _fail(f"{label} has a malformed port")
            else:
                hostname = host.lower()
        if hostname.endswith("."):
            _fail(f"{label} host must not end with a dot")
        if not _is_loopback_host(hostname):
            _fail(f"refusing non-loopback Mongo host {hostname}: the "
                  "seed step writes to this database; local only, "
                  "never production.")
    return value
