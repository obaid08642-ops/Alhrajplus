import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as s from '../src/social.mjs';

test('following: only real spellings, no coercion', () => {
  assert.equal(s.parseFollowingParam('true'), true);
  assert.equal(s.parseFollowingParam(' FALSE '), false);
  assert.equal(s.parseFollowingParam(true), true);
  assert.equal(s.parseFollowingParam(0), false);
  assert.equal(s.parseFollowingParam(''), null);
  assert.equal(s.parseFollowingParam('   '), null);
  assert.equal(s.parseFollowingParam(['true']), 'invalid');
  assert.equal(s.parseFollowingParam({ toString: () => 'true' }), 'invalid');
  assert.equal(s.parseFollowingParam({ toString() { throw new Error('x'); } }), 'invalid');
  assert.equal(s.parseFollowingParam('yes'), 'invalid');
});
test('feed limit: decimal only, arabic digits fold, no coercion', () => {
  assert.equal(s.parseFeedLimit(undefined), 20);
  assert.equal(s.parseFeedLimit(''), 20);
  assert.equal(s.parseFeedLimit('10'), 10);
  assert.equal(s.parseFeedLimit('١٠'), 10);
  assert.equal(s.parseFeedLimit('10.9'), 10);
  assert.equal(s.parseFeedLimit(25), 20);
  assert.equal(s.parseFeedLimit(0), 1);
  assert.equal(s.parseFeedLimit(true), null);
  assert.equal(s.parseFeedLimit([10]), null);
  assert.equal(s.parseFeedLimit([]), null);
  assert.equal(s.parseFeedLimit('0x10'), null);
  assert.equal(s.parseFeedLimit('1e1'), null);
  assert.equal(s.parseFeedLimit('abc'), null);
  assert.equal(s.parseFeedLimit(NaN), null);
});
test('recommended split: always bounded integers summing to limit', () => {
  assert.deepEqual(s.recommendedSplit(20, true), { category: 12, trending: 8 });
  assert.deepEqual(s.recommendedSplit(20, false), { category: 0, trending: 20 });
  assert.deepEqual(s.recommendedSplit(1, true), { category: 1, trending: 0 });
  assert.deepEqual(s.recommendedSplit(0, true), { category: 0, trending: 0 });
  assert.deepEqual(s.recommendedSplit(NaN, true), { category: 0, trending: 0 });
  assert.deepEqual(s.recommendedSplit(Infinity, false), { category: 0, trending: 0 });
  assert.deepEqual(s.recommendedSplit(2.5, true), { category: 1, trending: 1 });
  assert.deepEqual(s.recommendedSplit(1e9, true), { category: 12, trending: 8 });
  assert.deepEqual(s.recommendedSplit('10', true), { category: 0, trending: 0 });
  assert.deepEqual(s.recommendedSplit(10, 'false'), { category: 0, trending: 10 });
});
test('story attrs: format normalized, legacy flag forms, explicit non-story wins', () => {
  assert.equal(s.isStoryAttrs({ listing_format: 'story' }), true);
  assert.equal(s.isStoryAttrs({ listing_format: ' Story ' }), true);
  assert.equal(s.isStoryAttrs({ listing_format: 'photo', is_story: true }), false);
  assert.equal(s.isStoryAttrs({ is_story: true }), true);
  assert.equal(s.isStoryAttrs({ is_story: 1 }), true);
  assert.equal(s.isStoryAttrs({ is_story: 'true' }), true);
  assert.equal(s.isStoryAttrs({ is_story: 'false' }), false);
  assert.equal(s.isStoryAttrs(null), false);
  assert.equal(s.isStoryAttrs({ get listing_format() { throw new Error('x'); } }), false);
});
test('storyAttrs: forces marker, drops polluting keys, never throws', () => {
  const a = JSON.parse('{"__proto__":{"polluted":1},"x":2,"is_story":false}');
  const r = s.storyAttrs(a);
  assert.equal(r.listing_format, 'story');
  assert.equal(r.x, 2);
  assert.equal('__proto__' in r && Object.prototype.hasOwnProperty.call(r, '__proto__'), false);
  assert.equal({}.polluted, undefined);
  assert.deepEqual(s.storyAttrs(null), { listing_format: 'story' });
  assert.deepEqual(s.storyAttrs({ get x() { throw new Error('x'); } }), { listing_format: 'story' });
});
test('comment edit: malformed fields fail closed, zero-width is empty', () => {
  assert.equal(s.validateCommentEditInput({ body: ' hi ' }).ok, true);
  assert.equal(s.validateCommentEditInput({ text: 'hi' }).ok, true);
  assert.equal(s.validateCommentEditInput({ body: 123, text: 'hi' }).ok, false);
  assert.equal(s.validateCommentEditInput({ body: 'hi', text: 123 }).ok, false);
  assert.equal(s.validateCommentEditInput({ body: 'a', text: 'b' }).errors[0], 'body_conflict');
  assert.equal(s.validateCommentEditInput({ body: '​‌' }).ok, false);
  assert.equal(s.validateCommentEditInput({ body: '   ' }).ok, false);
  assert.equal(s.validateCommentEditInput(null).ok, false);
  assert.equal(s.validateCommentEditInput({ get body() { throw new Error('x'); } }).ok, false);
});
