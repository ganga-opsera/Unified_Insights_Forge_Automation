/**
 * Persona Views – Tab Validation (Dynamic)
 *
 * Since the app is in active development, tier names and persona tabs change
 * frequently. This test discovers all tier tabs and persona pills at runtime —
 * no hardcoded testIds for individual pills — so it stays valid as the app evolves.
 *
 * After login:
 *  TC-1  Verify Persona Views loads with URL containing /persona
 *  TC-2  Verify default date filter = "Last 90 days"
 *  TC-3  Verify first tier tab (Leadership) is selected by default
 *  TC-4  Dynamically discover all Leadership persona pills → click each → capture 4xx/5xx
 *  TC-5  Dynamically discover the second tier tab (Persona/Staff) → switch to it
 *  TC-6  Dynamically discover all Persona pills → scroll into view → click each → capture 4xx/5xx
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
  writeVisualForgePersonaTabReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// ---------------------------------------------------------------------------
// Credentials — suite index 1 picks the secondary user (manideep)
// ---------------------------------------------------------------------------

const user = resolveTestUser(1);

// ---------------------------------------------------------------------------
// Stable data-testid anchors (containers only — no individual pill testIds)
// ---------------------------------------------------------------------------

// Root nav container for persona nav
const PERSONA_NAV_TESTID  = 'vf-pillnav-persona';

// Tier (group) tabs — only the leadership testid is stable; the second tier
// was renamed from "Staff" to "Persona" in the UI so we discover it dynamically
const TIER_LEADERSHIP_TESTID = 'vf-pillnav-tier-leadership';

// Date filter button
const DATE_BUTTON_TESTID = 'concept-filters-date-button';

// ---------------------------------------------------------------------------
// Share popup dismiss helper
// ---------------------------------------------------------------------------

/**
 * Dismisses the share popup if it is open.
 * The vf-share-popup__backdrop overlay intercepts pointer events and blocks
 * clicks on persona pills / tier tabs. Close it with Escape, then verify
 * the backdrop is gone before proceeding.
 */
async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});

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
 * Extracts the visible display label from a pill element.
 * Pill elements sometimes have nested <span> tags that append extra text
 * (e.g. "inner" / "outer" badges) — we take only the direct text content.
 */
async function getPillLabel(pill: Locator): Promise<string> {
  const raw = ((await pill.innerText().catch(() => '')) ?? '').trim();
  // Take only the first non-empty line to drop newline-separated count badges (e.g. "Persona\n7")
  const firstLine = raw.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? raw;
  return firstLine.replace(/\s+(inner|outer|new)$/i, '').trim();
}

/**
 * Discovers all persona pill locators currently visible in the nav.
 * Matches [data-testid^="vf-pillnav-persona-"] — individual pill buttons,
 * distinct from tier tabs which use [data-testid^="vf-pillnav-tier-"].
 */
async function discoverPersonaPills(
  nav: Locator
): Promise<Array<{ label: string; locator: Locator }>> {
  const pills = nav.locator('[data-testid^="vf-pillnav-persona-"]');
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
 * Discovers the second tier tab (Persona / Staff) dynamically by testId pattern.
 * Falls back to any tier tab that is NOT the Leadership tab.
 */
async function discoverSecondTierTab(
  nav: Locator
): Promise<{ label: string; locator: Locator } | null> {
  // All tier tabs share the prefix vf-pillnav-tier-
  const tierTabs = nav.locator('[data-testid^="vf-pillnav-tier-"]');
  const count = await tierTabs.count();
  for (let i = 0; i < count; i++) {
    const tab = tierTabs.nth(i);
    const testId = await tab.getAttribute('data-testid');
    if (testId === TIER_LEADERSHIP_TESTID) continue; // skip Leadership
    if (!(await tab.isVisible().catch(() => false))) continue;
    const label = await getPillLabel(tab);
    return { label, locator: tab };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Login helper
// ---------------------------------------------------------------------------

async function loginAndGoToPersonaViews(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set VISUAL_FORGE credentials to run Persona Views tests');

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
  await expect(sidebar).toBeVisible();

  const personaLink = sidebar.getByRole('link', { name: 'Persona Views' });
  if (!(await personaLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(personaLink).toBeVisible({ timeout: 10_000 });
  }

  await personaLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 60_000 });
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
    ...(loadMs !== undefined ? { loadMs } : {}),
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

test.describe(`Persona Views – tab validation › ${user.label}`, () => {
  test(
    'all persona tabs load without 4xx/5xx errors and date filter defaults to Last 90 days',
    async ({ page }) => {
      test.setTimeout(600_000);

      const allApiCalls: VisualForgeApiCall[]              = [];
      const reportEntries: VisualForgeNavigationReportEntry[] = [];
      const ctx = { value: 'Login' };

      setupVisualForgeApiMonitoring(page, allApiCalls, ctx);

      await loginAndGoToPersonaViews(page, user.email, user.password);
      const landingUrl = page.url();
      const nav = page.getByTestId(PERSONA_NAV_TESTID);

      // ── TC-1  Persona Views URL ────────────────────────────────────────
      {
        const errors: string[] = [];
        try {
          await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 10_000 });
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry('TC-1 · Persona Views navigation', buildPortalLoginUrl(), landingUrl, [], errors));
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

      // ── TC-3  Leadership tier is selected by default ───────────────────
      {
        const errors: string[] = [];
        try {
          const leadershipTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
          await expect(leadershipTab).toBeVisible({ timeout: 10_000 });
          const selected = await leadershipTab.getAttribute('aria-selected');
          if (selected !== 'true') {
            errors.push(`Leadership tier tab: aria-selected="${selected}", expected "true"`);
          }
        } catch (e) {
          errors.push((e as Error).message);
        }
        reportEntries.push(buildEntry('TC-3 · Leadership tier is selected by default', landingUrl, page.url(), [], errors));
      }

      // ── TC-4  Leadership persona pills — dynamic discovery ─────────────
      {
        // Ensure Leadership tier is active
        const leadershipTierTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
        if ((await leadershipTierTab.getAttribute('aria-selected')) !== 'true') {
          await leadershipTierTab.click();
          await waitForVisualForgeApiSettle(page);
        }

        const leadershipPills = await discoverPersonaPills(nav);
        console.log(`\nLeadership tier: discovered ${leadershipPills.length} pill(s): ${leadershipPills.map(p => p.label).join(', ')}`);

        if (leadershipPills.length === 0) {
          reportEntries.push(buildEntry(
            'TC-4 · Leadership pills discovery',
            landingUrl, page.url(), [],
            ['No persona pills found under Leadership tier — check PERSONA_NAV_TESTID or DOM structure']
          ));
        }

        for (const persona of leadershipPills) {
          ctx.value = `Leadership · ${persona.label}`;
          const startUrl = page.url();
          const stepErrors: string[] = [];
          let loadMs: number | undefined;

          try {
            await dismissSharePopup(page);
            await persona.locator.scrollIntoViewIfNeeded();
            await persona.locator.click();
            loadMs = await waitForVisualForgeApiSettle(page);
            console.log(`  ⏱ Leadership › ${persona.label}: ${loadMs}ms`);
          } catch (e) {
            stepErrors.push((e as Error).message);
          }

          const stepCalls = getStepApiCalls(allApiCalls, ctx.value);
          reportEntries.push(buildEntry(`TC-4 · Leadership › ${persona.label}`, startUrl, page.url(), stepCalls, stepErrors, loadMs));
          logStep(`Leadership › ${persona.label}`, stepErrors, stepCalls);
        }
      }

      // ── TC-5  Switch to second tier (Persona / Staff) — dynamic ───────
      {
        ctx.value = 'Switch to Persona tier';
        const startUrl = page.url();
        const stepErrors: string[] = [];

        const secondTier = await discoverSecondTierTab(nav);
        if (!secondTier) {
          stepErrors.push('Could not find second tier tab — only Leadership tier visible');
          reportEntries.push(buildEntry('TC-5 · Switch to Persona tier', startUrl, page.url(), [], stepErrors));
        } else {
          console.log(`\nSwitching to second tier: "${secondTier.label}"`);
          let tierLoadMs: number | undefined;
          try {
            await dismissSharePopup(page);
            await secondTier.locator.scrollIntoViewIfNeeded();
            await secondTier.locator.click();
            tierLoadMs = await waitForVisualForgeApiSettle(page);
            console.log(`  ⏱ Switch to "${secondTier.label}" tier: ${tierLoadMs}ms`);
            const selected = await secondTier.locator.getAttribute('aria-selected');
            if (selected !== 'true') {
              stepErrors.push(`"${secondTier.label}" tier tab not selected after click (aria-selected="${selected}")`);
            }
          } catch (e) {
            stepErrors.push((e as Error).message);
          }

          const switchCalls = getStepApiCalls(allApiCalls, ctx.value);
          reportEntries.push(buildEntry(`TC-5 · Switch to "${secondTier.label}" tier`, startUrl, page.url(), switchCalls, stepErrors, tierLoadMs));
          logStep(`Switch to "${secondTier.label}" tier`, stepErrors, switchCalls);
        }
      }

      // ── TC-6  Persona (second tier) pills — dynamic discovery + scroll ─
      {
        const personaPills = await discoverPersonaPills(nav);
        console.log(`\nPersona tier: discovered ${personaPills.length} pill(s): ${personaPills.map(p => p.label).join(', ')}`);

        if (personaPills.length === 0) {
          reportEntries.push(buildEntry(
            'TC-6 · Persona tier pills discovery',
            landingUrl, page.url(), [],
            ['No persona pills found under Persona tier — tier switch may have failed or testId changed']
          ));
        }

        for (const persona of personaPills) {
          ctx.value = `Persona · ${persona.label}`;
          const startUrl = page.url();
          const stepErrors: string[] = [];
          let loadMs: number | undefined;

          try {
            await dismissSharePopup(page);
            await persona.locator.scrollIntoViewIfNeeded();
            await persona.locator.click();
            loadMs = await waitForVisualForgeApiSettle(page);
            console.log(`  ⏱ Persona › ${persona.label}: ${loadMs}ms`);
          } catch (e) {
            stepErrors.push((e as Error).message);
          }

          const stepCalls = getStepApiCalls(allApiCalls, ctx.value);
          reportEntries.push(buildEntry(`TC-6 · Persona › ${persona.label}`, startUrl, page.url(), stepCalls, stepErrors, loadMs));
          logStep(`Persona › ${persona.label}`, stepErrors, stepCalls);
        }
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
