// Server-side image decoding (2026-12-30): dependency-free
// PNG/JPEG pixel decoding feeding the server dHash. PNG fixtures
// are built by hand here (chunks + node:zlib deflateSync) so the
// exact stored pixels are known; JPEG fixtures are small real
// files generated with PIL (quality 92, optimize) from the same
// 36x32 pattern and embedded as base64, so decoded gray is
// checked approximately (JPEG is lossy) and the 9x8 box-average
// dHash is checked against the original pattern's hash.

import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';

import { decodeImagePixels } from '../src/image-decode.mjs';
import { dhashFromGray, hammingHex } from '../src/dhash.mjs';

// ------------------------------------------------------------- pattern

const W = 36;
const H = 32;

// Smooth gradient + diagonal band: JPEG-friendly, and its 9x8
// dHash is non-degenerate.
function patternPixel(x, y, width = W, height = H) {
  let r = Math.trunc((255 * x) / (width - 1));
  let g = Math.trunc((255 * y) / (height - 1));
  let b = Math.trunc(128 + 100 * Math.sin((x + y) / 6));
  if (Math.abs(x - y - 4) < 3) [r, g, b] = [20, 230, 20];
  return [r, g, b];
}

const luminance = (r, g, b) => Math.round(0.299 * r + 0.587 * g + 0.114 * b);

function patternGray(width = W, height = H) {
  const gray = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      gray[y * width + x] = luminance(...patternPixel(x, y, width, height));
    }
  }
  return gray;
}

function patternRgb(width = W, height = H) {
  const rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      rgb.set(patternPixel(x, y, width, height), (y * width + x) * 3);
    }
  }
  return rgb;
}

/** Box-average gray down to the 9x8 dHash grid. */
function boxAverage9x8(gray, width, height) {
  const out = new Array(72);
  for (let by = 0; by < 8; by += 1) {
    for (let bx = 0; bx < 9; bx += 1) {
      const x0 = Math.floor((bx * width) / 9);
      const x1 = Math.floor(((bx + 1) * width) / 9);
      const y0 = Math.floor((by * height) / 8);
      const y1 = Math.floor(((by + 1) * height) / 8);
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          sum += gray[y * width + x];
          count += 1;
        }
      }
      out[by * 9 + bx] = sum / count;
    }
  }
  return out;
}

const patternHash = dhashFromGray(boxAverage9x8(patternGray(), W, H));

// ---------------------------------------------------------- PNG builder

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Apply a PNG row filter (encoder side) to raw scanline bytes. */
function filterRow(filter, row, prevRow, bpp) {
  const out = new Uint8Array(row.length + 1);
  out[0] = filter;
  for (let i = 0; i < row.length; i += 1) {
    const left = i >= bpp ? row[i - bpp] : 0;
    const up = prevRow ? prevRow[i] : 0;
    const upLeft = prevRow && i >= bpp ? prevRow[i - bpp] : 0;
    let predictor = 0;
    if (filter === 1) predictor = left;
    else if (filter === 2) predictor = up;
    else if (filter === 3) predictor = (left + up) >> 1;
    else if (filter === 4) predictor = paeth(left, up, upLeft);
    out[i + 1] = (row[i] - predictor) & 0xff;
  }
  return out;
}

/**
 * Build a real PNG. `rows` are the unfiltered scanline bytes of
 * the (single, non-interlaced) image; `filters` cycles per row.
 * For interlaced images pass pre-built `rawScanlines` instead.
 */
function makePng({
  width, height, bitDepth = 8, colorType = 2, interlace = 0,
  palette = null, rows = null, bpp = 3, filters = [0],
  rawScanlines = null, splitIdat = false,
}) {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  ihdr.set([bitDepth, colorType, 0, 0, interlace], 8);

  let raw = rawScanlines;
  if (raw === null) {
    const parts = [];
    let prev = null;
    rows.forEach((row, i) => {
      parts.push(filterRow(filters[i % filters.length], row, prev, bpp));
      prev = row;
    });
    raw = Buffer.concat(parts.map((p) => Buffer.from(p)));
  }
  const compressed = deflateSync(raw);
  const parts = [
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.from(chunk('IHDR', ihdr)),
  ];
  if (palette) parts.push(Buffer.from(chunk('PLTE', palette)));
  if (splitIdat) {
    const half = Math.floor(compressed.length / 2);
    parts.push(Buffer.from(chunk('IDAT', compressed.subarray(0, half))));
    parts.push(Buffer.from(chunk('IDAT', compressed.subarray(half))));
  } else {
    parts.push(Buffer.from(chunk('IDAT', compressed)));
  }
  parts.push(Buffer.from(chunk('IEND', new Uint8Array(0))));
  return new Uint8Array(Buffer.concat(parts));
}

/** Unfiltered scanlines from a per-pixel sample function. */
function scanlines(width, height, samplesPerPixel, sampleAt) {
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(width * samplesPerPixel);
    for (let x = 0; x < width; x += 1) {
      row.set(sampleAt(x, y), x * samplesPerPixel);
    }
    rows.push(row);
  }
  return rows;
}

// ------------------------------------------------------------------ PNG

test('PNG RGB8: every row filter decodes to the exact pixels', async () => {
  const png = makePng({
    width: W, height: H, colorType: 2, bpp: 3,
    rows: scanlines(W, H, 3, (x, y) => patternPixel(x, y)),
    filters: [0, 1, 2, 3, 4], // None/Sub/Up/Average/Paeth
    splitIdat: true,
  });
  const decoded = await decodeImagePixels(png, 'image/png');
  assert.ok(decoded);
  assert.equal(decoded.width, W);
  assert.equal(decoded.height, H);
  assert.deepEqual(decoded.rgb, patternRgb());
  assert.deepEqual(decoded.gray, patternGray());
});

test('PNG gray8 and gray+alpha8: gray is the stored sample', async () => {
  const expected = patternGray();
  for (const [colorType, sampleAt] of [
    [0, (x, y) => [expected[y * W + x]]],
    [4, (x, y) => [expected[y * W + x], (x * 7 + y * 13) % 256]],
  ]) {
    const channels = colorType === 0 ? 1 : 2;
    const png = makePng({
      width: W, height: H, colorType, bpp: channels,
      rows: scanlines(W, H, channels, sampleAt),
      filters: [4, 1],
    });
    const decoded = await decodeImagePixels(png, 'image/png');
    assert.ok(decoded, `colorType ${colorType}`);
    assert.deepEqual(decoded.gray, expected);
    for (let i = 0; i < W * H; i += 1) {
      assert.deepEqual(
        [...decoded.rgb.subarray(i * 3, i * 3 + 3)],
        [expected[i], expected[i], expected[i]]);
    }
  }
});

test('PNG RGBA8: alpha ignored, RGB exact', async () => {
  const png = makePng({
    width: W, height: H, colorType: 6, bpp: 4,
    rows: scanlines(W, H, 4, (x, y) => [...patternPixel(x, y), 255 - x]),
    filters: [2, 4],
  });
  const decoded = await decodeImagePixels(png, 'image/png');
  assert.ok(decoded);
  assert.deepEqual(decoded.rgb, patternRgb());
  assert.deepEqual(decoded.gray, patternGray());
});

test('PNG palette8: indices resolve through PLTE', async () => {
  const palette = new Uint8Array([
    255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30,
  ]);
  const width = 8;
  const height = 5;
  const png = makePng({
    width, height, colorType: 3, palette, bpp: 1,
    rows: scanlines(width, height, 1, (x, y) => [(x + y) % 4]),
  });
  const decoded = await decodeImagePixels(png, 'image/png');
  assert.ok(decoded);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (x + y) % 4;
      const dst = y * width + x;
      assert.deepEqual(
        [...decoded.rgb.subarray(dst * 3, dst * 3 + 3)],
        [...palette.subarray(index * 3, index * 3 + 3)]);
      assert.equal(decoded.gray[dst], luminance(
        palette[index * 3], palette[index * 3 + 1], palette[index * 3 + 2]));
    }
  }
  // Palette index past the end of PLTE is corrupt, not clamped.
  const badIndex = makePng({
    width: 2, height: 1, colorType: 3, palette, bpp: 1,
    rows: [new Uint8Array([0, 9])],
  });
  assert.equal(await decodeImagePixels(badIndex, 'image/png'), null);
  // Palette image without PLTE is refused.
  const noPalette = makePng({
    width: 2, height: 1, colorType: 3, bpp: 1,
    rows: [new Uint8Array([0, 1])],
  });
  assert.equal(await decodeImagePixels(noPalette, 'image/png'), null);
});

test('PNG 16-bit RGB and gray: high byte is the sample', async () => {
  const rgb16 = makePng({
    width: W, height: H, bitDepth: 16, colorType: 2, bpp: 6,
    rows: scanlines(W, H, 6, (x, y) => patternPixel(x, y)
      .flatMap((v) => [v, 0xff - v])), // low byte must be dropped
    filters: [1, 4],
  });
  const decodedRgb = await decodeImagePixels(rgb16, 'image/png');
  assert.ok(decodedRgb);
  assert.deepEqual(decodedRgb.rgb, patternRgb());
  assert.deepEqual(decodedRgb.gray, patternGray());

  const expected = patternGray();
  const gray16 = makePng({
    width: W, height: H, bitDepth: 16, colorType: 0, bpp: 2,
    rows: scanlines(W, H, 2, (x, y) => [expected[y * W + x], 0xab]),
  });
  const decodedGray = await decodeImagePixels(gray16, 'image/png');
  assert.ok(decodedGray);
  assert.deepEqual(decodedGray.gray, expected);
});

test('PNG Adam7 interlaced RGB8 with odd dimensions', async () => {
  const width = 13;
  const height = 11;
  const passes = [
    [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
    [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
  ];
  const parts = [];
  for (const [x0, y0, dx, dy] of passes) {
    const pw = width > x0 ? Math.ceil((width - x0) / dx) : 0;
    const ph = height > y0 ? Math.ceil((height - y0) / dy) : 0;
    let prev = null;
    for (let py = 0; py < ph; py += 1) {
      const row = new Uint8Array(pw * 3);
      for (let px = 0; px < pw; px += 1) {
        row.set(
          patternPixel(x0 + px * dx, y0 + py * dy, width, height), px * 3);
      }
      parts.push(filterRow(py % 5, row, prev, 3));
      prev = row;
    }
  }
  const png = makePng({
    width, height, colorType: 2, interlace: 1,
    rawScanlines: Buffer.concat(parts.map((p) => Buffer.from(p))),
  });
  const decoded = await decodeImagePixels(png, 'image/png');
  assert.ok(decoded);
  assert.deepEqual(decoded.rgb, patternRgb(width, height));
  assert.deepEqual(decoded.gray, patternGray(width, height));
});

test('PNG dimension limits: 4096/side and 4_194_304 pixels, inclusive', async () => {
  const headerOnly = (width, height) => makePng({
    width, height, colorType: 0, bpp: 1,
    rows: [new Uint8Array(Math.min(width, 8))],
  });
  assert.equal(await decodeImagePixels(headerOnly(4097, 1), 'image/png'), null);
  assert.equal(await decodeImagePixels(headerOnly(1, 4097), 'image/png'), null);
  // 4096 * 1025 = 4_198_400 > 4_194_304.
  assert.equal(
    await decodeImagePixels(headerOnly(4096, 1025), 'image/png'), null);

  // Exactly at the pixel cap (2048*2048) decodes.
  const size = 2048;
  const row = new Uint8Array(size).fill(0x7f);
  const png = makePng({
    width: size, height: size, colorType: 0, bpp: 1,
    rows: Array.from({ length: size }, () => row),
  });
  const decoded = await decodeImagePixels(png, 'image/png');
  assert.ok(decoded);
  assert.equal(decoded.gray.length, 4_194_304);
  assert.equal(decoded.gray[0], 0x7f);
  assert.equal(decoded.gray[decoded.gray.length - 1], 0x7f);
});

test('PNG corrupt/unsupported inputs return null, never throw', async () => {
  const good = makePng({
    width: W, height: H, colorType: 2, bpp: 3,
    rows: scanlines(W, H, 3, (x, y) => patternPixel(x, y)),
  });
  assert.equal(
    await decodeImagePixels(good.subarray(0, good.length - 20), 'image/png'),
    null, 'truncated');
  const flipped = Uint8Array.from(good);
  flipped[flipped.length - 30] ^= 0xff; // inside IDAT: CRC/inflate fails
  assert.equal(await decodeImagePixels(flipped, 'image/png'), null, 'corrupt');
  const bitDepth4 = makePng({
    width: 8, height: 8, bitDepth: 4, colorType: 0, bpp: 1,
    rows: scanlines(8, 8, 1, () => [0]),
  });
  assert.equal(await decodeImagePixels(bitDepth4, 'image/png'), null);
  const badColorType = makePng({
    width: 8, height: 8, colorType: 1, bpp: 1,
    rows: scanlines(8, 8, 1, () => [0]),
  });
  assert.equal(await decodeImagePixels(badColorType, 'image/png'), null);
});

// ----------------------------------------------------------------- JPEG
// Real PIL-generated files of the pattern above (quality 92,
// optimize=True). Regenerate: PIL Image from patternPixel,
// save('JPEG', quality=92, optimize=True, subsampling=...).

const JPEG_420 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkL' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAAR' +
  'CAAgACQDASIAAhEBAxEB/8QAGQAAAgMBAAAAAAAAAAAAAAAABgcAAwUI/8QAKxAAAgAFAgQF' +
  'BQEAAAAAAAAAAQIDBAUGEQASBxMUoSEjQVFhJDEygZFC/8QAFwEBAQEBAAAAAAAAAAAAAAAA' +
  'BwYICf/EACwRAAEDAgQEBAcAAAAAAAAAAAECAwQFEQAGIUEHEjFhIkJRUhMUFTKBkaH/2gAM' +
  'AwEAAhEDEQA/AOfOBl7TVlSTWdcsPrrXnAyNBipzBK7879qnO6G2Tvh/JYDJYPpcReDcvbMQ' +
  'V+2PqaBN4dCrczpt34gt47kORtf5AJzgtRL2+IYAEPtpgWDXpiio1CqsLqaRMblMN138nd+W' +
  'B6ocncvySPHIa74l15nItXXXcoucjjotJZB8D1ujgHleT7h92t9SrnKKLNnU2V9eog5lnV1r' +
  'oHQN0+jg2O/ckhSVl7faIQAmiiiWY8ZlPK7aa0/wylZSdE1SAIkjHO5BncYefTPqvsf0fcl1' +
  'uWJgKTA7aJKVPlZ8l/NFRKCf12PfG0OHvEmDWIDc2A5dJ0IOhSR1SobKG4/IuCDhdSFhHpl8' +
  'ntqa6ClbQRIIXk9tTTG1QoDaAhVrjDa3nRRQPFhDy9vmIwAhn+aKKJZjRmXME/zRxRLMaM6+' +
  'Uf5pmW5YgAUmD21mSE9OzjO+M8Ty3xx5yvm5MdKQFYAqVZM90PLlFJZRlUP2PwPbRNZTSU/G' +
  'alTcIQKhCJHLcbeZj74Howx4j9++G1S7TSCg8rtrGvnhVFrUIVm3/p6zLYdCrbBH2/YZ/wAu' +
  'MDa36PhgrUVp9nIKk1WluBKyLOtk+FY9w9q0+u++4UmUupzYEw12hC6zYutdA6BuPRwbHzdy' +
  'SFUpQQFxy9TWPReLtOkZLobupNQSqSztBjGBBQBivhllZlKNnIK4xkemcCaN5PFmqqeUpCFW' +
  'J0w8wuNOVHY6FqmpQSBdKrhQO4ItoR0P8Jx//9k=';
const JPEG_422 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkL' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAAR' +
  'CAAgACQDASEAAhEBAxEB/8QAGAAAAwEBAAAAAAAAAAAAAAAAAAYHBQj/xAArEAACAAUCBAUF' +
  'AQAAAAAAAAABAgMEBQYRABIHExShISNBUWEkMTKBkUL/xAAYAQADAQEAAAAAAAAAAAAAAAAG' +
  'BwgJA//EADERAAECBAMHAgQHAAAAAAAAAAECAwAEBREGIUEHEhMWIjFRYYEIMtHSFDRScYKR' +
  'kv/aAAwDAQACEQMRAD8A584GXtNWVJNZ1yw+utecDI0GKnMErvzv2qc7obZO+H8lgMlg+lxF' +
  '4Ny9sxBX7Y+poE3h0KtzOm3fiC3juQ5G1/kAnOCzTrU2rZBjh1TJtIVdNyNETSO59OKDfypa' +
  '/DcLXCVV5axYhRNpeey9EvDt/u/upXhMJ0vb7RCAE00USzHjMp5XbSYr9Ycr1UKQbi8aA4Qq' +
  'gaQnOH+QsI9Mvk9tGj2Ww+OCm40EN1Fd6RnCFL2+IYAEPtqgWDXpiio1CqsLqaRMblMN138n' +
  'd+WB6ocncvySPHIbht8rbVclVSBPUkhST4UOxHjIkX8ExkOxT+ZKOuUQbODqbN7WWnNOel/l' +
  'J0BJjUn+GUrKTomqQBEkY53IM7jDz6Z9V9j+j7lutyxMBSYHbSx2atmtKE058wNlehHf6+8U' +
  '9sqx3zHRWZpw2dHQ4O1nE5Ky0vkoDQKAh9lbQRIIXk9tGqKEyy2N2/aH81VyUDOIPL2+YjAC' +
  'Gf5poolmNGZcwT/NSbX6w5XqoUg3F4zQwhVA0hOcUelWTPdDy5RSWUZVD9j8D20zWU0lPxmp' +
  'U3CECoQiRy3G3mY++B6MMeI/fvgooS1YGrSFO/l5xNr/AKXU/cD7k+Ewa4bq3K+LgQbS0/8A' +
  '0l4fff8AkpXhMPaUEBccvRrvN49Sl9Y3tTFeMzx4ac9Ih9Esxozr5R/mqZbliABSYPbQPgaQ' +
  'VOzPHXGXmHq1upSAYodLtNIKDyu2sa+eFUWtQhWbf+nrMth0KtsEfb9hn/LjA2t+j4YKlW1G' +
  'pyrdJ/CuGxSQoHwRqPa4/YmHE3JnE9KXKINnB1IN7WWnNOel+19ASYwaLxdp0jJdDd1JqCVS' +
  'WdoMYwIKAMV8MsrMpRs5BXGMj0zgGpofVUnnFOIWCDn3P0g4pnxC0qXkmmamw9x0pAXupRu7' +
  'wFlEXWkgE52IFu2kf//Z';
const JPEG_444 = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkL' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAAR' +
  'CAAgACQDAREAAhEBAxEB/8QAFwABAQEBAAAAAAAAAAAAAAAABgcFCP/EACsQAAIABQIEBQUB' +
  'AAAAAAAAAAECAwQFBhEAEgcTFKEhI0FRYSQxMoGRQv/EABkBAAMBAQEAAAAAAAAAAAAAAAYH' +
  'CAkEBf/EADARAAECBQMEAQIEBwAAAAAAAAECEQMEBRIhAAYxBxMiQRVxgQgUI0IWJVJhgpHR' +
  '/9oADAMBAAIRAxEAPwDnzgZe01ZUk1nXLD6615wMjQYqcwSu/O/apzuhtk74fyWAyWDubrF0' +
  'Uh7ngJ3HtxXYq0BlJKTZ3bGKQVAiyKlh2orjgIWQm1cJHbj2+K+1Rpxsm0MQQWubjOGWG8Vf' +
  'QEsxTpcReDcvbMQV+2PqaBN4dCrczpt34gt47kORtf5AJzgsM7K/EFMbhkVUbcQ7VSgulTi3' +
  'uW4JtYWRA36kNgHBUgBNyIbO6V9Sfm1/EVXwnEOGIbuW8kDDLDeaPqpIa4IHS9vtEIATQPur' +
  'ecSbiFKVarGhz4SBnSiiWY8ZlPK7aB5NEWoRXOmlTKwEgZ0/kLCPTL5PbTSp9AeAHGjGDXfD' +
  'nQKXt8QwAIfbTu3ZvVEohSUq1kBQ58qIzqgWDXpiio1CqsLqaRMblMN138nd+WB6ocncvySP' +
  'HIaI+pCpevT3ycr4zIbyGLm4c/1BvFXLAA4At9Pcu0P4gQmp0tXbnYbEEG2+3jOLVhvBbj0l' +
  'RZijUn+GUrKTomqQBEkY53IM7jDz6Z9V9j+j7kd2/VF1iOJWZLRf9XNz9x7H3GHZndKurJrn' +
  '8nrP6c9DcEEW9y3kgYZYbzRjgqSGuShdbliYCkwO2qE21RBDAUoao+QrjtnT2VtBEgheT20x' +
  '0xoMBIRoyl6uTDGdQeXt8xGAEM/zU1bq3nEm4hSlWsqqHP2gZ0oolmNGZcwT/NA8miLUIrnT' +
  'TplYCAM6o9Ksme6HlyiksoyqH7H4Htosn+nsapywnKcbZlGRlrm4D+lD9qvsSAxT5e7Nup3A' +
  'RU6artziGIINt9vGcMsN4L/sEksxSmsppKfjNSpuEIFQhEjluNvMx98D0YY8R+/fBfsnqQid' +
  'gKp1UHbnIbggi29uS2LVj96f8k4dKGB0w6nKriviat4TiHGRb3LeSBhlhvNH1UkM6UO0oIC4' +
  '5euep77RDmSkK1S8nPHtDOofRLMaM6+Uf5pGSaItQiudZS0ysBAGdUy3LEACkwe2nNtqiCGA' +
  'pQ0cSFcds6odLtNIKDyu2mBHqEGmwedH9JqpWRnWNfPCqLWoQrNv/T1mWw6FW2CPt+wz/lxg' +
  'bW/R8MFZu6g1eQmZsTqDbFDOoe24dvY9Hlseg3duLaJ3ChNSpZsnIbEEG2+3jOGWG8FuPQUW' +
  'YpwaLxdp0jJdDd1JqCVSWdoMYwIKAMV8MsrMpRs5BXGMj0zgLWcjz83E70KICCPZ/wCAjRFt' +
  '3r/Ap0iJPccvE/NQyUqKEpYth1JUpBSt3CkgM4cM9qf/2Q==';
const JPEG_GRAY = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAAgACQBAREA/8QAFwAB' +
  'AQEBAAAAAAAAAAAAAAAABgcFCP/EACsQAAIABQIEBQUBAAAAAAAAAAECAwQFBhEAEgcTFKEh' +
  'I0FRYSQxMoGRQv/aAAgBAQAAPwDnzgZe01ZUk1nXLD6615wMjQYqcwSu/O/apzuhtk74fyWA' +
  'yWD6XEXg3L2zEFftj6mgTeHQq3M6bd+ILeO5DkbX+QCc4LDpe32iEAJpRRLMeMynldtP5Cwj' +
  '0y+T20Cl7fEMACH21QLBr0xRUahVWF1NImNymG67+Tu/LA9UOTuX5JHjkNqT/DKVlJ0TVIAi' +
  'SMc7kGdxh59M+q+x/R9yutyxMBSYHbT2VtBEgheT21B5e3zEYAQz/NKKJZjRmXME/wA1R6VZ' +
  'M90PLlFJZRlUP2PwPbSaymkp+M1Km4QgVCESOW428zH3wPRhjxH798O0oIC45eofRLMaM6+U' +
  'f5qmW5YgAUmD21Q6XaaQUHldtY188KotahCs2/8AT1mWw6FW2CPt+wz/AJcYG1v0fDBXBovF' +
  '2nSMl0N3UmoJVJZ2gxjAgoAxXwyysylGzkFcYyPTOB//2Q==';
const JPEG_RESTART = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkL' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAAR' +
  'CAAgACQDASIAAhEBAxEB/8QAGQAAAgMBAAAAAAAAAAAAAAAABgcAAwUI/8QAKxAAAgAFAgQF' +
  'BQEAAAAAAAAAAQIDBAUGEQASBxMUoSEjQVFhJDEygZFC/8QAFwEBAQEBAAAAAAAAAAAAAAAA' +
  'BwgGCf/EACwRAAEDAgQEBAcAAAAAAAAAAAECAwQFEQAGIUEHEjFhIkJRUhMUFTKBkaH/3QAE' +
  'AAL/2gAMAwEAAhEDEQA/AOfOBl7TVlSTWdcsPrrXnAyNBipzBK7879qnO6G2Tvh/JYDJYPpc' +
  'ReDcvbMQV+2PqaBN4dCrczpt34gt47kORtf5AJzgtRL2+IYAEPtpgWDXpiio1CqsLqaRMblM' +
  'N138nd+WB6ocncvySPHIbd8S68zkWrrruUXORx0Wksg+B63RwDyvJ9w+7W+pVzlFFmzqbK+v' +
  'UQcyzq610DoG6fRwbHfuSQpKy9vtEIATRRRLMeMynldtNaf4ZSspOiapAESRjncgzuMPPpn1' +
  'X2P6PuS63LEwFJgdtElKnys+S/miolBP67Hvi0OHvEmDWIDc2A5dJ0IOhSR1SobKG4/IuCDj' +
  '/9AEkLCPTL5PbU10FK2giQQvJ7amkNqhQG0BCrXGLmbzoooHiwh5e3zEYAQz/NFFEsxozLmC' +
  'f5o4olmNGdfKP80zLcsQAKTB7amSE9OzjO+M8Ty3xx5yvm5MdKQFY//RPqVZM90PLlFJZRlU' +
  'P2PwPbRNZTSU/GalTcIQKhCJHLcbeZj74Howx4j9++G1S7TSCg8rtrGvnhVFrUIVm3/p6zLY' +
  'dCrbBH2/YZ/y4wNrfo+GCuPrT7OQVJqtLcCVkWdbJ8Kx7h7Vp9d99worpdTmwJhrtCF1mxda' +
  '6B0Dcejg2Pm7kkKpSggLjl6msei8XadIyXQ3dSaglUlnaDGMCCgDFfDLKzKUbOQVxjI9M4E0' +
  'byeLNVU8pSEKsTph5hcacqOx0LVNSgkC6VXCgdwRbQjof4Tj/9k='; // 4:2:0, restart every 2 MCUs
const JPEG_PROGRESSIVE = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgK' +
  'CgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkL' +
  'EBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wgAR' +
  'CAAgACQDASIAAhEBAxEB/8QAGQAAAgMBAAAAAAAAAAAAAAAABQYAAgQH/8QAFwEBAQEBAAAA' +
  'AAAAAAAAAAAABgUHCP/aAAwDAQACEAMQAAAB57powXSaUUay5LaFydBjFuhlDjNmXHgEm24q' +
  'iakxw28//8QAHhAAAgIDAQADAAAAAAAAAAAAAgQAAwEFERITISL/2gAIAQEAAQUC0bpJBsdM' +
  'K2RX7KU+wEPyK/IheVMPWCJrowVPoV+ylPsqSPwl4PPwSlPsXRlSnI9qs3Yp29YB/8QAJhEA' +
  'AQIDCAIDAAAAAAAAAAAAAwEEAAIFBhQhMUJSYbERcWLi8P/aAAgBAwEBPwFkY7Yt/ZYrql3e' +
  'vl+92etIB4CUwJsOuF5iWtL4zil1dBomMNXJgGvzHPVLu+3fYbaUqYaKpkThc4//xAAnEQAB' +
  'AwMDAQkAAAAAAAAAAAABAgMEAAURBkFhEhMhMTNCUWKR8P/aAAgBAgEBPwHUs9FilmdaFYUr' +
  'zEbL+XCx77/eYr7t+d7XPdSYLCRg0yt+8P8AWvwqatFgIlRVYPqTseeCP3LmrJRWSAa//8QA' +
  'JhAAAQIFAwMFAAAAAAAAAAAAAAExAgMEEhMRIUEiUaEQFGGB4f/aAAgBAQAGPwL2dSl9LHwu' +
  '9v58Gem6pEX3b6MMMYJqXSouOxdK3gXwMMMMaQmKJNJicdxhhhjNT9M6HyWVcqZlh2XRD//E' +
  'ACAQAQABBAICAwAAAAAAAAAAAAEAESExUUHwgfEQYbH/2gAIAQEAAT8heXEEsuaHK58t12LZ' +
  'RyYvyaeqcI7ItPiBrcIqK358bOu7bOfSY5Mpmoh2TZ25giXtRb2hbDsjHIGNiAUaW/jp6Uly' +
  'NPvTYpR+p//aAAwDAQACAAMAAAAQzB+8E9//xAAdEQEAAgMAAwEAAAAAAAAAAAABEUEAITFR' +
  'YaGB/9oACAEDAQE/EIQy75hL8BTftUxKWWkdKOhQs/SRHEHAAYXHLh5hLPAp+lTD7VCZANiR' +
  'pOPxc//EAB0RAQACAQUBAAAAAAAAAAAAAAEAESExQVFhkaH/2gAIAQIBAT8QqOWidLQHgcry' +
  'xvJLfOnuHarJchyghFKZw8Pq333IrhlxP//EACIQAQACAQMEAwEAAAAAAAAAAAEAESExQVFh' +
  'cZGhgbHB0f/aAAgBAQABPxCpsKTZcy8h7yC0SQ0+/QRyts7oLdMIAS8fWP8AyQAB6TIXx2UG' +
  '7t7imbINiJpu1tr34Pw8tYn1g76IgAvEvBeJmEha6PQ4hZ2pToa0bCsnzzRFIzl8QwT6QL+Y' +
  'd0m9HaL2aPA4pi2hYKLC0F1jSrNro//Z';
const JPEG_CMYK = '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';

const jpegBytes = (base64) => new Uint8Array(Buffer.from(base64, 'base64'));

function meanAbsError(actual, expected) {
  let sum = 0;
  let max = 0;
  for (let i = 0; i < expected.length; i += 1) {
    const error = Math.abs(actual[i] - expected[i]);
    sum += error;
    if (error > max) max = error;
  }
  return { mean: sum / expected.length, max };
}

test('JPEG baseline color: 4:2:0, 4:2:2 and 4:4:4 decode approximately', async () => {
  for (const [name, fixture] of [
    ['4:2:0', JPEG_420], ['4:2:2', JPEG_422], ['4:4:4', JPEG_444],
  ]) {
    const decoded = await decodeImagePixels(jpegBytes(fixture), 'image/jpeg');
    assert.ok(decoded, name);
    assert.equal(decoded.width, W, name);
    assert.equal(decoded.height, H, name);
    const grayError = meanAbsError(decoded.gray, patternGray());
    assert.ok(grayError.mean <= 3, `${name} gray MAE ${grayError.mean}`);
    assert.ok(grayError.max <= 20, `${name} gray max ${grayError.max}`);
    const rgbError = meanAbsError(decoded.rgb, patternRgb());
    assert.ok(rgbError.mean <= 12, `${name} rgb MAE ${rgbError.mean}`);
  }
});

test('JPEG grayscale (1 component) decodes approximately', async () => {
  const decoded = await decodeImagePixels(jpegBytes(JPEG_GRAY), 'image/jpeg');
  assert.ok(decoded);
  assert.equal(decoded.width, W);
  assert.equal(decoded.height, H);
  const grayError = meanAbsError(decoded.gray, patternGray());
  assert.ok(grayError.mean <= 3, `gray MAE ${grayError.mean}`);
  for (let i = 0; i < W * H; i += 1) {
    assert.deepEqual(
      [...decoded.rgb.subarray(i * 3, i * 3 + 3)],
      [decoded.gray[i], decoded.gray[i], decoded.gray[i]]);
  }
});

test('JPEG restart markers: identical pixels to the plain encode', async () => {
  const plain = await decodeImagePixels(jpegBytes(JPEG_420), 'image/jpeg');
  const restarted = await decodeImagePixels(
    jpegBytes(JPEG_RESTART), 'image/jpeg');
  assert.ok(plain && restarted);
  assert.deepEqual(restarted.gray, plain.gray);
  assert.deepEqual(restarted.rgb, plain.rgb);
});

test('JPEG progressive and CMYK return null', async () => {
  assert.equal(
    await decodeImagePixels(jpegBytes(JPEG_PROGRESSIVE), 'image/jpeg'), null);
  assert.equal(
    await decodeImagePixels(jpegBytes(JPEG_CMYK), 'image/jpeg'), null);
});

test('JPEG truncated/corrupt returns null, never throws', async () => {
  const bytes = jpegBytes(JPEG_420);
  assert.equal(
    await decodeImagePixels(bytes.subarray(0, 200), 'image/jpeg'), null);
  assert.equal(
    await decodeImagePixels(
      bytes.subarray(0, bytes.length - 40), 'image/jpeg'), null);
});

// ------------------------------------------------------- dispatch / misc

test('unsupported formats and junk return null', async () => {
  const webp = new Uint8Array([
    ...'RIFF', 0x10, 0, 0, 0, ...'WEBPVP8 ',
  ].map((v) => (typeof v === 'string' ? v.charCodeAt(0) : v)));
  assert.equal(await decodeImagePixels(webp, 'image/webp'), null);
  assert.equal(await decodeImagePixels(new Uint8Array(0), 'image/png'), null);
  assert.equal(
    await decodeImagePixels(new Uint8Array([1, 2, 3, 4]), undefined), null);
  assert.equal(await decodeImagePixels(null, 'image/png'), null);
  assert.equal(await decodeImagePixels('not bytes', 'image/png'), null);
});

test('declared MIME contradicting the magic bytes returns null', async () => {
  const png = makePng({
    width: 4, height: 4, colorType: 0, bpp: 1,
    rows: scanlines(4, 4, 1, (x, y) => [x * 40 + y * 10]),
  });
  assert.equal(await decodeImagePixels(png, 'image/jpeg'), null);
  assert.equal(
    await decodeImagePixels(jpegBytes(JPEG_GRAY), 'image/png'), null);
  // Matching MIME with parameters, and sniffing without MIME, work.
  assert.ok(await decodeImagePixels(png, 'image/png; charset=binary'));
  assert.ok(await decodeImagePixels(png, undefined));
  assert.ok(await decodeImagePixels(jpegBytes(JPEG_GRAY), undefined));
});

// ----------------------------------------------------------------- dHash

test('dHash from decoded pixels matches the original pattern', async () => {
  assert.ok(patternHash, 'pattern hash is non-degenerate');

  const png = makePng({
    width: W, height: H, colorType: 2, bpp: 3,
    rows: scanlines(W, H, 3, (x, y) => patternPixel(x, y)),
  });
  const fromPng = await decodeImagePixels(png, 'image/png');
  assert.ok(fromPng);
  assert.equal(
    dhashFromGray(boxAverage9x8(fromPng.gray, W, H)), patternHash);

  for (const fixture of [JPEG_420, JPEG_444, JPEG_GRAY, JPEG_RESTART]) {
    const fromJpeg = await decodeImagePixels(jpegBytes(fixture), 'image/jpeg');
    assert.ok(fromJpeg);
    const hash = dhashFromGray(boxAverage9x8(fromJpeg.gray, W, H));
    assert.ok(hash, 'JPEG dHash is non-degenerate');
    const distance = hammingHex(hash, patternHash);
    assert.ok(distance <= 6, `JPEG/PNG dHash distance ${distance}`);
  }
});
