// S16 mobile pixel access without a native codec: expo-image-
// manipulator resizes the photo to a tiny 64x64 PNG (base64), and
// this pure-JS decoder (DEFLATE inflate + PNG unfilter, bounded to
// small images) recovers grayscale pixels so blur/brightness/dHash
// are measured on device exactly like web canvas. Fail-closed null
// on anything malformed; never used for large images.
import {
    assessImageQuality, dhashFromGray, grayTo9x8,
} from "./mediaCompression.js";

const MAX_PNG_BYTES = 512 * 1024;
const MAX_DIM = 256;

function base64ToBytes(b64) {
    if (typeof b64 !== "string" || b64.length > MAX_PNG_BYTES * 1.4) return null;
    const clean = b64.replace(/\s+/g, "");
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
    try {
        const bin = globalThis.atob(clean);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
        return out;
    } catch (_) { return null; }
}

// --- DEFLATE (RFC 1951) inflate, bounded output ---------------------
const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23,
    27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
    3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97,
    129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145,
    8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
    7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function inflate(bytes, maxOut) {
    let pos = 0, bitBuf = 0, bitLen = 0;
    const out = [];
    const bits = (n) => {
        while (bitLen < n) {
            if (pos >= bytes.length) throw new Error("eof");
            bitBuf |= bytes[pos] << bitLen; pos += 1; bitLen += 8;
        }
        const v = bitBuf & ((1 << n) - 1);
        bitBuf >>= n; bitLen -= n;
        return v;
    };
    const huffman = (lengths) => {
        const maxBits = Math.max(...lengths, 0);
        const blCount = new Array(maxBits + 1).fill(0);
        for (const l of lengths) if (l) blCount[l] += 1;
        const nextCode = new Array(maxBits + 1).fill(0);
        let code = 0;
        for (let b = 1; b <= maxBits; b += 1) {
            code = (code + blCount[b - 1]) << 1;
            nextCode[b] = code;
        }
        const table = new Map();
        lengths.forEach((l, sym) => {
            if (!l) return;
            table.set(`${l}:${nextCode[l]}`, sym);
            nextCode[l] += 1;
        });
        return () => {
            let c = 0;
            for (let l = 1; l <= maxBits; l += 1) {
                c = (c << 1) | bits(1);
                const sym = table.get(`${l}:${c}`);
                if (sym !== undefined) return sym;
            }
            throw new Error("bad code");
        };
    };
    for (;;) {
        const finalBlock = bits(1);
        const type = bits(2);
        if (type === 0) {
            bitBuf = 0; bitLen = 0;
            if (pos + 4 > bytes.length) throw new Error("eof");
            const len = bytes[pos] | (bytes[pos + 1] << 8);
            pos += 4;
            for (let i = 0; i < len; i += 1) {
                if (pos >= bytes.length || out.length >= maxOut) throw new Error("overflow");
                out.push(bytes[pos]); pos += 1;
            }
        } else {
            let litDecode, distDecode;
            if (type === 1) {
                const lit = [...new Array(144).fill(8), ...new Array(112).fill(9),
                    ...new Array(24).fill(7), ...new Array(8).fill(8)];
                litDecode = huffman(lit);
                distDecode = huffman(new Array(30).fill(5));
            } else if (type === 2) {
                const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
                const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4,
                    12, 3, 13, 2, 14, 1, 15];
                const codeLengths = new Array(19).fill(0);
                for (let i = 0; i < hclen; i += 1) codeLengths[order[i]] = bits(3);
                const codeDecode = huffman(codeLengths);
                const lengths = [];
                while (lengths.length < hlit + hdist) {
                    const sym = codeDecode();
                    if (sym < 16) lengths.push(sym);
                    else if (sym === 16) {
                        const prev = lengths[lengths.length - 1];
                        if (prev === undefined) throw new Error("repeat");
                        const rep = 3 + bits(2);
                        for (let i = 0; i < rep; i += 1) lengths.push(prev);
                    } else if (sym === 17) {
                        const rep = 3 + bits(3);
                        for (let i = 0; i < rep; i += 1) lengths.push(0);
                    } else {
                        const rep = 11 + bits(7);
                        for (let i = 0; i < rep; i += 1) lengths.push(0);
                    }
                }
                litDecode = huffman(lengths.slice(0, hlit));
                distDecode = huffman(lengths.slice(hlit, hlit + hdist));
            } else throw new Error("bad type");
            for (;;) {
                const sym = litDecode();
                if (sym < 256) {
                    if (out.length >= maxOut) throw new Error("overflow");
                    out.push(sym);
                } else if (sym === 256) break;
                else {
                    const idx = sym - 257;
                    if (idx >= LENGTH_BASE.length) throw new Error("length");
                    const len = LENGTH_BASE[idx] + bits(LENGTH_EXTRA[idx]);
                    const distSym = distDecode();
                    if (distSym >= DIST_BASE.length) throw new Error("dist");
                    const dist = DIST_BASE[distSym] + bits(DIST_EXTRA[distSym]);
                    if (dist > out.length) throw new Error("dist back");
                    for (let i = 0; i < len; i += 1) {
                        if (out.length >= maxOut) throw new Error("overflow");
                        out.push(out[out.length - dist]);
                    }
                }
            }
        }
        if (finalBlock) break;
    }
    return Uint8Array.from(out);
}

/** Decode a small PNG (base64) to grayscale. -> {gray,width,height}|null */
export function pngBase64ToGray(b64) {
    const bytes = base64ToBytes(b64);
    if (!bytes || bytes.length < 8 ||
        bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e ||
        bytes[3] !== 0x47) return null;
    let width = 0, height = 0, bitDepth = 0, colorType = -1, interlace = 0;
    let palette = null;
    const idat = [];
    let pos = 8;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (pos + 12 <= bytes.length) {
        const len = dv.getUint32(pos);
        const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5],
            bytes[pos + 6], bytes[pos + 7]);
        const dataStart = pos + 8;
        if (dataStart + len > bytes.length) return null;
        if (type === "IHDR") {
            width = dv.getUint32(dataStart);
            height = dv.getUint32(dataStart + 4);
            bitDepth = bytes[dataStart + 8];
            colorType = bytes[dataStart + 9];
            interlace = bytes[dataStart + 12];
        } else if (type === "PLTE") {
            palette = bytes.slice(dataStart, dataStart + len);
        } else if (type === "IDAT") {
            idat.push(bytes.slice(dataStart, dataStart + len));
        } else if (type === "IEND") break;
        pos = dataStart + len + 4;
    }
    if (!width || !height || width > MAX_DIM || height > MAX_DIM ||
        bitDepth !== 8 || interlace !== 0 ||
        ![0, 2, 3, 4, 6].includes(colorType) || !idat.length) return null;
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType];
    const compressed = new Uint8Array(
        idat.reduce((n, c) => n + c.length, 0));
    let off = 0;
    for (const chunk of idat) { compressed.set(chunk, off); off += chunk.length; }
    // zlib wrapper: 2-byte header, adler32 trailer (not verified).
    if (compressed.length < 6) return null;
    let raw;
    try {
        raw = inflate(compressed.slice(2, compressed.length - 4),
            height * (1 + width * channels) + 16);
    } catch (_) { return null; }
    const stride = width * channels;
    if (raw.length < height * (stride + 1)) return null;
    const pixels = new Uint8Array(height * stride);
    for (let y = 0; y < height; y += 1) {
        const filter = raw[y * (stride + 1)];
        const rowIn = y * (stride + 1) + 1;
        const rowOut = y * stride;
        for (let x = 0; x < stride; x += 1) {
            const left = x >= channels ? pixels[rowOut + x - channels] : 0;
            const up = y > 0 ? pixels[rowOut - stride + x] : 0;
            const upLeft = y > 0 && x >= channels
                ? pixels[rowOut - stride + x - channels] : 0;
            let v = raw[rowIn + x];
            if (filter === 1) v = (v + left) & 0xff;
            else if (filter === 2) v = (v + up) & 0xff;
            else if (filter === 3) v = (v + ((left + up) >> 1)) & 0xff;
            else if (filter === 4) {
                const p = left + up - upLeft;
                const pa = Math.abs(p - left), pb = Math.abs(p - up),
                    pc = Math.abs(p - upLeft);
                v = (v + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft)) & 0xff;
            } else if (filter !== 0) return null;
            pixels[rowOut + x] = v;
        }
    }
    const gray = new Array(width * height);
    for (let i = 0; i < width * height; i += 1) {
        const p = i * channels;
        let r, g, b;
        if (colorType === 0 || colorType === 4) { r = g = b = pixels[p]; }
        else if (colorType === 3) {
            const idx = pixels[p] * 3;
            if (!palette || idx + 2 >= palette.length) return null;
            r = palette[idx]; g = palette[idx + 1]; b = palette[idx + 2];
        } else { r = pixels[p]; g = pixels[p + 1]; b = pixels[p + 2]; }
        gray[i] = (r * 299 + g * 587 + b * 114) / 1000;
    }
    return { gray, width, height };
}

/** Quality + dHash from a tiny PNG base64 sample. */
export function qualityFromPngBase64(b64) {
    const decoded = pngBase64ToGray(b64);
    if (!decoded) {
        return { brightness: null, blur_score: null, warnings: [], dhash: null };
    }
    const { gray, width, height } = decoded;
    const small = grayTo9x8(gray, width, height);
    return { ...assessImageQuality(gray, width, height),
        dhash: small ? dhashFromGray(small) : null };
}
