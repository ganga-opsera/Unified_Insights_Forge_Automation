/**
 * RBAC – Manager Role Login and Validation
 *
 * User  : qaauditor_uat@opsera.us  (role: auditor → Manager persona)
 * Checks:
 *   1. Sign in succeeds, landing page loads
 *   2. No 4xx / 5xx API errors on sign-in
 *   3. "Admin Space" module is NOT shown in sidebar
 *   4. Persona Views access is restricted (403 / banner shown)
 *   5. No unexpected API errors throughout
 *
 * Persona Views available to Manager:
 *   Scrum Master, Product Owner, Product Managers, Service Owners,
 *   Engineering Manager, Platform Administrator
 */
import { test, expect } from '@playwright/test';
import {
  runRbacLoginFlow,
  resolveRbacCredential,
  resolveVisualForgeEnvConfig,
  writeVisualForgeRbacLoginReport,
} from './utils/visualforge-rbac-helpers';

const credential = resolveRbacCredential('auditor');
const { environment } = resolveVisualForgeEnvConfig();

test.describe('RBAC – Manager Role Login and Validation', () => {
  test(
    `[${environment.toUpperCase()}] Manager Role (${credential.email}) — login and role validation`,
    async ({ browser }) => {
      test.setTimeout(300_000);

      const context = await browser.newContext();
      const page = await context.newPage();
      const reportEntries = await runRbacLoginFlow(page, credential);
      await context.close();
      const reportPath = writeVisualForgeRbacLoginReport(reportEntries);
      console.log(`RBAC Manager Role report (${environment.toUpperCase()}): ${reportPath}`);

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
        `[${environment.toUpperCase()}] Manager Role RBAC failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    }
  );
});
