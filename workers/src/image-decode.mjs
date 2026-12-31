// Server-side PNG/JPEG pixel decoding with zero dependencies and
// no paid service (2026-12-30). The Workers runtime has no image
// codec, so duplicate-photo dHash and any other server-side pixel
// check needs this pure-JS decoder: PNG via the platform
// DecompressionStream('deflate') for IDAT inflate, JPEG via a
// baseline Huffman decoder written here. Nothing is fetched,
// nothing is billed, and no wasm/native module is involved.
//
// Supported:
//   PNG  color types 0 (gray), 2 (RGB), 3 (palette), 4 (gray+
//        alpha), 6 (RGBA); bit depth 8 and 16 (palette: 8);
//        non-interlaced and Adam7 interlaced; all five row
//        filters. Alpha is ignored (pixels are reported as-is,
//        never composited); tRNS/gamma/color-profile chunks are
//        ignored, so values are the stored samples.
//   JPEG baseline/extended-sequential Huffman (SOF0/SOF1),
//        8-bit, 1 component (gray) or 3 components (YCbCr, or
//        RGB when component ids / Adobe APP14 say so), any
//        chroma subsampling (nearest-neighbour upsampling),
//        restart markers (DRI/RSTn), 8- or 16-bit quant tables.
//
//   WebP lossless (VP8L) via webp-lossless.mjs, including the
//        VP8X container form. Lossy VP8 / animated WebP return
//        null: canvas encoders usually emit lossy, so those
//        uploads stay unobserved for server dHash until a lossy
//        decoder is deliberately added.
//
// Everything else — progressive or arithmetic JPEG, CMYK /
// 4-component JPEG, GIF, AVIF, sub-8-bit PNG, corrupt or
// truncated data — returns null. This function never throws:
// unobserved pixels must degrade to "no server hash", never to
// a failed upload.
//
// Hard limits (checked from the header, before allocating pixel
// buffers or inflating): width and height each <= 4096 and
// width*height <= 4_194_304 (4 megapixels), else null. The PNG
// inflate is additionally capped at the exact expected raw size
// so a zip-bomb IDAT cannot expand past the declared geometry.

import {
  findVp8lChunk, peekVp8lDimensions, decodeVp8l,
} from './webp-lossless.mjs';

export const MAX_IMAGE_DIMENSION = 4096;
export const MAX_IMAGE_PIXELS = 4_194_304;
// Encoded-size sanity cap: a 4-megapixel image never needs more.
const MAX_ENCODED_BYTES = 32 * 1024 * 1024;

function dimensionsOk(width, height) {
  return Number.isInteger(width) && Number.isInteger(height) &&
    width >= 1 && height >= 1 &&
    width <= MAX_IMAGE_DIMENSION && height <= MAX_IMAGE_DIMENSION &&
    width * height <= MAX_IMAGE_PIXELS;
}

/** ITU-R BT.601 luma, rounded — the gray law for RGB pixels. */
function luminance(r, g, b) {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

// ---------------------------------------------------------------- PNG

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
// Adam7 pass origins and steps: [x0, y0, dx, dy].
const ADAM7 = [
  [0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4],
  [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2],
];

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

function crc32(bytes, start, end) {
  let c = 0xffffffff;
  for (let i = start; i < end; i += 1) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function u32be(bytes, offset) {
  return ((bytes[offset] << 24) | (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) | bytes[offset + 3]) >>> 0;
}

/**
 * Inflate `data` (zlib format, as stored in PNG IDAT) through
 * DecompressionStream('deflate'), refusing to produce more than
 * `expected` bytes. Returns a Uint8Array of exactly `expected`
 * bytes, or null on any error / size mismatch.
 */
async function inflateCapped(data, expected) {
  if (typeof DecompressionStream !== 'function') return null;
  const stream = new Blob([data]).stream()
    .pipeThrough(new DecompressionStream('deflate'));
  const reader = stream.getReader();
  const out = new Uint8Array(expected);
  let filled = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (filled + value.length > expected) {
        await reader.cancel().catch(() => {});
        return null;
      }
      out.set(value, filled);
      filled += value.length;
    }
  } catch {
    return null;
  }
  return filled === expected ? out : null;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undo PNG row filters in place for one pass image. */
function unfilter(raw, offset, rowBytes, rows, bpp) {
  let prevRow = -1; // offset of previous reconstructed row, -1 = none
  for (let y = 0; y < rows; y += 1) {
    const filter = raw[offset];
    const row = offset + 1;
    if (filter > 4) return false;
    for (let i = 0; i < rowBytes; i += 1) {
      const left = i >= bpp ? raw[row + i - bpp] : 0;
      const up = prevRow >= 0 ? raw[prevRow + i] : 0;
      const upLeft = prevRow >= 0 && i >= bpp ? raw[prevRow + i - bpp] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = (left + up) >> 1;
      else if (filter === 4) predictor = paeth(left, up, upLeft);
      raw[row + i] = (raw[row + i] + predictor) & 0xff;
    }
    prevRow = row;
    offset = row + rowBytes;
  }
  return true;
}

async function decodePng(bytes) {
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }
  let offset = 8;
  let header = null;
  let palette = null;
  const idatParts = [];
  let idatLength = 0;
  let sawIend = false;

  while (offset + 8 <= bytes.length) {
    const length = u32be(bytes, offset);
    const type = String.fromCharCode(
      bytes[offset + 4], bytes[offset + 5],
      bytes[offset + 6], bytes[offset + 7]);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (length > bytes.length || dataEnd + 4 > bytes.length) return null;
    // CRC covers chunk type + data. A corrupt chunk is not a
    // decodable image; refuse rather than guess.
    if (crc32(bytes, offset + 4, dataEnd) !== u32be(bytes, dataEnd)) {
      return null;
    }
    if (header === null && type !== 'IHDR') return null;
    if (type === 'IHDR') {
      if (header !== null || length !== 13) return null;
      header = {
        width: u32be(bytes, dataStart),
        height: u32be(bytes, dataStart + 4),
        bitDepth: bytes[dataStart + 8],
        colorType: bytes[dataStart + 9],
        compression: bytes[dataStart + 10],
        filterMethod: bytes[dataStart + 11],
        interlace: bytes[dataStart + 12],
      };
      const { width, height, bitDepth, colorType } = header;
      if (!dimensionsOk(width, height)) return null;
      if (!(colorType in PNG_CHANNELS)) return null;
      if (bitDepth !== 8 && bitDepth !== 16) return null;
      if (colorType === 3 && bitDepth !== 8) return null;
      if (header.compression !== 0 || header.filterMethod !== 0) return null;
      if (header.interlace !== 0 && header.interlace !== 1) return null;
    } else if (type === 'PLTE') {
      if (length === 0 || length % 3 !== 0 || length > 256 * 3) return null;
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
      idatLength += length;
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (header === null || !sawIend || idatParts.length === 0) return null;
  if (header.colorType === 3 && palette === null) return null;

  const { width, height, bitDepth, colorType, interlace } = header;
  const channels = PNG_CHANNELS[colorType];
  const bytesPerSample = bitDepth / 8;
  const bpp = channels * bytesPerSample; // filter byte distance

  const passes = interlace === 1 ? ADAM7 : [[0, 0, 1, 1]];
  const passDims = [];
  let expectedRaw = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = width > x0 ? Math.ceil((width - x0) / dx) : 0;
    const ph = height > y0 ? Math.ceil((height - y0) / dy) : 0;
    passDims.push([pw, ph]);
    if (pw > 0 && ph > 0) expectedRaw += ph * (1 + pw * bpp);
  }

  const idat = new Uint8Array(idatLength);
  let at = 0;
  for (const part of idatParts) { idat.set(part, at); at += part.length; }
  const raw = await inflateCapped(idat, expectedRaw);
  if (raw === null) return null;

  const gray = new Uint8Array(width * height);
  const rgb = new Uint8Array(width * height * 3);
  let cursor = 0;
  for (let p = 0; p < passes.length; p += 1) {
    const [x0, y0, dx, dy] = passes[p];
    const [pw, ph] = passDims[p];
    if (pw === 0 || ph === 0) continue;
    const rowBytes = pw * bpp;
    if (!unfilter(raw, cursor, rowBytes, ph, bpp)) return null;
    for (let py = 0; py < ph; py += 1) {
      const y = y0 + py * dy;
      let src = cursor + py * (1 + rowBytes) + 1;
      for (let px = 0; px < pw; px += 1) {
        const x = x0 + px * dx;
        const dst = y * width + x;
        // Sample reader: 16-bit samples keep the high byte.
        const sample = (index) => (bitDepth === 16
          ? raw[src + index * 2]
          : raw[src + index]);
        let r; let g; let b;
        if (colorType === 0 || colorType === 4) {
          r = g = b = sample(0);
        } else if (colorType === 3) {
          const index = raw[src];
          if (index * 3 + 2 >= palette.length) return null;
          r = palette[index * 3];
          g = palette[index * 3 + 1];
          b = palette[index * 3 + 2];
        } else { // 2 (RGB) or 6 (RGBA; alpha ignored)
          r = sample(0); g = sample(1); b = sample(2);
        }
        rgb[dst * 3] = r;
        rgb[dst * 3 + 1] = g;
        rgb[dst * 3 + 2] = b;
        gray[dst] = (colorType === 0 || colorType === 4)
          ? r
          : luminance(r, g, b);
        src += bpp;
      }
    }
    cursor += ph * (1 + rowBytes);
  }
  return { width, height, gray, rgb };
}

// --------------------------------------------------------------- JPEG

// Zigzag scan order: index in scan -> index in 8x8 block.
const ZIGZAG = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

// IDCT basis: COS[u][x] = C(u) * cos((2x+1) * u * pi / 16).
const IDCT_COS = (() => {
  const table = [];
  for (let u = 0; u < 8; u += 1) {
    const row = new Float64Array(8);
    const scale = u === 0 ? Math.SQRT1_2 : 1;
    for (let x = 0; x < 8; x += 1) {
      row[x] = scale * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
    }
    table.push(row);
  }
  return table;
})();

/** Build a canonical Huffman decoder, or null if malformed. */
function buildHuffman(counts, symbols) {
  const minCode = new Int32Array(17).fill(-1);
  const maxCode = new Int32Array(17).fill(-1);
  const valPtr = new Int32Array(17);
  let code = 0;
  let index = 0;
  for (let len = 1; len <= 16; len += 1) {
    if (counts[len - 1] > 0) {
      valPtr[len] = index;
      minCode[len] = code;
      index += counts[len - 1];
      code += counts[len - 1];
      maxCode[len] = code - 1;
      if (maxCode[len] >= (1 << len)) return null; // oversubscribed
    }
    code <<= 1;
  }
  if (index !== symbols.length) return null;
  return { minCode, maxCode, valPtr, symbols };
}

class BitReader {
  constructor(bytes, offset) {
    this.bytes = bytes;
    this.pos = offset;
    this.bitBuffer = 0;
    this.bitCount = 0;
  }

  /** Next entropy-coded byte, unstuffing FF00; -1 on marker/EOF. */
  nextByte() {
    const { bytes } = this;
    if (this.pos >= bytes.length) return -1;
    const byte = bytes[this.pos];
    if (byte !== 0xff) {
      this.pos += 1;
      return byte;
    }
    // 0xFF: skip fill 0xFFs, then classify the marker byte.
    let i = this.pos + 1;
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length) return -1;
    if (bytes[i] === 0x00) {
      this.pos = i + 1;
      return 0xff;
    }
    return -1; // a real marker: entropy data has ended early
  }

  bit() {
    if (this.bitCount === 0) {
      const byte = this.nextByte();
      if (byte < 0) return -1;
      this.bitBuffer = byte;
      this.bitCount = 8;
    }
    this.bitCount -= 1;
    return (this.bitBuffer >> this.bitCount) & 1;
  }

  /** Read `count` bits as an unsigned value; -1 on error. */
  bits(count) {
    let value = 0;
    for (let i = 0; i < count; i += 1) {
      const b = this.bit();
      if (b < 0) return -1;
      value = (value << 1) | b;
    }
    return value;
  }

  /** Huffman-decode one symbol; -1 on error. */
  decode(table) {
    let code = this.bit();
    if (code < 0) return -1;
    for (let len = 1; len <= 16; len += 1) {
      if (table.maxCode[len] >= 0 && code <= table.maxCode[len]) {
        return table.symbols[table.valPtr[len] + code - table.minCode[len]];
      }
      const b = this.bit();
      if (b < 0) return -1;
      code = (code << 1) | b;
    }
    return -1;
  }

  /** JPEG RECEIVE+EXTEND: signed value of `count` bits. */
  receiveExtend(count) {
    if (count === 0) return 0;
    if (count > 15) return null;
    const value = this.bits(count);
    if (value < 0) return null;
    return value < (1 << (count - 1))
      ? value - ((1 << count) - 1)
      : value;
  }

  /**
   * At a restart boundary: discard bits to the byte boundary and
   * consume the expected RSTn marker. True on success.
   */
  restart(expectedIndex) {
    this.bitCount = 0;
    const { bytes } = this;
    let i = this.pos;
    if (i >= bytes.length || bytes[i] !== 0xff) return false;
    i += 1;
    while (i < bytes.length && bytes[i] === 0xff) i += 1;
    if (i >= bytes.length || bytes[i] !== 0xd0 + (expectedIndex & 7)) {
      return false;
    }
    this.pos = i + 1;
    return true;
  }
}

/** Dequantize + IDCT one 8x8 block into `plane` at (ox, oy). */
function idctBlock(coef, quant, plane, planeWidth, ox, oy) {
  // DC-only fast path (common in flat areas).
  let acZero = true;
  for (let i = 1; i < 64; i += 1) {
    if (coef[i] !== 0) { acZero = false; break; }
  }
  if (acZero) {
    const value = clamp255(Math.round((coef[0] * quant[0]) / 8) + 128);
    for (let y = 0; y < 8; y += 1) {
      plane.fill(value, (oy + y) * planeWidth + ox,
        (oy + y) * planeWidth + ox + 8);
    }
    return;
  }
  const tmp = new Float64Array(64);
  for (let y = 0; y < 8; y += 1) {
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let u = 0; u < 8; u += 1) {
        const c = coef[y * 8 + u];
        if (c !== 0) sum += c * quant[y * 8 + u] * IDCT_COS[u][x];
      }
      tmp[y * 8 + x] = sum;
    }
  }
  for (let y = 0; y < 8; y += 1) {
    const rowBase = (oy + y) * planeWidth + ox;
    for (let x = 0; x < 8; x += 1) {
      let sum = 0;
      for (let v = 0; v < 8; v += 1) {
        sum += tmp[v * 8 + x] * IDCT_COS[v][y];
      }
      plane[rowBase + x] = clamp255(Math.round(sum / 4) + 128);
    }
  }
}

function decodeJpeg(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return null;
  }
  const quantTables = new Map();
  const dcTables = new Map();
  const acTables = new Map();
  let frame = null;
  let restartInterval = 0;
  let adobeTransform = null;
  let pos = 2;

  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) return null;
    let marker = bytes[pos + 1];
    let markerEnd = pos + 2;
    while (marker === 0xff && markerEnd < bytes.length) {
      marker = bytes[markerEnd];
      markerEnd += 1;
    }
    if (marker === 0x00 || marker === 0xd8) return null;
    if (marker === 0xd9) return null; // EOI before any scan
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos = markerEnd; // standalone markers carry no payload
      continue;
    }
    if (markerEnd + 2 > bytes.length) return null;
    const segmentLength = (bytes[markerEnd] << 8) | bytes[markerEnd + 1];
    if (segmentLength < 2 || markerEnd + segmentLength > bytes.length) {
      return null;
    }
    const seg = markerEnd + 2;
    const segEnd = markerEnd + segmentLength;

    if (marker === 0xdb) { // DQT
      let p = seg;
      while (p < segEnd) {
        const precision = bytes[p] >> 4;
        const id = bytes[p] & 0x0f;
        p += 1;
        if (precision > 1) return null;
        const count = 64 * (precision + 1);
        if (p + count > segEnd) return null;
        const table = new Int32Array(64);
        for (let i = 0; i < 64; i += 1) {
          table[ZIGZAG[i]] = precision === 0
            ? bytes[p + i]
            : (bytes[p + i * 2] << 8) | bytes[p + i * 2 + 1];
        }
        quantTables.set(id, table);
        p += count;
      }
    } else if (marker === 0xc4) { // DHT
      let p = seg;
      while (p < segEnd) {
        const tableClass = bytes[p] >> 4;
        const id = bytes[p] & 0x0f;
        p += 1;
        if (tableClass > 1 || p + 16 > segEnd) return null;
        const counts = bytes.subarray(p, p + 16);
        p += 16;
        let total = 0;
        for (const c of counts) total += c;
        if (total === 0 || total > 256 || p + total > segEnd) return null;
        const table = buildHuffman(counts, bytes.subarray(p, p + total));
        if (table === null) return null;
        (tableClass === 0 ? dcTables : acTables).set(id, table);
        p += total;
      }
    } else if (marker === 0xdd) { // DRI
      if (segmentLength !== 4) return null;
      restartInterval = (bytes[seg] << 8) | bytes[seg + 1];
    } else if (marker === 0xee) { // APP14 (Adobe)
      if (segmentLength >= 14 &&
          String.fromCharCode(...bytes.subarray(seg, seg + 5)) === 'Adobe') {
        adobeTransform = bytes[seg + 11];
      }
    } else if (marker >= 0xc0 && marker <= 0xcf &&
               marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      // Start of frame. Only baseline (C0) and extended
      // sequential Huffman (C1) are supported; progressive (C2),
      // lossless, arithmetic and differential frames are not.
      if (marker !== 0xc0 && marker !== 0xc1) return null;
      if (frame !== null) return null;
      const precision = bytes[seg];
      const height = (bytes[seg + 1] << 8) | bytes[seg + 2];
      const width = (bytes[seg + 3] << 8) | bytes[seg + 4];
      const componentCount = bytes[seg + 5];
      if (precision !== 8) return null;
      if (!dimensionsOk(width, height)) return null;
      // 1 = gray, 3 = YCbCr/RGB. 4 (CMYK/YCCK) and 2 are refused.
      if (componentCount !== 1 && componentCount !== 3) return null;
      if (seg + 6 + componentCount * 3 !== segEnd) return null;
      const components = [];
      let blocksPerMcu = 0;
      for (let i = 0; i < componentCount; i += 1) {
        const at = seg + 6 + i * 3;
        const h = bytes[at + 1] >> 4;
        const v = bytes[at + 1] & 0x0f;
        if (h < 1 || h > 4 || v < 1 || v > 4) return null;
        blocksPerMcu += h * v;
        components.push({
          id: bytes[at], h, v, quantId: bytes[at + 2],
          dcPred: 0, dcTable: null, acTable: null,
          plane: null, planeWidth: 0,
        });
      }
      if (blocksPerMcu > 10) return null;
      frame = { width, height, components };
    } else if (marker === 0xda) { // SOS: entropy data follows
      if (frame === null) return null;
      const scanCount = bytes[seg];
      // Baseline scans are interleaved: every frame component,
      // exactly once. Anything else is refused, not guessed.
      if (scanCount !== frame.components.length) return null;
      if (seg + 1 + scanCount * 2 + 3 !== segEnd) return null;
      const seen = new Set();
      for (let i = 0; i < scanCount; i += 1) {
        const id = bytes[seg + 1 + i * 2];
        const tables = bytes[seg + 2 + i * 2];
        const comp = frame.components.find((c) => c.id === id);
        if (!comp || seen.has(id)) return null;
        seen.add(id);
        comp.dcTable = dcTables.get(tables >> 4) ?? null;
        comp.acTable = acTables.get(tables & 0x0f) ?? null;
        if (comp.dcTable === null || comp.acTable === null) return null;
        if (!quantTables.has(comp.quantId)) return null;
      }
      const spectralStart = bytes[seg + 1 + scanCount * 2];
      const spectralEnd = bytes[seg + 2 + scanCount * 2];
      const approx = bytes[seg + 3 + scanCount * 2];
      if (spectralStart !== 0 || spectralEnd !== 63 || approx !== 0) {
        return null;
      }
      return decodeJpegScan(
        bytes, segEnd, frame, quantTables, restartInterval,
        adobeTransform);
    }
    // All other segments (APPn, COM, ...) are skipped.
    pos = segEnd;
  }
  return null;
}

function decodeJpegScan(bytes, scanStart, frame, quantTables,
                        restartInterval, adobeTransform) {
  const { width, height, components } = frame;
  const hMax = Math.max(...components.map((c) => c.h));
  const vMax = Math.max(...components.map((c) => c.v));
  const mcusX = Math.ceil(width / (8 * hMax));
  const mcusY = Math.ceil(height / (8 * vMax));
  for (const comp of components) {
    comp.planeWidth = mcusX * comp.h * 8;
    comp.plane = new Uint8Array(comp.planeWidth * mcusY * comp.v * 8);
    comp.dcPred = 0;
  }

  const reader = new BitReader(bytes, scanStart);
  const coef = new Int32Array(64);
  const totalMcus = mcusX * mcusY;
  let restartIndex = 0;

  for (let mcu = 0; mcu < totalMcus; mcu += 1) {
    if (restartInterval > 0 && mcu > 0 && mcu % restartInterval === 0) {
      if (!reader.restart(restartIndex)) return null;
      restartIndex += 1;
      for (const comp of components) comp.dcPred = 0;
    }
    const mcuX = mcu % mcusX;
    const mcuY = Math.floor(mcu / mcusX);
    for (const comp of components) {
      const quant = quantTables.get(comp.quantId);
      for (let by = 0; by < comp.v; by += 1) {
        for (let bx = 0; bx < comp.h; bx += 1) {
          coef.fill(0);
          const dcSize = reader.decode(comp.dcTable);
          if (dcSize < 0) return null;
          const dcDiff = reader.receiveExtend(dcSize);
          if (dcDiff === null) return null;
          comp.dcPred += dcDiff;
          coef[0] = comp.dcPred;
          let k = 1;
          while (k < 64) {
            const rs = reader.decode(comp.acTable);
            if (rs < 0) return null;
            const run = rs >> 4;
            const size = rs & 0x0f;
            if (size === 0) {
              if (run !== 15) break; // EOB
              k += 16; // ZRL
              continue;
            }
            k += run;
            if (k > 63) return null;
            const value = reader.receiveExtend(size);
            if (value === null) return null;
            coef[ZIGZAG[k]] = value;
            k += 1;
          }
          idctBlock(coef, quant, comp.plane, comp.planeWidth,
            (mcuX * comp.h + bx) * 8, (mcuY * comp.v + by) * 8);
        }
      }
    }
  }

  // Component interpretation: 1 = gray. 3 = YCbCr, unless the
  // ids are literally 'R','G','B' or Adobe APP14 transform is 0.
  const isRgb = components.length === 3 &&
    (adobeTransform === 0 ||
     (components[0].id === 0x52 && components[1].id === 0x47 &&
      components[2].id === 0x42));

  const gray = new Uint8Array(width * height);
  const rgb = new Uint8Array(width * height * 3);
  const sample = (comp, x, y) => {
    const sx = Math.floor((x * comp.h) / hMax);
    const sy = Math.floor((y * comp.v) / vMax);
    return comp.plane[sy * comp.planeWidth + sx];
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const dst = y * width + x;
      if (components.length === 1) {
        const v = sample(components[0], x, y);
        gray[dst] = v;
        rgb[dst * 3] = v;
        rgb[dst * 3 + 1] = v;
        rgb[dst * 3 + 2] = v;
      } else if (isRgb) {
        const r = sample(components[0], x, y);
        const g = sample(components[1], x, y);
        const b = sample(components[2], x, y);
        rgb[dst * 3] = r;
        rgb[dst * 3 + 1] = g;
        rgb[dst * 3 + 2] = b;
        gray[dst] = luminance(r, g, b);
      } else {
        const yy = sample(components[0], x, y);
        const cb = sample(components[1], x, y) - 128;
        const cr = sample(components[2], x, y) - 128;
        rgb[dst * 3] = clamp255(Math.round(yy + 1.402 * cr));
        rgb[dst * 3 + 1] = clamp255(
          Math.round(yy - 0.344136 * cb - 0.714136 * cr));
        rgb[dst * 3 + 2] = clamp255(Math.round(yy + 1.772 * cb));
        gray[dst] = yy; // luma channel is the gray law here
      }
    }
  }
  return { width, height, gray, rgb };
}

// ---------------------------------------------------------------- API

const KNOWN_MIME_KIND = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
};

function sniffKind(bytes) {
  if (bytes.length >= 8 &&
      PNG_SIGNATURE.every((b, i) => bytes[i] === b)) return 'png';
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    return 'jpeg';
  }
  if (bytes.length >= 12 &&
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 &&
      bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 &&
      bytes[10] === 0x42 && bytes[11] === 0x50) return 'webp';
  return null;
}

function decodeWebpLossless(bytes) {
  const chunk = findVp8lChunk(bytes);
  if (!chunk) return null; // lossy VP8 / animated: unobserved
  const dims = peekVp8lDimensions(bytes, chunk.start, chunk.end);
  if (!dims || !dimensionsOk(dims.width, dims.height)) return null;
  const argb = decodeVp8l(
    bytes, chunk.start, chunk.end, dims.width, dims.height);
  const { width, height } = dims;
  const gray = new Uint8Array(width * height);
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < argb.length; i += 1) {
    const px = argb[i];
    const r = (px >>> 16) & 0xff;
    const g = (px >>> 8) & 0xff;
    const b = px & 0xff;
    rgb[i * 3] = r;
    rgb[i * 3 + 1] = g;
    rgb[i * 3 + 2] = b;
    gray[i] = luminance(r, g, b);
  }
  return { width, height, gray, rgb };
}

/**
 * Decode PNG/JPEG/WebP-lossless bytes to pixels, or null when unsupported,
 * corrupt, or over the size limits. Never throws.
 *
 * @param {Uint8Array} bytes encoded image bytes
 * @param {string} [mime] declared MIME type; when it names a
 *   known image type that contradicts the magic bytes, the
 *   result is null (the bytes are not what was declared).
 * @returns {Promise<{width: number, height: number,
 *   gray: Uint8Array, rgb: Uint8Array} | null>}
 *   gray is width*height luma bytes, rgb is width*height*3.
 */
export async function decodeImagePixels(bytes, mime) {
  try {
    if (bytes instanceof ArrayBuffer) bytes = new Uint8Array(bytes);
    if (!(bytes instanceof Uint8Array)) return null;
    if (bytes.length === 0 || bytes.length > MAX_ENCODED_BYTES) return null;
    const kind = sniffKind(bytes);
    if (kind === null) return null;
    if (typeof mime === 'string') {
      const declared = KNOWN_MIME_KIND[
        mime.split(';', 1)[0].trim().toLowerCase()];
      if (declared !== undefined && declared !== kind) return null;
    }
    if (kind === 'png') return await decodePng(bytes);
    if (kind === 'webp') return decodeWebpLossless(bytes);
    return decodeJpeg(bytes);
  } catch {
    return null;
  }
}
