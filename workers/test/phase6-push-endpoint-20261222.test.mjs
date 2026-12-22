// Task C audit: web-push endpoint SSRF allowlist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedWebPushEndpoint } from '../src/phase6-notifications.ts';

test('real browser push services allowed', () => {
  for (const u of [
    'https://fcm.googleapis.com/fcm/send/abc123',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-am2p.notify.windows.com/w/?token=abc',
    'https://fcm.googleapis.com:443/fcm/send/abc',
  ]) assert.equal(isAllowedWebPushEndpoint(u), true, u);
});

test('arbitrary/internal/trick endpoints rejected', () => {
  for (const u of [
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost/admin',
    'https://evil.example.com/hook',
    'https://fcm.googleapis.com.evil.example.com/x',
    'https://evilfcm.googleapis.com/x',
    'https://user:pass@fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'http://fcm.googleapis.com/x',
    'https://notify.windows.com.evil.example.com/x',
    '', null, 42, 'not a url',
  ]) assert.equal(isAllowedWebPushEndpoint(u), false, String(u));
});
