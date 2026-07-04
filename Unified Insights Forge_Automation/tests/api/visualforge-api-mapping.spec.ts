/**
 * P1 — Mapping Studio & Filter Data Validation
 *
 * Validates the mapping/hierarchy endpoints that power:
 *   - The ORG, TEAM, APPLICATION filter chips on every dashboard
 *   - The Mapping Studio data grid and hierarchy tree
 *   - Filter popover values (tools, repos, branches)
 *
 * APIs under test:
 *   GET /api/v1/mapping/orgs
 *   GET /api/v1/mapping/teams
 *   GET /api/v1/mapping/groups/levels
 *   GET /api/v1/mapping/filters/values
 *   GET /api/v1/mapping/filters/tools
 *   GET /api/v1/mapping/users/search?q=
 *   GET /api/v1/mapping/copilot/languages
 *
 * Priority: P1 — filter bar is broken if these fail.
 * Run:      npm run test:api:mapping[:uat|:prod]
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';

const { environment } = resolveVisualForgeEnvConfig();

test.describe(`[${environment.toUpperCase()}] P1 — Mapping: orgs & teams`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/mapping/orgs returns 200', async () => {
    const res = await client.get('/api/v1/mapping/orgs');
    expect(res.status()).toBe(200);
  });

  test('GET /api/v1/mapping/orgs returns array body', async () => {
    const res  = await client.get('/api/v1/mapping/orgs');
    const body = await res.json().catch(() => null);
    expect(
      body !== null,
      '/api/v1/mapping/orgs returned non-JSON body'
    ).toBe(true);
    // Body is typically an array or { orgs: [] }
    const isArray = Array.isArray(body);
    const hasOrgs = typeof body === 'object' && 'orgs' in (body as object);
    expect(
      isArray || hasOrgs,
      `Expected array or {orgs:[]} but got: ${JSON.stringify(body).slice(0, 200)}`
    ).toBe(true);
  });

  test('GET /api/v1/mapping/teams returns 200', async () => {
    const res = await client.get('/api/v1/mapping/teams');
    expect(res.status()).toBe(200);
  });

  test('GET /api/v1/mapping/teams does not return 5xx', async () => {
    const res = await client.get('/api/v1/mapping/teams');
    expect(res.status()).toBeLessThan(500);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Mapping: hierarchy levels`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/mapping/groups/levels returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/groups/levels');
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/mapping/group-levels returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/group-levels');
    expect(res.status()).toBeLessThan(500);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Mapping: filter values`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/mapping/filters/values returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/filters/values');
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/mapping/filters/tools returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/filters/tools');
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/mapping/filters/identifiers returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/filters/identifiers');
    expect(res.status()).toBeLessThan(500);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Mapping: user search`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    client = await createApiClientForRole('site-admin');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('GET /api/v1/mapping/users/search with empty query returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/users/search', { params: { q: '' } });
    expect(res.status()).toBeLessThan(500);
  });

  test('GET /api/v1/mapping/users/account-users returns non-error', async () => {
    const res = await client.get('/api/v1/mapping/users/account-users');
    expect(res.status()).toBeLessThan(500);
  });
});

test.describe(`[${environment.toUpperCase()}] P1 — Mapping: access control`, () => {
  let client: ApiClient;

  test.beforeAll(async () => {
    // Developer role does not have Mapping Studio entitlement at the feature level
    // (they do have tool:mapping-studio but hierarchy write is admin-only)
    client = await createApiClientForRole('user');
  });

  test.afterAll(async () => {
    await client.cleanup();
  });

  test('developer role: GET /api/v1/mapping/orgs does not crash (read allowed)', async () => {
    const res = await client.get('/api/v1/mapping/orgs');
    // Developer can read filter data; should be 2xx or 403, never 500
    expect(res.status()).toBeLessThan(500);
  });
});
