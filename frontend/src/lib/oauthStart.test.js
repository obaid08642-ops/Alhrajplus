import { oauthStartUrl } from "./oauthStart";

describe("oauthStartUrl", () => {
  test("relative /api on production hosts navigates to the API host", () => {
    expect(oauthStartUrl("/api", "google", "EG", "www.shaary.net"))
      .toBe("https://api.shaary.net/api/auth/google/start?browser_redirect=1&country=EG");
    expect(oauthStartUrl("/api", "snapchat", "SA", "shaary.net"))
      .toBe("https://api.shaary.net/api/auth/snapchat/start?browser_redirect=1&country=SA");
    expect(oauthStartUrl("/api", "x", "KW", "www.shaary.net"))
      .toBe("https://api.shaary.net/api/auth/x/start?browser_redirect=1&country=KW");
  });

  test("absolute API base is honoured", () => {
    expect(oauthStartUrl("https://api.example.com/api", "google", "QA", "www.shaary.net"))
      .toBe("https://api.example.com/api/auth/google/start?browser_redirect=1&country=QA");
  });

  test("dev host keeps relative start; bad inputs fail closed", () => {
    expect(oauthStartUrl("/api", "google", "SA", "localhost"))
      .toBe("/api/auth/google/start?browser_redirect=1&country=SA");
    expect(oauthStartUrl("/api", "evil", "SA", "www.shaary.net")).toBe("");
    expect(oauthStartUrl("javascript:alert(1)", "google", "SA", "www.shaary.net")).toBe("");
    expect(oauthStartUrl("/api", "google", "XX", "www.shaary.net"))
      .toContain("country=SA");
  });
});
