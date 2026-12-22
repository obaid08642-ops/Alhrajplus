// RFC 8291 aes128gcm web-push payload encryption: round-trip decrypt
// with the subscription private key exactly as a browser would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encryptWebPushPayload } from '../src/phase6-notifications.ts';

const b64url = (bytes) => Buffer.from(bytes).toString('base64url');
async function hkdf(ikm, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

test('encrypted payload decrypts to the original JSON (browser side)', async () => {
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const payload = JSON.stringify({ title: 'Alhrajplus', body: 'chat_message', url: '/chat' });
  const body = await encryptWebPushPayload(payload, b64url(uaPublic), b64url(auth));
  assert.ok(body instanceof Uint8Array);
  assert.ok(!Buffer.from(body).includes(Buffer.from('chat_message')), 'no plaintext on the wire');

  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  assert.equal(rs, 4096);
  const idlen = body[20];
  assert.equal(idlen, 65);
  const asPublic = body.slice(21, 21 + idlen);
  const ciphertext = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPublic,
    { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const enc = new TextEncoder();
  const ikm = await hkdf(shared, auth,
    new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPublic, ...asPublic]), 32);
  const cek = await hkdf(ikm, salt, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, enc.encode('Content-Encoding: nonce\0'), 12);
  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const record = new Uint8Array(await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, ciphertext));
  assert.equal(record[record.length - 1], 0x02, 'final-record delimiter');
  assert.equal(new TextDecoder().decode(record.slice(0, -1)), payload);
});

test('missing/malformed subscription keys fail closed to null (ping fallback)', async () => {
  for (const [p, a] of [['', ''], [null, null], ['AAAA', 'AAAA'],
    ['not!base64', 'AAAA'], [42, {}], [undefined, undefined]]) {
    assert.equal(await encryptWebPushPayload('{}', p, a), null);
  }
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = b64url(crypto.getRandomValues(new Uint8Array(16)));
  assert.equal(await encryptWebPushPayload('x'.repeat(4000), b64url(uaPublic), auth), null,
    'oversize payload never sent');
});
