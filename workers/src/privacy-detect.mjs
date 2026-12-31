// Classical face / license-plate region detection on decoded
// pixels (2026-12-30). No dependency, no paid service, no model:
// pure arithmetic over caller-supplied gray/RGB buffers.
//
// HONEST LIMITS — read before wiring this to anything:
// This is a heuristic, not a detector in the ML sense. Skin-color
// segmentation + an eye-pair check and edge/blob plate scoring
// will miss real faces/plates (profile views, occlusion, poor
// light, unusual skin tones under colored light, tilted or dirty
// plates, non-standard plate colors) and will flag innocent
// regions (hands, wood, signage, grilles, text blocks). Its only
// legitimate use is as an advisory signal: raise a review flag,
// suggest a blur region to a human, or prioritize moderation
// queues. It must NEVER be treated as redaction, as proof that a
// photo contains no face/plate, or as a privacy guarantee. A
// "no regions" result means "this heuristic saw nothing", nothing
// more. Confidence values are hand-tuned scores in 0..1, not
// calibrated probabilities.
//
// Input: { width, height, gray, rgb } where gray is an
// ArrayLike<number> of width*height luminance samples (0-255)
// and rgb is width*height*3 (or *4 with alpha, ignored). Either
// buffer may be omitted: gray is derived from rgb, and without
// rgb face detection is skipped (skin color needs color) while
// plate detection still runs on gray. Malformed input yields
// empty regions, never a throw.
//
// Output coordinates are relative to the image: x, y is the
// top-left corner and w, h the size, each in 0..1.
//
// Performance bound: the image is box-downscaled internally to
// width <= 320 (and height <= 640) before any analysis, so cost
// is capped regardless of input resolution. Relative coordinates
// are unaffected by the downscale.

const MAX_W = 320;
const MAX_H = 640;
const MAX_REGIONS = 10;

function clamp255(v) {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

/**
 * Validate input and produce downscaled { w, h, gray, rgb }
 * (rgb may be null). Returns null on malformed input.
 */
function prepare(input) {
  if (!input || typeof input !== 'object') return null;
  const { width, height, gray, rgb } = input;
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width < 8 || height < 8) return null;
  const pixels = width * height;
  let stride = 0;
  if (rgb && typeof rgb.length === 'number') {
    if (rgb.length === pixels * 3) stride = 3;
    else if (rgb.length === pixels * 4) stride = 4;
  }
  const hasGray = gray && typeof gray.length === 'number' &&
    gray.length === pixels;
  if (!hasGray && stride === 0) return null;

  const scale = Math.min(1, MAX_W / width, MAX_H / height);
  const w = Math.max(8, Math.round(width * scale));
  const h = Math.max(8, Math.round(height * scale));
  const outGray = new Float32Array(w * h);
  const outRgb = stride ? new Float32Array(w * h * 3) : null;

  // Box-average downscale (identity when scale === 1).
  for (let y = 0; y < h; y += 1) {
    const sy0 = Math.floor((y * height) / h);
    const sy1 = Math.max(sy0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x += 1) {
      const sx0 = Math.floor((x * width) / w);
      const sx1 = Math.max(sx0 + 1, Math.floor(((x + 1) * width) / w));
      let g = 0;
      let r = 0;
      let gg = 0;
      let b = 0;
      let n = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        for (let sx = sx0; sx < sx1; sx += 1) {
          const i = sy * width + sx;
          if (stride) {
            const j = i * stride;
            const pr = clamp255(Number(rgb[j]) || 0);
            const pg = clamp255(Number(rgb[j + 1]) || 0);
            const pb = clamp255(Number(rgb[j + 2]) || 0);
            r += pr; gg += pg; b += pb;
            g += hasGray
              ? clamp255(Number(gray[i]) || 0)
              : 0.299 * pr + 0.587 * pg + 0.114 * pb;
          } else {
            g += clamp255(Number(gray[i]) || 0);
          }
          n += 1;
        }
      }
      const o = y * w + x;
      outGray[o] = g / n;
      if (outRgb) {
        outRgb[o * 3] = r / n;
        outRgb[o * 3 + 1] = gg / n;
        outRgb[o * 3 + 2] = b / n;
      }
    }
  }
  return { w, h, gray: outGray, rgb: outRgb };
}

/**
 * 4-connected components of a binary mask. Returns bounding boxes
 * with area and centroid. Iterative flood fill, no recursion.
 */
function components(mask, w, h) {
  const seen = new Uint8Array(w * h);
  const out = [];
  const stack = [];
  for (let start = 0; start < w * h; start += 1) {
    if (!mask[start] || seen[start]) continue;
    let area = 0;
    let minX = w; let maxX = 0; let minY = h; let maxY = 0;
    let sumX = 0; let sumY = 0;
    stack.length = 0;
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      const x = i % w;
      const y = (i / w) | 0;
      area += 1; sumX += x; sumY += y;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (x > 0 && mask[i - 1] && !seen[i - 1]) {
        seen[i - 1] = 1; stack.push(i - 1);
      }
      if (x < w - 1 && mask[i + 1] && !seen[i + 1]) {
        seen[i + 1] = 1; stack.push(i + 1);
      }
      if (y > 0 && mask[i - w] && !seen[i - w]) {
        seen[i - w] = 1; stack.push(i - w);
      }
      if (y < h - 1 && mask[i + w] && !seen[i + w]) {
        seen[i + w] = 1; stack.push(i + w);
      }
    }
    out.push({
      area, minX, maxX, minY, maxY,
      bw: maxX - minX + 1, bh: maxY - minY + 1,
      cx: sumX / area, cy: sumY / area,
    });
  }
  return out;
}

/** Components of `predicate(x, y)` restricted to a bbox region. */
function componentsIn(img, box, predicate) {
  const mask = new Uint8Array(box.bw * box.bh);
  for (let y = 0; y < box.bh; y += 1) {
    for (let x = 0; x < box.bw; x += 1) {
      if (predicate(box.minX + x, box.minY + y)) {
        mask[y * box.bw + x] = 1;
      }
    }
  }
  return components(mask, box.bw, box.bh).map((c) => ({
    ...c,
    minX: c.minX + box.minX, maxX: c.maxX + box.minX,
    minY: c.minY + box.minY, maxY: c.maxY + box.minY,
    cx: c.cx + box.minX, cy: c.cy + box.minY,
  }));
}

function iou(a, b) {
  const x0 = Math.max(a.minX, b.minX);
  const y0 = Math.max(a.minY, b.minY);
  const x1 = Math.min(a.maxX, b.maxX);
  const y1 = Math.min(a.maxY, b.maxY);
  if (x1 < x0 || y1 < y0) return 0;
  const inter = (x1 - x0 + 1) * (y1 - y0 + 1);
  const union = a.bw * a.bh + b.bw * b.bh - inter;
  return union > 0 ? inter / union : 0;
}

/** Keep highest-confidence boxes, dropping near-duplicates. */
function dedupe(candidates) {
  const sorted = [...candidates]
    .sort((a, b) => b.confidence - a.confidence);
  const kept = [];
  for (const c of sorted) {
    if (kept.some((k) => iou(k, c) > 0.4)) continue;
    kept.push(c);
    if (kept.length >= MAX_REGIONS) break;
  }
  return kept;
}

function toRegion(box, img) {
  return {
    x: round4(box.minX / img.w),
    y: round4(box.minY / img.h),
    w: round4(box.bw / img.w),
    h: round4(box.bh / img.h),
    confidence: round4(Math.min(0.95, box.confidence)),
  };
}

// ------------------------------------------------------------------
// Faces: YCbCr skin segmentation + shape filter + dark eye pair.
// ------------------------------------------------------------------

function isSkin(r, g, b) {
  if (r < 60 || g < 40 || b < 20) return false;
  if (Math.max(r, g, b) - Math.min(r, g, b) < 15) return false;
  // Chai & Ngan YCbCr skin cluster (widely used classical range).
  const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
  const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
  if (r > g && r > b && cb >= 77 && cb <= 127 &&
      cr >= 133 && cr <= 173) return true;
  // Colour-cast tolerance (measured 2026-12-31 on synthetic
  // scenes): strong blue/green light pushes skin out of the
  // cluster above (b can exceed r). A widened cluster plus a
  // red-share floor keeps sky/foliage/concrete out: those fail
  // r >= g - 12 or the red share, skin under cast does not.
  const sum = r + g + b;
  return r >= 70 && r >= g - 12 && r >= b - 28 &&
    sum > 0 && r / sum >= 0.30 &&
    cb >= 72 && cb <= 140 && cr >= 126 && cr <= 176;
}

/**
 * Look for a symmetric pair of dark blobs (eyes) in the upper
 * middle band of a skin region. Returns true when a plausible
 * pair exists. This raises confidence; its absence does not by
 * itself reject the region (sunglasses, closed eyes, blur).
 */
function hasEyePair(img, box, skinMeanY) {
  const darkCeil = Math.min(115, skinMeanY - 35);
  if (darkCeil < 25) return false;
  const bandTop = box.minY + box.bh * 0.15;
  const bandBottom = box.minY + box.bh * 0.65;
  const bboxArea = box.bw * box.bh;
  const blobs = componentsIn(img, box, (x, y) =>
    y >= bandTop && y <= bandBottom &&
    img.gray[y * img.w + x] <= darkCeil)
    .filter((c) =>
      c.area >= Math.max(3, bboxArea * 0.0008) &&
      c.area <= bboxArea * 0.06 &&
      c.bw <= box.bw * 0.35 && c.bh <= box.bh * 0.25 &&
      c.bw / c.bh >= 0.4 && c.bw / c.bh <= 4);
  const centerX = box.minX + box.bw / 2;
  for (const left of blobs) {
    if (left.cx >= centerX) continue;
    for (const right of blobs) {
      if (right.cx <= centerX) continue;
      const separation = right.cx - left.cx;
      if (separation < box.bw * 0.25 ||
          separation > box.bw * 0.8) continue;
      if (Math.abs(left.cy - right.cy) > box.bh * 0.12) continue;
      const midX = (left.cx + right.cx) / 2;
      if (Math.abs(midX - centerX) > box.bw * 0.18) continue;
      const ratio = left.area / right.area;
      if (ratio < 0.3 || ratio > 3.3) continue;
      return true;
    }
  }
  return false;
}

function detectFaces(img) {
  if (!img.rgb) return [];
  const { w, h, gray, rgb } = img;
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i += 1) {
    if (isSkin(rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2])) {
      mask[i] = 1;
    }
  }
  const candidates = [];
  for (const box of components(mask, w, h)) {
    const areaFrac = box.area / (w * h);
    if (areaFrac < 0.003 || areaFrac > 0.6) continue;
    if (box.bw < 14 || box.bh < 14) continue;
    const aspect = box.bw / box.bh;
    if (aspect < 0.45 || aspect > 1.7) continue;
    const fill = box.area / (box.bw * box.bh);
    if (fill < 0.45) continue;

    let sumY = 0;
    let n = 0;
    for (let y = box.minY; y <= box.maxY; y += 1) {
      for (let x = box.minX; x <= box.maxX; x += 1) {
        const i = y * w + x;
        if (mask[i]) { sumY += gray[i]; n += 1; }
      }
    }
    const skinMeanY = n ? sumY / n : 160;

    const eyes = hasEyePair(img, box, skinMeanY);
    // A skin-coloured rectangle (wood panel, cardboard) fills
    // its bounding box almost completely; a head is ellipse-like
    // (fill ~0.78) unless cropped so tight the eyes show. Without
    // an eye pair, near-total fill is an object, not a face.
    if (!eyes && fill > 0.92) continue;
    let confidence = 0.35;
    if (fill >= 0.6) confidence += 0.1;
    if (aspect >= 0.6 && aspect <= 1.35) confidence += 0.1;
    if (areaFrac >= 0.01) confidence += 0.05;
    if (eyes) confidence += 0.35;
    if (confidence < 0.5) continue;
    candidates.push({ ...box, confidence });
  }
  return dedupe(candidates).map((c) => toRegion(c, img));
}

// ------------------------------------------------------------------
// Plates: multi-threshold rectangular regions (either polarity)
// with digit-like opposite-polarity blobs and edge density.
// ------------------------------------------------------------------

function edgeDensity(img, box) {
  const { w, h, gray } = img;
  let edges = 0;
  let total = 0;
  for (let y = box.minY; y <= box.maxY; y += 1) {
    for (let x = box.minX; x <= box.maxX; x += 1) {
      const i = y * w + x;
      const gx = x > 0 && x < w - 1
        ? Math.abs(gray[i + 1] - gray[i - 1]) : 0;
      const gy = y > 0 && y < h - 1
        ? Math.abs(gray[i + w] - gray[i - w]) : 0;
      // Horizontal runs of characters produce strong vertical
      // edges (gx); the plate frame produces gy. Either counts.
      if (gx > 60 || gy > 60) edges += 1;
      total += 1;
    }
  }
  return total ? edges / total : 0;
}

/**
 * Count digit-like blobs of the opposite polarity inside a plate
 * candidate and check their layout: one shared baseline (wide
 * plates, tolerating tilt) or two stacked rows (square two-row
 * plates). Returns { count, rows }, count 0 when not digit-like.
 */
function digitLayout(img, box, brightPlate) {
  const bboxArea = box.bw * box.bh;
  const blobs = componentsIn(img, box, (x, y) => {
    const v = img.gray[y * img.w + x];
    return brightPlate ? v < 110 : v > 145;
  }).filter((c) =>
    c.area >= bboxArea * 0.004 && c.area <= bboxArea * 0.16 &&
    c.bh >= box.bh * 0.25 && c.bh <= box.bh * 0.95 &&
    c.bw >= box.bw * 0.015 && c.bw <= box.bw * 0.35 &&
    // Character-shaped, not grille bars: real digits (even a
    // tilted "1") are wider relative to height than slats.
    c.bw / c.bh >= 0.22 &&
    // Interior blobs only: a blob touching the candidate border
    // is usually background leaking in, not a character.
    c.minX > box.minX && c.maxX < box.maxX &&
    c.minY > box.minY && c.maxY < box.maxY);
  if (blobs.length < 3 || blobs.length > 14) {
    return { count: 0, rows: 0 };
  }
  const cys = blobs.map((b) => b.cy).sort((a, b) => a - b);
  const medianCy = cys[Math.floor(cys.length / 2)];
  // 0.30 tolerates a tilted plate (digit centres walk diagonally
  // across the bbox); a flat plate's digits sit far tighter.
  const aligned = blobs.filter(
    (b) => Math.abs(b.cy - medianCy) <= box.bh * 0.30).length;
  if (aligned >= Math.ceil(blobs.length * 0.7)) {
    return { count: aligned, rows: 1 };
  }
  // Two-row layout: cluster centres into two bands split at the
  // largest vertical gap; each band needs >= 2 digits and the
  // bands must be clearly separated.
  let split = -1;
  let gap = 0;
  for (let i = 1; i < cys.length; i += 1) {
    if (cys[i] - cys[i - 1] > gap) { gap = cys[i] - cys[i - 1]; split = i; }
  }
  if (split >= 2 && cys.length - split >= 2 && gap >= box.bh * 0.18) {
    return { count: blobs.length, rows: 2 };
  }
  return { count: 0, rows: 0 };
}

function detectPlates(img) {
  const { w, h, gray } = img;
  const candidates = [];
  // Bright plate / dark characters and the inverse polarity, at
  // several thresholds so exposure differences still segment.
  const passes = [
    { bright: true, test: (v) => v > 185 },
    { bright: true, test: (v) => v > 150 },
    { bright: false, test: (v) => v < 70 },
    { bright: false, test: (v) => v < 105 },
  ];
  for (const pass of passes) {
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i += 1) {
      if (pass.test(gray[i])) mask[i] = 1;
    }
    for (const box of components(mask, w, h)) {
      if (box.bw < 28 || box.bh < 9) continue;
      const aspect = box.bw / box.bh;
      if (aspect < 0.85 || aspect > 5.5) continue;
      const areaFrac = (box.bw * box.bh) / (w * h);
      if (areaFrac > 0.4) continue;
      const fill = box.area / (box.bw * box.bh);
      // A tilted plate's axis-aligned bbox is mostly background
      // (fill ~0.37 at 15 degrees), so low fill is allowed only
      // with a strong digit layout proving the rectangle inside.
      if (fill < 0.34 || fill > 0.99) continue;
      const layout = digitLayout(img, box, pass.bright);
      const digits = layout.count;
      if (digits < 3) continue;
      if (fill < 0.5 && digits < 4) continue;
      // Near-square candidates are only plates when the digits
      // form two rows; a single row in a square box is a sign
      // or window, not a plate.
      if (aspect < 1.8 && layout.rows !== 2) continue;
      const density = edgeDensity(img, box);
      if (density < 0.02 || density > 0.65) continue;

      let confidence = 0.4;
      confidence += digits >= 4 ? 0.2 : 0.1;
      if (fill >= 0.68) confidence += 0.1;
      if (aspect >= 2.4 && aspect <= 5.2) confidence += 0.1;
      if (density >= 0.04) confidence += 0.1;
      if (confidence < 0.55) continue;
      candidates.push({ ...box, confidence });
    }
  }
  return dedupe(candidates).map((c) => toRegion(c, img));
}

/**
 * Detect possible face and license-plate regions in decoded
 * pixels. Heuristic advisory signal only — see the file header
 * for the honest limits. Never throws; malformed input returns
 * empty regions.
 *
 * @param {{width:number, height:number,
 *          gray?:ArrayLike<number>, rgb?:ArrayLike<number>}} input
 * @returns {{faces:Array, plates:Array,
 *            method:'classical_heuristic'}}
 */
export function detectPrivacyRegions(input) {
  const empty = { faces: [], plates: [], method: 'classical_heuristic' };
  let img;
  try {
    img = prepare(input);
  } catch {
    return empty;
  }
  if (!img) return empty;
  return {
    faces: detectFaces(img),
    plates: detectPlates(img),
    method: 'classical_heuristic',
  };
}
