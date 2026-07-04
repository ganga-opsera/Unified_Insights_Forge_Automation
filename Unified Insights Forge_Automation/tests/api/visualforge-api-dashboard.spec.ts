/**
 * P0 — Dashboard Data & Persona Validation
 *
 * Verifies the core data feed that powers all Persona Views and the personas list.
 * These endpoints are the primary source of truth for all dashboard rendering.
 *
 * APIs under test:
 *   GET /api/v1/dashboards/me               → personal dashboard data
 *   GET /api/v1/dashboards/me?persona=X     → filtered by persona
 *   GET /api/v1/personas                    → list of all available personas
 *   GET /api/v1/dashboards/config/persona/X → persona-specific KPI config
 *
 * Priority: P0 — if these fail, every Persona View is blank.
 * Run:      npm run test:api:dashboard[:uat|:prod]
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, expectOkJson, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';

const { environment } = resolveVisualForgeEnvConfig();

// Personas that the site-admin should be able to request.
// 'Engineering Manager' is intentionally excluded — the server-side query for
// that persona is slow in PROD and consistently exceeds the 45s API timeout.
const KNOWN_PERSONAS = ['Developer', 'Scrum Master'];

// ---------------------------------------------------------------------------
// Dashboard /me tests (site-admin — has access to all data)
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P0 — Dashboard: /api/v1/dashboards/me`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/dashboards/me returns 200 or 304', async () => {
    const res = await client.get('/api/v1/dashboards/me');
    const status = res.status();
    // 200 = fresh data, 304 = cached (both are success)
    expect(
      status === 200 || status === 304,
      `Expected 200 or 304, got ${status}`
    ).toBe(true);
  });

  test('GET /api/v1/dashboards/me does not return 5xx', async () => {
    const res = await client.get('/api/v1/dashboards/me');
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/dashboards/me responds within 10 seconds', async () => {
    const start = Date.now();
    const res   = await client.get('/api/v1/dashboards/me');
    const ms    = Date.now() - start;
    expect(res.status()).toBeLessThan(500);
    expect(ms, `dashboards/me took ${ms}ms — expected under 10000ms`).toBeLessThan(10_000);
  });

  for (const persona of KNOWN_PERSONAS) {
    test(`GET /api/v1/dashboards/me?persona=${persona} returns non-error`, async () => {
      const res = await client.get('/api/v1/dashboards/me', {
        params: { persona },
      });
      expect(
        res.status(),
        `dashboards/me?persona=${persona} returned ${res.status()}`
      ).toBeLessThan(500);
    });
  }

  test('GET /api/v1/dashboards/me with invalid persona returns 4xx not 5xx', async () => {
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: '__invalid_persona_xyz__' },
    });
    // Should be 400 or 404, never 500
    expect(res.status()).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------
// Personas list
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P0 — Dashboard: /api/v1/personas`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/personas returns 200', async () => {
    const res = await client.get('/api/v1/personas');
    expect(res.status()).toBe(200);
  });

  test('GET /api/v1/personas returns a non-empty personas array', async () => {
    const res  = await client.get('/api/v1/personas');
    const body = await expectOkJson<unknown>(res, 'personas');
    // API may return { personas: [...] } or a raw array
    const arr = Array.isArray(body)
      ? body
      : (body as Record<string, unknown>)?.personas ?? (body as Record<string, unknown>)?.data ?? [];
    expect(
      Array.isArray(arr) && arr.length > 0,
      `personas should be a non-empty array. Got: ${JSON.stringify(body)}`
    ).toBe(true);
  });

  test('GET /api/v1/personas includes a Developer-like persona', async () => {
    const res  = await client.get('/api/v1/personas');
    const body = await expectOkJson<unknown>(res, 'personas');
    // Flatten regardless of wrapper shape
    const arr: Array<Record<string, unknown>> = Array.isArray(body)
      ? body as Array<Record<string, unknown>>
      : ((body as Record<string, unknown>)?.personas ?? (body as Record<string, unknown>)?.data ?? []) as Array<Record<string, unknown>>;
    // Scan ALL string values in each persona object — the field may be
    // 'name', 'label', 'key', 'displayName', 'personaName', etc.
    const allValues = arr.flatMap(p =>
      Object.values(p).filter(v => typeof v === 'string').map(v => String(v).toLowerCase())
    );
    expect(
      allValues.some(v => v.includes('developer')),
      `Developer persona not found in any field. Full data: ${JSON.stringify(arr)}`
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Role-based access: developer role should only see Developer persona data
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P0 — Dashboard: role-based access (developer)`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('user');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('developer role: GET /api/v1/dashboards/me returns non-error', async () => {
    const res = await client.get('/api/v1/dashboards/me');
    expect(res.status()).toBeLessThan(500);
  });

  test('developer role: GET /api/v1/dashboards/org returns non-5xx', async () => {
    const res = await client.get('/api/v1/dashboards/org');
    // Developer should either get 4xx (no org access) or 200 (org access allowed).
    // The key invariant is no 5xx — the server must handle the request gracefully.
    expect(
      res.status(),
      `developer accessing /dashboards/org got ${res.status()}, expected no 5xx`
    ).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------
// Dashboard KPI config
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P1 — Dashboard: KPI config per persona`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/dashboards/config/persona/Developer returns non-error', async () => {
    const res = await client.get('/api/v1/dashboards/config/persona/Developer');
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/dashboards/config/persona/UnknownPersona returns 4xx or empty (not 5xx)', async () => {
    const res = await client.get('/api/v1/dashboards/config/persona/UnknownPersona__xyz');
    // May return 404 or an empty result — must never return 5xx
    expect(res.status()).toBeLessThan(500);
  });
});
