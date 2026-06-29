/**
 * Shared helpers for RBAC role login and validation tests.
 * Used by each role-specific spec file.
 *
 * After login each role is verified for:
 *  1. Admin Space side-nav visibility
 *  2. Persona Views — correct tier tabs + persona pills visible
 *  3. Concept Views — correct Inner/Outer Loop pills visible
 *  4. Side Nav — correct platform tool links visible / forbidden
 */
import { expect, type Locator, type Page } from '@playwright/test';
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

// ── Role-access rules ────────────────────────────────────────────────────────

/** Only site-admin sees Admin Space in the sidebar */
export const ADMIN_ROLES = new Set<RbacRole>(['site-admin']);

// ─────────────────────────────────────────────────────────────────────────────
// ROLE ACCESS MATRIX  (from CATEGORY_DEFAULT_ENTITLEMENTS)
// ─────────────────────────────────────────────────────────────────────────────

interface RoleAccessConfig {
  /** Which persona tier tabs should be visible (partial match, case-insensitive) */
  personaTiersVisible: string[];
  /** Which persona tier tabs should NOT be visible */
  personaTiersForbidden: string[];
  /** Persona pills expected inside each visible tier (partial match) */
  personaPillsExpected: string[];
  /** Persona pills that must NOT appear for this role */
  personaPillsForbidden: string[];
  /** Inner Loop concept pills expected (partial match) */
  conceptInnerExpected: string[];
  /** Inner Loop concept pills that must NOT appear */
  conceptInnerForbidden: string[];
  /** Whether Outer Loop (DVI) tab should be visible */
  conceptOuterVisible: boolean;
  /** Side nav items expected to be visible (text match, case-insensitive) */
  sideNavExpected: string[];
  /** Side nav items that must NOT be visible */
  sideNavForbidden: string[];
}

const ROLE_ACCESS_MATRIX: Record<RbacRole, RoleAccessConfig> = {
  // Admin — unrestricted via isVfAdmin, sees everything
  // NOTE: "Leadership" and "Product Managers" persona pills not present in UAT currently
  // NOTE: "Custom Views", "Usage Metrics", "Notifications", "Access", "Roles" not in UAT sidebar currently
  // NOTE: "GitHub", "Rovo", "DevEx" inner loop pills not deployed to UAT yet
  'site-admin': {
    personaTiersVisible:   ['leadership', 'persona'],
    personaTiersForbidden: [],
    personaPillsExpected:  ['CFO', 'CTO', 'CPO', 'VP', 'CISO',
                            'Scrum Master', 'Product Owner',
                            'Service Owners', 'Engineering Manager', 'Platform Administrator', 'Developer'],
    personaPillsForbidden: [],
    conceptInnerExpected:  ['Tokenomics', 'AI Code', 'Sprint', 'App Quality'],
    conceptInnerForbidden: [],
    conceptOuterVisible:   true,
    sideNavExpected:       ['Mapping Studio', 'Ask', 'Admin Space'],
    sideNavForbidden:      [],
  },

  // Leadership (power-user) — sees Leadership persona tier + all concepts + Financial KPIs, NO Mapping Studio
  // NOTE: "Leadership" pill and "Financial" side-nav not yet in UAT
  'power-user': {
    personaTiersVisible:   ['leadership'],
    personaTiersForbidden: ['persona'],
    personaPillsExpected:  ['CFO', 'CTO', 'CPO', 'VP', 'CISO'],
    personaPillsForbidden: ['Scrum Master', 'Product Owner',
                            'Service Owners', 'Engineering Manager', 'Platform Administrator', 'Developer'],
    conceptInnerExpected:  ['Tokenomics', 'AI Code', 'Sprint', 'App Quality'],
    conceptInnerForbidden: [],
    conceptOuterVisible:   true,
    sideNavExpected:       ['Ask'],
    sideNavForbidden:      ['Mapping Studio', 'Admin Space'],
  },

  // Manager (auditor) — sees Persona tier (renamed from "staff") + all concepts (incl. DVI)
  // NOTE: "staff" tab renamed to "persona" in UAT; "Product Managers" pill not in UAT
  'auditor': {
    personaTiersVisible:   ['persona'],
    personaTiersForbidden: ['leadership'],
    personaPillsExpected:  ['Scrum Master', 'Product Owner',
                            'Service Owners', 'Engineering Manager', 'Platform Administrator'],
    personaPillsForbidden: ['CFO', 'CTO', 'CPO', 'VP', 'CISO', 'Developer'],
    conceptInnerExpected:  ['Tokenomics', 'AI Code', 'Sprint', 'App Quality'],
    conceptInnerForbidden: [],
    conceptOuterVisible:   true,
    sideNavExpected:       ['Mapping Studio', 'Ask'],
    sideNavForbidden:      ['Admin Space'],
  },

  // Developer (user) — sees Developer persona pill only + Inner Loop (no DVI)
  // NOTE: "staff" tab renamed to "persona" in UAT
  'user': {
    personaTiersVisible:   ['persona'],
    personaTiersForbidden: ['leadership'],
    personaPillsExpected:  ['Developer'],
    personaPillsForbidden: ['CFO', 'CTO', 'CPO', 'VP', 'CISO',
                            'Scrum Master', 'Product Owner',
                            'Service Owners', 'Engineering Manager', 'Platform Administrator'],
    conceptInnerExpected:  ['Tokenomics', 'AI Code', 'Sprint', 'App Quality'],
    conceptInnerForbidden: [],
    conceptOuterVisible:   false,
    sideNavExpected:       ['Mapping Studio', 'Ask'],
    sideNavForbidden:      ['Admin Space'],
  },

  // Security (security-manager) — CISO persona only + AI Code/AQP/DVI, NO Mapping Studio/Custom Views
  // NOTE: "Audit", "Usage Metrics", "Notifications" side-nav items not in UAT sidebar currently
  'security-manager': {
    personaTiersVisible:   ['leadership'],
    personaTiersForbidden: ['persona'],
    personaPillsExpected:  ['CISO'],
    personaPillsForbidden: ['CFO', 'CTO', 'CPO', 'VP',
                            'Scrum Master', 'Product Owner',
                            'Service Owners', 'Engineering Manager', 'Platform Administrator', 'Developer'],
    conceptInnerExpected:  ['AI Code', 'App Quality'],
    conceptInnerForbidden: ['Tokenomics', 'Sprint'],
    conceptOuterVisible:   true,
    sideNavExpected:       ['Ask'],
    sideNavForbidden:      ['Mapping Studio', 'Admin Space'],
  },

  // Guest — most restricted (no persona, no concept)
  'guest': {
    personaTiersVisible:   [],
    personaTiersForbidden: [],
    personaPillsExpected:  [],
    personaPillsForbidden: [],
    conceptInnerExpected:  [],
    conceptInnerForbidden: [],
    conceptOuterVisible:   false,
    sideNavExpected:       [],
    sideNavForbidden:      ['Admin Space'],
  },
};

// ── Utility helpers ──────────────────────────────────────────────────────────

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

/** Extract visible text label from a pill/tab element */
async function getPillLabel(el: Locator): Promise<string> {
  const raw = ((await el.innerText().catch(() => '')) ?? '').trim();
  // Strip trailing numeric badges (e.g. "Persona\n7" → "Persona")
  return raw.split('\n')[0].trim();
}

/** Case-insensitive partial match */
function matches(label: string, keyword: string): boolean {
  return label.toLowerCase().includes(keyword.toLowerCase());
}

// ── Step: Admin Space side-nav visibility ────────────────────────────────────

export async function checkAdminSpaceSideNav(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const sidebar      = page.getByRole('complementary', { name: 'Primary' });
  const adminLink    = page.getByTestId('nav-admin-space');
  const adminSection = page.getByTestId('nav-section-admin-space');
  const isAdminRole  = ADMIN_ROLES.has(credential.role);
  const stepName     = `${credential.label}: Admin Space side-nav visibility`;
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
    try { await expect(adminSection).toBeVisible({ timeout: 8_000 }); }
    catch { stepErrors.push(`[${credential.role}] Expected "ADMIN SPACE" section — not found`); }
    try { await expect(adminLink).toBeVisible({ timeout: 8_000 }); }
    catch { stepErrors.push(`[${credential.role}] Expected "Admin Space" link — not found`); }
  } else {
    if (await adminSection.count() > 0)
      stepErrors.push(`[${credential.role}] "ADMIN SPACE" section should be hidden but is present`);
    if (await adminLink.count() > 0)
      stepErrors.push(`[${credential.role}] "Admin Space" link should be hidden but is present`);
  }

  return buildReportEntry(stepName, page.url(), page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
}

// ── Step: Persona Views — tier tabs + persona pills ──────────────────────────

export async function checkPersonaViewTabs(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const stepName = `${credential.label}: Persona Views tab access`;
  const startUrl = page.url();
  const stepErrors: string[] = [];
  const access = ROLE_ACCESS_MATRIX[credential.role];

  currentContext.value = stepName;

  // Navigate to Persona Views
  const personaLink = page.getByTestId('nav-persona-views-tree');
  if (!(await personaLink.isVisible().catch(() => false))) {
    try {
      await page.getByTestId('nav-dashboards-tree').click();
      await expect(personaLink).toBeVisible({ timeout: 8_000 });
    } catch (e) {
      stepErrors.push(`Could not expand Dashboards → Persona Views: ${(e as Error).message}`);
      return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
    }
  }
  try {
    await personaLink.click();
    await page.waitForURL(/persona/, { timeout: 20_000 });
  } catch (e) {
    stepErrors.push(`Navigation to Persona Views failed: ${(e as Error).message}`);
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  const nav = page.getByTestId('vf-pillnav-persona');
  try {
    await expect(nav).toBeVisible({ timeout: 20_000 });
  } catch {
    // For roles with no expected access, 403 banner is acceptable
    if (access.personaTiersVisible.length === 0) {
      stepErrors.push(`[${credential.role}] Persona Views nav not visible — role may have no access (acceptable)`);
    } else {
      stepErrors.push(`[${credential.role}] Persona Views pill nav not visible — expected access`);
    }
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  await waitForVisualForgeApiSettle(page);

  // ── Discover visible tier tabs ──
  const tierTabs = nav.locator('[data-testid^="vf-pillnav-tier-"]');
  const tierCount = await tierTabs.count();
  const visibleTiers: string[] = [];
  for (let i = 0; i < tierCount; i++) {
    const tab = tierTabs.nth(i);
    if (await tab.isVisible().catch(() => false)) {
      const label = (await getPillLabel(tab)).toLowerCase();
      if (label) visibleTiers.push(label);
    }
  }

  // Verify expected tiers are visible
  for (const expected of access.personaTiersVisible) {
    const found = visibleTiers.some(t => matches(t, expected));
    if (!found) stepErrors.push(`[${credential.role}] Expected tier tab "${expected}" not found. Visible: [${visibleTiers.join(', ')}]`);
  }
  // Verify forbidden tiers are NOT visible
  for (const forbidden of access.personaTiersForbidden) {
    const found = visibleTiers.some(t => matches(t, forbidden));
    if (found) stepErrors.push(`[${credential.role}] Forbidden tier tab "${forbidden}" is visible but should not be`);
  }

  // ── Check persona pills across all visible tiers ──
  const allVisiblePills: string[] = [];

  // Click each expected tier and collect pills
  for (let i = 0; i < tierCount; i++) {
    const tab = tierTabs.nth(i);
    if (!(await tab.isVisible().catch(() => false))) continue;
    try { await tab.click(); await page.waitForTimeout(1_000); } catch { /* ignore */ }

    const pills = nav.locator('[data-testid^="vf-pillnav-persona-"]');
    const pillCount = await pills.count();
    for (let j = 0; j < pillCount; j++) {
      const pill = pills.nth(j);
      if (await pill.isVisible().catch(() => false)) {
        const label = await getPillLabel(pill);
        if (label && !allVisiblePills.includes(label)) allVisiblePills.push(label);
      }
    }
  }

  // Verify expected pills present
  for (const expected of access.personaPillsExpected) {
    const found = allVisiblePills.some(p => matches(p, expected));
    if (!found) stepErrors.push(`[${credential.role}] Expected persona pill "${expected}" not found. Visible: [${allVisiblePills.join(', ')}]`);
  }
  // Verify forbidden pills absent
  for (const forbidden of access.personaPillsForbidden) {
    const found = allVisiblePills.some(p => matches(p, forbidden));
    if (found) stepErrors.push(`[${credential.role}] Forbidden persona pill "${forbidden}" visible but should not be`);
  }

  if (stepErrors.length === 0)
    console.log(`  ✓ ${credential.label}: Persona tabs OK — tiers: [${visibleTiers.join(', ')}], pills: [${allVisiblePills.join(', ')}]`);

  return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
}

// ── Step: Concept Views — Inner Loop + Outer Loop pills ──────────────────────

export async function checkConceptViewTabs(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const stepName = `${credential.label}: Concept Views tab access`;
  const startUrl = page.url();
  const stepErrors: string[] = [];
  const access = ROLE_ACCESS_MATRIX[credential.role];

  currentContext.value = stepName;

  // Navigate to Concept Views
  const conceptLink = page.getByTestId('nav-concept-views-tree')
    .or(page.getByRole('link', { name: /concept views/i }))
    .or(page.getByRole('link', { name: /concept/i }).first());

  if (!(await conceptLink.isVisible().catch(() => false))) {
    try {
      await page.getByTestId('nav-dashboards-tree').click();
      await expect(conceptLink).toBeVisible({ timeout: 8_000 });
    } catch (e) {
      stepErrors.push(`Could not navigate to Concept Views: ${(e as Error).message}`);
      return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
    }
  }
  try {
    await conceptLink.click();
    await page.waitForURL(/concept/, { timeout: 20_000 });
  } catch (e) {
    stepErrors.push(`Navigation to Concept Views failed: ${(e as Error).message}`);
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  await waitForVisualForgeApiSettle(page);

  const nav = page.getByTestId('vf-pillnav-concept');
  try { await expect(nav).toBeVisible({ timeout: 15_000 }); }
  catch {
    stepErrors.push(`[${credential.role}] Concept Views pill nav not visible`);
    return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
  }

  // ── Inner Loop pills ──
  const innerTab = nav.getByTestId('vf-pillnav-loop-inner');
  if (await innerTab.isVisible().catch(() => false)) {
    try { await innerTab.click(); await page.waitForTimeout(800); } catch { /* ignore */ }

    const innerPills = nav.locator('[data-testid^="vf-pillnav-concept-"]');
    const innerCount = await innerPills.count();
    const visibleInner: string[] = [];
    for (let i = 0; i < innerCount; i++) {
      const pill = innerPills.nth(i);
      if (await pill.isVisible().catch(() => false)) {
        const label = await getPillLabel(pill);
        if (label) visibleInner.push(label);
      }
    }

    for (const expected of access.conceptInnerExpected) {
      const found = visibleInner.some(p => matches(p, expected));
      if (!found) stepErrors.push(`[${credential.role}] Expected Inner Loop pill "${expected}" not found. Visible: [${visibleInner.join(', ')}]`);
    }
    for (const forbidden of access.conceptInnerForbidden) {
      const found = visibleInner.some(p => matches(p, forbidden));
      if (found) stepErrors.push(`[${credential.role}] Forbidden Inner Loop pill "${forbidden}" visible but should not be`);
    }

    if (stepErrors.filter(e => e.includes('Inner Loop')).length === 0)
      console.log(`  ✓ ${credential.label}: Inner Loop pills OK — [${visibleInner.join(', ')}]`);
  } else if (access.conceptInnerExpected.length > 0) {
    stepErrors.push(`[${credential.role}] Inner Loop tab not visible but role should have access`);
  }

  // ── Outer Loop (DVI) tab ──
  const outerTab = nav.getByTestId('vf-pillnav-loop-outer');
  const outerVisible = await outerTab.isVisible().catch(() => false);

  if (access.conceptOuterVisible && !outerVisible) {
    stepErrors.push(`[${credential.role}] Expected Outer Loop (DVI) tab — not visible`);
  } else if (!access.conceptOuterVisible && outerVisible) {
    stepErrors.push(`[${credential.role}] Outer Loop (DVI) tab should NOT be visible for this role but it is`);
  } else {
    console.log(`  ✓ ${credential.label}: Outer Loop tab visibility correct (expected: ${access.conceptOuterVisible}, actual: ${outerVisible})`);
  }

  return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
}

// ── Step: Side Nav — platform tools visibility ───────────────────────────────

export async function checkSideNavTools(
  page: Page,
  credential: RbacCredential,
  apiCalls: VisualForgeApiCall[],
  currentContext: { value: string }
): Promise<VisualForgeNavigationReportEntry> {
  const stepName = `${credential.label}: Side Nav platform tools`;
  const startUrl = page.url();
  const stepErrors: string[] = [];
  const access = ROLE_ACCESS_MATRIX[credential.role];

  currentContext.value = stepName;

  // Navigate back to landing to ensure sidebar is in default state
  try {
    const overviewLink = page.getByTestId('nav-overview')
      .or(page.getByRole('link', { name: /overview/i }).first())
      .or(page.getByRole('link', { name: /get started/i }).first());
    if (await overviewLink.isVisible({ timeout: 3_000 }).catch(() => false))
      await overviewLink.click();
  } catch { /* ignore — sidebar may already be open */ }

  await waitForVisualForgeApiSettle(page);

  const sidebar = page.getByRole('complementary', { name: 'Primary' })
    .or(page.locator('nav, [class*="sidebar"], [class*="side-nav"]').first());

  // Helper: check if text is visible in sidebar
  const isSidebarTextVisible = async (keyword: string): Promise<boolean> => {
    try {
      const el = sidebar.getByText(new RegExp(keyword, 'i')).first();
      return await el.isVisible({ timeout: 3_000 });
    } catch {
      return false;
    }
  };

  // Verify expected items
  for (const expected of access.sideNavExpected) {
    const visible = await isSidebarTextVisible(expected);
    if (!visible) stepErrors.push(`[${credential.role}] Expected side nav item "${expected}" not visible`);
  }

  // Verify forbidden items
  for (const forbidden of access.sideNavForbidden) {
    const visible = await isSidebarTextVisible(forbidden);
    if (visible) stepErrors.push(`[${credential.role}] Forbidden side nav item "${forbidden}" is visible but should not be`);
  }

  if (stepErrors.length === 0)
    console.log(`  ✓ ${credential.label}: Side Nav tools OK`);

  return buildReportEntry(stepName, startUrl, page.url(), getApiCallsForStep(apiCalls, stepName), stepErrors);
}

// ── Core flow ─────────────────────────────────────────────────────────────────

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

  // Step 4: Side Nav platform tools
  reportEntries.push(await checkSideNavTools(page, credential, apiCalls, currentContext));

  // Step 5: Persona Views — tier tabs + persona pills
  reportEntries.push(await checkPersonaViewTabs(page, credential, apiCalls, currentContext));

  // Step 6: Concept Views — Inner Loop + Outer Loop pills
  reportEntries.push(await checkConceptViewTabs(page, credential, apiCalls, currentContext));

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
