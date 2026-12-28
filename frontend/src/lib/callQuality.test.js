import { applyBitrateCap, callBitrateCap, nextVoiceRate, VOICE_RATES } from "./callQuality";

describe("callBitrateCap ladder", () => {
  test("poor/fair/good caps for video and audio", () => {
    expect(callBitrateCap("poor", true)).toBe(150000);
    expect(callBitrateCap("poor", false)).toBe(16000);
    expect(callBitrateCap("fair", true)).toBe(500000);
    expect(callBitrateCap("good", true)).toBe(1500000);
    expect(callBitrateCap("good", false)).toBe(64000);
  });
  test("unknown quality never guesses a cap", () => {
    for (const q of [null, undefined, "", "excellent", 42, {}]) {
      expect(callBitrateCap(q, true)).toBeNull();
    }
  });
});

describe("applyBitrateCap", () => {
  test("caps video+audio senders, keeps framerate preference", async () => {
    const mk = (kind) => ({
      track: { kind },
      params: { encodings: [{}] },
      getParameters() { return this.params; },
      async setParameters(p) { this.params = p; },
    });
    const video = mk("video");
    const audio = mk("audio");
    const pc = { getSenders: () => [video, audio, { track: null }] };
    await expect(applyBitrateCap(pc, "poor")).resolves.toBe(true);
    expect(video.params.encodings[0].maxBitrate).toBe(150000);
    expect(video.params.degradationPreference).toBe("maintain-framerate");
    expect(audio.params.encodings[0].maxBitrate).toBe(16000);
  });
  test("malformed pc / unknown quality is a no-op", async () => {
    await expect(applyBitrateCap(null, "poor")).resolves.toBe(false);
    await expect(applyBitrateCap({}, "poor")).resolves.toBe(false);
    await expect(applyBitrateCap({ getSenders: () => [] }, null)).resolves.toBe(false);
  });
});

describe("voice-note rates", () => {
  test("cycles 1 -> 1.5 -> 2 -> 1, garbage resets to 1.5 step", () => {
    expect(VOICE_RATES).toEqual([1, 1.5, 2]);
    expect(nextVoiceRate(1)).toBe(1.5);
    expect(nextVoiceRate(1.5)).toBe(2);
    expect(nextVoiceRate(2)).toBe(1);
    expect(nextVoiceRate(undefined)).toBe(1);
  });
});
