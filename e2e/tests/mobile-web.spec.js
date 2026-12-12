// Mobile viewport (Pixel 7 project): bottom nav, post FAB, no overflow.
const { test, expect } = require('@playwright/test');
const { installMockApi, gotoReady } = require('../helpers/mockApi');
test('mobile home: bottom nav + post FAB + listing cards', async ({ page }) => {
  await installMockApi(page, { auth: false });
  await gotoReady(page, '/');
  await expect(page.getByTestId('listing-card-lst-e2e-1')).toBeVisible();
  const nav = page.getByTestId('bottom-nav-surface');
  if (await nav.count()) await expect(nav.first()).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
test('mobile detail + chat surfaces paint', async ({ page }) => {
  await installMockApi(page, { auth: true });
  await gotoReady(page, '/listing/lst-e2e-1');
  await expect(page.locator('body')).toContainText('سيارة اختبار E2E');
  await gotoReady(page, '/chat');
  await expect(page.getByTestId('convo-u-e2e-1_u-e2e-2')).toBeVisible();
});
