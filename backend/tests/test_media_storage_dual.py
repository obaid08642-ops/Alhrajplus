"""R2 + Cloudinary dual media storage (Phase A).

Covers: config/mode resolution, quota-overflow routing, media
validation, URL parsing/ownership, provider wrappers, dual-write
rollback, the unified upload endpoint (registry + quota reserve),
delete lifecycle for both replicas (listing delete / image-video
replacement share _cleanup_listing_media), refcount guard, failed
queue + retry pass, and admin orphan scan/delete for R2.
"""
import asyncio
import io
import re

import pytest
from fastapi import HTTPException, UploadFile

import media_storage as ms
import server


def run(coro):
    return asyncio.get_event_loop_policy().new_event_loop().run_until_complete(coro)


BOTH_ENV = {
    "CLOUDINARY_CLOUD_NAME": "haraj-cloud",
    "CLOUDINARY_API_KEY": "ckey",
    "CLOUDINARY_API_SECRET": "csecret",
    "R2_ACCOUNT_ID": "acct1",
    "R2_ACCESS_KEY_ID": "rkey",
    "R2_SECRET_ACCESS_KEY": "rsecret",
    "R2_BUCKET": "haraj-media",
    "R2_PUBLIC_BASE_URL": "https://media.example.com",
}


@pytest.fixture
def both_env(monkeypatch):
    for k, v in BOTH_ENV.items():
        monkeypatch.setenv(k, v)
    for k in ("MEDIA_STORAGE_MODE", "MEDIA_PRIMARY_PROVIDER",
              "MEDIA_DUAL_FOLDERS", "CLOUDINARY_QUOTA_BYTES",
              "R2_QUOTA_BYTES", "CLOUDINARY_USED_BYTES", "R2_USED_BYTES"):
        monkeypatch.delenv(k, raising=False)
    return monkeypatch


# --------------------------------------------------------------- fake DB
def _match(doc, query):
    for key, cond in (query or {}).items():
        if key == "$or":
            if not any(_match(doc, q) for q in cond):
                return False
            continue
        values = [doc]
        for part in key.split("."):
            nxt = []
            for v in values:
                if isinstance(v, list):
                    nxt += [x.get(part) for x in v if isinstance(x, dict)]
                elif isinstance(v, dict):
                    nxt.append(v.get(part))
            values = nxt
        flat = []
        for v in values:
            flat += v if isinstance(v, list) else [v]
        values = flat
        if isinstance(cond, dict) and any(k.startswith("$") for k in cond):
            for op, arg in cond.items():
                if op == "$ne" and any(v == arg for v in values):
                    return False
                if op == "$lte" and not any(
                        v is not None and type(v) is type(arg) and v <= arg
                        for v in values):
                    return False
                if op == "$regex" and not any(
                        isinstance(v, str) and re.search(arg, v)
                        for v in values):
                    return False
                if op == "$in" and not any(v in arg for v in values):
                    return False
        elif cond not in values:
            return False
    return True


class _Cursor:
    def __init__(self, docs):
        self._docs = docs

    def sort(self, *a, **k):
        return self

    def skip(self, n):
        self._docs = self._docs[n:]
        return self

    def limit(self, n):
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length=None):
        return list(self._docs[:length] if length else self._docs)

    def __aiter__(self):
        self._it = iter(list(self._docs))
        return self

    async def __anext__(self):
        try:
            return next(self._it)
        except StopIteration:
            raise StopAsyncIteration


class _Result:
    def __init__(self, matched=0, deleted=0):
        self.matched_count = matched
        self.modified_count = matched
        self.deleted_count = deleted


class _Coll:
    def __init__(self, docs=None):
        self.docs = list(docs or [])

    async def find_one(self, query=None, projection=None):
        for d in self.docs:
            if _match(d, query or {}):
                return d
        return None

    def find(self, query=None, projection=None):
        return _Cursor([d for d in self.docs if _match(d, query or {})])

    async def insert_one(self, doc):
        self.docs.append(doc)
        return _Result(1)

    async def insert_many(self, docs):
        self.docs += list(docs)
        return _Result(len(docs))

    async def count_documents(self, query=None):
        return len([d for d in self.docs if _match(d, query or {})])

    async def update_one(self, query, update, upsert=False):
        for d in self.docs:
            if _match(d, query):
                for k, v in (update.get("$set") or {}).items():
                    if ".$." in k:  # replicas.$.quota_released
                        head, _, tail = k.partition(".$.")
                        key_cond = query.get(head + ".key")
                        for item in d.get(head) or []:
                            if item.get("key") == key_cond:
                                item[tail] = v
                    else:
                        d[k] = v
                for k, v in (update.get("$inc") or {}).items():
                    d[k] = (d.get(k) or 0) + v
                return _Result(1)
        if upsert:
            doc = {k: v for k, v in query.items()
                   if not isinstance(v, dict)}
            doc.update(update.get("$setOnInsert") or {})
            doc.update(update.get("$set") or {})
            for k, v in (update.get("$inc") or {}).items():
                doc[k] = (doc.get(k) or 0) + v
            self.docs.append(doc)
            return _Result(0)
        return _Result(0)

    async def delete_one(self, query):
        for i, d in enumerate(self.docs):
            if _match(d, query):
                del self.docs[i]
                return _Result(1, deleted=1)
        return _Result(0)


class _DB:
    def __init__(self, **colls):
        self._colls = {k: _Coll(v) for k, v in colls.items()}

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._colls.setdefault(name, _Coll())


USER = {"id": "user-1", "country_code": "SA", "role": "user"}
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64


# ------------------------------------------------------------------ config
def test_config_dual_default_when_both_configured(both_env):
    cfg = ms.load_config()
    assert cfg.mode == "dual" and cfg.primary == "cloudinary"
    assert cfg.configured_providers() == ["cloudinary", "r2"]
    assert "chat" not in cfg.dual_folders
    assert "listings" in cfg.dual_folders


def test_config_single_provider_and_mode_override(both_env, monkeypatch):
    monkeypatch.delenv("R2_BUCKET")
    cfg = ms.load_config()
    assert cfg.mode == "cloudinary" and not cfg.r2_configured
    monkeypatch.setenv("R2_BUCKET", "b")
    monkeypatch.setenv("MEDIA_STORAGE_MODE", "r2")
    monkeypatch.setenv("MEDIA_PRIMARY_PROVIDER", "r2")
    cfg = ms.load_config()
    assert cfg.mode == "r2" and cfg.primary == "r2"


def test_config_r2_requires_https_public_base(both_env, monkeypatch):
    monkeypatch.setenv("R2_PUBLIC_BASE_URL", "http://media.example.com")
    assert not ms.load_config().r2_configured


# ----------------------------------------------------------------- routing
def test_plan_dual_and_primary_r2(both_env, monkeypatch):
    cfg = ms.load_config()
    plan = ms.plan_route(cfg, folder="listings", size=100, usage={})
    assert plan.providers == ("cloudinary", "r2")
    assert plan.primary == "cloudinary" and not plan.degraded
    monkeypatch.setenv("MEDIA_PRIMARY_PROVIDER", "r2")
    plan = ms.plan_route(ms.load_config(), folder="listings",
                         size=100, usage={})
    assert plan.providers == ("r2", "cloudinary") and plan.primary == "r2"


def test_plan_quota_overflow_both_directions(both_env, monkeypatch):
    monkeypatch.setenv("CLOUDINARY_QUOTA_BYTES", "1000")
    monkeypatch.setenv("R2_QUOTA_BYTES", "1000")
    cfg = ms.load_config()
    # Primary full -> overflow to R2 only, degraded, reason named.
    plan = ms.plan_route(cfg, folder="listings", size=100,
                         usage={"cloudinary": 950, "r2": 0})
    assert plan.providers == ("r2",) and plan.primary == "r2"
    assert plan.degraded and plan.reason == "quota_overflow"
    # Mirror full -> primary only.
    plan = ms.plan_route(cfg, folder="listings", size=100,
                         usage={"cloudinary": 0, "r2": 950})
    assert plan.providers == ("cloudinary",) and plan.degraded
    # Both full -> hard quota error (507), nothing written.
    with pytest.raises(ms.QuotaExceeded) as exc:
        ms.plan_route(cfg, folder="listings", size=100,
                      usage={"cloudinary": 950, "r2": 950})
    assert exc.value.status == 507
    # Exact fit is allowed.
    plan = ms.plan_route(cfg, folder="listings", size=100,
                         usage={"cloudinary": 900, "r2": 900})
    assert plan.providers == ("cloudinary", "r2")


def test_plan_single_mode_overflows_and_chat_not_dual(both_env, monkeypatch):
    monkeypatch.setenv("MEDIA_STORAGE_MODE", "cloudinary")
    monkeypatch.setenv("CLOUDINARY_QUOTA_BYTES", "10")
    cfg = ms.load_config()
    plan = ms.plan_route(cfg, folder="listings", size=100,
                         usage={"cloudinary": 0, "r2": 0})
    assert plan.providers == ("r2",) and plan.reason == "quota_overflow"
    monkeypatch.delenv("MEDIA_STORAGE_MODE")
    monkeypatch.delenv("CLOUDINARY_QUOTA_BYTES")
    plan = ms.plan_route(ms.load_config(), folder="chat", size=100,
                         usage={})
    assert plan.providers == ("cloudinary",) and not plan.degraded


def test_plan_no_provider_configured(monkeypatch):
    for k in BOTH_ENV:
        monkeypatch.delenv(k, raising=False)
    with pytest.raises(ms.NoProviderConfigured):
        ms.plan_route(ms.load_config(), folder="listings", size=1, usage={})


# -------------------------------------------------------------- validation
def test_validate_media_types_magic_and_caps():
    assert ms.validate_media(folder="listings", resource_type="image",
                             filename="a.png", content_type="image/png",
                             size=len(PNG), head=PNG) == "png"
    with pytest.raises(ms.InvalidMedia):  # magic mismatch
        ms.validate_media(folder="listings", resource_type="image",
                          filename="a.png", content_type="image/png",
                          size=10, head=b"not a png!")
    with pytest.raises(ms.InvalidMedia):  # exe as image
        ms.validate_media(folder="listings", resource_type="image",
                          filename="a.exe", content_type="image/png",
                          size=10, head=PNG)
    with pytest.raises(ms.InvalidMedia):  # resume cap 10MB
        ms.validate_media(folder="resumes", resource_type="raw",
                          filename="cv.pdf", content_type="application/pdf",
                          size=11 * 1024 * 1024, head=b"%PDF-1.7")
    with pytest.raises(ms.InvalidMedia):  # model must be glb/gltf
        ms.validate_media(folder="listings", resource_type="raw",
                          filename="m.zip", content_type="application/zip",
                          size=10, head=b"PK\x03\x04")
    # Chat voice note rides resource_type=video with audio ext.
    assert ms.validate_media(folder="chat", resource_type="video",
                             filename="v.m4a", content_type="audio/m4a",
                             size=100, head=b"\x00\x00\x00\x18ftypM4A ") == "m4a"


def test_parse_urls_and_ownership(both_env):
    cfg = ms.load_config()
    c = ms.parse_media_url(
        "https://res.cloudinary.com/haraj-cloud/image/upload/"
        "v123/listings/user-1/abc.jpg", cfg)
    assert c["provider"] == "cloudinary"
    assert c["key"] == "listings/user-1/abc"  # public_id, no ext
    assert c["stem"] == "listings/user-1/abc"
    assert ms.url_owned_by(c, "user-1") and not ms.url_owned_by(c, "user-2")
    r = ms.parse_media_url(
        "https://media.example.com/listings/user-1/abc.mp4", cfg)
    assert r["provider"] == "r2" and r["resource_type"] == "video"
    assert ms.parse_media_url("https://evil.example.com/x.jpg", cfg) is None
    assert ms.parse_media_url(
        "https://res.cloudinary.com/other/image/upload/v1/listings/"
        "user-1/abc.jpg", cfg) is None  # wrong cloud


def test_listing_validation_accepts_r2_rejects_foreign(both_env):
    r2_img = "https://media.example.com/listings/user-1/a.jpg"
    r2_vid = "https://media.example.com/listings/user-1/a.mp4"
    cloud_img = ("https://res.cloudinary.com/haraj-cloud/image/upload/"
                 "v1/listings/user-1/b.jpg")
    server._validate_listing_media_for_user(USER, [r2_img, cloud_img],
                                            [r2_vid], {})
    with pytest.raises(HTTPException) as exc:  # other user's R2 folder
        server._validate_listing_media_for_user(
            USER, ["https://media.example.com/listings/user-2/a.jpg"],
            [], {})
    assert exc.value.status_code == 403
    with pytest.raises(HTTPException):  # video URL in images
        server._validate_listing_media_for_user(USER, [r2_vid], [], {})


# ---------------------------------------------------------------- providers
class _FakeUploader:
    def __init__(self, fail=False):
        self.uploads, self.destroyed, self.fail = [], [], fail

    def upload(self, fileobj, **kw):
        if self.fail:
            raise RuntimeError("cloudinary down")
        data = fileobj.read()
        self.uploads.append((kw, len(data)))
        pid = f"{kw['folder']}/{kw['public_id']}"
        return {"secure_url": f"https://res.cloudinary.com/haraj-cloud/"
                f"{kw['resource_type']}/upload/v1/{pid}.jpg",
                "bytes": len(data)}

    def destroy(self, pid, resource_type=None, invalidate=None):
        self.destroyed.append((pid, resource_type))
        return {"result": "ok"}


class _FakeS3:
    def __init__(self, fail=False):
        self.objects, self.deleted, self.fail = {}, [], fail

    def upload_fileobj(self, fileobj, bucket, key, ExtraArgs=None):
        if self.fail:
            raise RuntimeError("r2 down")
        self.objects[(bucket, key)] = fileobj.read()

    def delete_object(self, Bucket, Key):
        self.deleted.append((Bucket, Key))
        self.objects.pop((Bucket, Key), None)

    def list_objects_v2(self, Bucket, Prefix, MaxKeys, ContinuationToken=None):
        keys = [k for (b, k) in self.objects if k.startswith(Prefix)]
        return {"Contents": [{"Key": k, "Size": 3, "LastModified": None}
                             for k in keys[:MaxKeys]],
                "IsTruncated": False}


def test_providers_upload_delete_list(both_env):
    cfg = ms.load_config()
    up = _FakeUploader()
    cloud = ms.CloudinaryProvider(cfg, uploader=up, api=object())
    res = cloud.upload(io.BytesIO(PNG), key="listings/user-1/abc.png",
                       resource_type="image", content_type="image/png",
                       size=len(PNG))
    assert res["key"] == "listings/user-1/abc"
    assert cloud.delete(res["key"], "image") == "ok"
    s3 = _FakeS3()
    r2 = ms.R2Provider(cfg, client=s3)
    res = r2.upload(io.BytesIO(PNG), key="listings/user-1/abc.png",
                    resource_type="image", content_type="image/png",
                    size=len(PNG))
    assert res["url"] == "https://media.example.com/listings/user-1/abc.png"
    listed = r2.list_keys("listings/", "image", 10)
    assert listed["items"][0]["key"] == "listings/user-1/abc.png"
    assert r2.delete(res["key"]) == "ok" and not s3.objects


def test_dual_write_and_rollback(both_env):
    cfg = ms.load_config()
    plan = ms.plan_route(cfg, folder="listings", size=len(PNG), usage={})
    up, s3 = _FakeUploader(), _FakeS3()
    out = ms.upload_to_plan(
        cfg, plan, io.BytesIO(PNG), key="listings/user-1/abc.png",
        resource_type="image", content_type="image/png", size=len(PNG),
        providers={"cloudinary": ms.CloudinaryProvider(cfg, uploader=up),
                   "r2": ms.R2Provider(cfg, client=s3)})
    assert [r["provider"] for r in out["replicas"]] == ["cloudinary", "r2"]
    assert out["url"].startswith("https://res.cloudinary.com/")
    # Mirror fails -> primary rolled back, no orphan.
    up2 = _FakeUploader()
    with pytest.raises(RuntimeError):
        ms.upload_to_plan(
            cfg, plan, io.BytesIO(PNG), key="listings/user-1/def.png",
            resource_type="image", content_type="image/png", size=len(PNG),
            providers={"cloudinary": ms.CloudinaryProvider(cfg, uploader=up2),
                       "r2": ms.R2Provider(cfg, client=_FakeS3(fail=True))})
    assert up2.destroyed == [("listings/user-1/def", "image")]


# ------------------------------------------------------------- upload route
def _upload_file(data=PNG, name="a.png", ctype="image/png"):
    return UploadFile(filename=name, file=io.BytesIO(data),
                      headers={"content-type": ctype})


def test_upload_endpoint_dual_registry_and_quota(both_env, monkeypatch):
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    seen = {}

    def fake_upload(cfg, plan, raw, **kw):
        seen["plan"] = plan
        return {"url": "https://res.cloudinary.com/haraj-cloud/image/"
                "upload/v1/" + kw["key"].rsplit(".", 1)[0] + ".png",
                "primary_provider": plan.primary,
                "replicas": [
                    {"provider": p, "key": kw["key"], "url": f"https://x/{p}",
                     "resource_type": "image", "bytes": kw["size"]}
                    for p in plan.providers],
                "degraded": plan.degraded, "route_reason": plan.reason}

    monkeypatch.setattr(server._mstore, "upload_to_plan", fake_upload)
    out = run(server.media_upload(file=_upload_file(), folder="listings",
                                  resource_type="image", user=USER))
    assert seen["plan"].providers == ("cloudinary", "r2")
    assert [r["provider"] for r in out["replicas"]] == ["cloudinary", "r2"]
    asset = fake.media_assets.docs[0]
    assert asset["owner_id"] == "user-1" and asset["status"] == "active"
    assert len(asset["replicas"]) == 2
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": len(PNG), "r2": len(PNG)}


def test_upload_endpoint_quota_overflow_to_r2(both_env, monkeypatch):
    monkeypatch.setenv("CLOUDINARY_QUOTA_BYTES", "10")  # PNG won't fit
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    plans = []

    def fake_upload(cfg, plan, raw, **kw):
        plans.append(plan)
        return {"url": "https://media.example.com/" + kw["key"],
                "primary_provider": plan.primary,
                "replicas": [{"provider": "r2", "key": kw["key"],
                              "url": "https://media.example.com/" + kw["key"],
                              "resource_type": "image", "bytes": kw["size"]}],
                "degraded": plan.degraded, "route_reason": plan.reason}

    monkeypatch.setattr(server._mstore, "upload_to_plan", fake_upload)
    out = run(server.media_upload(file=_upload_file(), folder="listings",
                                  resource_type="image", user=USER))
    assert plans[0].providers == ("r2",)
    assert out["primary_provider"] == "r2" and out["degraded"]
    assert out["route_reason"] == "quota_overflow"


def test_upload_endpoint_rejects_bad_media(both_env, monkeypatch):
    monkeypatch.setattr(server, "db", _DB())
    with pytest.raises(HTTPException) as exc:
        run(server.media_upload(
            file=_upload_file(b"MZ exe", "a.exe", "image/png"),
            folder="listings", resource_type="image", user=USER))
    assert exc.value.status_code == 422


def test_legacy_signature_refused_when_routed_away(both_env, monkeypatch):
    monkeypatch.setattr(server, "db", _DB())
    monkeypatch.setenv("MEDIA_STORAGE_MODE", "r2")
    with pytest.raises(HTTPException) as exc:
        run(server.cloudinary_signature(resource_type="image",
                                        folder="listings", user=USER))
    assert exc.value.status_code == 409
    monkeypatch.delenv("MEDIA_STORAGE_MODE")
    monkeypatch.setenv("CLOUDINARY_QUOTA_BYTES", "100")
    fake = _DB(media_storage_usage=[{"_id": "cloudinary",
                                     "bytes_used": 100, "objects": 1}])
    monkeypatch.setattr(server, "db", fake)
    with pytest.raises(HTTPException) as exc:
        run(server.cloudinary_signature(resource_type="image",
                                        folder="listings", user=USER))
    assert exc.value.status_code == 409


# ---------------------------------------------------------- delete lifecycle
def _dual_asset():
    key = "listings/user-1/abc.png"
    return {"id": "asset1", "owner_id": "user-1", "folder": "listings",
            "resource_type": "image", "key": key,
            "primary_provider": "cloudinary",
            "primary_url": "https://res.cloudinary.com/haraj-cloud/image/"
                           "upload/v1/listings/user-1/abc.png",
            "replicas": [
                {"provider": "cloudinary", "key": "listings/user-1/abc",
                 "url": "https://res.cloudinary.com/haraj-cloud/image/"
                        "upload/v1/listings/user-1/abc.png",
                 "resource_type": "image", "reserved_bytes": 72},
                {"provider": "r2", "key": key,
                 "url": "https://media.example.com/" + key,
                 "resource_type": "image", "reserved_bytes": 72}],
            "bytes": 72, "status": "active"}


@pytest.fixture
def delete_spies(both_env, monkeypatch):
    destroyed, r2_deleted = [], []
    monkeypatch.setattr(
        server.cloudinary.uploader, "destroy",
        lambda pid, resource_type=None, invalidate=None:
        destroyed.append((pid, resource_type)) or {"result": "ok"})

    class _FakeR2:
        def __init__(self, cfg):
            pass

        def delete(self, key, resource_type="image"):
            r2_deleted.append(key)
            return "ok"

    monkeypatch.setattr(server._mstore, "R2Provider", _FakeR2)
    return destroyed, r2_deleted


def test_cleanup_deletes_both_replicas_and_releases_quota(
        delete_spies, monkeypatch):
    destroyed, r2_deleted = delete_spies
    asset = _dual_asset()
    fake = _DB(media_assets=[asset],
               media_storage_usage=[
                   {"_id": "cloudinary", "bytes_used": 72, "objects": 1},
                   {"_id": "r2", "bytes_used": 72, "objects": 1}])
    monkeypatch.setattr(server, "db", fake)
    summary = run(server._cleanup_listing_media(
        "listing1", {"images": [asset["primary_url"]],
                     "videos": [], "models": []}))
    assert destroyed == [("listings/user-1/abc", "image")]
    assert r2_deleted == ["listings/user-1/abc.png"]
    assert summary["images_deleted"] == 1 and summary["failed"] == 0
    assert asset["status"] == "deleted"
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 0}
    assert fake.media_cleanup_log.docs  # audit row


def test_cleanup_video_replacement_and_legacy_r2(delete_spies, monkeypatch):
    destroyed, r2_deleted = delete_spies
    fake = _DB()
    monkeypatch.setattr(server, "db", fake)
    # Image/video replacement on edit passes removed URLs here.
    summary = run(server._cleanup_listing_media(
        "listing1",
        {"images": [], "models": [],
         "videos": ["https://media.example.com/listings/user-1/v.mp4",
                    "https://res.cloudinary.com/haraj-cloud/video/upload/"
                    "v1/listings/user-1/w.mp4"]}))
    assert r2_deleted == ["listings/user-1/v.mp4"]
    assert destroyed == [("listings/user-1/w", "video")]
    assert summary["videos_deleted"] == 2


def test_cleanup_refcount_keeps_referenced_asset(delete_spies, monkeypatch):
    destroyed, r2_deleted = delete_spies
    asset = _dual_asset()
    fake = _DB(media_assets=[asset],
               listings=[{"id": "other", "images": [asset["primary_url"]]}])
    monkeypatch.setattr(server, "db", fake)
    summary = run(server._cleanup_listing_media(
        "listing1", {"images": [asset["primary_url"]],
                     "videos": [], "models": []}))
    assert destroyed == [] and r2_deleted == []
    assert summary["skipped_referenced"] == 1


def test_cleanup_failure_queues_and_retry_clears(both_env, monkeypatch):
    monkeypatch.setattr(
        server.cloudinary.uploader, "destroy",
        lambda pid, resource_type=None, invalidate=None: {"result": "ok"})
    attempts = {"n": 0}

    class _FlakyR2:
        def __init__(self, cfg):
            pass

        def delete(self, key, resource_type="image"):
            attempts["n"] += 1
            if attempts["n"] <= 3:
                raise RuntimeError("r2 down")
            return "ok"

    monkeypatch.setattr(server._mstore, "R2Provider", _FlakyR2)
    async def _no_sleep(*_):
        return None
    monkeypatch.setattr(server.asyncio, "sleep", _no_sleep)
    asset = _dual_asset()
    fake = _DB(media_assets=[asset],
               media_storage_usage=[
                   {"_id": "cloudinary", "bytes_used": 72, "objects": 1},
                   {"_id": "r2", "bytes_used": 72, "objects": 1}])
    monkeypatch.setattr(server, "db", fake)
    summary = run(server._cleanup_listing_media(
        "listing1", {"images": [asset["primary_url"]],
                     "videos": [], "models": []}))
    assert summary["failed"] == 1
    assert asset["status"] == "delete_pending"
    queue = fake.media_cleanup_failed.docs
    assert len(queue) == 1 and queue[0]["provider"] == "r2"
    assert queue[0]["bytes"] == 72
    queue[0]["next_retry_at"] = "2000-01-01T00:00:00+00:00"
    assert run(server._media_cleanup_retry_once()) == 1
    assert fake.media_cleanup_failed.docs == []
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 0}  # released exactly once


# ------------------------------------------------------------------- admin
def test_admin_scan_and_delete_r2_dual(delete_spies, monkeypatch):
    destroyed, r2_deleted = delete_spies
    asset = _dual_asset()
    fake = _DB(media_assets=[asset], listings=[])
    monkeypatch.setattr(server, "db", fake)

    class _ScanR2:
        def __init__(self, cfg):
            pass

        def list_keys(self, prefix, rtype, maxn, cursor=None):
            return {"items": [{"key": "listings/user-1/abc.png",
                               "bytes": 72, "created_at": None},
                              {"key": "listings/user-9/orphan.png",
                               "bytes": 10, "created_at": None}],
                    "next_cursor": None}

        def delete(self, key, resource_type="image"):
            r2_deleted.append(key)
            return "ok"

    monkeypatch.setattr(server._mstore, "R2Provider", _ScanR2)
    # get_provider must hand back the fake for scan.
    monkeypatch.setattr(
        server._mstore, "get_provider",
        lambda cfg, name: _ScanR2(cfg) if name == "r2"
        else ms.CloudinaryProvider(cfg))
    scan = run(server.admin_media_cleanup_scan(provider="r2"))
    assert scan["provider"] == "r2" and scan["orphans_count"] == 2
    out = run(server.admin_media_cleanup_delete(
        {"confirm": "DELETE_MEDIA",
         "items": [{"provider": "r2", "key": "listings/user-1/abc.png"}]},
        user={"id": "adm", "role": "admin"}))
    assert out["deleted"] == 1
    # Naming the R2 replica deleted the Cloudinary mirror too.
    assert destroyed == [("listings/user-1/abc", "image")]
    assert r2_deleted == ["listings/user-1/abc.png"]
    assert asset["status"] == "deleted"



# ------------------------------------------- replacement / orphan sweep
# Core-only helpers in media_storage (server hooks not wired here):
# replace_asset / delete_asset_by_url_or_key / sweep_orphan_media_assets.
from datetime import datetime, timedelta, timezone


class _ClaimColl(_Coll):
    """_Coll + the $elemMatch positional update claim_quota_release
    issues against real Mongo."""

    async def update_one(self, query, update, upsert=False):
        elem = (query.get("replicas") or {}).get("$elemMatch")
        if elem:
            for d in self.docs:
                if d.get("id") != query.get("id"):
                    continue
                for item in d.get("replicas") or []:
                    if item.get("key") == elem.get("key") \
                            and not item.get("quota_released"):
                        item["quota_released"] = True
                        return _Result(1)
            return _Result(0)
        return await super().update_one(query, update, upsert=upsert)


class _ClaimDB(_DB):
    def __init__(self, **colls):
        self._colls = {k: _ClaimColl(v) for k, v in colls.items()}

    def __getattr__(self, name):
        if name.startswith("_"):
            raise AttributeError(name)
        return self._colls.setdefault(name, _ClaimColl())


async def _no_sleep(*_):
    return None


def _avatar_asset(asset_id="asset-av", owner="user-1", stem="old1",
                  created="2026-12-01T00:00:00+00:00", status="active"):
    key = f"avatars/{owner}/{stem}.png"
    cloud_url = ("https://res.cloudinary.com/haraj-cloud/image/upload/"
                 f"v1/avatars/{owner}/{stem}.png")
    return {"id": asset_id, "owner_id": owner, "folder": "avatars",
            "resource_type": "image", "key": key,
            "primary_provider": "cloudinary", "primary_url": cloud_url,
            "replicas": [
                {"provider": "cloudinary",
                 "key": f"avatars/{owner}/{stem}", "url": cloud_url,
                 "resource_type": "image", "reserved_bytes": 72},
                {"provider": "r2", "key": key,
                 "url": "https://media.example.com/" + key,
                 "resource_type": "image", "reserved_bytes": 72}],
            "bytes": 72, "status": status, "created_at": created}


def _usage_docs():
    return [{"_id": "cloudinary", "bytes_used": 72, "objects": 1},
            {"_id": "r2", "bytes_used": 72, "objects": 1}]


def _providers(cfg, up=None, s3=None):
    return {"cloudinary": ms.CloudinaryProvider(
                cfg, uploader=up or _FakeUploader()),
            "r2": ms.R2Provider(cfg, client=s3 or _FakeS3())}


def test_replace_avatar_deletes_both_replicas_quota_once(both_env):
    cfg = ms.load_config()
    asset = _avatar_asset()
    fake = _ClaimDB(media_assets=[asset],
                    media_storage_usage=_usage_docs(),
                    users=[{"id": "user-1",
                            "avatar_url": "https://media.example.com/"
                                          "avatars/user-1/new2.png"}])
    up, s3 = _FakeUploader(), _FakeS3()
    out = run(ms.replace_asset(
        fake, cfg, asset["primary_url"],
        "https://media.example.com/avatars/user-1/new2.png",
        owner_id="user-1", field="avatar_url",
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["status"] == "deleted" and out["deleted"] == 2
    assert up.destroyed == [("avatars/user-1/old1", "image")]
    assert s3.deleted == [("haraj-media", "avatars/user-1/old1.png")]
    assert asset["status"] == "deleted"
    assert all(r["quota_released"] for r in asset["replicas"])
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 0}
    assert fake.media_cleanup_log.docs[0]["context"] == \
        "replace:avatar_url"
    # Repeat call: no second destroy, no second quota release.
    out = run(ms.replace_asset(
        fake, cfg, asset["primary_url"], None, owner_id="user-1",
        field="avatar_url", providers=_providers(cfg, up, s3),
        sleep=_no_sleep))
    assert out["status"] == "already_deleted"
    assert len(up.destroyed) == 1 and len(s3.deleted) == 1
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 0}


def test_replace_same_external_and_missing_are_noops(both_env):
    cfg = ms.load_config()
    asset = _avatar_asset()
    fake = _ClaimDB(media_assets=[asset],
                    media_storage_usage=_usage_docs())
    up, s3 = _FakeUploader(), _FakeS3()
    prov = _providers(cfg, up, s3)
    # Same asset named via the other provider's URL.
    out = run(ms.replace_asset(
        fake, cfg, asset["primary_url"],
        "https://media.example.com/avatars/user-1/old1.png",
        owner_id="user-1", field="avatar_url", providers=prov,
        sleep=_no_sleep))
    assert out["status"] == "same_asset"
    # OAuth avatar being replaced: not ours to delete.
    out = run(ms.replace_asset(
        fake, cfg, "https://lh3.googleusercontent.com/a/photo",
        asset["primary_url"], owner_id="user-1", field="avatar_url",
        providers=prov, sleep=_no_sleep))
    assert out["status"] == "external_skipped"
    assert run(ms.replace_asset(fake, cfg, None, asset["primary_url"],
                                providers=prov,
                                sleep=_no_sleep))["status"] == "no_asset"
    assert up.destroyed == [] and s3.deleted == []
    assert asset["status"] == "active"


def test_replace_referenced_elsewhere_and_owner_mismatch_kept(both_env):
    cfg = ms.load_config()
    asset = _avatar_asset()
    # Same asset still the store logo: replacing the avatar keeps it.
    fake = _ClaimDB(media_assets=[asset],
                    media_storage_usage=_usage_docs(),
                    users=[{"id": "user-1", "avatar_url": None,
                            "store_logo": asset["primary_url"]}])
    up, s3 = _FakeUploader(), _FakeS3()
    out = run(ms.replace_asset(
        fake, cfg, asset["primary_url"], None, owner_id="user-1",
        field="avatar_url", providers=_providers(cfg, up, s3),
        sleep=_no_sleep))
    assert out["status"] == "referenced_skipped"
    assert up.destroyed == [] and s3.deleted == []
    assert asset["status"] == "active"
    # Another user's asset named as the old avatar: kept.
    fake2 = _ClaimDB(media_assets=[_avatar_asset(owner="user-2")],
                     media_storage_usage=_usage_docs())
    out = run(ms.replace_asset(
        fake2, cfg,
        "https://res.cloudinary.com/haraj-cloud/image/upload/"
        "v1/avatars/user-2/old1.png", None, owner_id="user-1",
        field="avatar_url", providers=_providers(cfg, up, s3),
        sleep=_no_sleep))
    assert out["status"] == "owner_mismatch"
    assert up.destroyed == [] and s3.deleted == []


def test_replace_failure_queues_then_retry_releases_once(both_env):
    cfg = ms.load_config()
    asset = _avatar_asset()
    fake = _ClaimDB(media_assets=[asset],
                    media_storage_usage=_usage_docs())
    up = _FakeUploader()

    class _DeleteDownS3(_FakeS3):
        def delete_object(self, Bucket, Key):
            raise RuntimeError("r2 down")

    out = run(ms.replace_asset(
        fake, cfg, asset["primary_url"], None, owner_id="user-1",
        field="store_logo",
        providers=_providers(cfg, up, _DeleteDownS3()),
        sleep=_no_sleep))
    assert out["status"] == "delete_pending" and out["failed"] == 1
    assert asset["status"] == "delete_pending"
    queue = fake.media_cleanup_failed.docs
    assert len(queue) == 1 and queue[0]["provider"] == "r2"
    assert queue[0]["public_id"] == "avatars/user-1/old1.png"
    assert queue[0]["bytes"] == 72 and queue[0]["asset_id"] == "asset-av"
    assert queue[0]["context"] == "replace:store_logo"
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 72}  # r2 not yet released
    # Retry with R2 back: completes, clears queue, releases r2 once,
    # and does not release cloudinary a second time.
    s3 = _FakeS3()
    out = run(ms.delete_asset_by_url_or_key(
        fake, cfg, "avatars/user-1/old1",  # bare public_id
        context="replace:store_logo", context_id="user-1",
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["status"] == "deleted"
    assert fake.media_cleanup_failed.docs == []
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 0, "r2": 0}


def test_delete_legacy_url_and_unknown_bare_key(both_env):
    cfg = ms.load_config()
    fake = _ClaimDB()
    up, s3 = _FakeUploader(), _FakeS3()
    out = run(ms.delete_asset_by_url_or_key(
        fake, cfg,
        "https://res.cloudinary.com/haraj-cloud/image/upload/"
        "v9/avatars/user-1/legacy.jpg", owner_id="user-1",
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["status"] == "deleted"
    assert up.destroyed == [("avatars/user-1/legacy", "image")]
    # Bare key, no registry row, no provider named: ambiguous, keep.
    out = run(ms.delete_asset_by_url_or_key(
        fake, cfg, "avatars/user-1/ghost.png",
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["status"] == "unknown_asset" and s3.deleted == []


def test_claim_quota_release_exactly_once(both_env):
    asset = _avatar_asset()
    fake = _ClaimDB(media_assets=[asset])
    assert run(ms.claim_quota_release(
        fake, "asset-av", "avatars/user-1/old1")) is True
    assert run(ms.claim_quota_release(
        fake, "asset-av", "avatars/user-1/old1")) is False
    # Sibling replica claim is independent.
    assert run(ms.claim_quota_release(
        fake, "asset-av", "avatars/user-1/old1.png")) is True


def test_refcount_failsafe_on_db_error(both_env):
    class _Boom(_ClaimColl):
        async def find_one(self, query=None, projection=None):
            raise RuntimeError("mongo down")

    fake = _ClaimDB()
    fake._colls["listings"] = _Boom()
    assert run(ms.media_still_referenced(
        fake, "avatars/user-1/old1")) is True


def _sweep_db():
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    old = (now - timedelta(days=30)).isoformat()
    young = (now - timedelta(hours=1)).isoformat()
    orphan = _avatar_asset("orphan1", stem="orph1", created=old)
    referenced = _avatar_asset("ref1", stem="ref1", created=old)
    fresh = _avatar_asset("young1", stem="young1", created=young)
    gone = _avatar_asset("gone1", stem="gone1", created=old,
                         status="deleted")
    pending = _avatar_asset("pend1", stem="pend1", created=old,
                            status="delete_pending")
    fake = _ClaimDB(
        media_assets=[orphan, referenced, fresh, gone, pending],
        media_storage_usage=_usage_docs(),
        users=[{"id": "user-1",
                "avatar_url": referenced["primary_url"]}])
    return fake, now, orphan, referenced, fresh


def test_orphan_sweep_dry_run_default_mutates_nothing(both_env):
    cfg = ms.load_config()
    fake, now, orphan, referenced, fresh = _sweep_db()
    up, s3 = _FakeUploader(), _FakeS3()
    out = run(ms.sweep_orphan_media_assets(
        fake, cfg, now=now, providers=_providers(cfg, up, s3),
        sleep=_no_sleep))
    assert out["dry_run"] is True and out["grace_hours"] == 72
    assert [o["asset_id"] for o in out["orphans"]] == ["orphan1"]
    assert out["skipped_referenced"] == 1
    assert out["deleted"] == 0
    assert up.destroyed == [] and s3.deleted == []
    assert orphan["status"] == "active"  # untouched
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 72, "r2": 72}


def test_orphan_sweep_execute_bounded_batch(both_env):
    cfg = ms.load_config()
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    old = (now - timedelta(days=30)).isoformat()
    assets = [_avatar_asset(f"orph{i}", stem=f"orph{i}", created=old)
              for i in range(3)]
    fake = _ClaimDB(
        media_assets=assets,
        media_storage_usage=[{"_id": "cloudinary", "bytes_used": 216,
                              "objects": 3},
                             {"_id": "r2", "bytes_used": 216,
                              "objects": 3}])
    up, s3 = _FakeUploader(), _FakeS3()
    out = run(ms.sweep_orphan_media_assets(
        fake, cfg, dry_run=False, batch=2, now=now,
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["deleted"] == 2 and out["orphans_count"] == 2
    assert out["quota_released_bytes"] == 2 * 144
    assert [a["status"] for a in assets] == \
        ["deleted", "deleted", "active"]
    usage = {d["_id"]: d["bytes_used"]
             for d in fake.media_storage_usage.docs}
    assert usage == {"cloudinary": 72, "r2": 72}
    # Grace window is honoured: a huge grace makes them all young.
    out = run(ms.sweep_orphan_media_assets(
        fake, cfg, grace_hours=24 * 365, now=now,
        providers=_providers(cfg, up, s3), sleep=_no_sleep))
    assert out["orphans_count"] == 0 and out["scanned"] == 0


def test_media_storage_malformed_inputs(both_env):
    # NaN size slipped both bounds; malformed types crashed with
    # TypeError/AttributeError instead of the 422 InvalidMedia.
    for bad_size in (float("nan"), float("inf"), "10", None, True):
        with pytest.raises(ms.InvalidMedia):
            ms.validate_media(folder="listings", resource_type="image",
                              filename="a.jpg",
                              content_type="image/jpeg", size=bad_size,
                              head=b"\xff\xd8\xff")
    with pytest.raises(ms.InvalidMedia):
        ms.validate_media(folder="listings", resource_type="image",
                          filename=123, content_type="image/jpeg",
                          size=10)
    with pytest.raises(ms.InvalidMedia):
        ms.validate_media(folder="listings", resource_type="image",
                          filename="a.jpg", content_type="image/jpeg",
                          size=10, head="not-bytes")
    assert ms.validate_media(folder="listings", resource_type="image",
                             filename="a.jpg", content_type=123,
                             size=10, head=b"\xff\xd8\xff") == "jpg"
    # Asset keys must stay inside the folder/extension allowlists.
    with pytest.raises(ms.InvalidMedia):
        ms.new_asset_key("../../etc", "u1", "jpg")
    with pytest.raises(ms.InvalidMedia):
        ms.new_asset_key("listings", "u1", "jpg/../../x")
    assert ms.new_asset_key("listings", "u1", "JPG").endswith(".jpg")
    # %2F inside one URL segment must not forge extra key components.
    assert ms.parse_cloudinary_url(
        "https://res.cloudinary.com/haraj-cloud/image/upload/"
        "listings/..%2fvictim%2fa.jpg", "haraj-cloud") is None
    assert ms.parse_cloudinary_url(
        "https://res.cloudinary.com/haraj-cloud/image/upload/"
        "listings%2fvictim/a.jpg", "haraj-cloud") is None
    assert ms.url_owned_by(None, "u1") is False
    assert ms.url_owned_by({"key": 123}, "u1") is False
    # Corrupt usage counter / malformed size in routing.
    cfg = ms.load_config()
    plan = ms.plan_route(cfg, folder="listings", size=100,
                         usage={"cloudinary": None, "r2": "x"})
    assert plan.providers  # quota unset: usage never consulted
    with pytest.raises(ms.InvalidMedia):
        ms.plan_route(cfg, folder="listings", size=float("nan"))
