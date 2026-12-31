// Mobile posting captions parity (2026-12-31): the WebVTT URL
// field web posting had is now on mobile too — positional with
// videos[], carried through draft payload/restore, sanitized.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const read = (rel) => fs.readFileSync(path.join(__dirname, "..", rel), "utf8");

const journey = read("src/postingJourney.js");
assert.ok(journey.includes("video_captions: captionsOf(f.video_captions)"),
  "draft payload carries captions");
assert.ok(journey.includes("video_captions: captionsOf(draft.video_captions)"),
  "draft restore carries captions");

const screen = read("src/screens/PostScreen.js");
assert.ok(screen.includes("post-video-captions-"), "per-video input");
assert.ok(screen.includes("video_captions: (f.video_captions || [])"
  + ".filter((_, k) => k !== idx)"), "removing a video drops its captions");
assert.ok(screen.includes("sanitizeCaptionUrl(c)"),
  "invalid caption URL blocks publish with a field error");

// captionsOf behaviour, loaded with its captions.js dependency.
function loadCaptionsOf() {
  const capSrc = read("src/captions.js").replace(/export /g, "");
  const fn = journey.match(/export const captionsOf = v => \{[\s\S]*?\n\};/)[0]
    .replace("export const", "const");
  const mod = { exports: {} };
  new Function("module", "exports",
    `${capSrc}\n${fn}\nmodule.exports = { captionsOf };`)(mod, mod.exports);
  return mod.exports.captionsOf;
}
const captionsOf = loadCaptionsOf();
assert.deepStrictEqual(
  captionsOf(["", "https://x.example/a.vtt", "javascript:alert(1)"]),
  ["", "https://x.example/a.vtt"]);
assert.deepStrictEqual(captionsOf(["/media/a.vtt"]), ["/media/a.vtt"]);
assert.deepStrictEqual(captionsOf("nope"), []);
assert.deepStrictEqual(captionsOf([null, 42]), []);
console.log("post captions parity OK");
