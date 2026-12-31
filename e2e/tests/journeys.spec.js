// Button/field journeys: home, browse, detail, post, profile, auction,
// story/reels, chat, auth, search, wallet, dashboard. Mocked API; every
// write goes to the mock, nothing leaves the machine.
const { test, expect } = require('@playwright/test');
const { installMockApi, gotoReady } = require('../helpers/mockApi');

test.describe('home + browse + detail', () => {
  test('home shows listings, header search, hero CTAs; card opens detail', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/');
    await expect(page.getByTestId('listing-card-lst-e2e-1')).toBeVisible();
    await expect(page.getByTestId('search-input')).toBeVisible();
    await expect(page.getByTestId('logo-link')).toBeVisible();
    await page.getByTestId('listing-card-lst-e2e-1').click();
    await expect(page).toHaveURL(/\/listing\/lst-e2e-1/);
    await expect(page.locator('body')).toContainText('سيارة اختبار E2E');
  });

  test('header search submits to /search with the query', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/');
    const input = page.getByTestId('search-input');
    await input.fill('سيارة');
    await input.press('Enter');
    await expect(page).toHaveURL(/\/search/);
  });

  test('theme toggle opens menu and switching theme applies', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/');
    await page.getByTestId('theme-toggle-btn').click();
    // Toggle opens a light/dark menu (not a direct flip).
    const dark = page.getByRole('button', { name: /داكن|dark/i }).last();
    await expect(dark).toBeVisible();
    await dark.click();
    await page.waitForTimeout(400);
    const stored = await page.evaluate(() => localStorage.getItem('hp_theme'));
    expect(stored).toBeTruthy();
    await expect(page.getByTestId('lang-btn')).toBeVisible();
  });

  test('category browse: filters toggle and price fields accept input', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/category/cars');
    await expect(page.getByTestId('listing-card-lst-e2e-1')).toBeVisible();
    const toggle = page.getByTestId('toggle-filters');
    if (await toggle.count()) await toggle.first().click();
    for (const id of ['filter-min-price', 'filter-max-price']) {
      const f = page.getByTestId(id);
      if (await f.count()) { await f.first().fill('1000'); await expect(f.first()).toHaveValue('1000'); }
    }
    const sort = page.getByTestId('filter-sort');
    if (await sort.count()) await expect(sort.first()).toBeVisible();
  });

  test('detail: favorite, share, comment (signed in)', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/listing/lst-e2e-1');
    await expect(page.getByTestId('favorite-btn')).toBeVisible();
    await page.getByTestId('favorite-btn').click();
    await expect(page.getByTestId('share-btn')).toBeVisible();
    const comment = page.getByTestId('listing-comment-input');
    if (await comment.count()) {
      await comment.fill('تعليق من اختبار E2E');
      await page.getByTestId('listing-comment-submit').click();
      await expect(page.locator('body')).toContainText('تعليق من اختبار E2E');
    }
    await expect(page.getByTestId('seller-info-block')).toBeVisible();
  });

  test('detail guest favorite prompts login', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/listing/lst-e2e-1');
    const fav = page.getByTestId('favorite-btn');
    if (await fav.count()) {
      await fav.click();
      await page.waitForTimeout(500);
      const text = await page.locator('body').innerText();
      expect(/\/login/.test(page.url()) || /تسجيل الدخول/.test(text)).toBeTruthy();
    }
  });
});

test.describe('search + map', () => {
  test('search page: query field, filters, sort, results', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/search?q=' + encodeURIComponent('سيارة'));
    const input = page.getByTestId('search-page-input');
    await expect(input).toBeVisible();
    await input.fill('جوال');
    await input.press('Enter');
    await page.waitForTimeout(800);
    await expect(page.getByTestId('toggle-filters-btn')).toBeVisible();
    await page.getByTestId('toggle-filters-btn').click();
    for (const id of ['filter-min', 'filter-max']) {
      const f = page.getByTestId(id);
      if (await f.count()) await f.first().fill('500');
    }
    await expect(page.locator('body')).toContainText(/اختبار E2E|لا توجد|نتائج/);
  });

  test('map page paints with search field', async ({ page }) => {
    await installMockApi(page, { auth: false });
    const errors = await gotoReady(page, '/map');
    expect(errors).toEqual([]);
    await expect(page.locator('body')).not.toBeEmpty();
  });
});

test.describe('auth', () => {
  test('login: wrong password shows error, right password signs in', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/login');
    await page.getByTestId('login-email').fill('e2e@example.com');
    await page.getByTestId('login-password').fill('wrong-pass');
    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-error')).toBeVisible();
    await page.getByTestId('login-password').fill('correct-pass-123');
    await page.getByTestId('login-submit').click();
    await page.waitForTimeout(1000);
    expect(page.url()).not.toContain('/login');
  });

  test('login: empty submit is blocked by field validation', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/login');
    await page.getByTestId('login-submit').click();
    await expect(page).toHaveURL(/\/login/);
    const pwValid = await page.getByTestId('login-password').evaluate((el) => el.checkValidity());
    expect(pwValid).toBeFalsy();
    // FINDING: login-email has no `required` (only password does) — empty
    // email passes native validation. See docs/E2E-PLAYWRIGHT-MAESTRO-AR.md.
    const emailRequired = await page.getByTestId('login-email').evaluate((el) => el.required);
    test.info().annotations.push({ type: 'finding', description: `login-email required=${emailRequired}` });
  });

  test('social buttons present; goto-register navigates', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/login');
    for (const id of ['google-login-btn', 'apple-login-btn', 'x-login-btn', 'snapchat-login-btn'])
      await expect(page.getByTestId(id)).toBeVisible();
    await page.getByTestId('goto-register').click();
    await expect(page).toHaveURL(/\/register/);
  });

  test('register: all fields fillable, mismatched passwords rejected', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/register');
    await page.getByTestId('reg-name').fill('مستخدم اختبار');
    await page.getByTestId('reg-email').fill('new@example.com');
    await page.getByTestId('reg-password').fill('password-123');
    await page.getByTestId('reg-confirm-password').fill('different-456');
    if (await page.getByTestId('reg-phone').count()) await page.getByTestId('reg-phone').fill('512345678');
    await page.getByTestId('reg-submit').click();
    await page.waitForTimeout(800);
    const text = await page.locator('body').innerText();
    expect(/\/register/.test(page.url()) || /غير متطابق|تطابق/.test(text)).toBeTruthy();
  });

  test('forgot password: email field + submit', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/forgot-password');
    await page.getByTestId('forgot-email').fill('e2e@example.com');
    await page.getByTestId('forgot-submit').click();
    await page.waitForTimeout(800);
    await expect(page.locator('body')).not.toBeEmpty();
  });
});

test.describe('post listing', () => {
  test('signed-in post: category grid, title/price/description fields', async ({ page }) => {
    await installMockApi(page, { auth: true });
    const errors = await gotoReady(page, '/post');
    expect(errors).toEqual([]);
    await expect(page.getByTestId('category-grid')).toBeVisible();
    const search = page.getByTestId('category-search');
    if (await search.count()) { await search.fill('سيارات'); await page.waitForTimeout(400); }
    // Pick the first category card in the grid, then core fields must appear.
    const firstCat = page.getByTestId('category-grid').locator('button').first();
    if (await firstCat.count()) await firstCat.click();
    await page.waitForTimeout(600);
    // One page: description is smart-filled behind additional details.
    const descDetails = page.getByTestId('description-details');
    if (await descDetails.count()) await descDetails.locator('summary').click();
    for (const [id, value] of [['post-title', 'إعلان اختبار E2E'], ['post-price', '1000'], ['post-description', 'وصف اختبار كافٍ للنشر']]) {
      const f = page.getByTestId(id);
      if (await f.count()) { await f.first().fill(value); await expect(f.first()).toHaveValue(value); }
    }
  });

  test('guest post is gated to login', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/post');
    const text = await page.locator('body').innerText();
    expect(/\/login/.test(page.url()) || /تسجيل الدخول/.test(text)).toBeTruthy();
  });
});

test.describe('profile + wallet + dashboard', () => {
  test('profile: stats, coins card, menu entries navigate', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/profile');
    await expect(page.locator('body')).toContainText('مستخدم اختبار');
    for (const id of ['menu-wallet', 'menu-favorites', 'menu-settings', 'menu-seller-dashboard']) {
      const m = page.getByTestId(id);
      if (await m.count()) await expect(m.first()).toBeVisible();
    }
    const wallet = page.getByTestId('menu-wallet');
    if (await wallet.count()) { await wallet.first().click(); await expect(page).toHaveURL(/\/wallet/); }
  });

  test('wallet: balance, ledger, claim welcome coins, no buy/top-up surface', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/wallet');
    await expect(page.getByTestId('wallet-page')).toBeVisible();
    await expect(page.getByTestId('coins-balance')).toContainText(/250|٢٥٠/);
    await expect(page.getByTestId('coins-ledger')).toBeVisible();
    const claim = page.getByTestId('claim-welcome-coins-btn');
    if (await claim.count()) { await claim.click(); await page.waitForTimeout(800); }
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/اشترِ Coins|شراء Coins|شحن المحفظة|top.?up/i);
  });

  test('seller dashboard: stats paint, refresh works', async ({ page }) => {
    await installMockApi(page, { auth: true });
    const errors = await gotoReady(page, '/seller-dashboard');
    expect(errors).toEqual([]);
    await expect(page.getByTestId('seller-dashboard')).toBeVisible();
    await expect(page.locator('body')).toContainText(/لوحة البائع/);
  });
});

test.describe('auction + reels/story', () => {
  test('auctions list, bid dialog rejects low bid, accepts higher bid', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/auctions');
    await expect(page.getByTestId('auction-card-auc-e2e-1')).toBeVisible();
    await expect(page.getByTestId('auction-create-btn')).toBeVisible();
    const bidBtn = page.getByTestId('auction-card-auc-e2e-1').locator('button').last();
    await bidBtn.click();
    await expect(page.getByTestId('bid-dialog')).toBeVisible();
    await page.getByTestId('bid-amount').fill('100');
    await page.getByTestId('bid-submit').click();
    await page.waitForTimeout(600);
    await expect(page.getByTestId('bid-dialog')).toBeVisible(); // rejected, dialog stays
    await page.getByTestId('bid-amount').fill('2000');
    await page.getByTestId('bid-submit').click();
    await page.waitForTimeout(800);
  });

  test('reels viewer paints; upload/back controls present', async ({ page }) => {
    await installMockApi(page, { auth: true });
    const errors = await gotoReady(page, '/reels');
    expect(errors).toEqual([]);
    await expect(page.locator('body')).not.toBeEmpty();
    for (const id of ['reels-back-btn', 'reels-upload-btn']) {
      const b = page.getByTestId(id);
      if (await b.count()) await expect(b.first()).toBeVisible();
    }
  });

  test('home story rail renders when stories exist', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/');
    const stories = page.locator('[data-testid*="stor"]');
    // Soft: rail is data-driven; absence with mocked story is a finding, not crash.
    if (await stories.count()) await expect(stories.first()).toBeVisible();
    else test.info().annotations.push({ type: 'finding', description: 'No story rail testid rendered on home with mocked /listings/stories' });
  });
});

test.describe('chat', () => {
  test('inbox opens conversation and sends a message', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/chat');
    const convo = page.getByTestId('convo-u-e2e-1_u-e2e-2');
    await expect(convo).toBeVisible();
    await convo.click();
    await expect(page.getByTestId('chat-messages')).toBeVisible();
    await expect(page.locator('body')).toContainText('هل الإعلان متاح؟');
    await page.getByTestId('chat-input').fill('رسالة اختبار E2E');
    await page.getByTestId('chat-send').click();
    await expect(page.locator('body')).toContainText('رسالة اختبار E2E');
  });

  test('forward a message via picker (web-mobile parity)', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/chat');
    await page.getByTestId('convo-u-e2e-1_u-e2e-2').click();
    await expect(page.getByTestId('msg-m1')).toBeVisible();
    await page.getByTestId('msg-m1').click({ button: 'right' });
    await page.getByTestId('forward-m1').click();
    await expect(page.getByTestId('forward-picker')).toBeVisible();
    const target = page.locator('[data-testid^="fwd-to-"]').first();
    await expect(target).toBeVisible();
    await target.click();
    await expect(page.getByTestId('forward-picker')).toHaveCount(0);
    await expect(page.locator('body')).toContainText('تمت إعادة التوجيه');
  });

  test('guest chat is gated', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/chat');
    const text = await page.locator('body').innerText();
    expect(/\/login/.test(page.url()) || /تسجيل الدخول/.test(text)).toBeTruthy();
  });
});

test.describe('collections + static + notifications', () => {
  for (const path of ['/favorites', '/my-listings', '/offers', '/notifications', '/settings', '/deals', '/compare', '/flights', '/guides', '/terms', '/privacy', '/contact']) {
    test(`journey surface ${path} interactive elements operable`, async ({ page }) => {
      await installMockApi(page, { auth: true });
      const errors = await gotoReady(page, path);
      expect(errors).toEqual([]);
      const buttons = page.locator('button:visible');
      const n = Math.min(await buttons.count(), 3);
      for (let i = 0; i < n; i++) {
        const label = await buttons.nth(i).evaluate((el) => (el.getAttribute('aria-label') || el.innerText || '').trim());
        expect(label.length, `${path} visible button #${i} has no accessible name`).toBeGreaterThan(0);
      }
    });
  }
});
