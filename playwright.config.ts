import { defineConfig, devices } from '@playwright/test';

/**
 * Browser end-to-end suite.
 *
 * NOT executed in the development sandbox: Chromium cannot be downloaded there
 * (CDN blocked, and the system is missing libnss3/libnspr4). Run locally or in
 * CI with `npx playwright install chromium && npm run e2e`.
 */
export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false, // the two-context sync tests share one room server
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  timeout: 45_000,
  expect: { timeout: 8_000 },
  use: {
    baseURL: process.env.E2E_BASE_URL ?? 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    permissions: ['clipboard-read', 'clipboard-write'],
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    command: 'npm run build && PORT=8080 node server/index.ts',
    url: 'http://127.0.0.1:8080/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
