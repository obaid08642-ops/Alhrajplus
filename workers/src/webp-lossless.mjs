// WebP lossless (VP8L) pixel decoding, zero dependencies
// (2026-12-31). Written from the public VP8L bitstream
// specification so server-side dHash can observe lossless WebP
// uploads the same way it already observes PNG/JPEG.
//
// Scope, honestly: VP8L only. Lossy VP8 (what browser canvas
// encoders usually emit) and VP8X animation still return null
// from decodeImagePixels — unobserved, never guessed. Alpha is
// reported as stored and ignored by the gray/rgb conversion,
// matching the PNG path.
//
// Safety: caller enforces dimension/pixel/encoded caps before
// calling; every structural violation throws internally and is
// converted to null by the caller. Huffman trees must be
// complete (or the single-leaf exception), LZ77 distances must
// point at already-decoded pixels, and meta prefix groups are
// capped so a crafted header cannot force unbounded table reads.

const DISTANCE_MAP = [
  [0, 1], [1, 0], [1, 1], [-1, 1], [0, 2], [2, 0], [1, 2], [-1, 2],
  [2, 1], [-2, 1], [2, 2], [-2, 2], [0, 3], [3, 0], [1, 3], [-1, 3],
  [3, 1], [-3, 1], [2, 3], [-2, 3], [3, 2], [-3, 2], [0, 4], [4, 0],
  [1, 4], [-1, 4], [4, 1], [-4, 1], [3, 3], [-3, 3], [2, 4], [-2, 4],
  [4, 2], [-4, 2], [0, 5], [3, 4], [-3, 4], [4, 3], [-4, 3], [5, 0],
  [1, 5], [-1, 5], [5, 1], [-5, 1], [2, 5], [-2, 5], [5, 2], [-5, 2],
  [4, 4], [-4, 4], [3, 5], [-3, 5], [5, 3], [-5, 3], [0, 6], [6, 0],
  [1, 6], [-1, 6], [6, 1], [-6, 1], [2, 6], [-2, 6], [6, 2], [-6, 2],
  [4, 5], [-4, 5], [5, 4], [-5, 4], [3, 6], [-3, 6], [6, 3], [-6, 3],
  [0, 7], [7, 0], [1, 7], [-1, 7], [5, 5], [-5, 5], [7, 1], [-7, 1],
  [4, 6], [-4, 6], [6, 4], [-6, 4], [2, 7], [-2, 7], [7, 2], [-7, 2],
  [3, 7], [-3, 7], [7, 3], [-7, 3], [5, 6], [-5, 6], [6, 5], [-6, 5],
  [8, 0], [4, 7], [-4, 7], [7, 4], [-7, 4], [8, 1], [8, 2], [6, 6],
  [-6, 6], [8, 3], [5, 7], [-5, 7], [7, 5], [-7, 5], [8, 4], [6, 7],
  [-6, 7], [7, 6], [-7, 6], [8, 5], [7, 7], [-7, 7], [8, 6], [8, 7],
];
const CODE_LENGTH_ORDER = [
  17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
];
const MAX_PREFIX_GROUPS = 8192;

class BitReader {
  constructor(bytes, start, end) {
    this.bytes = bytes;
    this.pos = start;
    this.end = end;
    this.bitBuf = 0;
    this.bitCnt = 0;
  }

  read(n) {
    while (this.bitCnt < n) {
      if (this.pos >= this.end) throw new Error('vp8l_truncated');
      this.bitBuf |= this.bytes[this.pos] << this.bitCnt;
      this.pos += 1;
      this.bitCnt += 8;
    }
    const value = n === 0 ? 0 : this.bitBuf & ((1 << n) - 1);
    this.bitBuf >>>= n;
    this.bitCnt -= n;
    return value;
  }
}

// Build a canonical Huffman decoder from code lengths.
// Returns { single } for the one-symbol tree (consumes no bits)
// or { table: Map<(len<<16)|code, symbol>, maxLen }.
function buildHuffman(lengths) {
  let used = 0;
  let singleSymbol = -1;
  let kraft = 0;
  let maxLen = 0;
  for (let s = 0; s < lengths.length; s += 1) {
    const len = lengths[s];
    if (len === 0) continue;
    if (len > 15) throw new Error('vp8l_code_length');
    used += 1;
    singleSymbol = s;
    kraft += 1 << (15 - len);
    if (len > maxLen) maxLen = len;
  }
  if (used === 0) return { single: -2, table: null, maxLen: 0 }; // unused code (e.g. distance with no copies); using it throws
  if (used === 1) {
    if (lengths[singleSymbol] !== 1) throw new Error('vp8l_single_leaf');
    return { single: singleSymbol, table: null, maxLen: 0 };
  }
  if (kraft !== (1 << 15)) throw new Error('vp8l_incomplete_code');
  const table = new Map();
  let code = 0;
  for (let len = 1; len <= maxLen; len += 1) {
    for (let s = 0; s < lengths.length; s += 1) {
      if (lengths[s] !== len) continue;
      table.set((len << 16) | code, s);
      code += 1;
    }
    code <<= 1;
  }
  return { single: -1, table, maxLen };
}

function readSymbol(reader, huff) {
  if (huff.single === -2) throw new Error('vp8l_empty_code_used');
  if (huff.single >= 0) return huff.single;
  let code = 0;
  for (let len = 1; len <= huff.maxLen; len += 1) {
    code = (code << 1) | reader.read(1);
    const symbol = huff.table.get((len << 16) | code);
    if (symbol !== undefined) return symbol;
  }
  throw new Error('vp8l_bad_symbol');
}

function readPrefixCode(reader, alphabetSize) {
  const lengths = new Uint8Array(alphabetSize);
  if (reader.read(1) === 1) {
    // Simple code: one or two symbols of length 1.
    const numSymbols = reader.read(1) + 1;
    const first8 = reader.read(1);
    const symbol0 = reader.read(1 + 7 * first8);
    if (symbol0 >= alphabetSize) throw new Error('vp8l_symbol_range');
    lengths[symbol0] = 1;
    if (numSymbols === 2) {
      const symbol1 = reader.read(8);
      if (symbol1 >= alphabetSize || symbol1 === symbol0) {
        throw new Error('vp8l_symbol_range');
      }
      lengths[symbol1] = 1;
    }
    return buildHuffman(lengths);
  }
  const numCodeLengths = 4 + reader.read(4);
  const clLengths = new Uint8Array(19);
  for (let i = 0; i < numCodeLengths; i += 1) {
    clLengths[CODE_LENGTH_ORDER[i]] = reader.read(3);
  }
  // max_symbol, when present, caps the number of code-length
  // TOKENS read (repeat tokens count once), not the number of
  // lengths emitted — counting emitted lengths desynchronizes
  // every stream that uses truncation.
  let maxTokens = Infinity;
  if (reader.read(1) === 1) {
    const lengthNbits = 2 + 2 * reader.read(3);
    maxTokens = 2 + reader.read(lengthNbits);
    if (maxTokens > alphabetSize) throw new Error('vp8l_max_symbol');
  }
  const clHuff = buildHuffman(clLengths);
  let symbol = 0;
  let tokens = 0;
  let prevNonzero = 8;
  while (symbol < alphabetSize && tokens < maxTokens) {
    tokens += 1;
    const code = readSymbol(reader, clHuff);
    if (code < 16) {
      lengths[symbol] = code;
      symbol += 1;
      if (code !== 0) prevNonzero = code;
    } else if (code === 16) {
      const repeat = 3 + reader.read(2);
      // libwebp clips a final repeat at maxSymbol.
      const clipped = Math.min(repeat, alphabetSize - symbol);
      for (let i = 0; i < clipped; i += 1) {
        lengths[symbol] = prevNonzero;
        symbol += 1;
      }
    } else {
      const repeat = code === 17 ? 3 + reader.read(3) : 11 + reader.read(7);
      symbol += Math.min(repeat, alphabetSize - symbol); // zeros already
    }
  }
  return buildHuffman(lengths);
}

function readGroup(reader, cacheSize) {
  return [
    readPrefixCode(reader, 256 + 24 + cacheSize),
    readPrefixCode(reader, 256),
    readPrefixCode(reader, 256),
    readPrefixCode(reader, 256),
    readPrefixCode(reader, 40),
  ];
}

function lzValue(reader, prefix) {
  if (prefix < 4) return prefix + 1;
  const extra = (prefix - 2) >> 1;
  const offset = (2 + (prefix & 1)) << extra;
  return offset + reader.read(extra) + 1;
}

// Decode one entropy-coded image (subimage or main image).
// allowMeta is true only for the main ARGB image.
function decodeEntropyImage(reader, width, height, allowMeta) {
  let cacheBits = 0;
  let cacheSize = 0;
  if (reader.read(1) === 1) {
    cacheBits = reader.read(4);
    if (cacheBits < 1 || cacheBits > 11) throw new Error('vp8l_cache_bits');
    cacheSize = 1 << cacheBits;
  }
  let prefixBits = 0;
  let meta = null;
  let metaWidth = 0;
  let numGroups = 1;
  if (allowMeta && reader.read(1) === 1) {
    prefixBits = reader.read(3) + 2;
    metaWidth = Math.ceil(width / (1 << prefixBits));
    const metaHeight = Math.ceil(height / (1 << prefixBits));
    meta = decodeEntropyImage(reader, metaWidth, metaHeight, false);
    let maxMeta = 0;
    for (const px of meta) {
      const v = (px >>> 8) & 0xffff;
      if (v > maxMeta) maxMeta = v;
    }
    numGroups = maxMeta + 1;
    if (numGroups > MAX_PREFIX_GROUPS) throw new Error('vp8l_groups');
  }
  const groups = [];
  for (let i = 0; i < numGroups; i += 1) groups.push(readGroup(reader, cacheSize));

  const total = width * height;
  const pixels = new Uint32Array(total);
  const cache = cacheSize ? new Uint32Array(cacheSize) : null;
  const cacheInsert = (argb) => {
    if (!cache) return;
    const idx = (Math.imul(0x1e35a7bd, argb | 0) >>> (32 - cacheBits));
    cache[idx] = argb;
  };
  let pos = 0;
  while (pos < total) {
    let group = groups[0];
    if (meta) {
      const x = pos % width;
      const y = (pos / width) | 0;
      const metaPx = meta[(y >> prefixBits) * metaWidth + (x >> prefixBits)];
      group = groups[(metaPx >>> 8) & 0xffff];
      if (!group) throw new Error('vp8l_meta_group');
    }
    const s = readSymbol(reader, group[0]);
    if (s < 256) {
      const green = s;
      const red = readSymbol(reader, group[1]);
      const blue = readSymbol(reader, group[2]);
      const alpha = readSymbol(reader, group[3]);
      const argb = ((alpha << 24) | (red << 16) | (green << 8) | blue) >>> 0;
      pixels[pos] = argb;
      pos += 1;
      cacheInsert(argb);
    } else if (s < 280) {
      const length = lzValue(reader, s - 256);
      const distCode = lzValue(reader, readSymbol(reader, group[4]));
      let dist;
      if (distCode <= 120) {
        const [xi, yi] = DISTANCE_MAP[distCode - 1];
        dist = xi + yi * width;
        if (dist < 1) dist = 1;
      } else {
        dist = distCode - 120;
      }
      if (dist > pos || length > total - pos) throw new Error('vp8l_lz_range');
      for (let i = 0; i < length; i += 1) {
        const argb = pixels[pos - dist];
        pixels[pos] = argb;
        pos += 1;
        cacheInsert(argb);
      }
    } else {
      const idx = s - 280;
      if (!cache || idx >= cacheSize) throw new Error('vp8l_cache_index');
      const argb = cache[idx];
      pixels[pos] = argb;
      pos += 1;
      cacheInsert(argb);
    }
  }
  return pixels;
}

const chan = (argb, shift) => (argb >>> shift) & 0xff;
const pack = (a, r, g, b) =>
  (((a & 0xff) << 24) | ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff)) >>> 0;

function avg2(p, q) {
  return pack(
    (chan(p, 24) + chan(q, 24)) >> 1,
    (chan(p, 16) + chan(q, 16)) >> 1,
    (chan(p, 8) + chan(q, 8)) >> 1,
    (chan(p, 0) + chan(q, 0)) >> 1,
  );
}
function clamp255(v) { return v < 0 ? 0 : v > 255 ? 255 : v; }
function perChannel(fn, p, q, r) {
  return pack(
    fn(chan(p, 24), chan(q, 24), r && chan(r, 24)),
    fn(chan(p, 16), chan(q, 16), r && chan(r, 16)),
    fn(chan(p, 8), chan(q, 8), r && chan(r, 8)),
    fn(chan(p, 0), chan(q, 0), r && chan(r, 0)),
  );
}
function selectPredictor(L, T, TL) {
  let pL = 0;
  let pT = 0;
  for (const shift of [24, 16, 8, 0]) {
    const est = chan(L, shift) + chan(T, shift) - chan(TL, shift);
    pL += Math.abs(est - chan(L, shift));
    pT += Math.abs(est - chan(T, shift));
  }
  return pL < pT ? L : T;
}
function predict(mode, L, T, TL, TR) {
  switch (mode) {
    case 0: return 0xff000000;
    case 1: return L;
    case 2: return T;
    case 3: return TR;
    case 4: return TL;
    case 5: return avg2(avg2(L, TR), T);
    case 6: return avg2(L, TL);
    case 7: return avg2(L, T);
    case 8: return avg2(TL, T);
    case 9: return avg2(T, TR);
    case 10: return avg2(avg2(L, TL), avg2(T, TR));
    case 11: return selectPredictor(L, T, TL);
    case 12: return perChannel((a, b, c) => clamp255(a + b - c), L, T, TL);
    case 13: {
      const avg = avg2(L, T);
      return perChannel((a, b) => clamp255(a + ((a - b) >> 1)), avg, TL, null);
    }
    default: throw new Error('vp8l_predictor_mode');
  }
}

function signed8(v) { return v >= 128 ? v - 256 : v; }
function colorDelta(t, c) { return (signed8(t) * signed8(c)) >> 5; }

/**
 * Decode VP8L bytes (the chunk payload, starting at the 0x2f
 * signature) to ARGB pixels. Throws on any structural problem;
 * the caller converts to null. Dimension caps are the caller's
 * job and must be checked from peekVp8lDimensions first.
 */
export function peekVp8lDimensions(bytes, start, end) {
  if (end - start < 5 || bytes[start] !== 0x2f) return null;
  const reader = new BitReader(bytes, start + 1, end);
  try {
    const width = reader.read(14) + 1;
    const height = reader.read(14) + 1;
    reader.read(1); // alpha_is_used hint
    if (reader.read(3) !== 0) return null; // version must be 0
    return { width, height };
  } catch {
    return null;
  }
}

export function decodeVp8l(bytes, start, end, width, height) {
  const reader = new BitReader(bytes, start, end);
  if (reader.read(8) !== 0x2f) throw new Error('vp8l_signature');
  if (reader.read(14) + 1 !== width || reader.read(14) + 1 !== height) {
    throw new Error('vp8l_dimensions');
  }
  reader.read(1);
  if (reader.read(3) !== 0) throw new Error('vp8l_version');

  const transforms = [];
  const seen = new Set();
  let effWidth = width;
  while (reader.read(1) === 1) {
    const type = reader.read(2);
    if (seen.has(type)) throw new Error('vp8l_transform_repeat');
    seen.add(type);
    if (type === 0 || type === 1) {
      const sizeBits = reader.read(3) + 2;
      const subW = Math.ceil(effWidth / (1 << sizeBits));
      const subH = Math.ceil(height / (1 << sizeBits));
      const sub = decodeEntropyImage(reader, subW, subH, false);
      transforms.push({ type, sizeBits, sub, subW });
    } else if (type === 2) {
      transforms.push({ type });
    } else {
      const tableSize = reader.read(8) + 1;
      const rawPalette = decodeEntropyImage(reader, tableSize, 1, false);
      const palette = new Uint32Array(tableSize);
      for (let i = 0; i < tableSize; i += 1) {
        if (i === 0) {
          palette[i] = rawPalette[i];
        } else {
          const prev = palette[i - 1];
          const cur = rawPalette[i];
          palette[i] = pack(
            chan(prev, 24) + chan(cur, 24),
            chan(prev, 16) + chan(cur, 16),
            chan(prev, 8) + chan(cur, 8),
            chan(prev, 0) + chan(cur, 0),
          );
        }
      }
      const widthBits = tableSize <= 2 ? 3 : tableSize <= 4 ? 2
        : tableSize <= 16 ? 1 : 0;
      transforms.push({ type, palette, tableSize, widthBits, inWidth: effWidth });
      effWidth = Math.ceil(effWidth / (1 << widthBits));
    }
  }

  let pixels = decodeEntropyImage(reader, effWidth, height, true);
  let curWidth = effWidth;

  for (let ti = transforms.length - 1; ti >= 0; ti -= 1) {
    const t = transforms[ti];
    if (t.type === 0) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < curWidth; x += 1) {
          const i = y * curWidth + x;
          let pred;
          if (x === 0 && y === 0) pred = 0xff000000;
          else if (y === 0) pred = pixels[i - 1];
          else if (x === 0) pred = pixels[i - curWidth];
          else {
            const mode = chan(
              t.sub[(y >> t.sizeBits) * t.subW + (x >> t.sizeBits)], 8);
            const L = pixels[i - 1];
            const T = pixels[i - curWidth];
            const TL = pixels[i - curWidth - 1];
            const TR = x === curWidth - 1
              ? pixels[y * curWidth]
              : pixels[i - curWidth + 1];
            pred = predict(mode, L, T, TL, TR);
          }
          const residual = pixels[i];
          pixels[i] = pack(
            chan(residual, 24) + chan(pred, 24),
            chan(residual, 16) + chan(pred, 16),
            chan(residual, 8) + chan(pred, 8),
            chan(residual, 0) + chan(pred, 0),
          );
        }
      }
    } else if (t.type === 1) {
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < curWidth; x += 1) {
          const i = y * curWidth + x;
          const cte = t.sub[(y >> t.sizeBits) * t.subW + (x >> t.sizeBits)];
          const greenToRed = chan(cte, 0);
          const greenToBlue = chan(cte, 8);
          const redToBlue = chan(cte, 16);
          const px = pixels[i];
          const green = chan(px, 8);
          let red = chan(px, 16) + colorDelta(greenToRed, green);
          let blue = chan(px, 0) + colorDelta(greenToBlue, green);
          blue += colorDelta(redToBlue, red & 0xff);
          pixels[i] = pack(chan(px, 24), red, green, blue);
        }
      }
    } else if (t.type === 2) {
      for (let i = 0; i < pixels.length; i += 1) {
        const px = pixels[i];
        const green = chan(px, 8);
        pixels[i] = pack(
          chan(px, 24), chan(px, 16) + green, green, chan(px, 0) + green);
      }
    } else {
      const out = new Uint32Array(t.inWidth * height);
      const bitsPerIndex = 8 >> t.widthBits;
      const mask = (1 << bitsPerIndex) - 1;
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < t.inWidth; x += 1) {
          const packed = pixels[y * curWidth + (x >> t.widthBits)];
          const slot = t.widthBits === 0 ? 0 : x & ((1 << t.widthBits) - 1);
          const index = t.widthBits === 0
            ? chan(packed, 8)
            : (chan(packed, 8) >> (slot * bitsPerIndex)) & mask;
          out[y * t.inWidth + x] = index < t.tableSize ? t.palette[index] : 0;
        }
      }
      pixels = out;
      curWidth = t.inWidth;
    }
  }
  if (curWidth !== width || pixels.length !== width * height) {
    throw new Error('vp8l_output_size');
  }
  return pixels;
}

/** Locate the VP8L chunk in a RIFF WebP container, or null. */
export function findVp8lChunk(bytes) {
  if (bytes.length < 21) return null;
  const tag = (o) => String.fromCharCode(
    bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WEBP') return null;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = tag(offset);
    const size = (bytes[offset + 4] | (bytes[offset + 5] << 8) |
      (bytes[offset + 6] << 16) | (bytes[offset + 7] << 24)) >>> 0;
    const start = offset + 8;
    if (start + size > bytes.length) return null;
    if (type === 'VP8L') return { start, end: start + size };
    if (type === 'VP8 ' || type === 'ANMF') return null; // lossy/animated
    offset = start + size + (size % 2);
  }
  return null;
}
