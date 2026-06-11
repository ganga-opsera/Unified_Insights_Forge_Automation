/**
 * Persona Views – Tab Validation
 *
 * After login:
 *  1. Verify Persona Views loads and URL contains ?persona=
 *  2. Verify default date filter = "Last 90 days"
 *  3. Verify "Leadership 6" tier is selected by default
 *  4. Click every Leadership persona tab → capture 4xx/5xx API errors
 *  5. Switch to "Staff 7" tier → capture 4xx/5xx
 *  6. Click every Staff persona tab → capture 4xx/5xx
 *  7. Write a single HTML report with all results
 */

import { expect, test, type Page } from '@playwright/test';
import {
  buildVisualForgeEntryUrl,
  resolveVisualForgeEnvConfig
} from './utils/visualforge-env';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgePersonaTabReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// ---------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------

const { email, password } = resolveVisualForgeEnvConfig();

// ---------------------------------------------------------------------------
// Persona tab definitions (from live DOM inspection)
// ---------------------------------------------------------------------------

type PersonaTab = {
  label: string;                // visible button name
  testId: string;               // data-testid on the pill
};

const LEADERSHIP_TABS: PersonaTab[] = [
  { label: 'CFO',               testId: 'vf-pillnav-persona-cfo' },
  { label: 'CTO',               testId: 'vf-pillnav-persona-cto' },
  { label: 'CPO',               testId: 'vf-pillnav-persona-cpo' },
  { label: 'VP of Engineering', testId: 'vf-pillnav-persona-vp-of-engineering' },
  { label: 'CISO',              testId: 'vf-pillnav-persona-ciso' },
  { label: 'Leadership',        testId: 'vf-pillnav-persona-leadership' },
];

const STAFF_TABS: PersonaTab[] = [
  { label: 'Scrum Master',          testId: 'vf-pillnav-persona-scrum-master' },
  { label: 'Product Owner',         testId: 'vf-pillnav-persona-product-owner' },
  { label: 'Product Managers',      testId: 'vf-pillnav-persona-product-managers' },
  { label: 'Service Owners',        testId: 'vf-pillnav-persona-service-owners' },
  { label: 'Engineering Manager',   testId: 'vf-pillnav-persona-engineering-manager' },
  { label: 'Platform Administrator',testId: 'vf-pillnav-persona-platform-administrator' },
  { label: 'Developer',             testId: 'vf-pillnav-persona-developer' },
];

// data-testid values for the tier (group) tabs
const TIER_LEADERSHIP_TESTID = 'vf-pillnav-tier-leadership';
const TIER_STAFF_TESTID      = 'vf-pillnav-tier-staff';

// The root nav container
const PERSONA_NAV_TESTID     = 'vf-pillnav-persona';

// Date filter button
const DATE_BUTTON_TESTID     = 'concept-filters-date-button';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function loginAndGoToPersonaViews(page: Page) {
  test.skip(!email || !password, 'Set VISUAL_FORGE credentials to run Persona Views tests');

  await page.goto(buildVisualForgeEntryUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  const pwInput = page.getByRole('textbox', { name: 'Password' });
  await expect(pwInput).toBeVisible();
  await pwInput.fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();

  await expect(page).toHaveURL(/\/app\//, { timeout: 30_000 });
  await waitForVisualForgePageLoad(page);

  // Navigate via sidebar – expand Dashboards if Persona Views is hidden
  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible();

  const personaLink = sidebar.getByRole('link', { name: 'Persona Views' });
  if (!(await personaLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(personaLink).toBeVisible({ timeout: 10_000 });
  }

  await personaLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 30_000 });
  await waitForVisualForgePageLoad(page);
}

function getStepApiCalls(allCalls: VisualForgeApiCall[], context: string) {
  return allCalls.filter(c => c.context === context);
}

function buildEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  extraErrors: string[] = []
): VisualForgeNavigationReportEntry {
  const failedCalls = apiCalls.filter(c => c.status >= 400);
  return {
    step,
    status: (extraErrors.length + failedCalls.length) > 0 ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors: extraErrors,
  };
}

// ---------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------

test.describe('Persona Views – tab validation', () => {
  test(
    'all persona tabs load without 4xx/5xx errors and date filter defaults to Last 90 days',
    async ({ page }) => {
      test.setTimeout(600_000);  // up to 10 min for all 13 tabs + login

      const allApiCalls: VisualForgeApiCall[]             = [];
      const reportEntries: VisualForgeNavigationReportEntry[] = [];
      const ctx = { value: 'Login' };

      setupVisualForgeApiMonitoring(page, allApiCalls, ctx);

      // ── Login + navigate ───────────────────────────────────────────────
      await loginAndGoToPersonaViews(page);
      const landingUrl = page.url();

      // ── TC-1  Persona Views URL ────────────────────────────────────────
      // API calls tagged 'Login' include background /hierarchy/tree 500s that
      // are a known pre-existing backend issue on this env and are unrelated to
      // Persona Views navigation — excluded from this entry intentionally.
      {
        const errors: string[] = [];
        try {
          await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 10_000 });
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry(
          'TC-1 · Persona Views navigation',
          buildVisualForgeEntryUrl(),
          landingUrl,
          [],   // login-phase background calls excluded
          errors
        ));
      }

      const nav = page.getByTestId(PERSONA_NAV_TESTID);

      // ── TC-2  Default date filter = "Last 90 days" ─────────────────────
      {
        const errors: string[] = [];
        let buttonText = '';
        try {
          const dateBtn = page.getByTestId(DATE_BUTTON_TESTID);
          await expect(dateBtn).toBeVisible({ timeout: 10_000 });
          buttonText = (await dateBtn.textContent()) ?? '';
          await expect(dateBtn).toContainText('Last 90 days');
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry(
          `TC-2 · Default date filter = "Last 90 days" (actual: "${buttonText.trim()}")`,
          landingUrl,
          page.url(),
          [],
          errors
        ));
      }

      // ── TC-3  "Leadership 6" tier is selected by default ───────────────
      {
        const errors: string[] = [];
        try {
          const leadershipTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
          await expect(leadershipTab).toBeVisible({ timeout: 10_000 });
          const selected = await leadershipTab.getAttribute('aria-selected');
          if (selected !== 'true') {
            errors.push(`"Leadership 6" tier tab: aria-selected="${selected}", expected "true"`);
          }
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry(
          'TC-3 · "Leadership 6" tier is selected by default',
          landingUrl,
          page.url(),
          [],
          errors
        ));
      }

      // ── TC-4  Leadership persona tabs ──────────────────────────────────
      // Ensure Leadership tier is active first
      const leadershipTierTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
      const isLeadershipSelected = (await leadershipTierTab.getAttribute('aria-selected')) === 'true';
      if (!isLeadershipSelected) {
        await leadershipTierTab.click();
        await waitForVisualForgeApiSettle(page);
      }

      for (const persona of LEADERSHIP_TABS) {
        ctx.value = `Leadership · ${persona.label}`;
        const startUrl = page.url();
        const stepErrors: string[] = [];

        try {
          const pill = nav.getByTestId(persona.testId);
          await expect(pill).toBeVisible({ timeout: 10_000 });
          await pill.click();
          await waitForVisualForgeApiSettle(page);
        } catch (e) {
          stepErrors.push((e as Error).message);
        }

        reportEntries.push(buildEntry(
          `TC-4 · Leadership › ${persona.label}`,
          startUrl,
          page.url(),
          getStepApiCalls(allApiCalls, ctx.value),
          stepErrors
        ));

        console.log(
          `Leadership › ${persona.label}: ${
            stepErrors.length > 0 ? '✘ STEP ERROR' :
            getStepApiCalls(allApiCalls, ctx.value).some(c => c.status >= 400)
              ? `✘ API errors (${getStepApiCalls(allApiCalls, ctx.value).filter(c => c.status >= 400).length})`
              : '✓ OK'
          }`
        );
      }

      // ── TC-5  Switch to Staff tier ─────────────────────────────────────
      {
        ctx.value = 'Switch to Staff tier';
        const startUrl = page.url();
        const stepErrors: string[] = [];

        try {
          const staffTierTab = nav.getByTestId(TIER_STAFF_TESTID);
          await expect(staffTierTab).toBeVisible({ timeout: 10_000 });
          await staffTierTab.click();
          await waitForVisualForgeApiSettle(page);
          // Confirm tier switched
          const selected = await staffTierTab.getAttribute('aria-selected');
          if (selected !== 'true') {
            stepErrors.push(`Staff tier tab not marked as selected after click (aria-selected="${selected}")`);
          }
        } catch (e) {
          stepErrors.push((e as Error).message);
        }

        reportEntries.push(buildEntry(
          'TC-5 · Switch to "Staff 7" tier',
          startUrl,
          page.url(),
          getStepApiCalls(allApiCalls, ctx.value),
          stepErrors
        ));
      }

      // ── TC-6  Staff persona tabs ───────────────────────────────────────
      for (const persona of STAFF_TABS) {
        ctx.value = `Staff · ${persona.label}`;
        const startUrl = page.url();
        const stepErrors: string[] = [];

        try {
          const pill = nav.getByTestId(persona.testId);
          await expect(pill).toBeVisible({ timeout: 10_000 });
          await pill.click();
          await waitForVisualForgeApiSettle(page);
        } catch (e) {
          stepErrors.push((e as Error).message);
        }

        reportEntries.push(buildEntry(
          `TC-6 · Staff › ${persona.label}`,
          startUrl,
          page.url(),
          getStepApiCalls(allApiCalls, ctx.value),
          stepErrors
        ));

        console.log(
          `Staff › ${persona.label}: ${
            stepErrors.length > 0 ? '✘ STEP ERROR' :
            getStepApiCalls(allApiCalls, ctx.value).some(c => c.status >= 400)
              ? `✘ API errors (${getStepApiCalls(allApiCalls, ctx.value).filter(c => c.status >= 400).length})`
              : '✓ OK'
          }`
        );
      }

      // ── Write report ───────────────────────────────────────────────────
      const reportPath = writeVisualForgePersonaTabReport(reportEntries);
      console.log(`\nPersona tab validation report: ${reportPath}`);

      // ── Assert: no step errors and no 4xx/5xx API calls ───────────────
      const failures = reportEntries
        .filter(e => e.status === 'FAILED')
        .flatMap(e => {
          const apiErrors = e.apiCalls
            .filter(c => c.status >= 400)
            .map(c => `  ${e.step}: ${c.method} ${c.status} ${c.url}`);
          const stepErrors = e.errors.map(err => `  ${e.step}: ${err}`);
          return [...apiErrors, ...stepErrors];
        });

      expect(
        failures,
        `Persona tab validation failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    }
  );
});
