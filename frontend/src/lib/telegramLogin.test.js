import {
    cleanTelegramStart, classifyTelegramStatus, isTelegramEnabled,
    runTelegramOneTap, telegramPollDelayMs,
} from "./telegramLogin";

const NONCE = "AbC_123-xyzABC_123-xyzABC_123-xyzAB";
const START = {
    ok: true, nonce: NONCE,
    bot_url: `https://t.me/ShaaryOtpBot?start=${NONCE}`,
    telegram_bot_username: "ShaaryOtpBot", expires_in_seconds: 300,
};
const noSleep = async () => {};

describe("isTelegramEnabled", () => {
    test("only a real true from /auth/providers enables the button", () => {
        expect(isTelegramEnabled({ telegram_otp: true })).toBe(true);
        for (const bad of [{ telegram_otp: "true" }, { telegram_otp: 1 },
            {}, null, undefined, "yes", []]) {
            expect(isTelegramEnabled(bad)).toBe(false);
        }
    });
});

describe("cleanTelegramStart", () => {
    test("accepts the exact server shape", () => {
        expect(cleanTelegramStart(START)).toEqual({
            nonce: NONCE, botUrl: START.bot_url,
            botUsername: "ShaaryOtpBot", expiresIn: 300,
        });
    });
    test("rejects look-alike hosts, nonce mismatch and junk", () => {
        const bad = [
            null, {}, { ...START, ok: false },
            { ...START, nonce: "short" },
            { ...START, bot_url: `https://t.me.evil.example/ShaaryOtpBot?start=${NONCE}` },
            { ...START, bot_url: `http://t.me/ShaaryOtpBot?start=${NONCE}` },
            { ...START, bot_url: "https://t.me/ShaaryOtpBot?start=OtherNonce_123-xyzABC_123-xyzABC_12" },
            { ...START, bot_url: `https://t.me/NotABot?start=${NONCE}` },
            { ...START, telegram_bot_username: "OtherBot" },
            { ...START, bot_url: `https://t.me/ShaaryOtpBot?start=${NONCE}#frag` },
        ];
        for (const b of bad) expect(cleanTelegramStart(b)).toBeNull();
    });
    test("clamps expiry to the server TTL window", () => {
        expect(cleanTelegramStart({ ...START, expires_in_seconds: 99999 }).expiresIn).toBe(300);
        expect(cleanTelegramStart({ ...START, expires_in_seconds: "x" }).expiresIn).toBe(300);
    });
});

describe("classifyTelegramStatus + poll delay", () => {
    test("pending / done / mfa / invalid", () => {
        expect(classifyTelegramStatus({ ok: true, status: "pending" })).toBe("pending");
        expect(classifyTelegramStatus({ user: { id: "u1" } })).toBe("done");
        expect(classifyTelegramStatus({ mfa_required: true, challenge_id: "c" })).toBe("mfa");
        for (const bad of [null, {}, { status: "pending" }, { user: "x" }]) {
            expect(classifyTelegramStatus(bad)).toBe("invalid");
        }
    });
    test("adaptive delay caps at 5s visible / 10s hidden", () => {
        expect(telegramPollDelayMs(0)).toBe(2000);
        expect(telegramPollDelayMs(2)).toBe(3000);
        expect(telegramPollDelayMs(99)).toBe(5000);
        expect(telegramPollDelayMs(99, false)).toBe(10000);
        expect(telegramPollDelayMs("x")).toBe(2000);
    });
});

describe("runTelegramOneTap", () => {
    test("start -> open bot -> pending -> session body", async () => {
        const calls = [];
        const opened = [];
        let polls = 0;
        const post = async (path, body) => {
            calls.push([path, body]);
            if (path === "/auth/telegram/start") return START;
            polls += 1;
            return polls < 3
                ? { ok: true, status: "pending" }
                : { user: { id: "u1" }, access_token: "tok" };
        };
        const out = await runTelegramOneTap({
            post, country: "EG", platform: "web", sleep: noSleep,
            openUrl: (u) => { opened.push(u); },
        });
        expect(out.user.id).toBe("u1");
        expect(opened).toEqual([START.bot_url]);
        expect(calls[0]).toEqual(["/auth/telegram/start", { country: "EG" }]);
        expect(calls[1]).toEqual(["/auth/telegram/status",
            { nonce: NONCE, platform: "web" }]);
    });

    test("unknown country/platform fall back safely, MFA body passes through", async () => {
        const post = async (path) => (path.endsWith("/start")
            ? START : { mfa_required: true, challenge_id: "c1" });
        const out = await runTelegramOneTap({
            post, country: "XX", platform: "watch", sleep: noSleep,
        });
        expect(out.challenge_id).toBe("c1");
    });

    test("expired nonce (410) and cancellation stop polling", async () => {
        const expired = async (path) => {
            if (path.endsWith("/start")) return START;
            const e = new Error("gone"); e.response = { status: 410 }; throw e;
        };
        await expect(runTelegramOneTap({ post: expired, sleep: noSleep }))
            .rejects.toMatchObject({ code: "expired" });
        let cancelled = false;
        const post = async (path) => {
            if (path.endsWith("/start")) return START;
            cancelled = true;
            return { ok: true, status: "pending" };
        };
        await expect(runTelegramOneTap({
            post, sleep: noSleep, isCancelled: () => cancelled,
        })).rejects.toMatchObject({ code: "cancelled" });
    });

    test("not-configured start and transient network failures are honest", async () => {
        const off = async () => {
            const e = new Error("off"); e.response = { status: 501 }; throw e;
        };
        await expect(runTelegramOneTap({ post: off, sleep: noSleep }))
            .rejects.toMatchObject({ code: "not_configured" });
        let polls = 0;
        const flaky = async (path) => {
            if (path.endsWith("/start")) return START;
            polls += 1;
            if (polls < 3) throw new Error("socket");
            return { user: { id: "u2" } };
        };
        const out = await runTelegramOneTap({ post: flaky, sleep: noSleep });
        expect(out.user.id).toBe("u2");
        const dead = async (path) => {
            if (path.endsWith("/start")) return START;
            throw new Error("socket");
        };
        await expect(runTelegramOneTap({ post: dead, sleep: noSleep }))
            .rejects.toMatchObject({ code: "network" });
    });

    test("deadline expiry without approval", async () => {
        let t = 0;
        const post = async (path) => (path.endsWith("/start")
            ? { ...START, expires_in_seconds: 30 }
            : { ok: true, status: "pending" });
        await expect(runTelegramOneTap({
            post, now: () => t,
            sleep: async (ms) => { t += ms; },
        })).rejects.toMatchObject({ code: "expired" });
    });
});
