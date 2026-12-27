// Perceptual dHash pure logic (2026-12-27): the near-duplicate
// half of backend trust_core duplicate-photo law, adapted to
// Workers. The Worker cannot decode JPEG/PNG/WebP natively (no
// image codec in the runtime, no wasm dependency by owner
// scale/cost law), so the 64-bit hash is computed on the device
// that already decodes the photo for compression (web canvas
// 9x8 grayscale, frontend/src/lib/mediaCompression.js) and sent
// with upload-complete; the server validates shape + degeneracy
// and stores it (0044). Absent/invalid = unobserved, never a
// fabricated hash, never a blocked upload (old clients fail
// open exactly like pre-0040 content_sha256).
//
// Trust boundary: a client-supplied dHash can only accuse its
// own listing (the signal penalizes the subject), and omitting
// or faking it degrades to the pre-existing exact-SHA-256 /
// URL-identity observation, which stays server-computed. It can
// never frame another seller.
//
// Law mirrors backend/trust_core.py exactly: 9x8 grayscale,
// bit = left pixel brighter than right, 16 lowercase hex
// chars, near-uniform (<=3 or >=61 ones) is degenerate and
// carries no identity, near-duplicate at Hamming distance
// <= NEAR_DUPLICATE_MAX_DISTANCE (6), LSH candidate lookup via
// 8 bands x 8 bits (distance <=7 always shares a whole band).

export const NEAR_DUPLICATE_MAX_DISTANCE = 6;

const DHASH_RE = /^[0-9a-f]{16}$/;

function onesCount(value) {
  let n = 0;
  let v = value;
  while (v !== 0n) { v &= v - 1n; n += 1; }
  return n;
}

/** Valid non-degenerate dHash string, else null (unobserved). */
export function validDhash(raw) {
  if (typeof raw !== 'string' || !DHASH_RE.test(raw)) return null;
  const ones = onesCount(BigInt(`0x${raw}`));
  return ones <= 3 || ones >= 61 ? null : raw;
}

/**
 * dHash from 72 grayscale samples (9 wide x 8 tall, row-major,
 * numbers 0-255) — the shared device/server law. Null on any
 * malformed input or a degenerate (near-uniform) image.
 */
export function dhashFromGray(gray) {
  if (!gray || typeof gray.length !== 'number' ||
      gray.length !== 72) return null;
  let bits = 0n;
  for (let row = 0; row < 8; row += 1) {
    const base = row * 9;
    for (let col = 0; col < 8; col += 1) {
      const left = gray[base + col];
      const right = gray[base + col + 1];
      if (typeof left !== 'number' || typeof right !== 'number' ||
          !Number.isFinite(left) || !Number.isFinite(right)) {
        return null;
      }
      bits = (bits << 1n) | (left > right ? 1n : 0n);
    }
  }
  const hex = bits.toString(16).padStart(16, '0');
  return validDhash(hex);
}

/** Hamming distance between two dHashes, else null. */
export function hammingHex(a, b) {
  if (!validDhash(a) || !validDhash(b)) return null;
  return onesCount(BigInt(`0x${a}`) ^ BigInt(`0x${b}`));
}

/** 8 LSH band keys ("i:hh") for candidate lookup; [] if invalid. */
export function hashBands(dhash) {
  if (!validDhash(dhash)) return [];
  const value = BigInt(`0x${dhash}`);
  return Array.from({ length: 8 }, (_, i) =>
    `${i}:${((value >> BigInt(8 * i)) & 0xffn)
      .toString(16).padStart(2, '0')}`);
}

/** True when any pair is within near-duplicate distance. */
export function anyNearDuplicate(dhashes) {
  const valid = (Array.isArray(dhashes) ? dhashes : [])
    .filter((d) => validDhash(d) !== null);
  for (let i = 0; i < valid.length; i += 1) {
    for (let j = i + 1; j < valid.length; j += 1) {
      if (hammingHex(valid[i], valid[j]) <=
          NEAR_DUPLICATE_MAX_DISTANCE) return true;
    }
  }
  return false;
}
