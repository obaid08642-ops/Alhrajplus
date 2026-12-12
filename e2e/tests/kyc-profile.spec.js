// Task D: public seller profile (guest) + KYC badge panel gating.
// Mocked API only — no document ever leaves the machine; the file
// payload is a synthetic in-memory JPEG-magic buffer.
const { test, expect } = require('@playwright/test');
const { installMockApi, gotoReady } = require('../helpers/mockApi');

test.describe('public seller profile', () => {
  test('guest sees verified badge, other ads paginate, no phone/email leak', async ({ page }) => {
    await installMockApi(page, { auth: false });
    await gotoReady(page, '/seller/u-e2e-2');
    await expect(page.getByTestId('seller-storefront-page')).toBeVisible();
    await expect(page.getByTestId('seller-verified-badge')).toBeVisible();
    await expect(page.locator('body')).toContainText('عضو منذ');
    await expect(page.locator('body')).toContainText('2023');
    // First page 20 of 25, load-more reveals the rest.
    await expect(page.locator('body')).toContainText('إعلان بائع 20');
    await page.getByTestId('seller-listings-more').click();
    await expect(page.locator('body')).toContainText('إعلان بائع 25');
    // Privacy: seller contact details never render on the public profile.
    const text = await page.locator('body').innerText();
    expect(text).not.toContain('seller@example.com');
    expect(text).not.toContain('512345678');
  });
});

test.describe('KYC panel gating', () => {
  test('flag OFF: no KYC panel on profile', async ({ page }) => {
    await installMockApi(page, { auth: true, kycEnabled: false });
    await gotoReady(page, '/profile');
    await expect(page.getByTestId('profile-verification-card')).toBeVisible();
    await expect(page.getByTestId('kyc-panel')).toHaveCount(0);
  });

  test('flag ON: consent-gated submit reaches pending', async ({ page }) => {
    await installMockApi(page, { auth: true, kycEnabled: true });
    await gotoReady(page, '/profile');
    await expect(page.getByTestId('kyc-panel')).toBeVisible();
    await page.getByTestId('kyc-doc-number').fill('1234567890');
    await page.getByTestId('kyc-front').setInputFiles({
      name: 'id.jpg', mimeType: 'image/jpeg',
      buffer: Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(2000)]),
    });
    // Submit stays disabled until explicit consent is ticked.
    await expect(page.getByTestId('kyc-submit')).toBeDisabled();
    await page.getByTestId('kyc-consent').check();
    await expect(page.getByTestId('kyc-submit')).toBeEnabled();
    await page.getByTestId('kyc-submit').click();
    await expect(page.getByTestId('kyc-status')).toContainText('بانتظار المراجعة');
  });
});

test.describe('notifications basics', () => {
  test('signed-in notifications page lists items', async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, '/notifications');
    await expect(page.locator('body')).toContainText('إشعار اختبار');
  });
});
