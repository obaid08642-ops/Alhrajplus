import { buildUtmUrl, shareIntents, UTM_SOURCES } from "./shareLinks";

test("buildUtmUrl applies the S5 UTM convention", () => {
    const url = buildUtmUrl("https://example.test/listing/abc?lang=ar", {
        source: "whatsapp", campaign: "Deal of the Day", content: "abc",
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get("utm_source")).toBe("whatsapp");
    expect(parsed.searchParams.get("utm_medium")).toBe("social");
    expect(parsed.searchParams.get("utm_campaign")).toBe("deal-of-the-day");
    expect(parsed.searchParams.get("utm_content")).toBe("abc");
    expect(parsed.searchParams.get("lang")).toBe("ar");
});

test("unknown source/medium and non-http targets are rejected", () => {
    expect(() => buildUtmUrl("https://example.test/x", { source: "myspace" }))
        .toThrow(/utm_source/);
    expect(() => buildUtmUrl("https://example.test/x",
        { source: "x", medium: "banner" })).toThrow(/utm_medium/);
    expect(() => buildUtmUrl("javascript:alert(1)", { source: "copy" }))
        .toThrow(/http/);
    expect(UTM_SOURCES).toContain("telegram");
});

test("shareIntents encode text and url for manual sharing", () => {
    const intents = shareIntents("عرض اليوم" /* i18n-allow: test fixture */, "https://example.test/listing/a b");
    expect(intents.whatsapp).toContain("https://wa.me/?text=");
    expect(intents.telegram).toContain("t.me/share/url?url=");
    expect(intents.x).toContain("twitter.com/intent/tweet");
    expect(intents.facebook).toContain("facebook.com/sharer");
    expect(intents.whatsapp).not.toContain(" ");
    // WhatsApp/X must carry the shared link, not the title alone.
    expect(decodeURIComponent(intents.whatsapp)).toContain("https://example.test/listing/a b");
    expect(new URL(intents.x).searchParams.get("url")).toBe("https://example.test/listing/a b");
});

test("malformed campaign/content never leak object or bool slugs", () => {
    const url = buildUtmUrl("https://example.test/x", {
        source: "x", campaign: {}, content: 123,
    });
    const parsed = new URL(url);
    expect(parsed.searchParams.get("utm_campaign")).toBe("deal");
    expect(parsed.searchParams.has("utm_content")).toBe(false);
    const boolUrl = buildUtmUrl("https://example.test/x", {
        source: "x", campaign: true,
    });
    expect(new URL(boolUrl).searchParams.get("utm_campaign")).toBe("deal");
    const long = buildUtmUrl("https://example.test/x", {
        source: "x", campaign: `${"a".repeat(59)}-bbbb`,
    });
    expect(new URL(long).searchParams.get("utm_campaign")).not.toMatch(/-$/);
    expect(() => buildUtmUrl(123, { source: "x" })).toThrow(/http/);
    expect(() => buildUtmUrl("https://example.test/x", null)).toThrow(/utm_source/);
});

test("shareIntents drop malformed text/url instead of sharing literals", () => {
    const empty = shareIntents(null, null);
    expect(decodeURIComponent(empty.whatsapp)).not.toContain("null");
    expect(decodeURIComponent(shareIntents(undefined, undefined).whatsapp))
        .not.toContain("undefined");
    expect(decodeURIComponent(shareIntents({}, "https://example.test/").whatsapp))
        .not.toContain("[object Object]");
    const script = shareIntents("hi", "javascript:alert(1)");
    expect(decodeURIComponent(script.whatsapp)).not.toContain("javascript:");
    expect(new URL(script.x).searchParams.get("url")).toBe("");
    // A lone surrogate (truncated emoji) must not crash sharing.
    expect(() => shareIntents("\ud800", "https://example.test/")).not.toThrow();
    expect(decodeURIComponent(shareIntents("ok \ud83d\ude00", "").whatsapp))
        .toContain("ok");
});
