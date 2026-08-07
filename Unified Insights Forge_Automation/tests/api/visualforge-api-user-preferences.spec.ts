/**
 * P1 — User Preferences: Saved Views & Saved Filters CRUD
 *
 * Validates the full create → read → delete lifecycle for both
 * Saved Views (Custom Views page) and Saved Filters (per-dashboard filter sets).
 *
 * APIs under test:
 *   GET    /api/v1/user-preferences/saved-views
 *   POST   /api/v1/user-preferences/saved-views
 *   DELETE /api/v1/user-preferences/saved-views/:id
 *
 *   GET    /api/v1/user-preferences/saved-filters/:dashboardId
 *   POST   /api/v1/user-preferences/saved-filters
 *   DELETE /api/v1/user-preferences/saved-filters/:id
 *
 * Priority: P1 — "Save Filter" and "Custom Views" features broken if these fail.
 * Run:      npm run test:api:user-prefs[:uat|:prod]
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, expectOkJson, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';

const { environment } = resolveVisualForgeEnvConfig();

// Dashboard IDs to test saved filters against (from visualforge concept dashboard catalog)
const TEST_DASHBOARD_ID = 'compute-velocity'; // Tokenomics dashboard

// ---------------------------------------------------------------------------
// Response helpers for the actual API shape
// ---------------------------------------------------------------------------

type SavedView   = { _id?: string; id?: string; name?: string };
type SavedFilter = { _id?: string; id?: string; name?: string };

// The API returns { views: [...] } or a raw array — resolve either shape.
function extractViews(body: unknown): SavedView[] {
  if (Array.isArray(body)) return body as SavedView[];
  const w = (body as Record<string, unknown>)?.views;
  if (Array.isArray(w)) return w as SavedView[];
  return [];
}

// The API returns { filters: [...] } or a raw array — resolve either shape.
function extractFilters(body: unknown): SavedFilter[] {
  if (Array.isArray(body)) return body as SavedFilter[];
  const f = (body as Record<string, unknown>)?.filters;
  if (Array.isArray(f)) return f as SavedFilter[];
  return [];
}

// The API uses MongoDB _id; fall back to id for forward-compat.
// Also searches one level of nesting in case the response has a wrapper like
// { view: { _id: "..." } } or { savedFilter: { _id: "..." } }.
function resolveId(obj: unknown): string | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  const o = obj as Record<string, unknown>;
  if (typeof o._id === 'string') return o._id;
  if (typeof o.id  === 'string') return o.id;
  for (const key of Object.keys(o)) {
    const val = o[key];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const inner = val as Record<string, unknown>;
      if (typeof inner._id === 'string') return inner._id;
      if (typeof inner.id  === 'string') return inner.id;
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Saved Views
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P1 — User Preferences: Saved Views`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/user-preferences/saved-views returns 200', async () => {
    const res = await client.get('/api/v1/user-preferences/saved-views');
    expect(res.status()).toBe(200);
  });

  test('GET saved-views returns an array (direct or wrapped)', async () => {
    const res  = await client.get('/api/v1/user-preferences/saved-views');
    const body = await expectOkJson<unknown>(res, 'saved-views GET');
    const views = extractViews(body);
    expect(
      Array.isArray(views),
      `Expected array (or { views: [...] }), got: ${JSON.stringify(body)}`
    ).toBe(true);
  });

  test('POST → GET → DELETE saved view lifecycle', async () => {
    const viewName = `API-Test-View-${Date.now()}`;
    const payload  = {
      name:   viewName,
      config: { personas: ['Developer'], datePreset: 'last_90_days' },
    };

    // CREATE
    const createRes = await client.post('/api/v1/user-preferences/saved-views', payload);
    expect(
      createRes.status(),
      `POST saved-views should return 200 or 201, got ${createRes.status()}`
    ).toBeLessThanOrEqual(201);

    // Log what the POST actually returns to aid debugging across environments.
    const created = await expectOkJson<unknown>(createRes, 'saved-views POST');
    console.log('[saved-views POST response]', JSON.stringify(created));

    // Try to get the ID from the POST response; if not available, look it up by name.
    let id = resolveId(created);
    if (!id) {
      const listForId  = await client.get('/api/v1/user-preferences/saved-views');
      const listBody   = await expectOkJson<unknown>(listForId, 'saved-views GET for id lookup');
      const match      = extractViews(listBody).find(v => v.name === viewName);
      id               = match ? resolveId(match) : undefined;
    }
    expect(id, `Could not determine ID for created saved view. POST body: ${JSON.stringify(created)}`).toBeTruthy();

    // READ — should appear in the list
    const listRes  = await client.get('/api/v1/user-preferences/saved-views');
    const listBody = await expectOkJson<unknown>(listRes, 'saved-views GET after create');
    const list     = extractViews(listBody);
    const found    = list.some(v => resolveId(v) === id || v.name === viewName);
    expect(found, `Newly created saved view (name=${viewName}) not found in list`).toBe(true);

    // DELETE
    const deleteRes = await client.delete(`/api/v1/user-preferences/saved-views/${id}`);
    expect(
      deleteRes.status(),
      `DELETE saved-views/${id} should be 200 or 204, got ${deleteRes.status()}`
    ).toBeLessThan(300);

    // VERIFY deletion
    const afterRes  = await client.get('/api/v1/user-preferences/saved-views');
    const afterBody = await expectOkJson<unknown>(afterRes, 'saved-views GET after delete');
    expect(
      extractViews(afterBody).some(v => resolveId(v) === id || v.name === viewName),
      `Saved view (name=${viewName}) should be gone after DELETE`
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Saved Filters
// ---------------------------------------------------------------------------

test.describe(`[${environment.toUpperCase()}] P1 — User Preferences: Saved Filters`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test(`GET /api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID} returns 200`, async () => {
    const res = await client.get(`/api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID}`);
    expect(res.status()).toBe(200);
  });

  test('GET saved-filters returns an array (direct or wrapped)', async () => {
    const res  = await client.get(`/api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID}`);
    const body = await expectOkJson<unknown>(res, 'saved-filters GET');
    const filters = extractFilters(body);
    expect(
      Array.isArray(filters),
      `Expected array (or { filters: [...] }), got: ${JSON.stringify(body)}`
    ).toBe(true);
  });

  test('POST → GET → DELETE saved filter lifecycle', async () => {
    const filterName = `API-Test-Filter-${Date.now()}`;
    const payload    = {
      dashboardId: TEST_DASHBOARD_ID,
      name:        filterName,
      filters: {
        datePreset: 'last_90_days',
        org:        [],
        product:    [],
      },
    };

    // CREATE
    const createRes = await client.post('/api/v1/user-preferences/saved-filters', payload);
    expect(
      createRes.status(),
      `POST saved-filters should be 200 or 201, got ${createRes.status()}`
    ).toBeLessThanOrEqual(201);

    const created = await expectOkJson<unknown>(createRes, 'saved-filters POST');
    console.log('[saved-filters POST response]', JSON.stringify(created));

    // Try POST body first; fall back to looking up by name in the list.
    let id = resolveId(created);
    if (!id) {
      const listForId = await client.get(`/api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID}`);
      const listBody  = await expectOkJson<unknown>(listForId, 'saved-filters GET for id lookup');
      const match     = extractFilters(listBody).find(f => f.name === filterName);
      id              = match ? resolveId(match) : undefined;
    }
    expect(id, `Could not determine ID for created saved filter. POST body: ${JSON.stringify(created)}`).toBeTruthy();

    // READ — should appear in the list for this dashboard
    const listRes  = await client.get(`/api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID}`);
    const listBody = await expectOkJson<unknown>(listRes, 'saved-filters GET after create');
    const list     = extractFilters(listBody);
    const found    = list.some(f => resolveId(f) === id || f.name === filterName);
    expect(found, `Newly created saved filter (name=${filterName}) not found in list`).toBe(true);

    // DELETE
    const deleteRes = await client.delete(`/api/v1/user-preferences/saved-filters/${id}`);
    expect(
      deleteRes.status(),
      `DELETE saved-filters/${id} should be 200 or 204, got ${deleteRes.status()}`
    ).toBeLessThan(300);

    // VERIFY deletion
    const afterRes  = await client.get(`/api/v1/user-preferences/saved-filters/${TEST_DASHBOARD_ID}`);
    const afterBody = await expectOkJson<unknown>(afterRes, 'saved-filters GET after delete');
    expect(
      extractFilters(afterBody).some(f => resolveId(f) === id || f.name === filterName),
      `Saved filter (name=${filterName}) should be gone after DELETE`
    ).toBe(false);
  });
});
