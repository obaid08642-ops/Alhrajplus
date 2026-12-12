// Deterministic API mock for every /api/** call the SPA makes.
// Shapes mirror frontend/src usage (items/total listings, other/last_message
// chat, coins ledger, seller dashboard buckets). Override per-test via opts.
const now = new Date().toISOString();
const future = new Date(Date.now() + 48 * 3600e3).toISOString();

const USER = { id: 'u-e2e-1', name: 'مستخدم اختبار', email: 'e2e@example.com', phone: '512345678',
  country_code: 'SA', city: 'الرياض', role: 'user', is_admin: false, email_verified: true,
  phone_verified: true, avatar: null, referral_code: 'E2ECODE', created_at: now, language: 'ar' };
const SELLER = { id: 'u-e2e-2', name: 'بائع اختبار', email: 'seller@example.com', country_code: 'SA',
  city: 'الرياض', avatar: null, rating: 4.8, reviews_count: 12, created_at: now };

function listing(over = {}) {
  return { id: 'lst-e2e-1', title: 'سيارة اختبار E2E للبيع', description: 'وصف تفصيلي لإعلان الاختبار. حالة ممتازة.',
    price: 45000, currency: 'SAR', category: 'cars', category_name: 'سيارات', subcategory: null,
    city: 'الرياض', district: 'حي النرجس', country_code: 'SA', status: 'active', images: [], videos: [],
    image_count: 0, user_id: SELLER.id, seller: SELLER, seller_type: 'individual',
    created_at: now, updated_at: now, views: 123, favorites_count: 4, condition: 'used',
    custom_fields: {}, card_facts: [], phone: '512345678', ...over };
}
const LISTINGS = [listing(),
  listing({ id: 'lst-e2e-2', title: 'جوال اختبار E2E', price: 1200, category: 'electronics', category_name: 'إلكترونيات' }),
  listing({ id: 'lst-e2e-3', title: 'شقة اختبار E2E للإيجار', price: 2500, category: 'real-estate', category_name: 'عقارات' })];
const AUCTION = listing({ id: 'auc-e2e-1', title: 'مزاد اختبار E2E', price: 1000, is_auction: true,
  auction: { ends_at: future, current_bid: 1500, bid_count: 3 }, top_bid: { amount: 1500 }, bid_count: 3, ends_at: future });
const CATEGORIES = [
  { key: 'cars', name: 'سيارات', name_ar: 'سيارات', name_en: 'Cars', icon: 'car', subcategories: [{ key: 'sedan', name: 'سيدان', name_ar: 'سيدان' }] },
  { key: 'electronics', name: 'إلكترونيات', name_ar: 'إلكترونيات', name_en: 'Electronics', icon: 'phone', subcategories: [{ key: 'phones', name: 'جوالات', name_ar: 'جوالات' }] },
  { key: 'real-estate', name: 'عقارات', name_ar: 'عقارات', name_en: 'Real estate', icon: 'home', subcategories: [] },
  { key: 'jobs', name: 'وظائف', name_ar: 'وظائف', name_en: 'Jobs', icon: 'briefcase', subcategories: [] },
  { key: 'services', name: 'خدمات', name_ar: 'خدمات', name_en: 'Services', icon: 'wrench', subcategories: [] }];
const COUNTRIES = [{ code: 'SA', name: 'السعودية', name_ar: 'السعودية', currency: 'SAR', dial_code: '+966', phone_length: 9, cities: ['الرياض', 'جدة', 'الدمام'] },
  { code: 'EG', name: 'مصر', name_ar: 'مصر', currency: 'EGP', dial_code: '+20', phone_length: 10, cities: ['القاهرة', 'الجيزة'] }];
const CONVO = { id: 'u-e2e-1_u-e2e-2', other: SELLER, last_message: 'هل الإعلان متاح؟', last_ts: now, unread: 1, listing_id: 'lst-e2e-1' };
const MESSAGES = [{ id: 'm1', convo_id: CONVO.id, sender_id: SELLER.id, text: 'هل الإعلان متاح؟', ts: now, created_at: now }];

function bodyFor(method, p, opts, reqBody, query) {
  const auth = opts.auth;
  const J = (status, body) => ({ status, body });
  if (p === '/auth/me') return auth ? J(200, USER) : J(401, { detail: 'غير مسجل' });
  if (p === '/auth/me/stats') return J(200, { listings: 3, favorites: 2, offers: 1, views: 500 });
  if (p === '/auth/login') return reqBody?.password === 'wrong-pass'
    ? J(401, { detail: 'بيانات الدخول غير صحيحة' })
    : J(200, { user: USER, access_token: 'e2e-access', refresh_token: 'e2e-refresh' });
  if (p === '/auth/register') return J(200, { user: USER, access_token: 'e2e-access', refresh_token: 'e2e-refresh' });
  if (p === '/auth/refresh') return auth ? J(200, { access_token: 'e2e-access' }) : J(401, { detail: 'انتهت الجلسة' });
  if (p === '/auth/providers') return J(200, { google: true, apple: true, x: true, snapchat: true });
  if (p.startsWith('/auth/')) return J(200, { ok: true, sessions: [], status: 'ok' });
  if (p === '/meta/categories') return J(200, CATEGORIES);
  if (p === '/meta/countries') return J(200, COUNTRIES);
  if (p === '/meta/feature-flags') return J(200, { flags: { kyc_identity_verification: !!opts.kycEnabled }, features: {} });
  if (p === '/meta/client-contract') return J(200, { version: '2026.08.19.1', min_version: '1.0.0' });
  if (p.startsWith('/meta/')) return J(200, {});
  if (p === '/geo/detect-country' || p === '/locations/detect-country') return J(200, { country_code: 'SA', code: 'SA' });
  if (p.startsWith('/locations/')) return J(200, { items: [], children: [], path: [] });
  if (p === '/listings/stories') return J(200, { items: [{ id: 'story-1', user: SELLER, listing: LISTINGS[0], media_url: '', created_at: now }] });
  if (p === '/listings/short-videos') return J(200, { items: [], total: 0 });
  if (p === '/listings/map/nearby') return J(200, { items: LISTINGS, total: LISTINGS.length });
  if (p === '/listings/me/mine' || p === '/listings/reconfirm-due') return J(200, { items: LISTINGS, total: LISTINGS.length });
  if (/^\/listings\/[^/]+\/similar$/.test(p)) return J(200, { items: LISTINGS.slice(1), total: 2 });
  if (/^\/listings\/[^/]+\/comments$/.test(p)) return method === 'POST'
    ? J(200, { id: 'c-new', text: reqBody?.text || '', user: USER, created_at: now })
    : J(200, { items: [{ id: 'c1', text: 'تعليق اختبار', user: SELLER, created_at: now }], total: 1 });
  if (/^\/listings\/[^/]+$/.test(p) && method === 'GET') {
    const id = p.split('/')[2];
    const found = [...LISTINGS, AUCTION].find((l) => l.id === id);
    return found ? J(200, found) : J(404, { detail: 'الإعلان غير موجود' });
  }
  if (p === '/listings' && method === 'GET') return J(200, { items: LISTINGS, total: LISTINGS.length, page: 1 });
  if (p === '/listings/discovery-preview') return J(200, { ok: true, score: 80, tips: [] });
  if (p === '/listings/suggest-price' || p === '/valuation') return J(200, { suggested_price: 44000, min: 40000, max: 48000 });
  if (p === '/listings/quality-score' || p === '/listings/risk-preview') return J(200, { score: 85, warnings: [] });
  if (p.startsWith('/listings')) return J(200, { ok: true, id: 'lst-e2e-new', listing: LISTINGS[0], items: LISTINGS, total: LISTINGS.length });
  if (p === '/auctions/active') return J(200, { items: [AUCTION], total: 1 });
  if (/^\/auctions\/[^/]+\/bids$/.test(p)) return J(200, [{ id: 'b1', amount: 1500, bidder: SELLER, created_at: now }]);
  if (/^\/auctions\/[^/]+\/bid$/.test(p)) return Number(reqBody?.amount) > 1500
    ? J(200, { ok: true, amount: Number(reqBody.amount), current_bid: Number(reqBody.amount) })
    : J(400, { detail: 'المزايدة يجب أن تتجاوز السعر الحالي' });
  if (p === '/deals/today') return J(200, { items: LISTINGS, total: LISTINGS.length });
  if (p === '/chat/conversations') return J(200, [CONVO]);
  if (/^\/chat\/messages\//.test(p)) return J(200, MESSAGES);
  if (p === '/chat/send') return J(200, { id: 'm-new-' + Date.now(), convo_id: CONVO.id, sender_id: USER.id, text: reqBody?.text || '', ts: new Date().toISOString(), created_at: new Date().toISOString() });
  if (p.startsWith('/chat/')) return J(200, { ok: true, online: true, items: [] });
  if (p === '/coins/me') return J(200, { balance: 250, level: 2, welcome_claimed: false, expiry_days: 90,
    monthly_earned: 40, monthly_earn_cap: 500, concurrent_featured_current: 0, concurrent_featured_limit: 2,
    ledger: [{ id: 'tx1', amount: 50, type: 'publish', purpose: 'publish', created_at: now, balance_after: 250 }] });
  if (p === '/coins/ledger') return J(200, [{ id: 'tx1', amount: 50, type: 'publish', purpose: 'publish', created_at: now }]);
  if (p === '/coins/claim-welcome-bonus') return J(200, { ok: true, amount: 100, balance: 350 });
  if (p === '/economy/config') return J(200, { monthly_earn_cap: 500, coins_expiry_days: 90, boost_products: [] });
  if (p === '/seller/dashboard') return J(200, { listings: { total: 3, active: 2, pending: 1, views_active: 300, views_total: 500,
      favorites_active: 4, quality: { average: 82, scored: 3, unscored: 0 } },
    offers: { actionable: 1, pending: 1 }, chats: { unread: 1, conversations: 2 },
    coins: { balance: 250, level: 2, featured_active: 0, featured_limit: 2 },
    reports_on_my_listings: { open: 0 }, action_lists: { expiring: [], rejected: [], reconfirm: [] } });
  if (/^\/sellers\/[^/]+\/trust$/.test(p)) return J(200, { score: 90, badge: 'موثوق', level: 'high' });
  if (/^\/sellers\/[^/]+\/response-time$/.test(p)) return J(200, { avg_minutes: 30, label: 'يرد خلال ساعة' });
  if (/^\/sellers\/[^/]+\/follow-status$/.test(p)) return J(200, { following: false });
  // Task D: public seller profile (verified, NO phone/email) + paged ads.
  if (/^\/sellers\/[^/]+\/listings$/.test(p)) {
    const all = Array.from({ length: 25 }, (_, i) => listing({ id: `lst-seller-${i + 1}`, title: `إعلان بائع ${i + 1}` }));
    const skip = Number(query?.get('skip') || 0); const limit = Number(query?.get('limit') || 20);
    return J(200, { items: all.slice(skip, skip + limit), total: all.length, country_code: 'SA' });
  }
  if (/^\/sellers\/[^/]+$/.test(p)) return J(200, { id: SELLER.id, name: SELLER.name,
    country_code: 'SA', city: 'الرياض', verified: true, followers: 7,
    rating_avg: 4.8, rating_count: 12, created_at: '2023-05-01T00:00:00Z',
    bio: 'بائع اختبار', verification: { tier: 'identity', identity_verified: true, levels: [] } });
  if (/^\/sellers\//.test(p)) return J(200, { ...SELLER, listings: LISTINGS, items: LISTINGS, total: LISTINGS.length });
  if (/^\/favorites\/[^/]+\/check$/.test(p)) return J(200, { favorited: false, is_favorite: false });
  if (p.startsWith('/favorites')) return method === 'POST' ? J(200, { favorited: true }) : J(200, { items: LISTINGS, total: LISTINGS.length });
  if (p === '/referral/me') return J(200, { code: 'E2ECODE', invited: 2, qualified: 1, coins_earned: 50 });
  if (p === '/users/me/listing-drafts') return J(200, { drafts: [] });
  if (p === '/users/me/kyc') {
    if (method === 'POST') return opts.kycEnabled
      ? J(201, { enabled: true, status: 'pending', badge_active: false, document_number_masked: '•••67', consent_version: 'kyc-consent-v1', document_types: ['national_id', 'iqama', 'passport'] })
      : J(403, { detail: 'kyc_feature_disabled' });
    if (method === 'DELETE') return J(200, { enabled: !!opts.kycEnabled, status: 'withdrawn', badge_active: false, consent_version: 'kyc-consent-v1', document_types: ['national_id', 'iqama', 'passport'] });
    return J(200, { enabled: !!opts.kycEnabled, status: 'none', badge_active: false,
      consent_version: 'kyc-consent-v1', document_types: ['national_id', 'iqama', 'passport'] });
  }
  if (p === '/users/me/verification') return J(200, { status: 'verified', phone_verified: true, email_verified: true });
  if (p.startsWith('/users/me')) return J(200, { ...USER, ok: true, items: [], drafts: [] });
  if (p === '/notifications' || p.startsWith('/notifications')) return J(200, { items: [{ id: 'n1', title: 'إشعار اختبار', body: 'نص الإشعار', read: false, created_at: now }], unread: 1, total: 1 });
  if (p === '/ads') return J(200, []);
  if (p.startsWith('/ai/')) return J(200, { ok: true, category: 'cars', title: 'عنوان مقترح', description: 'وصف مقترح', suggestions: [] });
  if (p.startsWith('/admin/')) return J(200, { ok: true, items: [], total: 0, stats: {}, overview: {} });
  if (method !== 'GET') return J(200, { ok: true, id: 'e2e-new', items: [], total: 0 });
  // Generic list-ish GET: safe for collection pages.
  return J(200, { items: [], total: 0, ok: true });
}

/** Install mocks. opts: {auth:boolean}. No-op when E2E_MOCK_API=0 (real env). */
async function installMockApi(page, opts = {}) {
  if (process.env.E2E_MOCK_API === '0') return;
  await page.addInitScript(() => {
    try { sessionStorage.setItem('hp_splash_shown', '1'); localStorage.setItem('hp_lang', 'ar'); localStorage.setItem('hp_country', 'SA'); } catch (_) {}
  });
  // Block third-party noise (fonts/analytics/maps tiles) — deterministic + offline.
  await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, (r) => r.abort());
  await page.route('**/api/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^\/api/, '') || '/';
    let reqBody = null;
    try { reqBody = req.postDataJSON(); } catch (_) {}
    const { status, body } = bodyFor(req.method(), p, opts, reqBody, url.searchParams);
    await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  });
  // Chat/auction live sockets: accept and stay silent (REST fallback covers UI).
  if (page.routeWebSocket) {
    await page.routeWebSocket(/.*/, (ws) => { ws.onMessage(() => {}); });
  }
}

/** Goto + wait for React to paint something meaningful (not splash/blank). */
async function gotoReady(page, path) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(path, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => (document.body?.innerText || '').trim().length > 10, null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(300);
  return errors;
}
module.exports = { installMockApi, gotoReady, USER, SELLER, LISTINGS, AUCTION, CATEGORIES };
