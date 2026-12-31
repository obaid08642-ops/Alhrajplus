// WebP lossless (VP8L) server decoding (2026-12-31): fixtures
// were encoded by libwebp (Pillow) at method 6 — meta Huffman
// groups, color cache and transforms included — and the expected
// RGB SHA-256 is the source pixels, so this is a bit-exact check
// against the reference encoder, not against our own output.
// Lossy VP8 stays null (unobserved), never guessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { decodeImagePixels } from '../src/image-decode.mjs';
import { dhashFromPixels, validDhash } from '../src/dhash.mjs';

const PHOTO_B64 =
  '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' +
  'N7YI8Rxm4UClMl8UTyKczXNMOyk=' ;
const PALETTE_B64 =
  'UklGRkoAAABXRUJQVlA4TD4AAAAvJIAFAFDUSJIy/pWtK949huf8z3//Fblt20jX7PYVyCVc6HJuxyzH0Yjtn/U4GrH9sx5HI7Z/' +
  '1uP4gX+MAA==' ;
const LOSSY_B64 =
  'UklGRooDAABXRUJQVlA4IH4DAACQEACdASpAADAAPm02lkekIyIhKBqo4IANiUdw9AZ61AL8DTyEOVleT+ZPjOX1d8wG+h/cFc+B' +
  'punRp1QI0E9h1gdv3sB/ncsIHByDpPTIw2xfv++lDgd+WVkNyj/r5NkBtrlmK+xdogZFfbfTyozAHz5Qjq5SAXtzLPH+ietAWRuj' +
  'cw0I7UInEgLllQAA/urlss7pn8oyxMcWXwWsY5yjd7MiVWVlogdusNOipO53e2nfkOfy0oB//jYj4G9B2klgM/91cAzDJJfHjsMC' +
  'Pf93dhHRt9/IElBI8rLSiUT1TURqoLmxspUmBNjK+FRHJwoQjualGwIjITCduf6EdtYbEVvtkmrfD17RmRLpuQKcMf2f50YO6LLj' +
  'E+1YP0h/69zcqH5fD0jOiN3HIrXsV2mqBKx0docI2sg0PGCYL1ZBt/jKMO6fLXQnvIgJdBYNF4vQcPUydCxlGqUwhRYSUGv0meFe' +
  'PiDaWIckiJmw157ERklbO0k/dsHOLQ7I1dBMUuqWHkkHP4fydYetVQZOOJx/z9ZgGwTkgrr+NZOsunfgmChQkGeMiKVkQaenUmCX' +
  'H1WHiBqeAgc/1UbMp6z9yaUhx3f13qwYdRSaUQdhDadGG/zPaTJpKmhWXvsHC7m/v+BTz4/3sgglRlHHQiQi4poD7PsUj6cNw0DA' +
  'K0brixdCdYCGp5KRIOzYIZhOg3f1VQmfkNqkVURC/E7MKbzFQhPbJxGrS6CoQh0kSalfGwed1AQrD2uuLAGyr/qU47ZWjOwVCPDx' +
  'Y7lMGku8kAcuprZbat1YPQhRFQPAIzZShs47T3WovKzlDtQlVd0uvC5LvKQT26Qhy3vJnQfLmG9x4okUqpmNZejNQwCPZB25c71R' +
  '6IGfZ7ET/gwByglNUv9RTjmamhkGBD6ouK2YyFCJczxeHEg0eslbJ1Sb4HNjrouHE9GM1ABJJJVvV1lJBNcqdgb57s7Mf4SXWspr' +
  '2yozI2Vd9LsxygrKj9azwEL7gG1I57E0/xrJioi/o7K6TkB58JwcwTGvd+F+y9IeYiN6suFLw36OHwjsJBE6txMBxgZOxGyMm3/i' +
  'JOeP5yJS179RKixDFNJ9liZIwroNbrDPqCCHWwnh0iu3mrB4jeeAlc9rccNiKysKi7cQXnfVE/SLe+ofayfd4ylPyeGOGUGGVnBx' +
  'i3ztXTF8z4+e2pq4AAA=' ;

const bytes = (b64) => new Uint8Array(Buffer.from(b64, 'base64'));
const sha = (u8) => createHash('sha256').update(u8).digest('hex');

test('VP8L photo-like fixture decodes bit-exact and hashes', async () => {
  const out = await decodeImagePixels(bytes(PHOTO_B64), 'image/webp');
  assert.ok(out);
  assert.equal(out.width, 64);
  assert.equal(out.height, 48);
  assert.equal(sha(out.rgb), 'd07c3ea5decc896bf34984f61038df5f100cd979779f18526dfed05782f02f2b');
  const hash = dhashFromPixels(out.gray, out.width, out.height);
  assert.ok(validDhash(hash));
});

test('VP8L bundled-palette fixture decodes bit-exact', async () => {
  const out = await decodeImagePixels(bytes(PALETTE_B64), 'image/webp');
  assert.ok(out);
  assert.equal(out.width, 37);
  assert.equal(out.height, 23);
  assert.equal(sha(out.rgb), '1fe117c1b186ee71c32d925b5a96a13be9462017df246fcedc5b198ff3bc49cf');
});

test('lossy VP8, truncation and mime mismatch stay null', async () => {
  assert.equal(await decodeImagePixels(bytes(LOSSY_B64), 'image/webp'), null);
  const truncated = bytes(PHOTO_B64).slice(0, 200);
  assert.equal(await decodeImagePixels(truncated, 'image/webp'), null);
  assert.equal(await decodeImagePixels(bytes(PHOTO_B64), 'image/png'), null);
});
