// Playwright E2E — Alhrajplus web. Free/open-source only.
// Default: serves ../frontend/build locally and mocks /api/** (deterministic,
// offline, no backend/Mongo needed). Point at a real env with:
//   E2E_BASE_URL=https://staging.example E2E_MOCK_API=0 npx playwright test
const { defineConfig, devices } = require('@playwright/test');
const baseURL = process.env.E2E_BASE_URL || 'http://127.0.0.1:4173';
const useServer = !process.env.E2E_BASE_URL;
module.exports = defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: [['list'], ['html', { open: 'never' }], ['json', { outputFile: 'test-results/results.json' }]],
  use: {
    baseURL,
    locale: 'ar-SA',
    timezoneId: 'Asia/Riyadh',
    screenshot: 'only-on-failure',   // PNG per failure in test-results/
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects: [
    { name: 'desktop-chromium', testIgnore: /mobile-web\.spec\.js/, use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] }, testMatch: /mobile-web\.spec\.js/ },
  ],
  ...(useServer ? { webServer: { command: 'node serve.js 4173', url: baseURL, reuseExistingServer: !process.env.CI, timeout: 30_000 } } : {}),
});
