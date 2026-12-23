import { playNotificationSound } from "./notificationSound";

const stats = { tones: 0, ramps: [], vibrates: 0, resumes: 0 };

class FakeGain {
    constructor() {
        this.gain = {
            setValueAtTime: jest.fn(),
            exponentialRampToValueAtTime: jest.fn((value) => {
                stats.ramps.push(value);
                // Browsers reject non-positive exponential ramp targets.
                if (!(value > 0)) throw new RangeError("exponential ramp value must be positive");
            }),
        };
    }
    connect() {}
}

class FakeOscillator {
    constructor() {
        this.frequency = { setValueAtTime: jest.fn() };
    }
    connect() {}
    start() { stats.tones += 1; }
    stop() {}
}

class FakeAudioContext {
    constructor() {
        this.state = "suspended";
        this.currentTime = 0;
        this.destination = {};
    }
    resume() {
        stats.resumes += 1;
        return Promise.reject(new Error("autoplay blocked"));
    }
    createOscillator() { return new FakeOscillator(); }
    createGain() { return new FakeGain(); }
}

describe("notificationSound malformed inputs", () => {
    beforeAll(() => {
        window.AudioContext = FakeAudioContext;
        // jsdom defaults visibilityState to "prerender"; the module
        // deliberately vibrates only while the page is visible.
        Object.defineProperty(document, "visibilityState", {
            value: "visible", configurable: true,
        });
    });

    beforeEach(() => {
        // Defined per-test: CRA jest resetMocks strips implementations
        // of mocks created in beforeAll before every test.
        Object.defineProperty(window.navigator, "vibrate", {
            value: jest.fn(() => { stats.vibrates += 1; }),
            configurable: true,
        });
        stats.tones = 0;
        stats.ramps = [];
        stats.vibrates = 0;
        stats.resumes = 0;
    });

    test("healthy default plays three tones at 0.18 and vibrates once", () => {
        playNotificationSound();
        expect(stats.tones).toBe(3);
        expect(stats.ramps).toEqual([0.18, 0.0001, 0.18, 0.0001, 0.18, 0.0001]);
        expect(stats.vibrates).toBe(1);
    });

    test("null or non-record options fall back to defaults instead of silence", () => {
        playNotificationSound(null);
        expect(stats.tones).toBe(3);
        playNotificationSound("loud");
        expect(stats.tones).toBe(6);
    });

    test("malformed volume falls back to 0.18 instead of a NaN ramp", () => {
        for (const volume of [NaN, Infinity, "abc", {}, [], true]) {
            stats.tones = 0;
            stats.ramps = [];
            playNotificationSound({ volume });
            expect(stats.tones).toBe(3);
            expect(stats.ramps[0]).toBe(0.18);
        }
    });

    test("muted or negative volume skips tones without throwing, still vibrates once", () => {
        for (const volume of [0, -1]) {
            stats.tones = 0;
            stats.ramps = [];
            stats.vibrates = 0;
            expect(() => playNotificationSound({ volume })).not.toThrow();
            expect(stats.tones).toBe(0);
            expect(stats.ramps).toEqual([]);
            expect(stats.vibrates).toBe(1);
        }
    });

    test("oversized volume still clamps to 0.4", () => {
        playNotificationSound({ volume: 99 });
        expect(stats.tones).toBe(3);
        expect(stats.ramps[0]).toBe(0.4);
    });
});
