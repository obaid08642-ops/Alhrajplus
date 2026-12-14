#!/usr/bin/env node
/*
 * Generate logo-haraj-72.png and logo-haraj-320.png from logo-haraj.png.
 *
 * Why this exists: TopBar/Footer/HomePage/SplashScreen/StaticPages reference
 * the 72px and 320px variants, but only the 1254px original ever reached
 * main (binary uploads cannot go through the text-only PR route), so the
 * variants 404 in production. Generating them at build time from the
 * original that IS on main fixes the 404 with a text-only change and keeps
 * the small files small (page-speed rule) instead of serving the 850 KB
 * original at 36 CSS pixels.
 *
 * Zero dependencies on purpose: Node's built-in zlib inflates/deflates the
 * PNG IDAT stream; decoding (8-bit RGB/RGBA, non-interlaced, all five row
 * filters), box-average downscale and re-encoding are done here so no new
 * package (sharp/jimp) has to be installed for two thumbnails.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const SOURCE = path.join(PUBLIC_DIR, 'logo-haraj.png');
const VARIANTS = [72, 320];

// --- CRC32 (PNG chunk checksums) -------------------------------------------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

// --- Decode -----------------------------------------------------------------
function decodePng(buf) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (!buf.subarray(0, 8).equals(signature)) throw new Error('not a PNG file');

  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idat = [];

  let off = 8;
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels || bitDepth !== 8 || interlace !== 0) {
    throw new Error(
      `unsupported PNG (colorType=${colorType}, bitDepth=${bitDepth}, interlace=${interlace}); ` +
        'expected 8-bit RGB/RGBA non-interlaced'
    );
  }

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[rowStart + x - channels] : 0;
      const up = y > 0 ? pixels[prevStart + x] : 0;
      const upLeft = y > 0 && x >= channels ? pixels[prevStart + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        predictor = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      } else if (filter !== 0) {
        throw new Error(`unsupported PNG row filter ${filter}`);
      }
      pixels[rowStart + x] = (raw[pos++] + predictor) & 0xff;
    }
  }
  return { width, height, channels, colorType, pixels };
}

// --- Downscale (box average: every source pixel contributes exactly once) --
function downscale(img, target) {
  const { width, height, channels, pixels } = img;
  const out = Buffer.alloc(target * target * channels);
  for (let oy = 0; oy < target; oy++) {
    const y0 = Math.floor((oy * height) / target);
    const y1 = Math.max(y0 + 1, Math.floor(((oy + 1) * height) / target));
    for (let ox = 0; ox < target; ox++) {
      const x0 = Math.floor((ox * width) / target);
      const x1 = Math.max(x0 + 1, Math.floor(((ox + 1) * width) / target));
      const count = (x1 - x0) * (y1 - y0);
      for (let c = 0; c < channels; c++) {
        let sum = 0;
        for (let y = y0; y < y1; y++) {
          let idx = (y * width + x0) * channels + c;
          for (let x = x0; x < x1; x++) {
            sum += pixels[idx];
            idx += channels;
          }
        }
        out[(oy * target + ox) * channels + c] = Math.round(sum / count);
      }
    }
  }
  return out;
}

// --- Encode -----------------------------------------------------------------
function encodePng(width, height, channels, colorType, pixels) {
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function main() {
  if (!fs.existsSync(SOURCE)) {
    // Never break the whole build over thumbnails, but say so loudly:
    // without the source the variants stay missing and keep 404ing.
    console.warn(`[logo-variants] WARNING: ${SOURCE} not found; variants NOT generated`);
    return;
  }
  const img = decodePng(fs.readFileSync(SOURCE));
  for (const size of VARIANTS) {
    const outPath = path.join(PUBLIC_DIR, `logo-haraj-${size}.png`);
    const pixels = downscale(img, size);
    const png = encodePng(size, size, img.channels, img.colorType, pixels);
    fs.writeFileSync(outPath, png);
    console.log(
      `[logo-variants] wrote ${path.basename(outPath)} ${size}x${size} ` +
        `(${(png.length / 1024).toFixed(1)} KB) from ${img.width}x${img.height} original`
    );
  }
}

if (require.main === module) main();

module.exports = { decodePng, downscale, encodePng };
