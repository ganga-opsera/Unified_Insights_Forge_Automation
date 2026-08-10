/**
 * P1 — Notifications Validation
 *
 * Validates the notifications service that powers the notification bell,
 * email report scheduling, and KPI alert rules.
 *
 * APIs under test:
 *   GET  /api/v1/notifications/feed           → in-app notification feed
 *   GET  /api/v1/notifications/preferences    → email + alert config
 *   PUT  /api/v1/notifications/preferences    → update preferences
 *   GET  /api/v1/notifications/alert-rules    → per-KPI threshold rules
 *   GET  /api/v1/notifications/email-status   → email service health
 *
 * Priority: P1 — Notification bell, email reports, and alert rules broken if these fail.
 * Run:      npm run test:api:notifications[:uat|:prod]
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, expectOkJson, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';

const { environment } = resolveVisualForgeEnvConfig();

// Base path for notifications (mounted under /api/v1/notifications in app.js)
const BASE = '/api/v1/notifications';

test.describe(`[${environment.toUpperCase()}] P1 — Notifications: feed`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /notifications/feed returns 200', async () => {
    const res = await client.get(`${BASE}/feed`);
    expect(res.status()).toBe(200);
  });

  test('GET /notifications/feed returns an array or object', async () => {
    const res  = await client.get(`${BASE}/feed`);
    const body = await expectOkJson<unknown>(res, 'notifications/feed');
    expect(
      typeof body === 'object' && body !== null,
      `Expected object/array, got: ${JSON.stringify(body).slice(0, 200)}`
    ).toBe(true);
  });

  test('GET /notifications/feed responds within 5 seconds', async () => {
    const start = Date.now();
    const res   = await client.get(`${BASE}/feed`);
    const ms    = Date.now() - start;
    expect(res.status()).toBeLessThan(500);
    expect(ms).toBeLessThan(5_000);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Notifications: preferences`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /notifications/preferences returns 200', async () => {
    const res = await client.get(`${BASE}/preferences`);
    expect(res.status()).toBe(200);
  });

  test('GET /notifications/preferences returns an object', async () => {
    const res  = await client.get(`${BASE}/preferences`);
    const body = await expectOkJson<Record<string, unknown>>(res, 'notifications/preferences');
    expect(typeof body).toBe('object');
    expect(body).not.toBeNull();
  });

  test('PUT /notifications/preferences with same data returns non-error', async () => {
    // Read current prefs first
    const getRes  = await client.get(`${BASE}/preferences`);
    const current = await getRes.json().catch(() => ({}));

    // Write back unchanged — validates the PUT endpoint is functional
    const putRes = await client.put(`${BASE}/preferences`, current);
    expect(
      putRes.status(),
      `PUT preferences returned ${putRes.status()}`
    ).toBeLessThan(500);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Notifications: alert rules`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /notifications/alert-rules returns 200', async () => {
    const res = await client.get(`${BASE}/alert-rules`);
    expect(res.status()).toBe(200);
  });

  test('GET /notifications/alert-rules returns an array', async () => {
    const res  = await client.get(`${BASE}/alert-rules`);
    const body = await expectOkJson<unknown>(res, 'notifications/alert-rules');
    // Could be [] or { rules: [] }
    const isArray    = Array.isArray(body);
    const hasRules   = typeof body === 'object' && body !== null && 'rules' in (body as object);
    expect(isArray || hasRules, `Expected array or {rules:[]}, got: ${JSON.stringify(body).slice(0, 200)}`).toBe(true);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Notifications: email status`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /notifications/email-status returns non-error', async () => {
    const res = await client.get(`${BASE}/email-status`);
    expect(res.status()).toBeLessThan(500);
  });
});
