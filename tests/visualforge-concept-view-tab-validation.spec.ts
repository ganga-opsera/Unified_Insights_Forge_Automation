/**
 * Concept Views – Tab Validation (Dynamic)
 *
 * Since the app is in active development, concept pills and sub-tabs change
 * frequently. This test discovers all visible pills at runtime — no hardcoded
 * tab lists — so it stays valid as the app evolves.
 *
 * After login:
 *  TC-1  Verify Concept Views loads with URL containing /concept
 *  TC-2  Verify default date filter = "Last 90 days"
 *  TC-3  Verify "Inner Loop" group tab is selected by default
 *  TC-4  Dynamically discover all Inner Loop concept pills → click each → capture 4xx/5xx
 *        TC-4a  For each pill: dynamically discover & click all visible sub-tabs → capture 4xx/5xx
 *  TC-5  Switch to "Outer Loop" group tab → capture 4xx/5xx
 *  TC-6  Dynamically discover all Outer Loop concept pills → click each → capture 4xx/5xx
 *  TC-7  Write a single HTML report with all results
 */

import { expect, test, type Page, type Locator } from '@playwright/test';
import {
  buildPortalLoginUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  LOAD_TIME_THRESHOLD_MS,
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeConceptTabReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// ---------------------------------------------------------------------------
// Credentials — suite index 1 picks the secondary user (manideep)
// ---------------------------------------------------------------------------

const user = resolveTestUser(1);

// ---------------------------------------------------------------------------
// Stable data-testid anchors (layout / nav containers only)
// ---------------------------------------------------------------------------

const LOOP_INNER_TESTID  = 'vf-pillnav-loop-inner';
const LOOP_OUTER_TESTID  = 'vf-pillnav-loop-outer';
const CONCEPT_NAV_TESTID = 'vf-pillnav-concept';
const DATE_BUTTON_TESTID = 'concept-filters-date-button';

// Sub-tab containers used after clicking a concept pill
// Primary: .dpt-metric-tab buttons inside [data-testid="devprod-tab"]
// Fallback: any role="tab" or role="button" inside the same container
const SUBTAB_CONTAINER_TESTID = 'devprod-tab';

// ---------------------------------------------------------------------------
// Share popup dismiss helper
// ---------------------------------------------------------------------------

/**
 * Dismisses the share popup if it is open.
 * The vf-share-popup__backdrop overlay intercepts pointer events and blocks
 * clicks on concept pills / sub-tabs. Close it with Escape, then verify
 * the backdrop is gone before proceeding.
 */
async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    // Try Escape first — most reliable
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});

    // Fallback: click the Close button if backdrop is still visible
    if (await backdrop.isVisible({ timeout: 300 }).catch(() => false)) {
      const closeBtn = page.locator('.vf-share-popup__backdrop, [aria-label="Close"]').first();
      await closeBtn.click({ force: true }).catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
    }
  }
}

// ---------------------------------------------------------------------------
// Dynamic discovery helpers
// ---------------------------------------------------------------------------

/**
 * Extracts clean display label from a pill element.
 * Uses innerText and strips trailing badge words (inner/outer/new).
 */
async function getPillLabel(pill: Locator): Promise<string> {
  const raw = ((await pill.innerText().catch(() => '')) ?? '').trim();
  return raw.replace(/\s+(inner|outer|new)$/i, '').trim();
}

/**
 * Returns all concept pill locators currently visible in the nav.
 * Matches [data-testid^="vf-pillnav-concept-"] children.
 */
async function discoverConceptPills(
  nav: Locator
): Promise<Array<{ label: string; locator: Locator }>> {
  const pills = nav.locator('[data-testid^="vf-pillnav-concept-"]');
  const count = await pills.count();
  const result: Array<{ label: string; locator: Locator }> = [];
  for (let i = 0; i < count; i++) {
    const pill = pills.nth(i);
    if (!(await pill.isVisible().catch(() => false))) continue;
    const label = await getPillLabel(pill);
    if (label) result.push({ label, locator: pill });
  }
  return result;
}

/**
 * Returns all metric sub-tab button locators visible after a concept pill is active.
 * Tries .dpt-metric-tab first, then role="tab", then role="button" as fallback.
 */
async function discoverSubTabs(
  page: Page
): Promise<Array<{ label: string; locator: Locator }>> {
  const container = page.getByTestId(SUBTAB_CONTAINER_TESTID);
  if (!(await container.isVisible().catch(() => false))) return [];

  // Try CSS class first — most specific
  let candidates = container.locator('.dpt-metric-tab');
  let count = await candidates.count();

  // Fallback: role="tab"
  if (count === 0) {
    candidates = container.getByRole('tab');
    count = await candidates.count();
  }

  // Fallback: any button inside the container
  if (count === 0) {
    candidates = container.getByRole('button');
    count = await candidates.count();
  }

  const result: Array<{ label: string; locator: Locator }> = [];
  for (let i = 0; i < count; i++) {
    const tab = candidates.nth(i);
    if (!(await tab.isVisible().catch(() => false))) continue;
    const label = await getPillLabel(tab);
    if (label) result.push({ label, locator: tab });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Login helper
// ---------------------------------------------------------------------------

async function loginAndGoToConceptViews(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set VISUAL_FORGE credentials to run Concept Views tests');

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  const pwInput = page.getByRole('textbox', { name: 'Password' });
  await expect(pwInput).toBeVisible();
  await pwInput.fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();

  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await navigateToUnifiedInsights(page);

  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible({ timeout: 15_000 });

  const conceptLink = sidebar.getByRole('link', { name: 'Concept Views' });
  if (!(await conceptLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(conceptLink).toBeVisible({ timeout: 15_000 });
  }

  await conceptLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*concept/, { timeout: 60_000 });
  await waitForVisualForgePageLoad(page);
}

// ---------------------------------------------------------------------------
// Report entry helpers
// ---------------------------------------------------------------------------

function getStepApiCalls(all: VisualForgeApiCall[], ctx: string) {
  return all.filter(c => c.context === ctx);
}

function buildEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  extraErrors: string[] = [],
  loadMs?: number
): VisualForgeNavigationReportEntry {
  const failedCalls = apiCalls.filter(c => c.status >= 400);
  const thresholdErr = loadMs !== undefined && loadMs > LOAD_TIME_THRESHOLD_MS
    ? `⏱ Load time ${loadMs.toLocaleString()}ms exceeds 10s threshold`
    : undefined;
  const allErrors = thresholdErr ? [...extraErrors, thresholdErr] : extraErrors;
  return {
    step,
    status: (allErrors.length + failedCalls.length) > 0 ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors: allErrors,
    ...(loadMs !== undefined ? { loadMs } : {})
  };
}

function logStep(label: string, stepErrors: string[], calls: VisualForgeApiCall[]) {
  const apiErrors = calls.filter(c => c.status >= 400);
  if (stepErrors.length > 0) {
    console.log(`  ✘ ${label}: STEP ERROR — ${stepErrors[0]}`);
  } else if (apiErrors.length > 0) {
    console.log(`  ✘ ${label}: ${apiErrors.length} API error(s) — ${apiErrors.map(c => `${c.method} ${c.status}`).join(', ')}`);
  } else {
    console.log(`  ✓ ${label}: OK`);
  }
}

// ---------------------------------------------------------------------------
// Test
// ---------------------------------------------------------------------------

test.describe(`Concept Views – tab validation › ${user.label}`, () => {
  test(
    'all concept tabs and sub-tabs load without 4xx/5xx errors and date filter defaults to Last 90 days',
    async ({ page }) => {
      test.setTimeout(600_000);

      const allApiCalls: VisualForgeApiCall[] = [];
      const reportEntries: VisualForgeNavigationReportEntry[] = [];
      const ctx = { value: 'Login' };

      setupVisualForgeApiMonitoring(page, allApiCalls, ctx);

      await loginAndGoToConceptViews(page, user.email, user.password);
      const landingUrl = page.url();
      const nav = page.getByTestId(CONCEPT_NAV_TESTID);

      // ── TC-1  Concept Views URL ──────────────────────────────────────────
      {
        const errors: string[] = [];
        try {
          await expect(page).toHaveURL(/\/app\/dashboard.*concept/, { timeout: 10_000 });
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry('TC-1 · Concept Views navigation', buildPortalLoginUrl(), landingUrl, [], errors));
      }

      // ── TC-2  Default date filter = "Last 90 days" ────────────────────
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
          landingUrl, page.url(), [], errors
        ));
      }

      // ── TC-3  Inner Loop is selected by default ────────────────────────
      {
        const errors: string[] = [];
        try {
          const innerTab = nav.getByTestId(LOOP_INNER_TESTID);
          await expect(innerTab).toBeVisible({ timeout: 10_000 });
          const selected = await innerTab.getAttribute('aria-selected');
          if (selected !== 'true') {
            errors.push(`"Inner Loop" tab: aria-selected="${selected}", expected "true"`);
          }
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry('TC-3 · "Inner Loop" group tab is selected by default', landingUrl, page.url(), [], errors));
      }

      // ── TC-4  Inner Loop — discover all concept pills at runtime ──────
      {
        // Ensure Inner Loop is active
        const innerTab = nav.getByTestId(LOOP_INNER_TESTID);
        if ((await innerTab.getAttribute('aria-selected')) !== 'true') {
          await innerTab.click();
          await waitForVisualForgeApiSettle(page);
        }

        const innerPills = await discoverConceptPills(nav);
        console.log(`\nInner Loop: discovered ${innerPills.length} concept pill(s): ${innerPills.map(p => p.label).join(', ')}`);

        if (innerPills.length === 0) {
          reportEntries.push(buildEntry(
            'TC-4 · Inner Loop concept pills discovery',
            landingUrl, page.url(), [],
            ['No concept pills found in Inner Loop nav — check CONCEPT_NAV_TESTID or DOM structure']
          ));
        }

        for (let i = 0; i < innerPills.length; i++) {
          const concept = innerPills[i];
          ctx.value = `Inner Loop · ${concept.label}`;
          const startUrl = page.url();
          const stepErrors: string[] = [];
          let loadMs: number | undefined;

          try {
            await dismissSharePopup(page);
            await concept.locator.scrollIntoViewIfNeeded();
            await concept.locator.click();
            loadMs = await waitForVisualForgeApiSettle(page);
            console.log(`  ⏱ Inner Loop › ${concept.label}: ${loadMs}ms`);
          } catch (e) {
            stepErrors.push((e as Error).message);
          }

          const stepCalls = getStepApiCalls(allApiCalls, ctx.value);
          reportEntries.push(buildEntry(
            `TC-4 · Inner Loop › ${concept.label}`,
            startUrl, page.url(), stepCalls, stepErrors, loadMs
          ));
          logStep(`Inner Loop › ${concept.label}`, stepErrors, stepCalls);

          // ── TC-4a  Dynamically discover & click sub-tabs (if any) ─────
          const subTabs = await discoverSubTabs(page);
          if (subTabs.length > 0) {
            console.log(`    Sub-tabs found for "${concept.label}": ${subTabs.map(s => s.label).join(', ')}`);
            for (const subTab of subTabs) {
              ctx.value = `${concept.label} sub-tab · ${subTab.label}`;
              const subStartUrl = page.url();
              const subErrors: string[] = [];
              let subLoadMs: number | undefined;

              try {
                await dismissSharePopup(page);
                await subTab.locator.scrollIntoViewIfNeeded();
                await subTab.locator.click();
                subLoadMs = await waitForVisualForgeApiSettle(page);
                console.log(`  ⏱ ${concept.label} › ${subTab.label}: ${subLoadMs}ms`);
              } catch (e) {
                subErrors.push((e as Error).message);
              }

              const subCalls = getStepApiCalls(allApiCalls, ctx.value);
              reportEntries.push(buildEntry(
                `TC-4a · ${concept.label} › ${subTab.label}`,
                subStartUrl, page.url(), subCalls, subErrors, subLoadMs
              ));
              logStep(`  ${concept.label} › ${subTab.label}`, subErrors, subCalls);
            }
          }
        }
      }

      // ── TC-5  Switch to Outer Loop ────────────────────────────────────
      {
        ctx.value = 'Switch to Outer Loop';
        const startUrl = page.url();
        const stepErrors: string[] = [];

        let outerSwitchLoadMs: number | undefined;
        try {
          await dismissSharePopup(page);
          const outerTab = nav.getByTestId(LOOP_OUTER_TESTID);
          await expect(outerTab).toBeVisible({ timeout: 10_000 });
          await outerTab.click();
          outerSwitchLoadMs = await waitForVisualForgeApiSettle(page);
          console.log(`  ⏱ Switch to Outer Loop: ${outerSwitchLoadMs}ms`);
          const selected = await outerTab.getAttribute('aria-selected');
          if (selected !== 'true') {
            stepErrors.push(`Outer Loop tab not selected after click (aria-selected="${selected}")`);
          }
        } catch (e) {
          stepErrors.push((e as Error).message);
        }

        const switchCalls = getStepApiCalls(allApiCalls, ctx.value);
        reportEntries.push(buildEntry('TC-5 · Switch to "Outer Loop" group tab', startUrl, page.url(), switchCalls, stepErrors, outerSwitchLoadMs));
        logStep('Outer Loop switch', stepErrors, switchCalls);
      }

      // ── TC-6  Outer Loop — discover all concept pills at runtime ──────
      {
        const outerPills = await discoverConceptPills(nav);
        console.log(`\nOuter Loop: discovered ${outerPills.length} concept pill(s): ${outerPills.map(p => p.label).join(', ')}`);

        if (outerPills.length === 0) {
          reportEntries.push(buildEntry(
            'TC-6 · Outer Loop concept pills discovery',
            landingUrl, page.url(), [],
            ['No concept pills found in Outer Loop nav — check CONCEPT_NAV_TESTID or DOM structure']
          ));
        }

        for (const concept of outerPills) {
          ctx.value = `Outer Loop · ${concept.label}`;
          const startUrl = page.url();
          const stepErrors: string[] = [];
          let loadMs: number | undefined;

          try {
            await dismissSharePopup(page);
            await concept.locator.scrollIntoViewIfNeeded();
            await concept.locator.click();
            loadMs = await waitForVisualForgeApiSettle(page);
            console.log(`  ⏱ Outer Loop › ${concept.label}: ${loadMs}ms`);
          } catch (e) {
            stepErrors.push((e as Error).message);
          }

          const stepCalls = getStepApiCalls(allApiCalls, ctx.value);
          reportEntries.push(buildEntry(
            `TC-6 · Outer Loop › ${concept.label}`,
            startUrl, page.url(), stepCalls, stepErrors, loadMs
          ));
          logStep(`Outer Loop › ${concept.label}`, stepErrors, stepCalls);

          // Outer Loop concepts may also have sub-tabs — discover dynamically
          const subTabs = await discoverSubTabs(page);
          if (subTabs.length > 0) {
            console.log(`    Sub-tabs found for "${concept.label}": ${subTabs.map(s => s.label).join(', ')}`);
            for (const subTab of subTabs) {
              ctx.value = `${concept.label} sub-tab · ${subTab.label}`;
              const subStartUrl = page.url();
              const subErrors: string[] = [];
              let subLoadMs: number | undefined;

              try {
                await dismissSharePopup(page);
                await subTab.locator.scrollIntoViewIfNeeded();
                await subTab.locator.click();
                subLoadMs = await waitForVisualForgeApiSettle(page);
                console.log(`  ⏱ ${concept.label} › ${subTab.label}: ${subLoadMs}ms`);
              } catch (e) {
                subErrors.push((e as Error).message);
              }

              const subCalls = getStepApiCalls(allApiCalls, ctx.value);
              reportEntries.push(buildEntry(
                `TC-6a · ${concept.label} › ${subTab.label}`,
                subStartUrl, page.url(), subCalls, subErrors, subLoadMs
              ));
              logStep(`  ${concept.label} › ${subTab.label}`, subErrors, subCalls);
            }
          }
        }
      }

      // ── TC-7  Write report ────────────────────────────────────────────
      const reportPath = writeVisualForgeConceptTabReport(reportEntries);
      console.log(`\nConcept tab validation report: ${reportPath}`);

      // ── Assert: no 4xx/5xx and no step errors ────────────────────────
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
        `Concept Views tab validation failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    }
  );
});
