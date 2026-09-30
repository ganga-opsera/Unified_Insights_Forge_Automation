// override: true ensures .env values win over any shell-exported env vars
import dotenv from 'dotenv';
dotenv.config();
import { defineConfig, devices } from '@playwright/test';
import { resolveVisualForgeEnvConfig } from './tests/utils/visualforge-env';

const visualForgeEnv = resolveVisualForgeEnvConfig();

// Determine if ETL should be triggered before data validation.
// ETL prerequisite runs for 'test' and 'uat' environments by default.
// Set SKIP_ETL_PREREQUISITE=true to bypass.
const env = (process.env.VISUAL_FORGE_ENV ?? 'test').toLowerCase();
const skipEtl = process.env.SKIP_ETL_PREREQUISITE === 'true';
const etlApplicableEnvs = ['test', 'uat', 'playground', 'prod'];
const shouldRunEtlFirst = etlApplicableEnvs.includes(env) && !skipEtl;

const sharedUse = {
  ...devices['Desktop Chrome'],
  launchOptions: {
    args: ['--incognito']
  }
};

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
    // ── ETL Prerequisite — runs ETL sync before data validation tests ───
    // Only created for environments where ETL is applicable.
    ...(shouldRunEtlFirst ? [{
      name: 'etl-prerequisite',
      testMatch: /visualforge-etl-validation\.spec\.ts/,
      timeout: 35 * 60_000,
      use: sharedUse,
    }] : []),

    // ── Data Validation — depends on ETL prerequisite ──────────────────
    // These tests validate Databricks → ETL → API data pipeline.
    // When ETL prerequisite is enabled, it runs first to ensure fresh data.
    {
      name: 'data-validation',
      testDir: './tests/data-validation',
      ...(shouldRunEtlFirst ? { dependencies: ['etl-prerequisite'] } : {}),
      use: sharedUse,
    },

    // ── API Tests — headless API validation across all spec files in tests/api ─
    {
      name: 'api',
      testDir: './tests/api',
      use: sharedUse,
    },

    // ── Default — all other tests (RBAC, tab nav, persona views, etc.) ──
    {
      name: 'chromium',
      testIgnore: [
        '**/data-validation/**',
        '**/api/**',
        ...(shouldRunEtlFirst ? ['**/visualforge-etl-validation.spec.ts'] : []),
      ],
      use: sharedUse,
    },
  ]
});
