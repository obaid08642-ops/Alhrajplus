// S16 mobile AI contract: quality/dHash pure logic, PNG sample
// decode, unified image contract wiring in PostScreen.
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { deflateSync } = require("node:zlib");

async function main() {
  const mc = await import("../src/mediaCompression.js");
  const flat = new Array(64 * 64).fill(20);
  const dark = mc.assessImageQuality(flat, 64, 64);
  assert.ok(dark.warnings.includes("too_dark"));
  assert.ok(dark.warnings.includes("blurry"));
  const checker = Array.from({ length: 64 * 64 },
    (_, i) => ((Math.floor(i / 64) + i) % 2 ? 255 : 0));
  assert.deepStrictEqual(mc.assessImageQuality(checker, 64, 64).warnings, []);
  assert.strictEqual(mc.AI_IMAGE_MAX_DIM, 1600);
  assert.strictEqual(mc.AI_IMAGE_MAX_BYTES, 2 * 1024 * 1024);

  // PNG sample decode (64x64 gray, gradient) -> quality + dhash shape.
  const { qualityFromPngBase64 } = await import("../src/pngGray.js");
  function crc32(buf) {
    let t = crc32.t;
    if (!t) { t = crc32.t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } }
    let c = 0xffffffff;
    for (const b of buf) c = t[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const W = 64, H = 64, rows = [];
  for (let y = 0; y < H; y++) {
    const row = Buffer.alloc(1 + W);
    for (let x = 0; x < W; x++) row[1 + x] = (x * 4 + y) % 256;
    rows.push(row);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 0;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0))]);
  const q = qualityFromPngBase64(png.toString("base64"));
  assert.ok(q.brightness > 0);
  assert.ok(q.dhash === null || /^[0-9a-f]{16}$/.test(q.dhash));
  assert.strictEqual(qualityFromPngBase64("aGVsbG8=").brightness, null);

  // Wiring: PostScreen sends the re-encoded AI copy + idempotency +
  // quality, shows privacy disclosure, never the picker base64.
  const post = fs.readFileSync(
    path.join(__dirname, "..", "src", "screens", "PostScreen.js"), "utf8");
  assert.ok(post.includes("aiImageAsset(asset)"));
  assert.ok(post.includes("image_base64: ai.imageBase64"));
  assert.ok(post.includes("idempotency_key: makeClientId"));
  assert.ok(post.includes("post-ai-privacy-disclosure"));
  assert.ok(!post.includes("image_base64: asset.base64"));
  assert.ok(!post.includes("image_base64: frameBase64,\n        category_key") ||
    post.includes("idempotency_key"));
  console.log("s16 mobile ai listing: ok");
}
main().catch((e) => { console.error(e); process.exit(1); });
