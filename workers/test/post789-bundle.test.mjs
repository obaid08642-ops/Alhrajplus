// Post-788 bundle: malformed percent-encoding in a path id is the
// same family 404 as a missing id in every router (gap/s15/s20 used
// to throw URIError into the containment catch -> 500), and the
// media reference-count LIKE must escape the r2_key so '_' in a key
// is not a wildcard that keeps dead bytes alive.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleGapRoute } from '../src/gap-routes.ts';
import { handleS15Route } from '../src/s15-engagement.ts';
import { handleS20Route } from '../src/s20-seller-routes.ts';

const call = async (handler, path, method = 'GET') => {
  const req = new Request('https://api.invalid' + path, { method });
  const res = await handler(req, {}, new URL(req.url));
  return res === null ? null : res.status;
};

test('gap: malformed % id is 404, never 500', async () => {
  assert.equal(await call(handleGapRoute, '/api/sellers/%zz/seriousness'), 404);
  assert.equal(await call(handleGapRoute, '/api/price-alerts/%zz', 'DELETE'), 404);
  assert.equal(await call(handleGapRoute, '/api/watches/%zz', 'DELETE'), 422);
  assert.equal(await call(handleGapRoute, '/api/locations/admin/nodes/%zz'), 404);
});

test('s15: malformed % id is 404, never 500', async () => {
  assert.equal(await call(handleS15Route, '/api/listings/recent/%zz', 'DELETE'), 404);
  assert.equal(await call(handleS15Route, '/api/favorites/folders/%zz/items'), 404);
  assert.equal(await call(handleS15Route, '/api/favorites/folders/%zz', 'DELETE'), 404);
  assert.equal(
    await call(handleS15Route, '/api/favorites/folders/ok-1/items/%zz', 'POST'), 404);
});

test('s20: malformed % id is 404, never 500', async () => {
  assert.equal(
    await call(handleS20Route, '/api/seller/scheduled-renew/%zz', 'DELETE'), 404);
  assert.equal(await call(handleS20Route, '/api/seller/team/%zz', 'DELETE'), 404);
  assert.equal(
    await call(handleS20Route, '/api/seller/import-runs/%zz/report'), 404);
});

test('media refcount LIKE escapes the r2_key wildcards', () => {
  const src = readFileSync(
    new URL('../src/listings-routes.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('attrs_json LIKE ? ESCAPE'),
    'refcount LIKE carries an ESCAPE clause');
  assert.ok(src.includes('row.r2_key.replace(/[%_\\\\]/g'),
    'r2_key wildcards are escaped before binding');
});
