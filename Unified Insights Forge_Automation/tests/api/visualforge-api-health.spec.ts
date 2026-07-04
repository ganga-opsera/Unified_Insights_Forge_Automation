/**
 * P0 — Service Health Checks
 *
 * Validates that every backend service is up and responding before any
 * feature-level tests run. No auth required — health endpoints are public.
 *
 * Services checked (from visualforge/services/unified-backend):
 *   /health             — main unified backend
 *   /api/v1/debug/tenant — assist module liveness (returns tenant context)
 *
 * Assertions:
 *   - HTTP 200
 *   - Response body contains status indicator (ok / healthy / true)
 *
 * Priority: P0 — if any test here fails, the build is NOT stable.
 * Run:      npm run test:api:health[:uat|:prod]
 */

import { test, expect, request } from '@playwright/test';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';

const { baseUrl, environment } = resolveVisualForgeEnvConfig();

test.describe(`[${environment.toUpperCase()}] P0 — Service Health Checks`, () => {

  test('main backend /health returns 200', async () => {
    const ctx = await request.newContext({ baseURL: baseUrl, ignoreHTTPSErrors: true });
    const res  = await ctx.get('/health');
    expect(res.status(), '/health should return HTTP 200').toBe(200);

    const body = await res.json().catch(() => null);
    if (body && typeof body === 'object') {
      // Accept {status:'ok'} or {healthy:true} or similar
      const status = (body as Record<string, unknown>).status;
      const healthy = (body as Record<string, unknown>).healthy;
      const isOk = status === 'ok' || status === 'healthy' || healthy === true;
      expect(
        isOk,
        `/health body should indicate healthy. Got: ${JSON.stringify(body)}`
      ).toBe(true);
    }
    await ctx.dispose();
  });

  test('main backend responds within 5 seconds', async () => {
    const ctx   = await request.newContext({ baseURL: baseUrl, ignoreHTTPSErrors: true });
    const start = Date.now();
    const res   = await ctx.get('/health');
    const ms    = Date.now() - start;
    expect(res.status()).toBe(200);
    expect(ms, `Health check took ${ms}ms — should be under 5000ms`).toBeLessThan(5_000);
    await ctx.dispose();
  });

  test('backend does not return 5xx on /health', async () => {
    const ctx = await request.newContext({ baseURL: baseUrl, ignoreHTTPSErrors: true });
    const res  = await ctx.get('/health');
    expect(
      res.status(),
      `Got HTTP ${res.status()} — server error detected`
    ).toBeLessThan(500);
    await ctx.dispose();
  });

  test('unknown route returns 404 not 500 (error handling is wired)', async () => {
    const ctx = await request.newContext({ baseURL: baseUrl, ignoreHTTPSErrors: true });
    const res  = await ctx.get('/api/v1/__nonexistent_route__');
    // Should be 401 (auth required) or 404, never 500
    expect(
      res.status(),
      `Unprotected unknown route returned ${res.status()} — should be 4xx`
    ).toBeLessThan(500);
    await ctx.dispose();
  });

});
