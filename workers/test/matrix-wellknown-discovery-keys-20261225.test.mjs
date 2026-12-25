// Matrix parity 2026-12-25 (watch-1242-next): well-known agent
// discovery keys. Backend source: server.py _oauth_discovery_metadata,
// _oauth_protected_resource_metadata, _ard_manifest,
// _api_catalog_document. Workers-native keys must survive alongside.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.ts';

const req = (path, init) => new Request(`https://api.invalid${path}`, init);
const SITE = 'https://example.com';
const env = { PUBLIC_SITE_URL: SITE };
const get = async (path, e = env) => {
  const res = await handleRequest(req(path), e);
  assert.equal(res.status, 200, path);
  return { res, body: await res.json() };
};

test('oauth discovery emits agent_auth/issuer/service_documentation', async () => {
  const { body } = await get('/.well-known/oauth-authorization-server');
  assert.equal(body.issuer, SITE);
  assert.equal(body.service_documentation, `${SITE}/auth.md`);
  assert.deepEqual(body.agent_auth, {
    registration_status: 'not_available',
    supported_identity_types: [], credential_types: [],
    notice: 'OAuth authorization grants are not issued by this ' +
      'deployment. Public MCP and public discovery APIs do not ' +
      'require credentials.',
  });
  // Honest no-grant shape + Workers-native keys kept.
  assert.deepEqual(body.grant_types_supported, []);
  assert.deepEqual(body.response_types_supported, []);
  assert.deepEqual(body.scopes_supported, []);
  assert.equal(body.registration_status, 'not_available');
  assert.ok(body.notice);
});

test('oauth protected resource emits the 4 backend keys', async () => {
  const { body } = await get('/.well-known/oauth-protected-resource');
  assert.equal(body.resource, `${SITE}/api/mcp`);
  assert.equal(body.resource_name, 'Haraj Plus public listing discovery');
  assert.equal(body.resource_documentation, `${SITE}/docs/api`);
  assert.deepEqual(body.bearer_methods_supported, []);
  assert.deepEqual(body.authorization_servers, []);
  assert.deepEqual(body.scopes_supported, []);
});

test('ai-catalog + api-catalog emit entries/host/specVersion/linkset', async () => {
  const ai = await get('/.well-known/ai-catalog.json');
  assert.equal(ai.body.specVersion, '1.0');
  assert.deepEqual(ai.body.host, { displayName: 'Haraj Plus',
    identifier: 'did:web:example.com' });
  assert.equal(ai.body.entries.length, 3);
  assert.equal(ai.body.entries[0].identifier,
    'urn:air:example.com:api:public-listings');
  assert.equal(ai.body.entries[0].url, `${SITE}/.well-known/api-catalog`);
  assert.equal(ai.body.entries[1].type,
    'application/mcp-server-card+json');
  assert.equal(ai.body.name, 'alhrajplus'); // native keys kept
  assert.equal(ai.body.apis[0].path, '/api/listings');

  const api = await get('/.well-known/api-catalog');
  assert.match(api.res.headers.get('content-type'),
    /^application\/linkset\+json/);
  assert.equal(api.body.linkset.length, 1);
  const link = api.body.linkset[0];
  assert.equal(link.anchor, `${SITE}/.well-known/api-catalog`);
  assert.equal(link.item.length, 5);
  assert.equal(link.item[0].href, `${SITE}/api/agent/search`);
  assert.equal(link['service-desc'][0].href, `${SITE}/openapi.json`);
  assert.equal(link['service-doc'][0].href, `${SITE}/docs/api`);
  assert.equal(link.status[0].href, `${SITE}/api/health`);
  assert.equal(api.body.name, 'alhrajplus');
});

test('unconfigured/malformed site: keys present, honest null/relative', async () => {
  for (const e of [{}, { PUBLIC_SITE_URL: 'not a url' }]) {
    const oauth = await get('/.well-known/oauth-authorization-server', e);
    assert.equal(oauth.body.issuer, null);
    assert.equal(oauth.body.service_documentation, '/auth.md');
    assert.equal(oauth.body.agent_auth.registration_status,
      'not_available');
    const prot = await get('/.well-known/oauth-protected-resource', e);
    assert.equal(prot.body.resource, null);
    assert.equal(prot.body.resource_documentation, '/docs/api');
    const ai = await get('/.well-known/ai-catalog.json', e);
    assert.equal(ai.body.host.identifier, null);
    assert.equal(ai.body.entries[0].identifier, null);
    assert.equal(ai.body.entries[0].url, '/.well-known/api-catalog');
    const api = await get('/.well-known/api-catalog', e);
    assert.equal(api.body.linkset[0].anchor, '/.well-known/api-catalog');
    const head = await handleRequest(
      req('/.well-known/api-catalog', { method: 'HEAD' }), e);
    assert.equal(head.status, 200);
    assert.equal(await head.text(), '');
  }
  // openid-configuration stays an honest 404 (not an OIDC provider).
  const oidc = await handleRequest(
    req('/.well-known/openid-configuration'), env);
  assert.equal(oidc.status, 404);
});
