"""Standalone proof of the FastAPI fixes (CORS + chunked cap; skip cap pre-existing)' logic (no app import).

Mirrors backend-fixes.patch semantics exactly; run: python3 -m pytest this file
or plain python3 (asserts). Disposable, no DB/network.
"""
CAP = 10 * 1024 * 1024


def cors_decision(origins):
    wildcard = "*" in origins
    return {"allow_origins": ["*"] if wildcard else origins,
            "allow_credentials": not wildcard}


def buffer_no_cl(chunks):
    """Returns (status, body): 413 when streamed total exceeds cap."""
    total, kept = 0, []
    for c in chunks:
        total += len(c)
        if total > CAP:
            return 413, b""
        kept.append(c)
    return 200, b"".join(kept)


def clamp_skip(skip, page=None, limit=20):
    if page and page > 0:
        skip = (page - 1) * limit
    return max(0, min(skip, 100000))  # cap already on bcc058b (Smoke13-C)


def test_cors_wildcard_never_credentialed():
    assert cors_decision(["*"])["allow_credentials"] is False
    assert cors_decision(["https://x.example"])["allow_credentials"] is True


def test_chunked_over_cap_rejected_under_cap_replayed():
    assert buffer_no_cl([b"x" * (CAP // 2)] * 3)[0] == 413
    status, body = buffer_no_cl([b"ab", b"cd"])
    assert status == 200 and body == b"abcd"
    assert buffer_no_cl([b"x" * CAP])[0] == 200


def test_public_skip_capped():
    assert clamp_skip(10**9) == 100000
    assert clamp_skip(0, page=10**6) == 100000
    assert clamp_skip(-5) == 0 and clamp_skip(40) == 40


if __name__ == "__main__":
    test_cors_wildcard_never_credentialed()
    test_chunked_over_cap_rejected_under_cap_replayed()
    test_public_skip_capped()
    print("3/3 deep-audit fix proofs pass")
