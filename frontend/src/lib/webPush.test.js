jest.mock("@/lib/api", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
import api from "@/lib/api";
import { getWebPushStatus, sameApplicationServerKey, sendTestPush, subscribeWebPush } from "./webPush";

describe("webPush malformed values", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(window, "isSecureContext", { value: true, configurable: true });
    window.PushManager = function PushManager() {};
    window.Notification = { permission: "granted", requestPermission: jest.fn(async () => "granted") };
    global.Notification = window.Notification;
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        register: jest.fn(async () => ({
          pushManager: {
            getSubscription: jest.fn(async () => null),
            subscribe: jest.fn(async () => { throw null; }),
          },
        })),
        getRegistration: jest.fn(async () => null),
        ready: Promise.resolve(),
      },
    });
  });

  test("object VAPID key is no_vapid_key, not a decode crash", async () => {
    api.get.mockResolvedValue({ data: { public_key: { bad: 1 } } });
    await expect(subscribeWebPush()).resolves.toEqual({ ok: false, reason: "no_vapid_key" });
  });

  test("null rejection still returns a string reason", async () => {
    api.get.mockResolvedValue({ data: { public_key: "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" } });
    await expect(subscribeWebPush()).resolves.toEqual({ ok: false, reason: "error" });
    api.post.mockRejectedValue(null);
    await expect(sendTestPush()).resolves.toEqual({ ok: false, reason: "error" });
  });

  test("object error detail never becomes the reason", async () => {
    api.post.mockRejectedValue({ response: { data: { detail: { code: 1 } } } });
    await expect(sendTestPush()).resolves.toEqual({ ok: false, reason: "error" });
    api.post.mockRejectedValue({ response: { data: { detail: "nope" } } });
    await expect(sendTestPush()).resolves.toEqual({ ok: false, reason: "nope" });
  });

  test("sameApplicationServerKey compares bytes, fails closed on junk", () => {
    const key = new Uint8Array(65).fill(7);
    expect(sameApplicationServerKey({ options: { applicationServerKey: key.buffer } }, key)).toBe(true);
    const other = new Uint8Array(65).fill(9);
    expect(sameApplicationServerKey({ options: { applicationServerKey: other.buffer } }, key)).toBe(false);
    expect(sameApplicationServerKey(null, key)).toBe(false);
    expect(sameApplicationServerKey({ options: {} }, key)).toBe(false);
  });

  test("stale-key subscription is dropped and recreated after rotation", async () => {
    const serverKey = "B" + "A".repeat(86); // 65 zero-ish bytes shape
    api.get.mockResolvedValue({ data: { public_key: serverKey } });
    api.post.mockResolvedValue({ data: {} });
    const stale = {
      options: { applicationServerKey: new Uint8Array(65).fill(9).buffer },
      unsubscribe: jest.fn(async () => true),
      toJSON: () => ({ endpoint: "https://push.example/stale", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } }),
    };
    const fresh = {
      options: {},
      toJSON: () => ({ endpoint: "https://push.example/fresh", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } }),
    };
    const subscribe = jest.fn(async () => fresh);
    navigator.serviceWorker.register = jest.fn(async () => ({
      pushManager: { getSubscription: jest.fn(async () => stale), subscribe },
    }));
    await expect(subscribeWebPush()).resolves.toEqual({ ok: true, alreadySubscribed: false, rotated: true });
    expect(stale.unsubscribe).toHaveBeenCalled();
    expect(subscribe).toHaveBeenCalled();
    expect(api.post).toHaveBeenCalledWith("/push/web/unsubscribe", expect.anything());
    expect(api.post).toHaveBeenCalledWith("/push/web/subscribe", expect.objectContaining({ endpoint: "https://push.example/fresh" }));
  });

  test("throwing permission getter resolves to default status", async () => {
    Object.defineProperty(window.Notification, "permission", {
      configurable: true,
      get() { throw new Error("perm boom"); },
    });
    await expect(getWebPushStatus()).resolves.toBe("default");
  });
});
