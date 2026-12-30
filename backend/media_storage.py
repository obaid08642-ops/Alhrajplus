"""Unified dual media storage: Cloudinary + Cloudflare R2.

One layer owns provider selection so upload, validation and delete
lifecycle can never disagree about where an asset lives:

* ``MEDIA_STORAGE_MODE`` = ``dual`` | ``cloudinary`` | ``r2``
  (default: ``dual`` when both providers are configured, otherwise the
  single configured provider — an existing Cloudinary-only deployment
  keeps working unchanged until R2 env is added).
* ``MEDIA_PRIMARY_PROVIDER`` = ``cloudinary`` (default) | ``r2`` —
  the replica whose URL is handed to clients / stored on listings.
  The other replica is the mirror/fallback recorded in the registry.
* Quota overflow: ``CLOUDINARY_QUOTA_BYTES`` / ``R2_QUOTA_BYTES``
  (0/unset = unlimited).  Routing is decided *before* any bytes move:
  a provider that cannot fit the file is skipped and the upload
  overflows to the other provider (dual degrades to single, recorded
  as such); only when no configured provider can fit it does the
  upload fail with :class:`QuotaExceeded`.  Usage is tracked by the
  caller (Mongo counters in server.py) and passed in as a snapshot;
  ``*_USED_BYTES`` env seeds the counter with pre-existing usage so
  legacy assets count against quota from day one.
* ``MEDIA_DUAL_FOLDERS`` (default ``listings,stories,avatars,ads``):
  folders mirrored in dual mode.  ``chat``/``resumes`` stay
  single-provider by default (private-ish media is not copied to a
  second public bucket unless the owner opts in).

Providers are thin sync wrappers (call via ``asyncio.to_thread``):
Cloudinary via its SDK, R2 via boto3's S3 API (already a dependency).
Both accept a seekable binary file object so an 80MB model is never
loaded into RAM twice; each provider rewinds before reading.
"""
from __future__ import annotations

import asyncio
import math
import os
import re
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import BinaryIO, Optional
from urllib.parse import quote, unquote, urlparse

PROVIDERS = ("cloudinary", "r2")
# U-013: no "ads" upload folder (paid banners/affiliate removed);
# legacy ad creatives stay in REFERENCE_FIELDS below for cleanup scans.
FOLDERS = ("listings", "stories", "avatars", "chat", "resumes")
RESOURCE_TYPES = ("image", "video", "raw")

# Server-side caps mirror the clients (PostListing/PostScreen):
# image 15MB, video 60MB, raw model 80MB, resume 10MB.
MAX_BYTES = {"image": 15 * 1024 * 1024, "video": 60 * 1024 * 1024,
             "raw": 80 * 1024 * 1024}
FOLDER_MAX_BYTES = {"resumes": 10 * 1024 * 1024}

_IMAGE_EXTS = {"jpg", "jpeg", "png", "webp", "gif", "heic", "heif", "avif"}
_VIDEO_EXTS = {"mp4", "mov", "webm", "m4v", "mkv"}
_AUDIO_EXTS = {"m4a", "mp3", "ogg", "wav", "aac"}  # chat voice = "video"
_RAW_EXTS_BY_FOLDER = {
    "listings": {"glb", "gltf"},
    "resumes": {"pdf", "doc", "docx"},
}
_DEFAULT_DUAL_FOLDERS = "listings,stories,avatars,ads"


class MediaStorageError(Exception):
    """Base; ``status`` maps to the HTTP status the API should return."""
    status = 502


class QuotaExceeded(MediaStorageError):
    status = 507


class NoProviderConfigured(MediaStorageError):
    status = 503


class InvalidMedia(MediaStorageError):
    status = 422


def _env(*names: str) -> str:
    for name in names:
        value = os.environ.get(name, "").strip()
        if value:
            return value
    return ""


def _env_int(*names: str) -> int:
    raw = _env(*names)
    try:
        return max(0, int(float(raw))) if raw else 0
    except (TypeError, ValueError, OverflowError):
        # float("1e400") is inf; int(inf) raises OverflowError, and a
        # malformed quota env must degrade to "unset", not crash boot.
        return 0


# ---------------------------------------------------------------- config
@dataclass(frozen=True)
class StorageConfig:
    mode: str                       # dual | cloudinary | r2
    primary: str                    # cloudinary | r2
    dual_folders: frozenset
    cloudinary_cloud: str = ""
    cloudinary_key: str = ""
    cloudinary_secret: str = ""
    r2_account_id: str = ""
    r2_access_key: str = ""
    r2_secret_key: str = ""
    r2_bucket: str = ""
    r2_public_base: str = ""        # https://media.example.com (no slash)
    r2_endpoint: str = ""
    quotas: dict = field(default_factory=dict)       # provider -> bytes (0=∞)
    baseline_used: dict = field(default_factory=dict)

    @property
    def cloudinary_configured(self) -> bool:
        return bool(self.cloudinary_cloud and self.cloudinary_key
                    and self.cloudinary_secret)

    @property
    def r2_configured(self) -> bool:
        # A public base URL is required: without one there is no URL
        # to store on a listing, so R2 must not silently half-enable.
        return bool(self.r2_bucket and self.r2_access_key
                    and self.r2_secret_key and self.r2_public_base
                    and (self.r2_account_id or self.r2_endpoint))

    def configured(self, provider: str) -> bool:
        return (self.cloudinary_configured if provider == "cloudinary"
                else self.r2_configured)

    def configured_providers(self) -> list:
        return [p for p in PROVIDERS if self.configured(p)]

    def public_status(self) -> dict:
        """Secret-free status for admin/owner surfaces."""
        return {
            "mode": self.mode,
            "primary_provider": self.primary,
            "dual_folders": sorted(self.dual_folders),
            "providers": {
                p: {"configured": self.configured(p),
                    "quota_bytes": self.quotas.get(p, 0) or None}
                for p in PROVIDERS
            },
        }


def load_config() -> StorageConfig:
    cloud = _env("CLOUDINARY_CLOUD_NAME")
    ckey = _env("CLOUDINARY_API_KEY")
    csecret = _env("CLOUDINARY_API_SECRET")
    r2_public = _env("R2_PUBLIC_BASE_URL", "R2_PUBLIC_URL",
                     "MEDIA_R2_PUBLIC_BASE_URL").rstrip("/")
    if r2_public and not r2_public.startswith("https://"):
        r2_public = ""  # never hand out http/mixed-content media URLs
    cfg = StorageConfig(
        mode="", primary="", dual_folders=frozenset(),
        cloudinary_cloud=cloud, cloudinary_key=ckey,
        cloudinary_secret=csecret,
        r2_account_id=_env("R2_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID"),
        r2_access_key=_env("R2_ACCESS_KEY_ID"),
        r2_secret_key=_env("R2_SECRET_ACCESS_KEY"),
        r2_bucket=_env("R2_BUCKET", "R2_BUCKET_NAME"),
        r2_public_base=r2_public,
        r2_endpoint=_env("R2_ENDPOINT_URL", "R2_ENDPOINT"),
        quotas={
            "cloudinary": _env_int("CLOUDINARY_QUOTA_BYTES",
                                   "MEDIA_CLOUDINARY_QUOTA_BYTES"),
            "r2": _env_int("R2_QUOTA_BYTES", "MEDIA_R2_QUOTA_BYTES"),
        },
        baseline_used={
            "cloudinary": _env_int("CLOUDINARY_USED_BYTES"),
            "r2": _env_int("R2_USED_BYTES"),
        },
    )
    configured = cfg.configured_providers()
    mode = _env("MEDIA_STORAGE_MODE").lower()
    if mode not in ("dual", "cloudinary", "r2"):
        mode = "dual" if len(configured) == 2 else (
            configured[0] if configured else "cloudinary")
    primary = _env("MEDIA_PRIMARY_PROVIDER").lower()
    if primary not in PROVIDERS:
        primary = "cloudinary"
    dual_raw = _env("MEDIA_DUAL_FOLDERS") or _DEFAULT_DUAL_FOLDERS
    dual_folders = frozenset(
        f.strip() for f in dual_raw.split(",") if f.strip() in FOLDERS)
    return StorageConfig(
        **{**cfg.__dict__, "mode": mode, "primary": primary,
           "dual_folders": dual_folders})


# ---------------------------------------------------------------- routing
@dataclass(frozen=True)
class RoutePlan:
    providers: tuple          # providers to write, primary first
    primary: str              # provider whose URL clients store
    degraded: bool            # dual/single intent not fully honoured
    reason: str               # ok | quota_overflow | provider_unconfigured…


def plan_route(cfg: StorageConfig, *, folder: str, size: int,
               usage: Optional[dict] = None) -> RoutePlan:
    """Decide providers before upload, honouring mode + quota overflow.

    ``usage`` maps provider -> bytes already used (tracked counters).
    A provider fits when it is configured and (quota unset or
    used + size <= quota).
    """
    usage = usage or {}
    if folder not in FOLDERS:
        raise InvalidMedia(f"invalid folder: {folder}")
    want_dual = cfg.mode == "dual" and folder in cfg.dual_folders
    if cfg.mode == "dual":
        wanted = [cfg.primary] + [p for p in PROVIDERS if p != cfg.primary]
        if not want_dual:
            wanted = wanted[:1]
    else:
        wanted = [cfg.mode] + [p for p in PROVIDERS if p != cfg.mode]

    if isinstance(size, bool) or not isinstance(size, (int, float)) \
            or not math.isfinite(size) or size < 0:
        raise InvalidMedia("invalid size")

    def fits(provider: str) -> bool:
        if not cfg.configured(provider):
            return False
        quota = cfg.quotas.get(provider, 0)
        if not quota:
            return True
        try:
            used = int(usage.get(provider, 0))
        except (TypeError, ValueError, OverflowError):
            # Corrupt usage counter: quota state unknown, so this
            # provider cannot be proven to fit -- overflow instead
            # of crashing the upload or silently ignoring the quota.
            return False
        return used + size <= quota

    chosen = [p for p in wanted if fits(p)]
    if not want_dual and cfg.mode != "dual":
        # Single-provider mode: overflow to the other provider only
        # when the chosen one cannot take the file (quota/config).
        chosen = chosen[:1] if chosen and chosen[0] == wanted[0] \
            else chosen[:1]
    elif not want_dual:
        chosen = chosen[:1]
    if not chosen:
        if not cfg.configured_providers():
            raise NoProviderConfigured(
                "no media storage provider is configured")
        raise QuotaExceeded(
            "media storage quota exceeded on every configured provider")
    intended = len(wanted) if want_dual else 1
    degraded = len(chosen) < intended or chosen[0] != wanted[0]
    reason = "ok"
    if degraded:
        reason = ("quota_overflow"
                  if any(cfg.configured(p) for p in wanted
                         if p not in chosen)
                  else "provider_unconfigured")
    return RoutePlan(providers=tuple(chosen), primary=chosen[0],
                     degraded=degraded, reason=reason)


# ------------------------------------------------------------- validation
def extension_of(filename: str) -> str:
    if not isinstance(filename, str):
        return ""
    name = filename.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]
    return name.rsplit(".", 1)[-1].lower() if "." in name else ""


def validate_media(*, folder: str, resource_type: str, filename: str,
                   content_type: str, size: int,
                   head: bytes = b"") -> str:
    """Validate type/size; returns the normalized extension.

    Extension + declared content-type + magic bytes (where the format
    has a reliable signature) must agree — the server now receives the
    bytes itself, so it cannot lean on Cloudinary's validation.
    """
    if folder not in FOLDERS:
        raise InvalidMedia("invalid folder")
    if resource_type not in RESOURCE_TYPES:
        raise InvalidMedia("invalid resource_type")
    if isinstance(size, bool) or not isinstance(size, (int, float)) \
            or not math.isfinite(size) or size <= 0:
        # NaN compares False against both bounds, so a bare
        # ``size <= 0`` / ``size > cap`` pair let it through.
        raise InvalidMedia("empty file")
    if not isinstance(head, (bytes, bytearray)):
        raise InvalidMedia("invalid file content")
    cap = min(MAX_BYTES[resource_type],
              FOLDER_MAX_BYTES.get(folder, MAX_BYTES[resource_type]))
    if size > cap:
        raise InvalidMedia(
            f"file too large: {size} > {cap} bytes for {resource_type}")
    ext = extension_of(filename)
    ctype = (content_type.split(";")[0].strip().lower()
             if isinstance(content_type, str) else "")
    if resource_type == "image":
        allowed = _IMAGE_EXTS
        if ctype and not (ctype.startswith("image/")
                          or ctype == "application/octet-stream"):
            raise InvalidMedia("content_type is not an image")
    elif resource_type == "video":
        allowed = _VIDEO_EXTS | (_AUDIO_EXTS if folder == "chat" else set())
        if ctype and not (ctype.startswith(("video/", "audio/"))
                          or ctype == "application/octet-stream"):
            raise InvalidMedia("content_type is not a video")
    else:
        allowed = _RAW_EXTS_BY_FOLDER.get(folder, {"glb", "gltf", "pdf"})
    if ext not in allowed:
        raise InvalidMedia(f"extension .{ext or '?'} not allowed for "
                           f"{folder}/{resource_type}")
    _check_magic(ext, head)
    return ext


def _check_magic(ext: str, head: bytes) -> None:
    if not head:
        return
    def bad():
        raise InvalidMedia(f"file content does not match .{ext}")
    if ext == "png" and not head.startswith(b"\x89PNG\r\n\x1a\n"):
        bad()
    elif ext in ("jpg", "jpeg") and not head.startswith(b"\xff\xd8\xff"):
        bad()
    elif ext == "gif" and not head.startswith((b"GIF87a", b"GIF89a")):
        bad()
    elif ext == "webp" and not (head[:4] == b"RIFF" and head[8:12] == b"WEBP"):
        bad()
    elif ext == "pdf" and not head.startswith(b"%PDF"):
        bad()
    elif ext == "glb" and not head.startswith(b"glTF"):
        bad()
    elif ext in ("mp4", "mov", "m4v", "m4a") and head[4:8] != b"ftyp":
        bad()
    elif ext == "webm" and not head.startswith(b"\x1a\x45\xdf\xa3"):
        bad()
    # heic/heif/avif/doc/docx/gltf(json)/mkv/mp3/ogg/wav/aac: container
    # signatures vary; extension+content-type gate above applies.


# --------------------------------------------------------------- identity
def new_asset_key(folder: str, user_id: str, ext: str) -> str:
    """Shared identity across providers: ``listings/<uid>/<uuid>.<ext>``.

    The same stem is the R2 object key and (minus extension, except
    raw) the Cloudinary public_id, so either URL identifies the asset
    even if the registry row is lost.
    """
    if folder not in FOLDERS:
        raise InvalidMedia("invalid folder")
    safe_ext = str(ext or "").strip().lower()
    if not re.fullmatch(r"[a-z0-9]{1,10}", safe_ext):
        raise InvalidMedia("invalid extension")
    safe_user = re.sub(r"[^A-Za-z0-9_-]", "", str(user_id or ""))[:64]
    if not safe_user:
        raise InvalidMedia("missing user id")
    return f"{folder}/{safe_user}/{uuid.uuid4().hex}.{safe_ext}"


def cloudinary_public_id(key: str, resource_type: str) -> str:
    return key if resource_type == "raw" else key.rsplit(".", 1)[0]


def parse_cloudinary_url(url: str, cloud_name: str = "") -> Optional[dict]:
    """Cloudinary delivery URL -> {provider,key,resource_type} or None.

    Anchored shape (same law as listing-media validation): transforms
    and version segments are skipped, nothing else is guessed.
    """
    try:
        parsed = urlparse(url or "")
    except Exception:
        return None
    if parsed.scheme != "https" or parsed.netloc != "res.cloudinary.com":
        return None
    parts = [unquote(p) for p in parsed.path.split("/") if p]
    if len(parts) < 5 or parts[2] != "upload":
        return None
    if cloud_name and parts[0] != cloud_name:
        return None
    resource_type = parts[1]
    if resource_type not in RESOURCE_TYPES:
        return None
    rest = parts[3:]
    if any(re.fullmatch(r"v\d+", seg) for seg in rest):
        while rest and not re.fullmatch(r"v\d+", rest[0]):
            rest = rest[1:]
        rest = rest[1:]
    else:
        while rest and ("," in rest[0]
                        or re.fullmatch(r"[a-z]{1,3}_[^/]+", rest[0])):
            rest = rest[1:]
    # unquote() can smuggle a separator inside one segment
    # ("..%2fvictim%2fa.jpg" -> "../victim/a.jpg"); the joined key
    # must never gain path components the URL did not literally
    # carry, or ownership/delete targeting shifts to another user.
    if len(rest) < 2 or any(seg in ("", ".", "..") or "/" in seg
                            or "\\" in seg for seg in rest):
        return None
    public_id = "/".join(rest)
    # Cloudinary public_id carries no extension except raw; the
    # delivery URL adds one.  Key = public_id (what destroy needs).
    key = public_id if resource_type == "raw" else (
        public_id.rsplit(".", 1)[0] if "." in rest[-1] else public_id)
    stem = key.rsplit(".", 1)[0] if "." in key.rsplit("/", 1)[-1] else key
    return {"provider": "cloudinary", "key": key,
            "stem": stem, "resource_type": resource_type, "url": url}


def parse_r2_url(url: str, cfg: StorageConfig) -> Optional[dict]:
    if not cfg.r2_public_base:
        return None
    prefix = cfg.r2_public_base + "/"
    if not (url or "").startswith(prefix):
        return None
    key = unquote(url[len(prefix):].split("?", 1)[0].split("#", 1)[0])
    parts = key.split("/")
    if len(parts) != 3 or parts[0] not in FOLDERS or \
            any(seg in ("", ".", "..") or "\\" in seg
                for seg in parts):
        return None
    ext = extension_of(key)
    resource_type = ("image" if ext in _IMAGE_EXTS else
                     "video" if ext in _VIDEO_EXTS | _AUDIO_EXTS else "raw")
    return {"provider": "r2", "key": key, "stem": key.rsplit(".", 1)[0],
            "resource_type": resource_type, "url": url}


def parse_media_url(url: str, cfg: StorageConfig) -> Optional[dict]:
    return parse_cloudinary_url(url, cfg.cloudinary_cloud) \
        or parse_r2_url(url, cfg)


def url_owned_by(parsed: dict, user_id: str) -> bool:
    if not isinstance(parsed, dict) \
            or not isinstance(parsed.get("key"), str):
        return False
    parts = parsed["key"].split("/")
    return len(parts) >= 3 and parts[0] in FOLDERS and parts[1] == str(user_id)


def r2_url_for_key(cfg: StorageConfig, key: str) -> str:
    return cfg.r2_public_base + "/" + quote(key, safe="/")


# --------------------------------------------------------------- providers
class CloudinaryProvider:
    name = "cloudinary"

    def __init__(self, cfg: StorageConfig, uploader=None, api=None):
        self.cfg = cfg
        self._uploader = uploader
        self._api = api

    def _mods(self):
        if self._uploader is None:
            import cloudinary
            import cloudinary.api
            import cloudinary.uploader
            cloudinary.config(cloud_name=self.cfg.cloudinary_cloud,
                              api_key=self.cfg.cloudinary_key,
                              api_secret=self.cfg.cloudinary_secret,
                              secure=True)
            self._uploader = cloudinary.uploader
            self._api = cloudinary.api
        return self._uploader, self._api

    def upload(self, fileobj: BinaryIO, *, key: str, resource_type: str,
               content_type: str, size: int) -> dict:
        uploader, _ = self._mods()
        fileobj.seek(0)
        public_id = cloudinary_public_id(key, resource_type)
        folder = "/".join(key.split("/")[:2])
        res = uploader.upload(
            fileobj, public_id=public_id.rsplit("/", 1)[-1],
            folder=folder, resource_type=resource_type,
            overwrite=False, unique_filename=False, invalidate=True)
        url = (res or {}).get("secure_url") or (res or {}).get("url")
        if not url:
            raise MediaStorageError("cloudinary upload returned no URL")
        return {"provider": self.name, "key": public_id, "url": url,
                "resource_type": resource_type,
                "bytes": int((res or {}).get("bytes") or size)}

    def delete(self, key: str, resource_type: str) -> str:
        uploader, _ = self._mods()
        res = uploader.destroy(key, resource_type=resource_type,
                               invalidate=True)
        return str((res or {}).get("result") or "unknown")

    def list_keys(self, prefix: str, resource_type: str,
                  max_results: int, cursor: Optional[str] = None) -> dict:
        _, api = self._mods()
        kwargs = {"type": "upload", "prefix": prefix,
                  "max_results": max_results,
                  "resource_type": resource_type}
        if cursor:
            kwargs["next_cursor"] = cursor
        res = api.resources(**kwargs) or {}
        items = [{"key": r.get("public_id"), "bytes": r.get("bytes"),
                  "created_at": r.get("created_at")}
                 for r in (res.get("resources") or [])
                 if isinstance(r, dict) and r.get("public_id")]
        return {"items": items, "next_cursor": res.get("next_cursor")}


class R2Provider:
    name = "r2"

    def __init__(self, cfg: StorageConfig, client=None):
        self.cfg = cfg
        self._client = client

    def _s3(self):
        if self._client is None:
            import boto3
            from botocore.config import Config as BotoConfig
            endpoint = self.cfg.r2_endpoint or (
                f"https://{self.cfg.r2_account_id}"
                ".r2.cloudflarestorage.com")
            self._client = boto3.client(
                "s3", endpoint_url=endpoint, region_name="auto",
                aws_access_key_id=self.cfg.r2_access_key,
                aws_secret_access_key=self.cfg.r2_secret_key,
                config=BotoConfig(retries={"max_attempts": 3,
                                           "mode": "standard"},
                                  connect_timeout=10, read_timeout=120))
        return self._client

    def upload(self, fileobj: BinaryIO, *, key: str, resource_type: str,
               content_type: str, size: int) -> dict:
        fileobj.seek(0)
        extra = {"ContentType": content_type or "application/octet-stream",
                 "CacheControl": "public, max-age=31536000, immutable"}
        self._s3().upload_fileobj(fileobj, self.cfg.r2_bucket, key,
                                  ExtraArgs=extra)
        return {"provider": self.name, "key": key,
                "url": r2_url_for_key(self.cfg, key),
                "resource_type": resource_type, "bytes": size}

    def delete(self, key: str, resource_type: str = "image") -> str:
        # S3 delete is idempotent: deleting a missing key succeeds.
        self._s3().delete_object(Bucket=self.cfg.r2_bucket, Key=key)
        return "ok"

    def list_keys(self, prefix: str, resource_type: str = "image",
                  max_results: int = 200,
                  cursor: Optional[str] = None) -> dict:
        kwargs = {"Bucket": self.cfg.r2_bucket, "Prefix": prefix,
                  "MaxKeys": max_results}
        if cursor:
            kwargs["ContinuationToken"] = cursor
        res = self._s3().list_objects_v2(**kwargs) or {}
        items = [{"key": o.get("Key"), "bytes": o.get("Size"),
                  "created_at": (o.get("LastModified").isoformat()
                                 if o.get("LastModified") else None)}
                 for o in (res.get("Contents") or []) if o.get("Key")]
        return {"items": items,
                "next_cursor": res.get("NextContinuationToken")
                if res.get("IsTruncated") else None}


def get_provider(cfg: StorageConfig, name: str):
    return CloudinaryProvider(cfg) if name == "cloudinary" \
        else R2Provider(cfg)


def upload_to_plan(cfg: StorageConfig, plan: RoutePlan, fileobj: BinaryIO,
                   *, key: str, resource_type: str, content_type: str,
                   size: int, providers: Optional[dict] = None) -> dict:
    """Write every planned replica; roll back partial writes on failure.

    Dual-write is all-or-nothing from the caller's view: if the mirror
    fails after the primary landed, the primary object is deleted
    again (best effort) so no unregistered orphan is left behind.
    """
    providers = providers or {}
    replicas = []
    try:
        for name in plan.providers:
            provider = providers.get(name) or get_provider(cfg, name)
            replicas.append(provider.upload(
                fileobj, key=key, resource_type=resource_type,
                content_type=content_type, size=size))
    except Exception:
        for replica in replicas:
            try:
                provider = providers.get(replica["provider"]) \
                    or get_provider(cfg, replica["provider"])
                provider.delete(replica["key"], resource_type)
            except Exception:
                pass  # orphan scan (admin) is the backstop
        raise
    primary = next(r for r in replicas if r["provider"] == plan.primary)
    return {"url": primary["url"], "primary_provider": plan.primary,
            "replicas": replicas, "degraded": plan.degraded,
            "route_reason": plan.reason}


# ------------------------------------------------- replacement / orphan GC
# Core lifecycle for non-listing media (avatar / store logo / store
# cover / resume replacement) and for registry orphans the provider
# scan cannot see (admin scan covers listings/stories keys only).
# DB-agnostic: ``db`` is any Motor-like handle exposing the collections
# server.py already uses (media_assets, media_storage_usage,
# media_cleanup_failed, media_cleanup_log + the referencing rows).
# Semantics mirror server._cleanup_listing_media — refcount guard
# first, 3 attempts per replica, permanent failures queued in
# media_cleanup_failed for the existing retry worker, quota released
# per replica exactly once — with two hardenings: the quota claim is
# an atomic per-replica flag flip (not read-then-write of the whole
# replicas array), and a successful delete clears any stale failure
# queue row so the retry worker cannot release quota a second time.
#
# Replacement contract: call replace_asset AFTER the owning row
# (users.avatar_url / store_logo / store_cover / resume.url) has been
# updated to the new value (or cleared).  Called before, the refcount
# guard still sees the old asset referenced and skips it — safe, but
# nothing is deleted; the orphan sweep is the backstop either way.

#: (collection, fields) whose string values can reference an asset.
#: Mirrors server._media_still_referenced / _all_referenced_media_ids,
#: plus users.resume.url (the field save_resume actually writes;
#: resume_url is kept for legacy rows).
REFERENCE_FIELDS = (
    ("listings", ("images", "videos", "models",
                  "custom_fields.model_3d_url")),
    ("listing_drafts", ("images", "videos", "media.images",
                        "media.videos", "custom_fields.model_3d_url")),
    ("users", ("avatar_url", "store_logo", "store_cover",
               "resume_url", "resume.url")),
    ("notifications", ("image",)),
    ("user_cars", ("photo_url", "payload.photo_url",
                   "records.receipt_url",
                   "payload.records.receipt_url")),
    ("messages", ("image", "voice", "reply_to.image")),
    ("ads", ("image_url", "iframe_url")),
    ("scheduled_broadcasts", ("image",)),
    ("settings", ("value",)),
)

_DELETE_OK = ("ok", "not found")
DEFAULT_ORPHAN_GRACE_HOURS = 72
MAX_SWEEP_BATCH = 200


def replica_stem(key: str) -> str:
    """Asset identity shared by both replicas (key minus extension)."""
    key = str(key or "")
    last = key.rsplit("/", 1)[-1]
    return key.rsplit(".", 1)[0] if "." in last else key


async def media_still_referenced(db, stem: str,
                                 exclude_listing_id: str = "") -> bool:
    """True when any row still references ``stem`` (fail-safe: True
    on any lookup error — never destroy on unknown reference state).
    """
    if not stem:
        return True
    pattern = {"$regex": re.escape(stem)}
    try:
        for collection, fields in REFERENCE_FIELDS:
            query = {"$or": [{f: pattern} for f in fields]}
            if collection == "listings" and exclude_listing_id:
                query = {"id": {"$ne": exclude_listing_id}, **query}
            if await getattr(db, collection).find_one(
                    query, {"_id": 1}):
                return True
    except Exception:
        return True
    return False


async def claim_quota_release(db, asset_id: str, replica_key: str) -> bool:
    """Atomically flip one replica's ``quota_released`` flag.

    Returns True only for the caller that wins the flip — that caller
    (and only that caller) may decrement the usage counter, which is
    what makes quota release exactly-once across concurrent deletes,
    repeat calls and the failure-queue retry worker.  The retry
    worker should gate its release on this too.
    """
    if not asset_id or not replica_key:
        return False
    try:
        res = await db.media_assets.update_one(
            {"id": asset_id,
             "replicas": {"$elemMatch": {
                 "key": replica_key,
                 "quota_released": {"$ne": True}}}},
            {"$set": {"replicas.$.quota_released": True}})
    except Exception:
        return False
    return bool(getattr(res, "matched_count", 0))


async def _release_usage(db, provider: str, size: int) -> None:
    await db.media_storage_usage.update_one(
        {"_id": provider},
        {"$inc": {"bytes_used": -int(size), "objects": -1}})


async def _queue_delete_failure(db, *, provider, key, resource_type,
                                context, context_id, asset_id, reserved,
                                url, status, error, attempts) -> None:
    """Upsert into the existing media_cleanup_failed queue (same row
    shape server._cleanup_listing_media writes, so the existing
    10-minute retry worker picks these up unchanged)."""
    now = datetime.now(timezone.utc)
    await db.media_cleanup_failed.update_one(
        {"provider": provider, "public_id": key,
         "resource_type": resource_type},
        {"$set": {
            "provider": provider, "public_id": key, "key": key,
            "resource_type": resource_type,
            # listing_id kept for the retry worker's refcount
            # exclusion + admin log shape; context says what it is.
            "listing_id": context_id, "context": context,
            "context_id": context_id, "asset_id": asset_id,
            "bytes": int(reserved or 0), "url": str(url or "")[:300],
            "last_status": status, "last_error": error,
            "attempts": attempts,
            "next_retry_at": (now + timedelta(minutes=10)).isoformat(),
            "updated_at": now.isoformat()},
         "$setOnInsert": {"id": str(uuid.uuid4()),
                          "created_at": now.isoformat()}},
        upsert=True)


async def _delete_one_replica(cfg, provider, key, resource_type,
                              providers, delete_fn) -> str:
    if delete_fn is not None:
        result = delete_fn(provider, key, resource_type)
        if asyncio.iscoroutine(result):
            result = await result
        return str(result or "unknown")
    replica_provider = (providers or {}).get(provider) \
        or get_provider(cfg, provider)
    return str(await asyncio.to_thread(
        replica_provider.delete, key, resource_type) or "unknown")


async def _delete_resolved(db, cfg, *, asset, replicas, url, context,
                           context_id, providers, delete_fn, attempts,
                           sleep) -> dict:
    """Refcount-checked delete of every replica of one asset."""
    result = {"status": "deleted", "context": context,
              "context_id": context_id,
              "asset_id": (asset or {}).get("id"),
              "deleted": 0, "failed": 0, "quota_released_bytes": 0,
              "details": []}
    for replica in replicas:
        if await media_still_referenced(
                db, replica_stem(replica.get("key") or ""),
                exclude_listing_id=context_id
                if context == "listing" else ""):
            result["status"] = "referenced_skipped"
            return result
    asset_ok = True
    for replica in replicas:
        provider = replica.get("provider") or "cloudinary"
        key = replica.get("key") or ""
        rtype = replica.get("resource_type") or "image"
        reserved = int(replica.get("reserved_bytes") or 0)
        status, error = None, None
        for attempt in range(max(1, attempts)):
            try:
                status = await _delete_one_replica(
                    cfg, provider, key, rtype, providers, delete_fn)
                error = None
                if status in _DELETE_OK:
                    break
            except Exception as exc:  # provider down: retry, then queue
                status, error = None, str(exc)[:140]
            if attempt + 1 < max(1, attempts):
                await sleep(0.5 * (attempt + 1))
        entry = {"provider": provider, "key": key,
                 "resource_type": rtype, "status": status}
        if error:
            entry["error"] = error
        result["details"].append(entry)
        if status in _DELETE_OK:
            result["deleted"] += 1
            # Clear any stale queue row first: if the retry worker
            # later replays it, it would release quota again.
            try:
                await db.media_cleanup_failed.delete_one(
                    {"provider": provider, "public_id": key,
                     "resource_type": rtype})
            except Exception:
                pass
            if asset and reserved and await claim_quota_release(
                    db, asset.get("id"), key):
                try:
                    await _release_usage(db, provider, reserved)
                    result["quota_released_bytes"] += reserved
                except Exception as exc:
                    # Claim already won: quota stays counted (safe
                    # direction) rather than risking a double release.
                    entry["quota_release_error"] = str(exc)[:140]
        else:
            asset_ok = False
            result["failed"] += 1
            try:
                await _queue_delete_failure(
                    db, provider=provider, key=key, resource_type=rtype,
                    context=context, context_id=context_id,
                    asset_id=(asset or {}).get("id"), reserved=reserved,
                    url=replica.get("url") or url, status=status,
                    error=error, attempts=max(1, attempts))
                entry["queued"] = True
            except Exception as exc:
                entry["queue_error"] = str(exc)[:140]
    if not asset_ok:
        result["status"] = "delete_pending"
    if asset:
        try:
            await db.media_assets.update_one(
                {"id": asset.get("id")},
                {"$set": {"status": "deleted" if asset_ok
                          else "delete_pending",
                          "deleted_at": datetime.now(
                              timezone.utc).isoformat(),
                          "delete_context": context}})
        except Exception:
            pass
    try:
        await db.media_cleanup_log.insert_one({
            "id": str(uuid.uuid4()), "listing_id": context_id,
            "context": context, "context_id": context_id,
            "asset_id": (asset or {}).get("id"),
            "summary": {k: result[k] for k in
                        ("status", "deleted", "failed",
                         "quota_released_bytes")},
            "details": result["details"][:50],
            "at": datetime.now(timezone.utc).isoformat()})
    except Exception:
        pass
    return result


async def _find_asset(db, cfg, identifier: str):
    """(asset, parsed) for a URL or bare key/public_id; either may be
    None.  Registry first (dual assets delete as one), then URL parse
    for legacy unregistered objects."""
    ident = str(identifier or "").strip()
    if not ident:
        return None, None
    parsed = parse_media_url(ident, cfg) \
        or parse_cloudinary_url(ident, "")
    queries = [{"primary_url": ident}, {"replicas.url": ident}]
    if parsed:
        queries += [{"replicas.key": parsed["key"]},
                    {"key": parsed["key"]}]
    elif "://" not in ident:
        stem = replica_stem(ident)
        queries += [{"replicas.key": ident}, {"key": ident},
                    {"replicas.key": {"$regex":
                                      "^" + re.escape(stem) + r"(\.|$)"}},
                    {"key": {"$regex":
                             "^" + re.escape(stem) + r"(\.|$)"}}]
    try:
        asset = await db.media_assets.find_one(
            {"$or": queries}, {"_id": 0})
    except Exception:
        asset = None
    return asset, parsed


async def delete_asset_by_url_or_key(
        db, cfg: StorageConfig, identifier, *, owner_id=None,
        provider=None, context="manual", context_id="",
        providers=None, delete_fn=None, attempts=3,
        sleep=None) -> dict:
    """Delete one asset (all replicas) named by URL or public_id/key.

    Refcount-safe: an asset still referenced by any listing, draft,
    profile/user field, chat, ad, car file or settings row is kept
    whole (``referenced_skipped``).  External URLs (OAuth avatars)
    are never touched (``external_skipped``).  A bare key with no
    registry row is ambiguous across providers and deletes nothing
    unless ``provider`` names the replica (``unknown_asset``
    otherwise).  With ``owner_id``, an asset owned by someone else
    is kept (``owner_mismatch``) so a replaced avatar_url pointing
    at another user's upload cannot destroy it.
    """
    sleep = sleep or asyncio.sleep
    ident = str(identifier or "").strip()
    if not ident:
        return {"status": "no_asset", "deleted": 0, "failed": 0,
                "details": []}
    asset, parsed = await _find_asset(db, cfg, ident)
    if asset is None and parsed is None:
        if provider in PROVIDERS and "://" not in ident:
            parsed = {"provider": provider, "key": ident,
                      "resource_type": "image"}
        else:
            status = "external_skipped" if "://" in ident \
                else "unknown_asset"
            return {"status": status, "deleted": 0, "failed": 0,
                    "details": []}
    if owner_id is not None:
        if asset is not None:
            owned = str(asset.get("owner_id") or "") == str(owner_id)
        else:
            owned = url_owned_by(parsed, str(owner_id))
        if not owned:
            return {"status": "owner_mismatch",
                    "asset_id": (asset or {}).get("id"),
                    "deleted": 0, "failed": 0, "details": []}
    if asset is not None and asset.get("status") == "deleted":
        return {"status": "already_deleted", "asset_id": asset.get("id"),
                "deleted": 0, "failed": 0, "details": []}
    if asset is not None:
        replicas = [dict(r) for r in (asset.get("replicas") or [])]
        url = asset.get("primary_url") or ident
    else:
        replicas = [{"provider": parsed["provider"],
                     "key": parsed["key"], "url": ident,
                     "resource_type": parsed["resource_type"]}]
        url = ident
    if not replicas:
        return {"status": "unknown_asset",
                "asset_id": (asset or {}).get("id"),
                "deleted": 0, "failed": 0, "details": []}
    return await _delete_resolved(
        db, cfg, asset=asset, replicas=replicas, url=url,
        context=context, context_id=str(context_id or ""),
        providers=providers, delete_fn=delete_fn, attempts=attempts,
        sleep=sleep)


def _identifier_stem(cfg: StorageConfig, identifier) -> str:
    ident = str(identifier or "").strip()
    if not ident:
        return ""
    parsed = parse_media_url(ident, cfg) \
        or parse_cloudinary_url(ident, "")
    return parsed["stem"] if parsed else replica_stem(ident)


async def replace_asset(db, cfg: StorageConfig, old, new=None, *,
                        owner_id=None, field="", context_id="",
                        **kwargs) -> dict:
    """Delete the asset a profile/logo/cover/resume field used to
    point at, after the row has been saved with ``new`` (or cleared).

    No-ops: no old value (``no_asset``), old and new are the same
    asset under either provider URL (``same_asset``), old is an
    external URL.  Everything else delegates to
    :func:`delete_asset_by_url_or_key` (refcount, quota-once,
    failure queue).  ``field`` names the replaced field for audit
    (e.g. ``avatar_url``, ``store_logo``, ``store_cover``).
    """
    if not str(old or "").strip():
        return {"status": "no_asset", "deleted": 0, "failed": 0,
                "details": []}
    if new and _identifier_stem(cfg, old) == _identifier_stem(cfg, new):
        return {"status": "same_asset", "deleted": 0, "failed": 0,
                "details": []}
    return await delete_asset_by_url_or_key(
        db, cfg, old, owner_id=owner_id,
        context=f"replace:{field}" if field else "replace",
        context_id=context_id or (str(owner_id) if owner_id else ""),
        **kwargs)


def _parse_created_at(value):
    if isinstance(value, datetime):
        return value if value.tzinfo else value.replace(
            tzinfo=timezone.utc)
    try:
        parsed = datetime.fromisoformat(
            str(value or "").replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed if parsed.tzinfo else parsed.replace(
        tzinfo=timezone.utc)


async def sweep_orphan_media_assets(
        db, cfg: Optional[StorageConfig] = None, *, dry_run=True,
        grace_hours=None, batch=50, folders=None, now=None,
        providers=None, delete_fn=None, attempts=3,
        sleep=None) -> dict:
    """Registry orphan sweep (expansion beyond the provider scan).

    Finds ``media_assets`` rows still ``active``, older than the
    grace period (default 72h, ``MEDIA_ORPHAN_GRACE_HOURS``), that
    no listing/draft/profile/user/chat/ad/car/settings row
    references — across ALL folders (avatars/ads/chat/resumes
    included, which the listings/stories provider scan never
    covers).  The grace period protects the upload-then-attach
    window; rows with a missing/unparseable ``created_at`` are kept
    (unknown age is never deleted).  ``delete_pending`` rows belong
    to the failure-queue retry worker and are not swept.

    Dry-run is the default and mutates nothing.  A real run deletes
    at most ``batch`` assets (clamped 1..200) through the same
    refcount/quota-once/failure-queue path as replacement, scanning
    oldest-first up to 10x batch candidates so referenced rows at
    the head cannot starve the sweep.
    """
    cfg = cfg or load_config()
    sleep = sleep or asyncio.sleep
    if grace_hours is None:
        grace_hours = _env_int("MEDIA_ORPHAN_GRACE_HOURS") \
            or DEFAULT_ORPHAN_GRACE_HOURS
    batch = max(1, min(int(batch or 50), MAX_SWEEP_BATCH))
    now = now or datetime.now(timezone.utc)
    cutoff = now - timedelta(hours=float(grace_hours))
    query = {"status": "active",
             "created_at": {"$lte": cutoff.isoformat()}}
    if folders:
        query["folder"] = {"$in": [f for f in folders if f in FOLDERS]}
    scan_cap = min(batch * 10, 500)
    cursor = db.media_assets.find(query, {"_id": 0}) \
        .sort([("created_at", 1)]).limit(scan_cap)
    candidates = await cursor.to_list(length=scan_cap)
    summary = {"dry_run": bool(dry_run), "grace_hours": grace_hours,
               "cutoff": cutoff.isoformat(), "batch": batch,
               "scanned": len(candidates), "orphans": [],
               "orphans_count": 0, "deleted": 0, "failed": 0,
               "skipped_referenced": 0, "skipped_young_or_unknown": 0,
               "quota_released_bytes": 0}
    for asset in candidates:
        if summary["orphans_count"] >= batch:
            break
        created = _parse_created_at(asset.get("created_at"))
        if created is None or created > cutoff:
            summary["skipped_young_or_unknown"] += 1
            continue
        replicas = [dict(r) for r in (asset.get("replicas") or [])]
        if not replicas:
            summary["skipped_young_or_unknown"] += 1
            continue
        referenced = False
        for replica in replicas:
            if await media_still_referenced(
                    db, replica_stem(replica.get("key") or "")):
                referenced = True
                break
        if referenced:
            summary["skipped_referenced"] += 1
            continue
        summary["orphans_count"] += 1
        summary["orphans"].append({
            "asset_id": asset.get("id"), "owner_id": asset.get("owner_id"),
            "folder": asset.get("folder"), "key": asset.get("key"),
            "primary_url": asset.get("primary_url"),
            "bytes": asset.get("bytes"),
            "created_at": asset.get("created_at"),
            "providers": [r.get("provider") for r in replicas]})
        if dry_run:
            continue
        # Re-resolve fresh (status/quota flags may have moved since
        # the scan) and let the delete path re-check references.
        outcome = await delete_asset_by_url_or_key(
            db, cfg, asset.get("primary_url") or asset.get("key"),
            context="orphan_sweep", context_id=str(asset.get("id") or ""),
            providers=providers, delete_fn=delete_fn,
            attempts=attempts, sleep=sleep)
        if outcome["status"] == "deleted":
            summary["deleted"] += 1
        elif outcome["status"] == "referenced_skipped":
            summary["skipped_referenced"] += 1
            summary["orphans_count"] -= 1
            summary["orphans"].pop()
        else:
            summary["failed"] += 1
        summary["quota_released_bytes"] += \
            outcome.get("quota_released_bytes", 0)
    return summary
