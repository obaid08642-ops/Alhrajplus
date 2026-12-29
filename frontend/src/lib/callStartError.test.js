import { callStartErrorCode, callStartErrorText } from "./callStartError";

describe("callStartError", () => {
  test("busy codes map to their copy, in code or detail shape", () => {
    expect(callStartErrorCode(
      { response: { data: { code: "call_peer_busy" } } },
    )).toBe("call_peer_busy");
    expect(callStartErrorCode(
      { response: { data: { detail: "call_self_busy" } } },
    )).toBe("call_self_busy");
    expect(callStartErrorText(
      { response: { data: { code: "call_already_ringing" } } },
    )).toContain("مكالمة جارية");
    expect(callStartErrorText(
      { response: { data: { code: "messaging_unavailable" } } },
    )).toContain("لا يمكن بدء مكالمة");
  });

  test("unknown/malformed errors keep the generic message (null)", () => {
    for (const err of [null, undefined, {}, { response: { data: {} } },
      { response: { data: { code: "internal_error" } } },
      { response: { data: { code: 42 } } }, "call_peer_busy"]) {
      expect(callStartErrorText(err)).toBeNull();
    }
  });
});
