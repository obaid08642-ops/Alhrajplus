import {
  cleanMapPins, cleanReels, countryCenter, isTimeoutError, mapParams,
  reelReportPayload, tileStyleUrl, REEL_MAX_DURATION_MS,
} from "./reelsMap";

describe("S19 reels contract", () => {
  test("playable videos + poster + view count survive cleaning", () => {
    const [reel] = cleanReels([{
      id: "r1", title: "x",
      videos: ["https://media.example.com/a.mp4"],
      poster_url: "https://media.example.com/p.jpg",
      seller_id: "s1", reel_view_count: 7,
    }]);
    expect(reel.videos).toEqual(["https://media.example.com/a.mp4"]);
    expect(reel.poster_url).toBe("https://media.example.com/p.jpg");
    expect(reel.user_id).toBe("s1");
    expect(reel.reel_view_count).toBe(7);
  });
  test("unplayable rows (media_id only, pre-S19 shape) are dropped", () => {
    expect(cleanReels([{ id: "r1", video: { media_id: "m1" } }])).toEqual([]);
    expect(REEL_MAX_DURATION_MS).toBe(60000);
  });
  test("report payload uses canonical reasons", () => {
    expect(reelReportPayload("r1", "scam")).toEqual({
      target_type: "listing", target_id: "r1", reason: "scam", details: "reel",
    });
    expect(reelReportPayload("r1", "bogus").reason).toBe("other");
  });
});

describe("S19 map contract", () => {
  test("pins keep price/distance, drop coord-less, no featured flag", () => {
    const pins = cleanMapPins([
      { id: "a", lat: 24.7, lng: 46.7, price: 50000, price_minor: 5000000,
        currency_code: "SAR", distance_km: 3.26, featured: true },
      { id: "b", lat: null, lng: null },
    ]);
    expect(pins).toHaveLength(1);
    expect(pins[0].price).toBe(50000);
    expect(pins[0].distance_km).toBe(3.3);
  });
  test("params send category_id, never legacy category slug", () => {
    const params = mapParams({
      country: "sa", categoryId: "cat-1", cityId: "city-1", q: "كامري", // i18n-data: search-query test fixture, not UI copy
      bounds: { min_lat: 24, max_lat: 25, min_lng: 46, max_lng: 47 },
      minPriceMinor: 100, maxPriceMinor: 200,
    });
    expect(params.category_id).toBe("cat-1");
    expect(params.category).toBeUndefined();
    expect(params.city_id).toBe("city-1");
    expect(params.min_lat).toBe(24);
    expect(params.min_price_minor).toBe(100);
  });
  test("near params require the full trio", () => {
    expect(mapParams({ near: { lat: 24.7, lng: 46.7, radius_km: 25 } }))
      .toMatchObject({ lat: 24.7, lng: 46.7, radius_km: 25 });
    expect(mapParams({ near: { lat: 24.7 } }).lat).toBeUndefined();
  });
  test("tile style: default OpenFreeMap, OSM tiles rejected, blocked explicit", () => {
    expect(tileStyleUrl(undefined))
      .toBe("https://tiles.openfreemap.org/styles/liberty");
    expect(tileStyleUrl({ configured: false, style_url: null })).toBeNull();
    expect(tileStyleUrl({
      configured: true,
      style_url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    })).toBeNull();
  });
  test("country centers are per-market", () => {
    expect(countryCenter("EG").lat).toBeCloseTo(30.0444);
    expect(countryCenter("SA").lat).toBeCloseTo(24.7136);
    expect(countryCenter("US")).toBeNull();
  });
  test("timeout detection", () => {
    expect(isTimeoutError({ code: "ECONNABORTED" })).toBe(true);
    expect(isTimeoutError(new Error("timeout of 15000ms exceeded"))).toBe(true);
    expect(isTimeoutError(new Error("boom"))).toBe(false);
  });
});
