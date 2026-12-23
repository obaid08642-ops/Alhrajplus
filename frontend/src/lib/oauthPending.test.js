import {
  consumeOAuthBinder,
  consumeOAuthPending,
  consumeOAuthPendingDestination,
  markOAuthPending,
  sanitizeOAuthReturnTo,
  storeOAuthBinder,
} from "./oauthPending";

describe("oauth pending malformed markers", () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  test("healthy marker is accepted once", () => {
    markOAuthPending("google");
    expect(consumeOAuthPending("google")).toBe(true);
    expect(consumeOAuthPending("google")).toBe(false);
  });

  test("future or non-numeric timestamps fail closed", () => {
    sessionStorage.setItem(
      "hp_oauth_pending",
      JSON.stringify({ provider: "google", ts: Date.now() + 1e12 }),
    );
    expect(consumeOAuthPending("google")).toBe(false);
    sessionStorage.setItem(
      "hp_oauth_pending",
      JSON.stringify({ provider: "google", ts: String(Date.now()) }),
    );
    expect(consumeOAuthPending("google")).toBe(false);
  });

  test("binder must be a stored string", () => {
    storeOAuthBinder("x", "s1", "b1");
    expect(consumeOAuthBinder("x", "s1")).toBe("b1");
    storeOAuthBinder("x", "s1", { evil: 1 });
    expect(consumeOAuthBinder("x", "s1")).toBeNull();
  });
});

describe("oauth returnTo across external redirect", () => {
  beforeEach(() => { sessionStorage.clear(); });

  test("explicit same-site returnTo survives and is consumed once", () => {
    markOAuthPending("google", "/listing/42?resume=contact");
    expect(consumeOAuthPendingDestination("google"))
      .toBe("/listing/42?resume=contact");
    expect(consumeOAuthPendingDestination("google")).toBeNull();
  });

  test("valid marker without returnTo lands home, not invalid_state", () => {
    markOAuthPending("apple");
    expect(consumeOAuthPendingDestination("apple")).toBe("/");
  });

  test("provider mismatch does not burn the legitimate marker", () => {
    markOAuthPending("google", "/post");
    expect(consumeOAuthPendingDestination("x")).toBeNull();
    expect(consumeOAuthPendingDestination("google")).toBe("/post");
  });

  test("open-redirect and auth-loop destinations are rejected", () => {
    for (const bad of ["https://evil.example", "//evil.example",
      "/\\evil", "/login?returnTo=/post", "/auth/callback",
      "javascript:alert(1)", "", null, 42]) {
      expect(sanitizeOAuthReturnTo(bad)).toBeNull();
    }
    markOAuthPending("google", "https://evil.example");
    expect(consumeOAuthPendingDestination("google")).toBe("/");
  });
});
