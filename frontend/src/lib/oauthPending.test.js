import {
  consumeOAuthBinder,
  consumeOAuthPending,
  markOAuthPending,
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
