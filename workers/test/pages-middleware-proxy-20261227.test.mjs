// Pages Function proxy routing (frontend/functions/_middleware.js).
// Regression: country prefix must survive the proxy — the Worker derives
// the explicit country from /{cc}/... (canonicals + per-country sitemaps).
import test from 'node:test';
import assert from 'node:assert/strict';
import { proxyPath } from '../../frontend/functions/_middleware.js';

test('country-prefixed SEO paths keep their prefix', () => {
  assert.equal(proxyPath('/sa/sitemap.xml'), '/sa/sitemap.xml');
  assert.equal(proxyPath('/eg/sitemaps/listings/1.xml'), '/eg/sitemaps/listings/1.xml');
  assert.equal(proxyPath('/ae/listing/abc-123'), '/ae/listing/abc-123');
  assert.equal(proxyPath('/kw/category/cars'), '/kw/category/cars');
  assert.equal(proxyPath('/sa/robots.txt'), '/sa/robots.txt');
});

test('api, well-known and IndexNow key file proxy', () => {
  assert.equal(proxyPath('/api/health'), '/api/health');
  assert.equal(proxyPath('/.well-known/assetlinks.json'), '/.well-known/assetlinks.json');
  assert.equal(proxyPath('/a1b2c3d4e5f6.txt'), '/a1b2c3d4e5f6.txt');
  assert.equal(proxyPath('/sitemap.xml'), '/sitemap.xml');
});

test('SPA routes fall through', () => {
  assert.equal(proxyPath('/'), null);
  assert.equal(proxyPath('/seller/123'), null);
  assert.equal(proxyPath('/eg/seller/123'), null);
  assert.equal(proxyPath('/login'), null);
});
