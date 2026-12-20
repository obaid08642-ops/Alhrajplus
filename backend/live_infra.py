"""Camera live-streaming infrastructure seam (design + skeleton).

Honest-label law (owner model): the auction room's text chat,
presence and room state are live today; CAMERA streaming is not.
Nothing in this module streams, and no payload may claim it does
until a real provider is configured AND the feature flag is on.

Activation contract (all four, fail-closed):
  LIVE_CAMERA_ENABLED=1            master flag (default off)
  LIVE_INGEST_PROVIDER=<name>      e.g. a WHIP/RTMP ingest vendor
  LIVE_CDN_PROVIDER=<name>         HLS/LL-HLS delivery vendor
  LIVE_MODERATION_PROVIDER=<name>  live moderation hook vendor
Flag on with any provider missing -> status "misconfigured",
streaming stays "not_configured" in every public payload. Provider
credentials live in the deployment environment only, never here;
this module reads provider NAMES, never secrets.

The interfaces below are the integration points a real vendor
adapter implements. The shipped implementations are the honest
nulls: they refuse with a typed error instead of faking a stream.
Design: docs/LIVE-CAMERA-INFRA-AR.md.
"""
from __future__ import annotations

import os
from typing import Protocol, runtime_checkable

FLAG_ENV = "LIVE_CAMERA_ENABLED"
PROVIDER_ENVS = {
    "ingest": "LIVE_INGEST_PROVIDER",
    "transcode": "LIVE_TRANSCODE_PROVIDER",
    "cdn": "LIVE_CDN_PROVIDER",
    "moderation": "LIVE_MODERATION_PROVIDER",
}
# Transcode may be bundled with ingest by some vendors; it is the
# only optional leg. Ingest + CDN + moderation are mandatory: a
# public camera surface without a moderation hook never opens.
REQUIRED_LEGS = ("ingest", "cdn", "moderation")


class LiveNotConfigured(RuntimeError):
    """Raised by every null adapter; callers surface it honestly."""


@runtime_checkable
class IngestProvider(Protocol):
    """Accepts the seller camera (WHIP/WebRTC or RTMP) and returns
    a publish session. Implementations must scope the session to
    one listing + one country and expire it with the room."""

    def create_publish_session(self, *, listing_id: str,
                               country_code: str,
                               seller_id: str) -> dict: ...

    def end_publish_session(self, session_id: str) -> None: ...


@runtime_checkable
class Transcoder(Protocol):
    """Produces the adaptive ladder (e.g. 1080/720/480/360) from
    the ingest. May be the ingest vendor itself."""

    def ladder_for(self, session_id: str) -> list[dict]: ...


@runtime_checkable
class CdnDelivery(Protocol):
    """Signed, expiring playback URLs. Playback is country-scoped:
    a stream published in one market is never playable as another
    market's listing (total country isolation)."""

    def playback_url(self, *, session_id: str, country_code: str,
                     viewer_id: str | None) -> str: ...


@runtime_checkable
class ModerationHook(Protocol):
    """Frame/audio sampling verdicts + kill switch. The room must
    be terminable by admin/moderation within seconds, and a
    terminated stream leaves an audit record, not a replay."""

    def review_frame(self, *, session_id: str,
                     frame_ref: str) -> dict: ...

    def kill(self, session_id: str, *, reason: str) -> None: ...


class _NullAdapter:
    leg = "unknown"

    def _refuse(self):
        raise LiveNotConfigured(
            f"live {self.leg} provider is not configured")

    def create_publish_session(self, **_kw):
        self._refuse()

    def end_publish_session(self, _session_id):
        self._refuse()

    def ladder_for(self, _session_id):
        self._refuse()

    def playback_url(self, **_kw):
        self._refuse()

    def review_frame(self, **_kw):
        self._refuse()

    def kill(self, _session_id, **_kw):
        self._refuse()


class NullIngest(_NullAdapter):
    leg = "ingest"


class NullTranscoder(_NullAdapter):
    leg = "transcode"


class NullCdn(_NullAdapter):
    leg = "cdn"


class NullModeration(_NullAdapter):
    leg = "moderation"


def _env_value(env, var) -> str | None:
    """One env value, fail-closed: only a real string counts.

    A non-mapping env, a lookup that raises, or a non-string value
    (bool/int/bytes/list/dict/object) is treated as unset — never
    stringified into a provider name or an enabled flag, so a
    malformed config can never claim streaming is configured.
    """
    env = os.environ if env is None else env
    try:
        value = env.get(var)
    except Exception:
        return None
    return value if isinstance(value, str) else None


def flag_enabled(env=None) -> bool:
    return (_env_value(env, FLAG_ENV) or "").strip().lower() in (
        "1", "true", "yes", "on")


def configured_providers(env=None) -> dict:
    return {leg: ((_env_value(env, var) or "").strip() or None)
            for leg, var in PROVIDER_ENVS.items()}


def status(env=None) -> dict:
    """The one honest status every surface reads.

    streaming: "not_configured" unless flag on AND every required
    leg names a provider — and even then "configured" only means
    adapters may be wired; the room payload upgrades to a real
    playback descriptor only from a live publish session, which
    the null adapters can never mint.
    """
    providers = configured_providers(env)
    missing = [leg for leg in REQUIRED_LEGS if not providers[leg]]
    enabled = flag_enabled(env)
    if not enabled:
        state = "disabled"
    elif missing:
        state = "misconfigured"
    else:
        state = "configured"
    return {
        "state": state,
        "flag_enabled": enabled,
        "providers": providers,
        "missing_required_legs": missing,
        "streaming": ("configured" if state == "configured"
                      else "not_configured"),
        "camera_live": False,
    }


# Flips only when a real vendor adapter replaces the nulls in
# adapters() below. Until then the PUBLIC label is always
# "not_configured": naming providers in env is configuration
# intent, not a stream, and no payload may imply otherwise.
_ADAPTERS_IMPLEMENTED = False


def public_streaming_label(env=None) -> str:
    """Value for the room payload's ``streaming`` field."""
    if not _ADAPTERS_IMPLEMENTED:
        return "not_configured"
    return status(env)["streaming"]


def adapters(env=None) -> dict:
    """Adapter set for the current config. Until a vendor adapter
    is implemented and registered here, every leg is its null —
    naming a provider in env alone never fabricates a stream."""
    return {"ingest": NullIngest(), "transcode": NullTranscoder(),
            "cdn": NullCdn(), "moderation": NullModeration()}
