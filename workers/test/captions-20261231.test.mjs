import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeCaptionUrl, sanitizeVideoCaptions, captionsFromAttrs,
  applyCaptionsToAttrs,
} from '../src/captions.mjs';
import { publicListing } from '../src/listings.mjs';
import { sanitizeDraftPayload } from '../src/groupa.mjs';

test('caption url: https .vtt and same-origin path only', () => {
  assert.equal(sanitizeCaptionUrl('https://cdn.example.com/a.vtt'),
    'https://cdn.example.com/a.vtt');
  assert.equal(sanitizeCaptionUrl('https://cdn.example.com/a.vtt?sig=1'),
    'https://cdn.example.com/a.vtt?sig=1');
  assert.equal(sanitizeCaptionUrl('/media/a.vtt'), '/media/a.vtt');
  for (const bad of [
    'http://cdn.example.com/a.vtt', 'javascript:alert(1)//a.vtt',
    'https://user:pass@cdn.example.com/a.vtt',
    'https://cdn.example.com/a.mp4', '//evil.example.com/a.vtt',
    '/media/../a.vtt', 'data:text/vtt;base64,WEBVTT', '', null, 42,
    'https://cdn.example.com/a.vtt ', // trailing space trims: valid
  ].slice(0, -1)) {
    assert.equal(sanitizeCaptionUrl(bad), null, String(bad));
  }
});

test('video captions positional, capped, trailing nulls trimmed', () => {
  assert.deepEqual(
    sanitizeVideoCaptions([null, 'https://x.example/b.vtt', null]),
    [null, 'https://x.example/b.vtt']);
  assert.equal(sanitizeVideoCaptions(
    Array(9).fill('https://x.example/a.vtt')).length, 5);
  assert.deepEqual(sanitizeVideoCaptions('nope'), []);
});

test('applyCaptionsToAttrs: top-level wins, invalid rejected', () => {
  const attrs = { video_captions: ['https://x.example/old.vtt'] };
  assert.equal(applyCaptionsToAttrs(
    { video_captions: [null, 'https://x.example/new.vtt'] }, attrs).error,
    null);
  assert.deepEqual(attrs.video_captions, [null, 'https://x.example/new.vtt']);
  assert.equal(attrs.captions_url, 'https://x.example/new.vtt');
  assert.equal(applyCaptionsToAttrs(
    { captions_url: 'https://x.example/a.txt' }, {}).error,
    'captions_url_invalid');
  assert.equal(applyCaptionsToAttrs(
    { video_captions: ['https://x.example/a.vtt', 'bad'] }, {}).error,
    'video_captions_invalid');
  const cleared = { captions_url: 'https://x.example/a.vtt' };
  applyCaptionsToAttrs({ captions_url: null, video_captions: [] }, cleared);
  assert.deepEqual(cleared, {});
});

test('publicListing projects sanitized captions, drops hostile attrs', () => {
  const row = {
    id: 'l1', country_code: 'EG', seller_id: 'u1', category_id: 'c1',
    city_id: 'ct1', title: 't', status: 'active',
    attrs_json: JSON.stringify({
      video_captions: ['https://x.example/a.vtt', 'javascript:evil'],
      captions_url: 'https://user:pass@x.example/a.vtt',
    }),
  };
  const pub = publicListing(row);
  assert.deepEqual(pub.video_captions, ['https://x.example/a.vtt']);
  assert.equal(pub.captions_url, 'https://x.example/a.vtt');
  assert.equal(pub.attrs.captions_url, 'https://x.example/a.vtt');
  const none = publicListing({ ...row, attrs_json: '{}' });
  assert.equal(none.captions_url, null);
  assert.deepEqual(none.video_captions, []);
});

test('draft payload keeps captions, rejects invalid', () => {
  const ok = sanitizeDraftPayload({
    title: 'x', video_captions: ['https://x.example/a.vtt'],
    captions_url: '/media/a.vtt',
  });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.deepEqual(ok.value.video_captions, ['https://x.example/a.vtt']);
  const bad = sanitizeDraftPayload({ captions_url: 'https://x.example/a.mp4' });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.includes('captions_url_invalid'));
});

test('captionsFromAttrs derives single from list', () => {
  assert.deepEqual(captionsFromAttrs({}),
    { captions_url: null, video_captions: [] });
  assert.equal(captionsFromAttrs({
    video_captions: [null, '/a.vtt'],
  }).captions_url, '/a.vtt');
});
