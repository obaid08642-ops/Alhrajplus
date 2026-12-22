import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as J from '../src/jobs.mjs';

const boom = (key) => ({ get [key]() { throw new Error('x'); } });

test('status parsing is prototype-safe and string-only', () => {
  assert.equal(J.normalizeApplicationStatus('constructor'), 'submitted');
  assert.equal(J.normalizeApplicationStatus('__proto__'), 'submitted');
  assert.equal(J.parseApplicationStatus('constructor'), null);
  assert.equal(J.parseApplicationStatus('__proto__'), null);
  assert.equal(J.parseApplicationStatus(['hired']), null);
  assert.equal(J.parseApplicationStatus({ toString: () => 'hired' }), null);
  assert.equal(J.parseApplicationStatus(' Interview '), 'shortlisted');
  assert.equal(J.canTransitionStatus('submitted', 'viewed'), true);
});

test('contact masking folds Arabic/fullwidth digits and dotted phones', () => {
  assert.equal(J.maskContactInfo('call ٠١٠١٢٣٤٥٦٧٨ now'), 'call *** now');
  assert.equal(J.maskContactInfo('call 010.1234.5678 now'), 'call *** now');
  assert.ok(!J.maskContactInfo('call 010​12345678').includes('12345678'));
  assert.equal(J.maskContactInfo({ toString() { throw new Error('x'); } }), '');
});

test('validators survive throwing getters and zero-width-only text', () => {
  assert.equal(J.validateResumeInput(boom('resume_url')).ok, false);
  assert.equal(J.validateApplicationInput(boom('cover_note')).ok, false);
  assert.equal(J.validateEmployerProfileInput(boom('company_name')).ok, false);
  assert.equal(J.cleanScreeningQuestions(['​​']).ok, false);
  assert.deepEqual(J.screeningQuestionsOf(boom('screening_questions')), []);
  assert.deepEqual(J.parseAttrs(boom('attrs')), {});
  assert.equal(J.validateEmployerProfileInput({ company_name: '​​' }).ok, false);
  assert.equal(J.validateResumeUrl('https:\\\\evil.example/x'), null);
});

test('no-fee badge needs real salary/place/type, not coerced shapes', () => {
  const base = { category_slug: 'jobs', city: 'Cairo', title: 't' };
  assert.equal(J.validateNoFeeJob({ ...base, attrs: { salary_min: '0x10', work_type: 'full' } }).ok, false);
  assert.equal(J.validateNoFeeJob({ category_slug: 'jobs', city: {}, title: 't', attrs: { salary_min: 5, work_type: {} } }).ok, false);
  assert.equal(J.validateNoFeeJob({ ...base, attrs: { salary_min: '٥٠٠٠', work_type: 'full' } }).ok, true);
});

test('public projections mask contact, drop non-finite, reject bad logo', () => {
  const attrs = J.publicJobAttrs({ salary_min: NaN, salary_max: Infinity, company_name: 'call 01012345678' });
  assert.ok(!('salary_min' in attrs) && !('salary_max' in attrs));
  assert.ok(!attrs.company_name.includes('01012345678'));
  const body = J.employerProfileBody({ user: { id: 1 }, profile: { logo_url: 'javascript:alert(1)' }, jobs: 'x' });
  assert.equal(body.avatar_url, null);
  assert.deepEqual(body.active_jobs, []);
  assert.equal(J.employerProfileBody({ user: null, profile: null, jobs: [null] }).id, null);
});

test('entity capsule counts only scalar sellers and decimal prices', () => {
  const rows = Array.from({ length: 6 }, () => ({ price_minor: '0x2710', seller_id: {} }));
  const c = J.entityCapsule(rows);
  assert.equal(c.distinct_sellers, 0);
  assert.equal(c.priced_count, 0);
  assert.equal(c.median_asking_price_minor, null);
  assert.equal(J.entitySlug({ toString() { throw new Error('x'); } }), '');
});

test('publicApplication is null-safe, masks cover, extra cannot override', () => {
  const out = J.publicApplication(
    { id: 1, status: 'submitted', cover_note: 'call 01012345678' },
    { id: 999, status: 'hired', mine: true });
  assert.equal(out.id, 1);
  assert.equal(out.status, 'submitted');
  assert.equal(out.mine, true);
  assert.ok(!out.cover_note.includes('01012345678'));
  assert.equal(J.publicApplication(null).status, 'submitted');
});

test('cursor and paging reject malformed/coerced numbers', () => {
  assert.equal(J.encodeApplicationCursor(null), null);
  assert.equal(J.encodeApplicationCursor({ kind: 'a', country: 'EG', created_at: NaN, id: '1' }), null);
  const ok = J.encodeApplicationCursor({ kind: 'a', country: 'EG', created_at: 5, id: '1' });
  assert.equal(J.decodeApplicationCursor(ok, { kind: 'a', country: 'EG' }).id, '1');
  assert.equal(J.parseApplicationPage({ limit: '0x10' }, { kind: 'a', country: 'EG' }).error, 'limit_invalid');
  assert.equal(J.parseApplicationPage({ limit: true }, { kind: 'a', country: 'EG' }).error, 'limit_invalid');
  assert.equal(J.parseApplicationPage({ limit: '١٠' }, { kind: 'a', country: 'EG' }).limit, 10);
  assert.equal(J.parseApplicationPage({ limit: '10' }, { kind: 'a', country: 'EG', cap: NaN }).limit, 10);
  assert.equal(J.parseApplicationPage({ offset: '1e3' }, { kind: 'a', country: 'EG' }).error, 'offset_invalid');
});
