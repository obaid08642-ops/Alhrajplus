// U-005 unified store hours + store media scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeBusinessHours, validateStorefrontInput, STORE_DAYS,
} from '../src/groupa.mjs';
import { validateUploadIntent, mediaObjectKey, MEDIA_SCOPES }
  from '../src/media.mjs';

test('strict: full week, closed day, overnight, note', () => {
  const r = normalizeBusinessHours({
    sat: { open: '09:00', close: '22:00' },
    fri: { closed: true, open: '09:00', close: '22:00' },
    thu: { closed: false, open: '18:00', close: '02:00' },
    note: '  إجازة في الأعياد  ',
  }, { strict: true });
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.sat, { closed: false, open: '09:00', close: '22:00' });
  assert.deepEqual(r.value.fri, { closed: true }); // stale times dropped
  assert.deepEqual(r.value.thu, { closed: false, open: '18:00', close: '02:00' });
  assert.equal(r.value.note, 'إجازة في الأعياد');
  assert.deepEqual([...STORE_DAYS],
    ['sat', 'sun', 'mon', 'tue', 'wed', 'thu', 'fri']);
});

test('strict: rejects unknown day, partial, equal, bad time, contact note', () => {
  for (const bad of [
    { holiday: { open: '09:00', close: '22:00' } },
    { sat: { open: '09:00' } },
    { sat: { open: '09:00', close: '09:00' } },
    { sat: { open: '24:00', close: '22:00' } },
    { sat: { open: '9:00', close: '22:00' } },
    { sat: {} },
    { sat: { open: '09:00', close: '22:00', phone: '0100' } },
    { note: 'call 01001234567' },
    { sat: '9-5' },
    'always', 42, [{ sat: {} }],
  ]) {
    assert.equal(normalizeBusinessHours(bad, { strict: true }).ok, false,
      JSON.stringify(bad));
  }
  assert.deepEqual(normalizeBusinessHours({}, { strict: true }),
    { ok: true, value: null });
  assert.deepEqual(normalizeBusinessHours(null, { strict: true }),
    { ok: true, value: null });
});

test('lenient public read: salvage + mask + legacy text -> note', () => {
  const r = normalizeBusinessHours(JSON.stringify({
    text: 'call 01001234567', sat: { open: '09:00', close: '22:00' },
    sun: { open: '99:99', close: 'x' }, junk: { open: '01:00' },
  }));
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.sat, { closed: false, open: '09:00', close: '22:00' });
  assert.equal(r.value.sun, undefined);
  assert.ok(!r.value.note.includes('01001234567'));
  assert.equal(normalizeBusinessHours('not json').value, null);
  assert.equal(normalizeBusinessHours(null).value, null);
  assert.equal(normalizeBusinessHours({}).value, null);
});

test('validateStorefrontInput carries normalized hours', () => {
  const ok = validateStorefrontInput({ business_hours: {
    sat: { open: '09:00', close: '22:00' }, text: 'يوميًا' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.value.business_hours.note, 'يوميًا');
  assert.equal(validateStorefrontInput(
    { business_hours: { sat: { open: '09:00' } } }).ok, false);
});

test('store media scope: image only, country-scoped key', () => {
  assert.ok(MEDIA_SCOPES.includes('store'));
  const img = validateUploadIntent(
    { kind: 'image', scope: 'store', mime_type: 'image/jpeg', size_bytes: 100 },
    'EG');
  assert.equal(img.ok, true);
  assert.equal(validateUploadIntent(
    { kind: 'video', scope: 'store', mime_type: 'video/mp4', size_bytes: 100 },
    'EG').ok, false);
  assert.equal(mediaObjectKey('EG', 'store', 'u1', 'm1', 'main', 'jpg'),
    'eg/media/store/u1/m1-main.jpg');
});
