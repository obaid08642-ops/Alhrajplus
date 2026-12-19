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
