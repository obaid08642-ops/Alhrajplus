import test from 'node:test';
import assert from 'node:assert/strict';
import {
  resolveAiProviderKey, aiProviderStatus,
} from '../src/ai-provider.mjs';

test('gemini key resolves first by default', () => {
  const env = { GEMINI_API_KEY: 'g-key', EMERGENT_LLM_KEY: 'e-key' };
  assert.deepEqual(resolveAiProviderKey(env),
    { key: 'g-key', source: 'gemini' });
});

test('emergent real key is the fallback', () => {
  assert.deepEqual(
    resolveAiProviderKey({ EMERGENT_LLM_KEY: 'e-key' }),
    { key: 'e-key', source: 'emergent' });
});

test('sk-emergent proxy key is never sent to Google', () => {
  const env = { EMERGENT_LLM_KEY: 'sk-emergent-abc' };
  assert.equal(resolveAiProviderKey(env), null);
  const st = aiProviderStatus(env);
  assert.equal(st.configured, false);
  assert.equal(st.emergent_proxy_key_present, true);
});

test('AI_PROVIDER_ORDER flips priority', () => {
  const env = {
    GEMINI_API_KEY: 'g-key', EMERGENT_LLM_KEY: 'e-key',
    AI_PROVIDER_ORDER: 'emergent,gemini',
  };
  assert.equal(resolveAiProviderKey(env).source, 'emergent');
});

test('malformed keys fail closed', () => {
  for (const bad of ['', '  ', 'has space', 'x'.repeat(513),
    'pad ', 42, null, undefined]) {
    assert.equal(resolveAiProviderKey({ GEMINI_API_KEY: bad }), null);
  }
  assert.equal(resolveAiProviderKey(null), null);
  assert.equal(aiProviderStatus({}).configured, false);
});

test('status never leaks key material', () => {
  const st = aiProviderStatus({ GEMINI_API_KEY: 'secret-value' });
  assert.equal(st.configured, true);
  assert.equal(st.source, 'gemini');
  assert.ok(!JSON.stringify(st).includes('secret-value'));
});
