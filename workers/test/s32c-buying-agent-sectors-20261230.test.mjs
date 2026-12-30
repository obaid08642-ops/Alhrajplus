// S32c (U-084/U-085): deterministic Arabic buying agent + free
// sector depth. No LLM/key, disclosure explicit, draft never sent,
// SA real estate stays blocked, declared history never "verified".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseBuyingIntent, cleanEditedFilters, searchParamsFor,
  compareListings, draftSellerMessage, sectorPanel,
  carDeclaredHistory, SCREENING_TEMPLATES,
} from '../src/buying-agent.mjs';
import { handleBuyingAgentRoute } from '../src/buying-agent-routes.ts';

test('car intent: Arabic-Indic digits, year, mileage, budget, city', () => {
  const r = parseBuyingIntent(
    'ابغى سيارة تويوتا كامري موديل ٢٠٢٠ فأحدث ممشى اقل من 100 الف تحت ٦٠ الف في الرياض بائع موثق بصور الارخص',
    'SA');
  assert.equal(r.filters.category, 'cars');
  assert.equal(r.filters.year_min, 2020);
  assert.equal(r.filters.kilometers_max, 100000);
  assert.equal(r.filters.max_price, 60000);
  assert.equal(r.filters.verified_only, true);
  assert.equal(r.filters.photo_only, true);
  assert.equal(r.filters.sort, 'price_asc');
  assert.match(r.filters.q, /تويوتا/);
  assert.equal(r.search_params['cf[year][min]'], 2020);
  assert.equal(r.search_params['cf[kilometers][max]'], 100000);
  assert.equal(r.search_params.country_code, 'SA');
  assert.equal(r.disclosure.llm_used, false);
  assert.equal(r.disclosure.is_ai_assisted, true);
  assert.equal(r.free, true);
  assert.equal(r.editable, true);
});

test('deterministic: same input, same output; honest degradation', () => {
  const a = parseBuyingIntent('كلام غير مفهوم xyzzy', 'EG');
  const b = parseBuyingIntent('كلام غير مفهوم xyzzy', 'EG');
  assert.deepEqual(a, b);
  assert.equal(a.confidence, 'low_rules');
  assert.ok(a.unmatched_terms.length >= 0);
  const empty = parseBuyingIntent('', 'EG');
  assert.ok(empty.warnings.some((w) => w.code === 'nothing_understood'));
});

test('real estate: rooms + range; SA warning, EG depth no licence claim', () => {
  const eg = parseBuyingIntent('عايز شقة ثلاث غرف في القاهرة بين 500 الف و 800 الف', 'EG');
  assert.equal(eg.filters.category, 'realestate');
  assert.equal(eg.filters.rooms_min, 3);
  assert.equal(eg.filters.min_price, 500000);
  assert.equal(eg.filters.max_price, 800000);
  assert.equal(eg.search_params['cf[rooms][min]'], 3);
  assert.equal(eg.warnings.length, 0);
  const sa = parseBuyingIntent('شقة في الرياض تحت مليون', 'SA');
  assert.ok(sa.warnings.some((w) => w.code === 'sa_realestate_regulated'));
  assert.equal(sectorPanel('realestate', 'SA', {}).sa_regulated_blocked, true);
  assert.equal(sectorPanel('realestate', 'EG', {}).sa_regulated_blocked, false);
  assert.match(sectorPanel('realestate', 'EG', {}).note_ar, /بلا ادعاء ترخيص/);
});

test('edited filters are cleaned and re-mapped to search params', () => {
  const f = cleanEditedFilters({
    q: 'كامري', category: 'cars', max_price: 50000, min_price: 90000,
    year_min: 2021, kilometers_max: 80000, verified_only: true,
    category_evil: 'x', sort: 'bogus',
  });
  assert.equal(f.min_price, 50000); // swapped, never inverted range
  assert.equal(f.max_price, 90000);
  assert.equal(f.sort, 'newest');
  const p = searchParamsFor(f, 'SA');
  assert.equal(p['cf[year][min]'], 2021);
  assert.equal(p.verified_only, 'true');
});

test('compare: transparent rule points, declared history unverified', () => {
  const items = [
    { id: 'a', title: 'كامري', price: 55000, currency_code: 'SAR',
      category: 'cars', status: 'active',
      attrs: { year: 2021, kilometers: 70000, accident_history: 'none' } },
    { id: 'b', title: 'كامري', price: 70000, currency_code: 'SAR',
      category: 'cars', status: 'active',
      attrs: { year: 2018, kilometers: 200000 } },
  ];
  const out = compareListings(items,
    { category: 'cars', max_price: 60000, year_min: 2020, kilometers_max: 100000 });
  assert.equal(out[0].id, 'a');
  assert.ok(out[0].reasons.includes('within_budget'));
  assert.ok(out[1].reasons.includes('over_budget'));
  assert.equal(out[0].declared_history.officially_verified, false);
  assert.equal(out[0].declared_history.source, 'seller_declared');
  assert.equal(carDeclaredHistory({ accident_history: 'none' })
    .officially_verified, false);
});

test('draft message: never auto-sent, no promise, no impersonation', () => {
  const d = draftSellerMessage({
    listing_title: 'كامري 2021', sector: 'cars',
    filters: { category: 'cars', max_price: 60000 },
  });
  assert.equal(d.auto_send, false);
  assert.equal(d.sent, false);
  assert.match(d.draft_ar, /كامري 2021/);
  assert.doesNotMatch(d.draft_ar, /أضمن|سأشتري الآن|حوّل|ادفع مقدما/);
});

test('jobs sector: screening templates exist, max 2 stays the law', () => {
  const panel = sectorPanel('jobs', 'SA', {});
  assert.equal(panel.screening_max_questions, 2);
  assert.ok(SCREENING_TEMPLATES.length >= 5);
  assert.ok(SCREENING_TEMPLATES.every((t) => t.question_ar && t.question_en));
  const cars = sectorPanel('cars', 'SA', {});
  assert.ok(cars.checklist.length >= 8);
  assert.equal(cars.declared_history.officially_verified, false);
});

const req = (path, body) => new Request(`https://api.shaary.net${path}`, {
  method: body === undefined ? 'GET' : 'POST',
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

test('routes: parse guest-usable, country conflict refused, sectors', async () => {
  const ok = await handleBuyingAgentRoute(
    req('/api/ai/buying-agent/parse?country_code=SA',
      { text: 'سيارة تحت 50 الف', country_code: 'SA' }),
    {}, new URL('https://api.shaary.net/api/ai/buying-agent/parse?country_code=SA'));
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.filters.max_price, 50000);
  assert.equal(body.disclosure.llm_used, false);

  const conflict = await handleBuyingAgentRoute(
    req('/api/ai/buying-agent/parse?country_code=SA',
      { text: 'سيارة', country_code: 'EG' }),
    {}, new URL('https://api.shaary.net/api/ai/buying-agent/parse?country_code=SA'));
  assert.equal(conflict.status, 409);

  const sector = await handleBuyingAgentRoute(
    req('/api/ai/buying-agent/sectors/realestate?country_code=SA'),
    {}, new URL('https://api.shaary.net/api/ai/buying-agent/sectors/realestate?country_code=SA'));
  assert.equal(sector.status, 200);
  assert.equal((await sector.json()).sa_regulated_blocked, true);

  const draft = await handleBuyingAgentRoute(
    req('/api/ai/buying-agent/draft-message?country_code=EG',
      { listing_title: 'شقة', sector: 'realestate' }),
    {}, new URL('https://api.shaary.net/api/ai/buying-agent/draft-message?country_code=EG'));
  assert.equal((await draft.json()).auto_send, false);

  const other = await handleBuyingAgentRoute(
    req('/api/listings'), {},
    new URL('https://api.shaary.net/api/listings'));
  assert.equal(other, null);
});
