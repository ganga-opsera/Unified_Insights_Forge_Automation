/**
 * Shared helpers for RBAC role login and validation tests.
 * Used by each role-specific spec file.
 */
import { expect, type Page } from '@playwright/test';
import { assertVisualForgeAuthenticatedLanding, signInToVisualForge } from './visualforge-login-utils';
import { resolveVisualForgeEnvConfig } from './visualforge-env';
import { resolveRbacCredentials, type RbacCredential, type RbacRole } from './visualforge-rbac-credentials';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  writeVisualForgeRbacLoginReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry,
} from './visualforge-test-utils';

// ── Role-access rules ───────────────────────────────────────────────────────

/** Only site-admin sees the Admin Space module in the sidebar */
export const ADMIN_ROLES = new Set<RbacRole>(['site-admin']);

/**
 * Roles that can access Persona Views without a 403 error.
 * site-admin and power-user both have access on UAT/PROD.
 */
export const PERSONA_VIEWS_ALLOWED_ROLES = new Set<RbacRole>(['site-admin', 'power-user']);

export const PERSONA_VIEWS_RESTRICTED_TEXT = 'Persona preview requires Administrator role';

// ── Utility helpers ─────────────────────────────────────────────────────────

export function getApiCallsForStep(apiCalls: VisualForgeApiCall[], step: string) {
  return apiCalls.filter(call => call.context === step);
}

export function buildReportEntry(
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
    errors,
  };
}

// ── Step: Admin Space side-nav visibility ───────────────────────────────────

export async function checkAdminSpaceSideNav(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const sidebar       = page.getByRole('complementary', { name: 'Primary' });
  const adminLink     = page.getByTestId('nav-admin-space');
  const adminSection  = page.getByTestId('nav-section-admin-space');
  const isAdminRole   = ADMIN_ROLES.has(credential.role);
  const stepName      = `${credential.label}: Admin Space side-nav visibility`;
  const stepErrors: string[] = [];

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

// ── Step: Persona Views access ───────────────────────────────────────────────

export async function checkPersonaViewsAccess(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const hasPersonaAccess = PERSONA_VIEWS_ALLOWED_ROLES.has(credential.role);
  const stepName = `${credential.label}: Persona Views access`;
  const startUrl = page.url();
  const stepErrors: string[] = [];

  currentContext.value = stepName;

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

  try {
    await personaLink.click();
    await expect(page).toHaveURL(/persona=/, { timeout: 30_000 });
  } catch (e) {
    stepErrors.push(`Navigation to Persona Views failed: ${(e as Error).message}`);
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  await page.waitForTimeout(5_000);
  const endUrl = page.url();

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

  return buildReportEntry(stepName, startUrl, endUrl, getApiCallsForStep(apiCalls, stepName), stepErrors);
}

// ── Core flow ────────────────────────────────────────────────────────────────

export async function runRbacLoginFlow(
  page: Page,
  credential: RbacCredential
): Promise<VisualForgeNavigationReportEntry[]> {
  const apiCalls: VisualForgeApiCall[] = [];
  const reportEntries: VisualForgeNavigationReportEntry[] = [];
  const currentContext = { value: `${credential.label}: Sign in` };

  setupVisualForgeApiMonitoring(page, apiCalls, currentContext);

  // Step 1: Sign in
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

  // Step 2: Validate authenticated landing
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

  // Step 3: Admin Space side-nav visibility
  reportEntries.push(await checkAdminSpaceSideNav(page, credential, apiCalls, currentContext));

  // Step 4: Persona Views access
  reportEntries.push(await checkPersonaViewsAccess(page, credential, apiCalls, currentContext));

  return reportEntries;
}

// ── Report + assertion helper used by each spec file ─────────────────────────

export function resolveRbacCredential(role: RbacRole): RbacCredential {
  const creds = resolveRbacCredentials();
  const match = creds.find(c => c.role === role);
  if (!match) throw new Error(`No RBAC credential found for role "${role}"`);
  return match;
}

export {
  resolveVisualForgeEnvConfig,
  writeVisualForgeRbacLoginReport,
};
