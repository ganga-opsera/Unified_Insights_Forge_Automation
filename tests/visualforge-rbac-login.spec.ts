import { expect, test, type Page } from '@playwright/test';
import {
  assertVisualForgeAuthenticatedLanding,
  signInToVisualForge
} from './utils/visualforge-login-utils';
import { resolveRbacCredentials, type RbacCredential } from './utils/visualforge-rbac-credentials';
import { resolveVisualForgeEnvConfig } from './utils/visualforge-env';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  writeVisualForgeRbacLoginReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

const rbacCredentials = resolveRbacCredentials();
const { environment } = resolveVisualForgeEnvConfig();

function getApiCallsForStep(apiCalls: VisualForgeApiCall[], step: string) {
  return apiCalls.filter(call => call.context === step);
}

function buildReportEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  errors: string[] = []
): VisualForgeNavigationReportEntry {
  const failedApiCalls = apiCalls.filter(call => call.status >= 400);

  return {
    step,
    status: errors.length || failedApiCalls.length ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors
  };
}

// Roles that see the Admin Space module in the sidebar
const ADMIN_ROLES = new Set(['site-admin']);

// Roles that can access Persona Views without a 403 error
// site-admin and power-user both have Persona Views access on UAT
const PERSONA_VIEWS_ALLOWED_ROLES = new Set(['site-admin', 'power-user']);

// Error text shown to restricted roles when accessing Persona Views
const PERSONA_VIEWS_RESTRICTED_TEXT = 'Persona preview requires Administrator role';

async function checkAdminSpaceSideNav(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  const adminLink    = page.getByTestId('nav-admin-space');
  const adminSection = page.getByTestId('nav-section-admin-space');
  const isAdminRole  = ADMIN_ROLES.has(credential.role);
  const stepName     = `${credential.label}: Admin Space side-nav visibility`;
  const stepErrors: string[] = [];

  // Tag API calls captured during this step
  currentContext.value = stepName;
  await waitForVisualForgeApiSettle(page);

  try {
    await expect(sidebar).toBeVisible({ timeout: 10_000 });
  } catch (e) {
    stepErrors.push(`Sidebar not visible: ${(e as Error).message}`);
    return buildReportEntry(stepName, page.url(), page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  if (isAdminRole) {
    try {
      await expect(adminSection).toBeVisible({ timeout: 8_000 });
    } catch {
      stepErrors.push(`[${credential.role}] Expected "ADMIN SPACE" section to be visible — not found`);
    }
    try {
      await expect(adminLink).toBeVisible({ timeout: 8_000 });
    } catch {
      stepErrors.push(`[${credential.role}] Expected "Admin Space" link to be visible — not found`);
    }
  } else {
    if (await adminSection.count() > 0)
      stepErrors.push(`[${credential.role}] "ADMIN SPACE" section should be hidden but is present in sidebar`);
    if (await adminLink.count() > 0)
      stepErrors.push(`[${credential.role}] "Admin Space" link should be hidden but is present in sidebar`);
  }

  return buildReportEntry(stepName, page.url(), page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
}

async function checkPersonaViewsAccess(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const hasPersonaAccess = PERSONA_VIEWS_ALLOWED_ROLES.has(credential.role);
  const stepName  = `${credential.label}: Persona Views access`;
  const startUrl  = page.url();
  const stepErrors: string[] = [];

  // Tag API calls captured during this step
  currentContext.value = stepName;

  // Expand Dashboards tree if Persona Views link is not yet visible
  const personaLink = page.getByTestId('nav-persona-views-tree');
  if (!(await personaLink.isVisible().catch(() => false))) {
    try {
      await page.getByTestId('nav-dashboards-tree').click();
      await expect(personaLink).toBeVisible({ timeout: 8_000 });
    } catch (e) {
      stepErrors.push(`Could not expand Dashboards to reach Persona Views: ${(e as Error).message}`);
      return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
    }
  }

  // Navigate to Persona Views
  try {
    await personaLink.click();
    await expect(page).toHaveURL(/persona=/, { timeout: 30_000 });
  } catch (e) {
    stepErrors.push(`Navigation to Persona Views failed: ${(e as Error).message}`);
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  // Wait for the page to settle — restricted roles get 403 quickly, privileged roles load data
  await page.waitForTimeout(5_000);
  const endUrl = page.url();

  // UI banner check — note what the page shows (informational, not pass/fail here;
  // API monitoring already catches the underlying 4xx/5xx)
  const alertCount = await page.getByRole('alert').count();
  if (!hasPersonaAccess && alertCount > 0) {
    const alertText = (await page.getByRole('alert').first().textContent())?.trim() ?? '';
    if (!alertText.includes(PERSONA_VIEWS_RESTRICTED_TEXT)) {
      stepErrors.push(`[${credential.role}] Unexpected banner — expected "${PERSONA_VIEWS_RESTRICTED_TEXT}", got: "${alertText.slice(0, 200)}"`);
    }
  } else if (hasPersonaAccess && alertCount > 0) {
    const alertText = (await page.getByRole('alert').first().textContent())?.trim() ?? '';
    stepErrors.push(`[${credential.role}] Unexpected error on Persona Views: "${alertText.slice(0, 200)}"`);
  }

  // All 4xx/5xx API calls from this step are flagged by buildReportEntry
  return buildReportEntry(stepName, startUrl, endUrl, getApiCallsForStep(apiCalls, stepName), stepErrors);
}

async function runRbacLoginFlow(page: Page, credential: RbacCredential) {
  const apiCalls: VisualForgeApiCall[] = [];
  const reportEntries: VisualForgeNavigationReportEntry[] = [];
  const currentContext = { value: `${credential.label}: Sign in` };

  setupVisualForgeApiMonitoring(page, apiCalls, currentContext);

  let stepStartUrl = page.url();
  let stepErrors: string[] = [];

  try {
    await signInToVisualForge(page, credential.email, credential.password);
  } catch (error) {
    stepErrors.push((error as Error).message);
  }
  reportEntries.push(buildReportEntry(
    `${credential.label}: Sign in`,
    stepStartUrl,
    page.url(),
    getApiCallsForStep(apiCalls, currentContext.value),
    stepErrors
  ));

  currentContext.value = `${credential.label}: Validate authenticated landing`;
  stepStartUrl = page.url();
  stepErrors = [];
  try {
    await assertVisualForgeAuthenticatedLanding(page);
  } catch (error) {
    stepErrors.push((error as Error).message);
  }
  reportEntries.push(buildReportEntry(
    `${credential.label}: Validate authenticated landing`,
    stepStartUrl,
    page.url(),
    getApiCallsForStep(apiCalls, currentContext.value),
    stepErrors
  ));

  // Admin Space side-nav visibility check
  const adminSpaceEntry = await checkAdminSpaceSideNav(page, credential, apiCalls, currentContext);
  reportEntries.push(adminSpaceEntry);

  // Persona Views access check — all 4xx/5xx fail the step for all roles
  const personaAccessEntry = await checkPersonaViewsAccess(page, credential, apiCalls, currentContext);
  reportEntries.push(personaAccessEntry);

  return reportEntries;
}

// Each credential gets its own isolated describe block so Playwright assigns
// each role to a separate worker — prevents one role's failure from blocking others.
for (const credential of rbacCredentials) {
  test.describe(`RBAC Role Validation › ${credential.label}`, () => {
    test(`[${environment.toUpperCase()}] ${credential.label} — RBAC role validation`, async ({ page }) => {
      test.setTimeout(180_000);

      const reportEntries = await runRbacLoginFlow(page, credential);
      const reportPath = writeVisualForgeRbacLoginReport(reportEntries);
      console.log(`RBAC Role Validation report (${credential.role} / ${environment.toUpperCase()}): ${reportPath}`);

      // Collect all failures: any FAILED step with real errors (4xx/5xx API calls or UI assertion failures)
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
        `[${environment.toUpperCase()}] ${credential.label} RBAC role validation failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    });
  });
}
