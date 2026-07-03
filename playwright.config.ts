// override: true ensures .env values win over any shell-exported env vars
import dotenv from 'dotenv';
dotenv.config({ override: true });
import { defineConfig, devices } from '@playwright/test';
import { resolveVisualForgeEnvConfig } from './tests/utils/visualforge-env';

const visualForgeEnv = resolveVisualForgeEnvConfig();

export default defineConfig({
  testDir: './tests',
  globalSetup:    './tests/global-setup',
  globalTeardown: './tests/global-teardown',
  // 3-minute default — most tests override to 180 s; gives headroom for slow UAT responses
  timeout: 180_000,
  expect: {
    timeout: 30_000
  },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  // Retry once locally too — UAT/TEST environments can be transiently slow
  retries: 1,
  workers: process.env.CI ? 1 : undefined,
  reporter: [
    ['html', { open: 'never' }],
    ['list'],
    ['json',  { outputFile: 'reports/results.json' }],
    ['junit', { outputFile: 'reports/junit.xml' }]
  ],
  use: {
    baseURL: visualForgeEnv.baseUrl,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    viewport: { width: 1280, height: 720 },
    ignoreHTTPSErrors: true,
    actionTimeout: 45_000,
    navigationTimeout: 60_000
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Each test already gets an isolated context (no shared cookies/storage).
        // --incognito ensures the Chrome process itself starts in private mode,
        // preventing any profile-level cache or extension interference.
        launchOptions: {
          args: ['--incognito']
        }
      }
    }
  ]
});
