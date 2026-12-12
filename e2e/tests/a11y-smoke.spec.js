// Cheap accessibility/robustness smoke on key pages (no paid tooling):
// html lang/dir, image alt, labelled inputs, no horizontal overflow.
const { test, expect } = require('@playwright/test');
const { installMockApi, gotoReady } = require('../helpers/mockApi');
const PAGES = ['/', '/login', '/register', '/search', '/listing/lst-e2e-1', '/auctions', '/wallet', '/profile'];
for (const path of PAGES) {
  test(`a11y smoke ${path}`, async ({ page }) => {
    await installMockApi(page, { auth: true });
    await gotoReady(page, path);
    const audit = await page.evaluate(() => {
      const imgs = [...document.images].filter((i) => i.offsetParent !== null);
      const inputs = [...document.querySelectorAll('input,textarea,select')].filter((i) => i.offsetParent !== null && i.type !== 'hidden');
      return {
        lang: document.documentElement.lang, dir: document.documentElement.dir,
        imgsNoAlt: imgs.filter((i) => !i.hasAttribute('alt')).length,
        inputsNoLabel: inputs.filter((i) => !(i.getAttribute('aria-label') || i.getAttribute('placeholder') || i.id && document.querySelector(`label[for="${i.id}"]`))).length,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
    test.info().annotations.push({ type: 'a11y', description: JSON.stringify(audit) });
    expect(audit.lang, 'html lang').toBeTruthy();
    expect(audit.imgsNoAlt, 'visible images without alt').toBe(0);
    expect(audit.inputsNoLabel, 'visible inputs without label/placeholder').toBe(0);
    expect(audit.overflow, 'horizontal overflow px').toBeLessThanOrEqual(1);
  });
}
