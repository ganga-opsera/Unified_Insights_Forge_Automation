/**
 * RBAC – Admin Role Login and Validation
 *
 * User  : qaadmin_uat@opsera.us  (role: site-admin → Admin)
 * Checks:
 *   1. Sign in succeeds, landing page loads
 *   2. No 4xx / 5xx API errors on sign-in
 *   3. "Admin Space" module IS visible in sidebar (admin-only)
 *   4. Persona Views access is ALLOWED (admin has full access to all Persona Views)
 *   5. No unexpected API errors throughout
 *
 * Platform Pages available to Admin:
 *   All Pages: Mapping Studio, Ask AI, Utilities, Access & Roles, ETL Control,
 *   LLM Provider, Settings, Audit Logs, Future Data Ingest, Future Data Upload, Documentation
 */
import { test, expect } from '@playwright/test';
import {
  runRbacLoginFlow,
  resolveRbacCredential,
  resolveVisualForgeEnvConfig,
  writeVisualForgeRbacLoginReport,
} from './utils/visualforge-rbac-helpers';

const credential = resolveRbacCredential('site-admin');
const { environment } = resolveVisualForgeEnvConfig();

test.describe('RBAC – Admin Role Login and Validation', () => {
  test(
    `[${environment.toUpperCase()}] Admin Role (${credential.email}) — login and role validation`,
    async ({ browser }) => {
      test.setTimeout(300_000);

      const context = await browser.newContext();
      const page = await context.newPage();
      const reportEntries = await runRbacLoginFlow(page, credential);
      await context.close();
      const reportPath = writeVisualForgeRbacLoginReport(reportEntries);
      console.log(`RBAC Admin Role report (${environment.toUpperCase()}): ${reportPath}`);

      const failures = reportEntries
        .filter(entry => entry.status === 'FAILED')
        .flatMap(entry => {
          const apiErrors = entry.apiCalls
            .filter(c => c.status >= 400)
            .map(c => `[API ${c.status}] ${c.method} ${c.url}`);
          const stepErrors = entry.errors.filter(e => !e.startsWith('✓'));
          return [...new Set([...apiErrors, ...stepErrors])].map(msg => `${entry.step}: ${msg}`);
        });

      expect(
        failures,
        `[${environment.toUpperCase()}] Admin Role RBAC failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    }
  );
});
