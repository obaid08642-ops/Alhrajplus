import {
  buildReturnTo,
  canGuestDo,
  createPendingAction,
  guestGate,
  isAuthenticated,
  resolvePendingAction,
  parsePendingAction,
  pendingActionRoute,
  PENDING_ACTION_KEY,
  sanitizeReturnTo,
  PENDING_ACTION_TTL_MS,
} from "./guestGate";

const guest = null;
const member = { id: "user_1" };

describe("guestGate matrix", () => {
  test("guests browse freely", () => {
    for (const action of ["browse", "search", "view_listing", "view_profile", "view_category"]) {
      const decision = guestGate(action, guest);
      expect(decision.allowed).toBe(true);
      expect(decision.requiresAuth).toBe(false);
    }
  });

  test("guests need an account to publish, contact, comment, reveal number", () => {
    for (const action of ["publish", "contact", "comment", "reveal_number"]) {
      const decision = guestGate(action, guest, { listingId: "lst_9" });
      expect(decision.allowed).toBe(false);
      expect(decision.requiresAuth).toBe(true);
      expect(decision.reason).toBe("account_required");
      expect(typeof decision.returnTo).toBe("string");
    }
  });

  test("members can do every gated action", () => {
    for (const action of ["publish", "contact", "comment", "reveal_number"]) {
      expect(canGuestDo(action, member)).toBe(true);
    }
  });

  test("aliases map onto canonical gated actions", () => {
    expect(guestGate("post_listing", guest).action).toBe("publish");
    expect(guestGate("chat", guest).action).toBe("contact");
    expect(guestGate("show_phone", guest).action).toBe("reveal_number");
    expect(guestGate("add_comment", guest).allowed).toBe(false);
  });

  test("unknown and malformed actions fail closed", () => {
    for (const bad of ["delete_everything", "", null, undefined, 42, {}, []]) {
      const decision = guestGate(bad, member);
      expect(decision.allowed).toBe(false);
      expect(decision.reason).toBe("unknown_action");
    }
  });
});

describe("guestGate authentication detection", () => {
  test("malformed users are guests", () => {
    for (const bad of [null, undefined, "user", 7, [], {}, { id: "" }, { id: 0 },
      { id: "u1", is_guest: true }, { id: "u1", guest: true }]) {
      expect(isAuthenticated(bad)).toBe(false);
    }
    expect(isAuthenticated({ id: "u1" })).toBe(true);
    expect(isAuthenticated({ user_id: 12 })).toBe(true);
  });
});

describe("guestGate return-to-action", () => {
  test("return targets point back at the original action", () => {
    expect(buildReturnTo("publish")).toBe("/post");
    expect(buildReturnTo("contact", { listingId: "lst_9" })).toBe("/listing/lst_9?resume=contact");
    expect(buildReturnTo("contact", { listingId: "lst_9", sellerId: "u_2" })).toBe("/chat?to=u_2&listing=lst_9");
    expect(buildReturnTo("comment", { listingId: "lst_9" })).toBe("/listing/lst_9?resume=comment#comments");
    expect(buildReturnTo("reveal_number", { listingId: "lst_9" })).toBe("/listing/lst_9?resume=reveal_number");
    expect(buildReturnTo("contact", { returnTo: "/messages/abc" })).toBe("/messages/abc");
  });

  test("open-redirect return targets are rejected", () => {
    for (const bad of ["//evil.example", "https://evil.example", "/\\evil", "javascript:alert(1)",
      "/path with space", "", null, 42, `/${"x".repeat(600)}`]) {
      expect(sanitizeReturnTo(bad)).toBeNull();
    }
    expect(buildReturnTo("contact", { returnTo: "//evil.example", listingId: "lst_9" }))
      .toBe("/listing/lst_9?resume=contact");
  });

  test("malformed listing ids never reach the return path", () => {
    expect(buildReturnTo("contact", { listingId: "../admin" })).toBe("/chat");
    expect(buildReturnTo("contact", { listingId: {} })).toBe("/chat");
  });

  test("pending action resumes after sign-in", () => {
    const pending = createPendingAction("contact", { listingId: "lst_9" }, 1000);
    expect(pending.action).toBe("contact");
    const resumed = resolvePendingAction(pending, member, 2000);
    expect(resumed).toEqual({ action: "contact", returnTo: "/listing/lst_9?resume=contact", listingId: "lst_9" });
  });

  test("pending action does not resume for guests, when expired, or malformed", () => {
    const pending = createPendingAction("publish", {}, 1000);
    expect(resolvePendingAction(pending, guest, 2000)).toBeNull();
    expect(resolvePendingAction(pending, member, 1000 + PENDING_ACTION_TTL_MS + 1)).toBeNull();
    expect(resolvePendingAction(null, member, 2000)).toBeNull();
    expect(resolvePendingAction({ action: "browse", created_at: 1000 }, member, 2000)).toBeNull();
    expect(resolvePendingAction({ action: "publish" }, member, 2000)).toBeNull();
    expect(createPendingAction("browse")).toBeNull();
    expect(createPendingAction("nope")).toBeNull();
  });
});

describe("guestGate resume-after-login consumers", () => {
  test("storage key matches the chat guest-gate stash", () => {
    expect(PENDING_ACTION_KEY).toBe("hp_pending_guest_action");
  });

  test("parsePendingAction accepts the stashed JSON, fails closed otherwise", () => {
    const pending = createPendingAction("contact", { listingId: "lst_9" }, 1000);
    expect(parsePendingAction(JSON.stringify(pending))).toEqual(pending);
    expect(parsePendingAction(pending)).toEqual(pending);
    for (const bad of ["{broken", "[]", "42", '"x"', "", null, undefined, 42, []]) {
      expect(parsePendingAction(bad)).toBeNull();
    }
  });

  test("pendingActionRoute maps resumed actions to mobile screens", () => {
    const contact = createPendingAction("contact", { listingId: "lst_9" }, 1000);
    expect(pendingActionRoute(contact, member, 2000))
      .toEqual({ name: "ListingDetail", params: { id: "lst_9", resume: "contact" } });
    const publish = createPendingAction("publish", {}, 1000);
    expect(pendingActionRoute(publish, member, 2000))
      .toEqual({ name: "Post", params: {} });
    const bareContact = createPendingAction("contact", {}, 1000);
    expect(pendingActionRoute(bareContact, member, 2000))
      .toEqual({ name: "Main", params: { screen: "ChatTab" } });
  });

  test("pendingActionRoute is null for guests, expired, and malformed", () => {
    const pending = createPendingAction("contact", { listingId: "lst_9" }, 1000);
    expect(pendingActionRoute(pending, guest, 2000)).toBeNull();
    expect(pendingActionRoute(pending, member, 1000 + PENDING_ACTION_TTL_MS + 1)).toBeNull();
    expect(pendingActionRoute(parsePendingAction("{broken"), member, 2000)).toBeNull();
    expect(pendingActionRoute(null, member, 2000)).toBeNull();
  });
});

describe("journey-other: every gated listing action resumes", () => {
  const actions = ["offer", "report", "favorite", "follow", "watch", "bid", "apply", "viewing"];
  test("guests are gated with a resume returnTo per action", () => {
    for (const action of actions) {
      const d = guestGate(action, guest, { listingId: "lst_9" });
      expect(d.requiresAuth).toBe(true);
      expect(d.returnTo).toBe(`/listing/lst_9?resume=${action}`);
      expect(buildReturnTo(action, { listingId: "lst_9" })).toBe(`/listing/lst_9?resume=${action}`);
    }
  });
  test("pending action round-trips for the new actions", () => {
    for (const action of actions) {
      const pending = createPendingAction(action, { listingId: "lst_9" }, 1000);
      expect(pending.action).toBe(action);
      expect(resolvePendingAction(pending, member, 2000).returnTo)
        .toBe(`/listing/lst_9?resume=${action}`);
    }
  });
  test("bid/watch amount survives sign-in in returnTo, pending, and route", () => {
    for (const action of ["bid", "watch"]) {
      expect(buildReturnTo(action, { listingId: "lst_9", amount: "1500.50" }))
        .toBe(`/listing/lst_9?resume=${action}&amount=1500.50`);
      const pending = createPendingAction(action, { listingId: "lst_9", amount: "1500.50" }, 1000);
      expect(pending.amount).toBe("1500.50");
      expect(resolvePendingAction(pending, member, 2000).amount).toBe("1500.50");
      expect(pendingActionRoute(pending, member, 2000).params)
        .toEqual({ id: "lst_9", resume: action, amount: "1500.50" });
    }
    // Malformed amounts never ride across the sign-in boundary.
    for (const bad of ["-5", "1e9", "abc", "1.234", "", null, {}]) {
      expect(buildReturnTo("bid", { listingId: "lst_9", amount: bad }))
        .toBe("/listing/lst_9?resume=bid");
    }
  });
  test("search alert resumes with query + filter context", () => {
    const ctx = { query: "iphone 15", category: "phones", city: "الرياض",
      priceMin: "1000", priceMax: "3000", sort: "price_asc" };
    expect(guestGate("save_search", guest, ctx).action).toBe("search_alert");
    expect(buildReturnTo("search_alert", ctx))
      .toContain("/search?resume=search_alert");
    expect(buildReturnTo("search_alert", ctx)).toContain("q=iphone+15");
    const pending = createPendingAction("search_alert", ctx, 1000);
    const route = pendingActionRoute(pending, member, 2000);
    expect(route.name).toBe("Search");
    expect(route.params).toMatchObject({ resume: "search_alert", q: "iphone 15",
      category: "phones", priceMin: "1000", priceMax: "3000", sort: "price_asc" });
  });
  test("aliases map onto the new canonical actions", () => {
    expect(guestGate("make_offer", guest, { listingId: "lst_9" }).action).toBe("offer");
    expect(guestGate("place_bid", guest, { listingId: "lst_9" }).action).toBe("bid");
    expect(guestGate("follow_seller", guest, { listingId: "lst_9" }).action).toBe("follow");
  });
});
