// Classical privacy-region heuristic (2026-12-30): synthetic
// images generated programmatically — skin ellipse + dark eye
// pair (face), white rectangle + dark digit blobs on a gray car
// body (plate), and negatives (smooth gradient, product shot)
// that must produce no regions. This validates the heuristic's
// mechanics only; it is an advisory review flag, never redaction
// or a privacy guarantee (see src/privacy-detect.mjs header).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectPrivacyRegions } from '../src/privacy-detect.mjs';

/** Tiny RGB canvas that also derives a matching gray buffer. */
function canvas(width, height, [r, g, b]) {
  const rgb = new Uint8ClampedArray(width * height * 3);
  const set = (x, y, [pr, pg, pb]) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    rgb[i] = pr; rgb[i + 1] = pg; rgb[i + 2] = pb;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) set(x, y, [r, g, b]);
  }
  return {
    width, height, set,
    rect(x0, y0, w, h, color) {
      for (let y = y0; y < y0 + h; y += 1) {
        for (let x = x0; x < x0 + w; x += 1) set(x, y, color);
      }
    },
    ellipse(cx, cy, rx, ry, color) {
      for (let y = Math.floor(cy - ry); y <= cy + ry; y += 1) {
        for (let x = Math.floor(cx - rx); x <= cx + rx; x += 1) {
          const dx = (x - cx) / rx;
          const dy = (y - cy) / ry;
          if (dx * dx + dy * dy <= 1) set(x, y, color);
        }
      }
    },
    image() {
      const gray = new Uint8ClampedArray(width * height);
      for (let i = 0; i < width * height; i += 1) {
        gray[i] = 0.299 * rgb[i * 3] + 0.587 * rgb[i * 3 + 1] +
          0.114 * rgb[i * 3 + 2];
      }
      return { width, height, gray, rgb };
    },
  };
}

const SKIN = [222, 184, 152];
const DARK = [32, 26, 26];

function faceImage({ eyes = true, scale = 1 } = {}) {
  const c = canvas(320 * scale, 240 * scale, [92, 112, 134]);
  const s = scale;
  c.ellipse(160 * s, 118 * s, 56 * s, 72 * s, SKIN);
  if (eyes) {
    c.ellipse(137 * s, 102 * s, 8 * s, 5 * s, DARK);
    c.ellipse(183 * s, 102 * s, 8 * s, 5 * s, DARK);
  }
  // Mouth below the eye band.
  c.ellipse(160 * s, 162 * s, 16 * s, 5 * s, [150, 84, 78]);
  return c.image();
}

function plateImage() {
  const c = canvas(320, 240, [118, 120, 126]); // gray car body
  c.rect(0, 190, 320, 50, [70, 72, 78]); // bumper
  c.rect(78, 96, 164, 44, [246, 246, 244]); // white plate
  for (let i = 0; i < 6; i += 1) { // dark digit-like blobs
    c.rect(92 + i * 24, 105, 11, 26, [18, 18, 20]);
  }
  return c.image();
}

test('detects a synthetic face with an eye pair', () => {
  const result = detectPrivacyRegions(faceImage());
  assert.equal(result.method, 'classical_heuristic');
  assert.equal(result.plates.length, 0);
  assert.equal(result.faces.length, 1);
  const [face] = result.faces;
  assert.ok(face.confidence >= 0.75, `confidence ${face.confidence}`);
  // Ellipse spans x 104..216, y 46..190 of 320x240.
  assert.ok(Math.abs(face.x - 104 / 320) < 0.03, `x ${face.x}`);
  assert.ok(Math.abs(face.y - 46 / 240) < 0.03, `y ${face.y}`);
  assert.ok(Math.abs(face.w - 112 / 320) < 0.03, `w ${face.w}`);
  assert.ok(Math.abs(face.h - 144 / 240) < 0.03, `h ${face.h}`);
});

test('eye pair raises confidence over a bare skin region', () => {
  const withEyes = detectPrivacyRegions(faceImage({ eyes: true }));
  const bare = detectPrivacyRegions(faceImage({ eyes: false }));
  assert.equal(withEyes.faces.length, 1);
  assert.equal(bare.faces.length, 1);
  assert.ok(
    withEyes.faces[0].confidence > bare.faces[0].confidence,
    `${withEyes.faces[0].confidence} vs ${bare.faces[0].confidence}`);
});

test('detects a synthetic plate on a gray car body', () => {
  const result = detectPrivacyRegions(plateImage());
  assert.equal(result.faces.length, 0);
  assert.equal(result.plates.length, 1);
  const [plate] = result.plates;
  assert.ok(plate.confidence >= 0.7, `confidence ${plate.confidence}`);
  assert.ok(Math.abs(plate.x - 78 / 320) < 0.03, `x ${plate.x}`);
  assert.ok(Math.abs(plate.y - 96 / 240) < 0.03, `y ${plate.y}`);
  assert.ok(Math.abs(plate.w - 164 / 320) < 0.03, `w ${plate.w}`);
  assert.ok(Math.abs(plate.h - 44 / 240) < 0.03, `h ${plate.h}`);
});

test('smooth gradient yields no regions', () => {
  const c = canvas(320, 240, [0, 0, 0]);
  for (let y = 0; y < 240; y += 1) {
    for (let x = 0; x < 320; x += 1) {
      c.set(x, y, [30 + x / 4, 60 + y / 3, 150 + x / 6]);
    }
  }
  const result = detectPrivacyRegions(c.image());
  assert.deepEqual(result.faces, []);
  assert.deepEqual(result.plates, []);
});

test('product shot without face or plate yields no regions', () => {
  const c = canvas(320, 240, [236, 238, 240]); // studio backdrop
  c.rect(110, 60, 100, 130, [0, 128, 128]); // teal product box
  c.ellipse(160, 110, 26, 26, [245, 245, 245]); // round logo
  c.rect(128, 160, 64, 10, [20, 90, 90]); // label stripe
  const result = detectPrivacyRegions(c.image());
  assert.deepEqual(result.faces, []);
  assert.deepEqual(result.plates, []);
});

test('large image is downscaled internally, coords stay relative', () => {
  const result = detectPrivacyRegions(faceImage({ scale: 4 }));
  assert.equal(result.faces.length, 1);
  const [face] = result.faces;
  assert.ok(Math.abs(face.x - 104 / 320) < 0.03, `x ${face.x}`);
  assert.ok(Math.abs(face.w - 112 / 320) < 0.03, `w ${face.w}`);
  assert.ok(face.confidence >= 0.75);
});

test('gray-only input still finds plates, rgb-only finds faces', () => {
  const plate = plateImage();
  const grayOnly = detectPrivacyRegions({
    width: plate.width, height: plate.height, gray: plate.gray,
  });
  assert.equal(grayOnly.plates.length, 1);
  assert.deepEqual(grayOnly.faces, []);

  const face = faceImage();
  const rgbOnly = detectPrivacyRegions({
    width: face.width, height: face.height, rgb: face.rgb,
  });
  assert.equal(rgbOnly.faces.length, 1);
});

test('malformed input returns empty regions, never throws', () => {
  for (const bad of [
    null, undefined, {}, 'nope',
    { width: 0, height: 0, gray: [] },
    { width: 320, height: 240, gray: [1, 2, 3] },
    { width: 320.5, height: 240, gray: new Uint8Array(320 * 240) },
    { width: 320, height: 240 },
  ]) {
    const result = detectPrivacyRegions(bad);
    assert.deepEqual(result, {
      faces: [], plates: [], method: 'classical_heuristic',
    });
  }
});

// --- 2026-12-31 measured improvements (synthetic harness 34/41 ->
// 40/41; the one remaining false positive is a text road sign,
// indistinguishable from a plate by this heuristic and acceptable
// for an advisory flag). ---

test('face under strong blue colour cast is still flagged', () => {
  const c = canvas(320, 240, [90, 110, 130]);
  c.ellipse(160, 110, 45, 58, [165, 160, 175]);
  c.ellipse(143, 98, 6, 4, DARK);
  c.ellipse(177, 98, 6, 4, DARK);
  assert.equal(detectPrivacyRegions(c.image()).faces.length, 1);
});

test('skin-coloured rectangle without eyes is not a face', () => {
  for (const color of [[165, 115, 70], [190, 150, 105]]) {
    const c = canvas(320, 240, [95, 100, 105]);
    c.rect(80, 60, 140, 120, color); // wood panel / cardboard
    assert.equal(detectPrivacyRegions(c.image()).faces.length, 0);
  }
});

test('square two-row plate is flagged', () => {
  const c = canvas(320, 240, [70, 75, 85]);
  c.rect(120, 84, 80, 72, [235, 235, 230]);
  for (let row = 0; row < 2; row += 1) {
    for (let i = 0; i < 3; i += 1) {
      c.rect(134 + i * 20, 92 + row * 36, 11, 19, [20, 20, 20]);
    }
  }
  assert.equal(detectPrivacyRegions(c.image()).plates.length, 1);
});

test('plate tilted 15 degrees is flagged', () => {
  const c = canvas(320, 240, [70, 75, 85]);
  const a = 15 * Math.PI / 180;
  for (let y = 0; y < 240; y += 1) {
    for (let x = 0; x < 320; x += 1) {
      const dx = x - 160;
      const dy = y - 120;
      const u = dx * Math.cos(a) + dy * Math.sin(a);
      const v = -dx * Math.sin(a) + dy * Math.cos(a);
      if (Math.abs(u) >= 75 || Math.abs(v) >= 19) continue;
      let color = [235, 235, 230];
      for (let d = 0; d < 6; d += 1) {
        if (Math.abs(u - (-62 + d * 21)) < 6 && Math.abs(v) < 10) {
          color = [20, 20, 20];
        }
      }
      c.set(x, y, color);
    }
  }
  assert.equal(detectPrivacyRegions(c.image()).plates.length, 1);
});

test('grille slats are not a plate', () => {
  const c = canvas(320, 240, [95, 100, 105]);
  c.rect(60, 90, 200, 60, [40, 40, 45]);
  for (let i = 0; i < 10; i += 1) {
    c.rect(70 + i * 19, 95, 8, 50, [200, 200, 200]);
  }
  assert.equal(detectPrivacyRegions(c.image()).plates.length, 0);
});
