// Chat text-limit parity (2026-12-29): the server accepts chat text
// up to TEXT_MAX (workers/src/chat.mjs, mirrored in chat-engine send
// and edit). Both composers must cap at exactly that limit: mobile
// capped at 2000 (long messages silently truncated, half the server
// limit) while web allowed 10000 (paste over the limit failed with
// text_too_long and could never be queued or retried). Pin all three
// numbers together so they can never drift apart again.
import fs from "fs";
import path from "path";

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

describe("chat text limit web+mobile+server parity", () => {
  const server = read("../../../workers/src/chat.mjs");
  const web = read("../pages/ChatPage.js");
  const mobile = read("../../../mobile/src/screens/ChatScreen.js");

  const serverMax = Number(
    (server.match(/export const TEXT_MAX = (\d+);/) || [])[1]
  );

  test("server limit is a positive number", () => {
    expect(Number.isInteger(serverMax)).toBe(true);
    expect(serverMax).toBeGreaterThan(0);
  });

  test("mobile composer caps at the server limit, not below it", () => {
    const composer = mobile
      .split("\n")
      .find((line) => line.includes("onChangeText={handleInputChange}"));
    expect(composer).toBeTruthy();
    expect(composer).toContain(`maxLength={${serverMax}}`);
    expect(mobile).toContain(`textOf(rawTxt, ${serverMax})`);
  });

  test("web composer caps at the server limit, not above it", () => {
    const idx = web.indexOf('data-testid="chat-input"');
    expect(idx).toBeGreaterThan(-1);
    const textarea = web.slice(web.lastIndexOf("<textarea", idx), idx + 400);
    expect(textarea).toContain(`maxLength={${serverMax}}`);
    expect(web).toContain(
      `safeStr(e && e.target ? e.target.value : "", ${serverMax})`
    );
  });
});
