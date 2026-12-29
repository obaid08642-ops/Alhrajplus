jest.mock("@/lib/api", () => ({
  __esModule: true,
  default: { get: jest.fn(), post: jest.fn() },
}));
import api from "@/lib/api";
import { getWebPushStatus, sendTestPush, subscribeWebPush } from "./webPush";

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

  test("throwing permission getter resolves to default status", async () => {
    Object.defineProperty(window.Notification, "permission", {
      configurable: true,
      get() { throw new Error("perm boom"); },
    });
    await expect(getWebPushStatus()).resolves.toBe("default");
  });
});
