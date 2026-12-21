import safety_copy


def test_notice_payload_malformed_language_fails_closed():
    for bad in (10**5000, 123, ["en"], {"lang": "en"}, b"en", None, True):
        payload = safety_copy.notice_payload(bad)
        assert payload["language"] == "ar"
        assert payload["text"] == safety_copy.NOTICE["ar"]


def test_notice_payload_healthy_languages_unchanged():
    assert safety_copy.notice_payload("en")["language"] == "en"
    assert safety_copy.notice_payload("en-US")["language"] == "en"
    assert safety_copy.notice_payload(" EN ")["language"] == "en"
    assert safety_copy.notice_payload("ur")["text"] == safety_copy.NOTICE["ur"]
    assert safety_copy.notice_payload("xx")["language"] == "ar"
    assert safety_copy.notice_payload()["language"] == "ar"
