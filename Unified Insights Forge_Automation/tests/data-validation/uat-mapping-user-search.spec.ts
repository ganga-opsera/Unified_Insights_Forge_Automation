/**
 * UAT-28: Mapping Studio user search — exact email "ganga@opsera.io"
 *
 * Run:
 *   VISUAL_FORGE_ENV=test SKIP_ETL_PREREQUISITE=true npx playwright test tests/data-validation/uat-mapping-user-search.spec.ts --trace=off --project=data-validation
 */

import { test, expect } from '@playwright/test';
import { createApiClientForRole, type ApiClient } from '../utils/visualforge-api-client';

let client: ApiClient;

test.beforeAll(async () => {
  client = await createApiClientForRole('site-admin');
});

test.afterAll(async () => {
  await client?.cleanup();
});

test.describe('[TEST] Mapping Studio — User Search for ganga@opsera.io', () => {

  test('Search: exact email "ganga@opsera.io"', async () => {
    const res = await client.get('/api/v1/mapping/users/search', {
      params: { q: 'ganga@opsera.io' },
    });
    console.log(`[SEARCH] q=ganga@opsera.io → HTTP ${res.status()}`);
    const body = await res.json();
    console.log(`[SEARCH] Response:`, JSON.stringify(body, null, 2).slice(0, 2000));
  });

  test('Search: partial "ganga"', async () => {
    const res = await client.get('/api/v1/mapping/users/search', {
      params: { q: 'ganga' },
    });
    console.log(`[SEARCH] q=ganga → HTTP ${res.status()}`);
    const body = await res.json();
    console.log(`[SEARCH] Response:`, JSON.stringify(body, null, 2).slice(0, 2000));
  });

  test('Account users — list all and filter for ganga', async () => {
    const res = await client.get('/api/v1/mapping/users/account-users');
    console.log(`[ACCOUNT] account-users → HTTP ${res.status()}`);
    const body = await res.json() as Record<string, unknown>;
    const data = (body.data ?? body.users ?? body.results ?? body) as unknown[];
    console.log(`[ACCOUNT] Total users returned: ${Array.isArray(data) ? data.length : 'not array'}`);

    if (Array.isArray(data)) {
      const matches = data.filter((u: any) => {
        const str = JSON.stringify(u).toLowerCase();
        return str.includes('ganga');
      });
      console.log(`[ACCOUNT] Matching "ganga": ${matches.length}`);
      if (matches.length > 0) {
        console.log(`[ACCOUNT] Matches:`, JSON.stringify(matches, null, 2).slice(0, 1500));
      }
      // Show first 5 users as sample
      console.log(`[ACCOUNT] Sample (first 5):`, JSON.stringify(data.slice(0, 5), null, 2).slice(0, 1500));
    }
  });

  test('SCM users — list all and filter for ganga', async () => {
    const res = await client.get('/api/v1/mapping/users/scm-users');
    console.log(`[SCM] scm-users → HTTP ${res.status()}`);
    const body = await res.json() as Record<string, unknown>;
    const data = (body.data ?? body.users ?? body.results ?? body) as unknown[];
    console.log(`[SCM] Total SCM users returned: ${Array.isArray(data) ? data.length : 'not array'}`);

    if (Array.isArray(data)) {
      const matches = data.filter((u: any) => {
        const str = JSON.stringify(u).toLowerCase();
        return str.includes('ganga');
      });
      console.log(`[SCM] Matching "ganga": ${matches.length}`);
      if (matches.length > 0) {
        console.log(`[SCM] Matches:`, JSON.stringify(matches, null, 2).slice(0, 1500));
      }
      // Show first 5 users as sample
      console.log(`[SCM] Sample (first 5):`, JSON.stringify(data.slice(0, 5), null, 2).slice(0, 1500));
    }
  });

  test('LDAP directory — search for ganga', async () => {
    // Try the LDAP-specific search if available
    const res = await client.get('/api/v1/mapping/users/search', {
      params: { q: 'ganga', source: 'ldap' },
    });
    console.log(`[LDAP] search with source=ldap → HTTP ${res.status()}`);
    const body = await res.json();
    console.log(`[LDAP] Response:`, JSON.stringify(body, null, 2).slice(0, 2000));
  });

  test('User mapping filters — check existing mappings', async () => {
    // Check if user exists in contributor mappings
    const res = await client.post('/api/v1/mapping/user-mapping/filters', {});
    console.log(`[MAPPINGS] user-mapping/filters → HTTP ${res.status()}`);
    if (res.status() === 200) {
      const body = await res.json() as Record<string, unknown>;
      const data = (body.data ?? body.mappings ?? body) as unknown[];
      console.log(`[MAPPINGS] Total mappings: ${Array.isArray(data) ? data.length : 'not array'}`);
      if (Array.isArray(data)) {
        const gangaMappings = data.filter((m: any) => {
          const str = JSON.stringify(m).toLowerCase();
          return str.includes('ganga');
        });
        console.log(`[MAPPINGS] Ganga-related mappings: ${gangaMappings.length}`);
        if (gangaMappings.length > 0) {
          console.log(`[MAPPINGS] Matches:`, JSON.stringify(gangaMappings, null, 2).slice(0, 1500));
        }
      }
    }
  });
});
