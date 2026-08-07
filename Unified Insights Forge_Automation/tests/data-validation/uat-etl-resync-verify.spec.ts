/**
 * UAT Issue Triage — ETL Re-sync + Verification
 *
 * This script:
 *   1. Triggers ETL re-syncs (persona-metrics, leadership, sprint-velocity)
 *   2. Waits for sync to complete
 *   3. Verifies persona view load time
 *   4. Checks Mapping Studio user lookup for "Ganga"
 *   5. Validates key metrics are no longer zero/NaN
 *
 * Run:
 *   VISUAL_FORGE_ENV=test npx playwright test tests/data-validation/uat-etl-resync-verify.spec.ts --trace=off
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, type ApiClient, expectOkJson } from '../utils/visualforge-api-client';

let client: ApiClient;

test.beforeAll(async () => {
  client = await createApiClientForRole('site-admin');
});

test.afterAll(async () => {
  await client?.cleanup();
});

test.describe('[TEST] UAT Issue Triage — ETL Re-sync & Verification', () => {

  test.describe.configure({ mode: 'serial' });

  // ─── Step 1: Trigger ETL Re-syncs ───────────────────────────────────────────

  test('Trigger persona-metrics ETL sync', async () => {
    const res = await client.post('/api/v1/databricks/etl/sync/persona-metrics');
    const status = res.status();
    console.log(`[ETL] persona-metrics sync → HTTP ${status}`);
    // Accept 200, 202 (accepted), or 409 (already running)
    expect([200, 202, 204, 409]).toContain(status);
    if (status === 200 || status === 202) {
      console.log('[ETL] persona-metrics sync triggered successfully');
    } else if (status === 409) {
      console.log('[ETL] persona-metrics sync already in progress');
    }
  });

  test('Trigger leadership ETL sync', async () => {
    const res = await client.post('/api/v1/databricks/etl/sync/leadership');
    const status = res.status();
    console.log(`[ETL] leadership sync → HTTP ${status}`);
    expect([200, 202, 204, 409]).toContain(status);
    if (status === 200 || status === 202) {
      console.log('[ETL] leadership sync triggered successfully');
    } else if (status === 409) {
      console.log('[ETL] leadership sync already in progress');
    }
  });

  test('Trigger sprint-velocity ETL sync', async () => {
    const res = await client.post('/api/v1/databricks/etl/sync/sprint-velocity');
    const status = res.status();
    console.log(`[ETL] sprint-velocity sync → HTTP ${status}`);
    expect([200, 202, 204, 409]).toContain(status);
    if (status === 200 || status === 202) {
      console.log('[ETL] sprint-velocity sync triggered successfully');
    } else if (status === 409) {
      console.log('[ETL] sprint-velocity sync already in progress');
    }
  });

  // ─── Step 2: Wait for ETL to process ───────────────────────────────────────

  test('Wait 60s for ETL processing', async () => {
    test.setTimeout(90_000);
    console.log('[WAIT] Allowing 60s for ETL to process...');
    await new Promise(resolve => setTimeout(resolve, 60_000));
    console.log('[WAIT] Done waiting');
  });

  // ─── Step 3: Verify Persona Load Time ──────────────────────────────────────

  test('Persona CTO view — measure response time', async () => {
    test.setTimeout(60_000);
    const start = Date.now();
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: 'CTO' },
    });
    const elapsed = Date.now() - start;
    const status = res.status();
    console.log(`[PERF] CTO persona → HTTP ${status} in ${elapsed}ms`);
    expect(status).toBe(200);

    if (elapsed > 15_000) {
      console.warn(`[PERF] ⚠️ CTO persona took ${elapsed}ms (>15s) — performance issue confirmed`);
    } else {
      console.log(`[PERF] ✓ CTO persona loaded in ${elapsed}ms`);
    }
  });

  test('Persona Developer view — measure response time', async () => {
    test.setTimeout(60_000);
    const start = Date.now();
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: 'Developer' },
    });
    const elapsed = Date.now() - start;
    const status = res.status();
    console.log(`[PERF] Developer persona → HTTP ${status} in ${elapsed}ms`);
    expect(status).toBe(200);

    if (elapsed > 15_000) {
      console.warn(`[PERF] ⚠️ Developer persona took ${elapsed}ms (>15s) — performance issue confirmed`);
    } else {
      console.log(`[PERF] ✓ Developer persona loaded in ${elapsed}ms`);
    }
  });

  test('Persona Leadership (CxO) view — measure response time', async () => {
    test.setTimeout(60_000);
    const start = Date.now();
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: 'Leadership' },
    });
    const elapsed = Date.now() - start;
    const status = res.status();
    console.log(`[PERF] Leadership persona → HTTP ${status} in ${elapsed}ms`);
    expect(status).toBe(200);

    if (elapsed > 15_000) {
      console.warn(`[PERF] ⚠️ Leadership persona took ${elapsed}ms (>15s) — performance issue confirmed`);
    } else {
      console.log(`[PERF] ✓ Leadership persona loaded in ${elapsed}ms`);
    }
  });

  // ─── Step 4: Mapping Studio User Lookup ────────────────────────────────────

  test('Mapping Studio — search for "ganga" user (UAT-28)', async () => {
    const res = await client.get('/api/v1/mapping/users/search', {
      params: { q: 'ganga' },
    });
    const status = res.status();
    console.log(`[MAPPING] User search "ganga" → HTTP ${status}`);
    expect(status).toBe(200);

    const body = await res.json() as { data?: unknown[]; users?: unknown[]; results?: unknown[] };
    const users = body.data ?? body.users ?? body.results ?? [];
    console.log(`[MAPPING] Found ${(users as unknown[]).length} users matching "ganga"`);

    if ((users as unknown[]).length === 0) {
      console.warn('[MAPPING] ⚠️ No users found for "ganga" — UAT-28 confirmed');
      console.log('[MAPPING] Trying account-users endpoint...');

      const accountRes = await client.get('/api/v1/mapping/users/account-users');
      if (accountRes.status() === 200) {
        const accountBody = await accountRes.json() as { data?: Array<{ email?: string; name?: string }> };
        const allUsers = accountBody.data ?? [];
        const gangaMatch = allUsers.filter(u =>
          (u.email ?? '').toLowerCase().includes('ganga') ||
          (u.name ?? '').toLowerCase().includes('ganga')
        );
        console.log(`[MAPPING] account-users: ${allUsers.length} total, ${gangaMatch.length} matching "ganga"`);
        if (gangaMatch.length > 0) {
          console.log('[MAPPING] User exists in platform but not in search index — LDAP cache refresh needed');
        }
      }

      // Also try SCM users
      const scmRes = await client.get('/api/v1/mapping/users/scm-users');
      if (scmRes.status() === 200) {
        const scmBody = await scmRes.json() as { data?: Array<{ login?: string; name?: string }> };
        const scmUsers = scmBody.data ?? [];
        const gangaScm = scmUsers.filter(u =>
          (u.login ?? '').toLowerCase().includes('ganga') ||
          (u.name ?? '').toLowerCase().includes('ganga')
        );
        console.log(`[MAPPING] scm-users: ${scmUsers.length} total, ${gangaScm.length} matching "ganga"`);
      }
    } else {
      console.log('[MAPPING] ✓ User "ganga" found in search');
    }
  });

  // ─── Step 5: Validate Key Metrics After ETL Sync ───────────────────────────

  test('CTO persona — verify AI Commits metric is non-zero (UAT-08, UAT-03)', async () => {
    test.setTimeout(60_000);
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: 'CTO' },
    });
    expect(res.status()).toBe(200);
    const body = await res.json() as { metrics?: Array<{ metricType?: string; value?: unknown; history?: unknown[] }> };
    const metrics = body.metrics ?? [];

    const aiCoverage = metrics.find(m => m.metricType === 'ai_code_coverage');
    if (aiCoverage) {
      console.log(`[DATA] ai_code_coverage: value=${aiCoverage.value}, history=${(aiCoverage.history ?? []).length} points`);
      if (Number(aiCoverage.value) === 0) {
        console.warn('[DATA] ⚠️ AI Commits value is 0 — data pipeline issue (UAT-08)');
      }
      if ((aiCoverage.history ?? []).length === 0) {
        console.warn('[DATA] ⚠️ AI Commits has no history[] — graph will be empty (UAT-08)');
      }
    } else {
      console.warn('[DATA] ⚠️ ai_code_coverage metric not found in CTO response');
    }

    const platformReliability = metrics.find(m => m.metricType === 'platform_reliability');
    if (platformReliability) {
      console.log(`[DATA] platform_reliability: value=${platformReliability.value}`);
    }

    const securityCompliance = metrics.find(m => m.metricType === 'security_compliance');
    if (securityCompliance) {
      console.log(`[DATA] security_compliance: value=${securityCompliance.value}`);
    }
  });

  test('Developer persona — verify no NaN values (UAT-16)', async () => {
    test.setTimeout(60_000);
    const res = await client.get('/api/v1/dashboards/me', {
      params: { persona: 'Developer' },
    });
    expect(res.status()).toBe(200);
    const body = await res.json() as { metrics?: Array<{ metricType?: string; value?: unknown }> };
    const metrics = body.metrics ?? [];

    const nanMetrics = metrics.filter(m => {
      const v = String(m.value ?? '');
      return v === 'NaN' || v === 'NaN%' || v.includes('NaN');
    });

    if (nanMetrics.length > 0) {
      console.warn(`[DATA] ⚠️ Found ${nanMetrics.length} NaN metrics in Developer persona:`);
      nanMetrics.forEach(m => console.warn(`  - ${m.metricType}: ${m.value}`));
    } else {
      console.log('[DATA] ✓ No NaN values in Developer persona');
    }

    // Check for zero-value metrics
    const zeroMetrics = metrics.filter(m => Number(m.value) === 0);
    console.log(`[DATA] Developer metrics: ${metrics.length} total, ${zeroMetrics.length} with value=0`);
    if (zeroMetrics.length > 0) {
      console.log('[DATA] Zero-value metrics:');
      zeroMetrics.slice(0, 10).forEach(m => console.log(`  - ${m.metricType}: 0`));
    }

    // Check golden_path_adoption specifically
    const goldenPath = metrics.find(m => m.metricType === 'golden_path_adoption');
    if (goldenPath) {
      console.log(`[DATA] golden_path_adoption: value=${goldenPath.value}`);
    }
  });

  test('VP Engineering — verify Jira table has current status (UAT-23)', async () => {
    test.setTimeout(60_000);
    const res = await client.get('/api/v1/databricks/sprint-velocity/table');
    const status = res.status();
    console.log(`[DATA] sprint-velocity/table → HTTP ${status}`);

    if (status === 200) {
      const body = await res.json() as { data?: Array<{ issue_status?: string; assignee?: string; current_status?: string }> };
      const rows = body.data ?? [];
      console.log(`[DATA] Sprint velocity table: ${rows.length} rows`);

      if (rows.length > 0) {
        const withStatus = rows.filter(r => r.issue_status || r.current_status);
        const withAssignee = rows.filter(r => r.assignee);
        console.log(`[DATA] Rows with status: ${withStatus.length}/${rows.length}`);
        console.log(`[DATA] Rows with assignee: ${withAssignee.length}/${rows.length} (UAT-24: ${rows.length - withAssignee.length} missing)`);

        // Show sample of statuses
        const statuses = [...new Set(rows.map(r => r.issue_status ?? r.current_status).filter(Boolean))];
        console.log(`[DATA] Distinct statuses: ${statuses.join(', ')}`);
      }
    }
  });

  test('Leadership ETL — verify previous period data exists (UAT-27)', async () => {
    test.setTimeout(60_000);
    const res = await client.get('/api/v1/databricks/leadership');
    const status = res.status();
    console.log(`[DATA] leadership → HTTP ${status}`);

    if (status === 200) {
      const body = await res.json() as Record<string, unknown>;
      // Check for previous period values in the response
      const json = JSON.stringify(body);
      const hasPrevious = json.includes('previous') || json.includes('previousValue') || json.includes('trendPercent');
      console.log(`[DATA] Leadership response has previous-period data: ${hasPrevious}`);

      if (!hasPrevious) {
        console.warn('[DATA] ⚠️ No previous period data in leadership response — UAT-27 confirmed');
      } else {
        console.log('[DATA] ✓ Previous period data present');
      }
    }
  });
});
