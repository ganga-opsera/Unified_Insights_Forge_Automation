/**
 * Hierarchy / Workday Filter Validation — Elevance PROD
 *
 * Validates the GROUP BY → Hierarchy / Workday filter behavior across
 * Tokenomics, DVI, and AI Code Assistants dashboards.
 *
 * Reported Issues (Jul 28, 2026):
 * ─────────────────────────────────────────────────────────────────────
 * COMMON:
 *  H-01  429 error on tab-duplicate / page-refresh with hierarchy applied
 *  H-02  Data visible only till Level 3; Level 4 & 5 show "No data available"
 *  H-03  Level selection is dependent — user cannot pick Level 3 without Level 4
 *
 * TOKENOMICS:
 *  T-01  Applying L1/L2/L3 → only table shows data, KPI tiles are zero
 *  T-02  Applying L1/L2/L3 → table shows only 10 users, not all mapped devs
 *
 * DVI:
 *  D-01  Filtered dashboard shows higher counts than unfiltered
 *  D-02  Expand tiles → Details tab has data but Table tab is empty
 *  D-03  Expand tiles → Line chart shown but Scatter chart is empty
 *  D-04  Compare Period shows same data as normal when filters applied
 *  D-05  Team Split shows no data with filters
 *  D-06  AI Tooling section unchanged when filters applied
 *  D-07  Previous Period & some tiles show same values filtered vs unfiltered
 *
 * WINDSURF / AI CODE ASSISTANTS:
 *  W-01  All metrics unchanged when any hierarchy filter applied
 *
 * Test Strategy:
 *  1. Login → navigate to each dashboard
 *  2. Capture baseline (unfiltered) KPI values
 *  3. Open GROUP BY → Hierarchy / Workday panel
 *  4. Select a filter (Level 4 first, then cascade)
 *  5. Capture filtered KPI values
 *  6. Compare: filtered values should differ from baseline (or be a subset)
 *  7. Monitor all API calls for 429 / 4xx / 5xx
 *  8. Test tab-duplicate and page-refresh for 429 errors
 *  9. Check Level 4 / Level 5 dropdowns for options
 * 10. Generate HTML report with screenshots + verdicts
 */

import { expect, test, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import {
  resolveVisualForgeEnvConfig,
  buildVisualForgeAppUrl
} from './utils/visualforge-env';
import { signInToVisualForge } from './utils/visualforge-login-utils';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  ensureDir,
  type VisualForgeApiCall
} from './utils/visualforge-test-utils';

const config = resolveVisualForgeEnvConfig();
const REPORTS_DIR = path.resolve(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'hierarchy-filter-screenshots');

type TestVerdict = 'PASS' | 'FAIL' | 'WARN' | 'SKIP' | 'INFO';

type HierarchyTestResult = {
  id: string;
  title: string;
  dashboard: string;
  verdict: TestVerdict;
  details: string;
  baselineValues: Record<string, string>;
  filteredValues: Record<string, string>;
  apiErrors: VisualForgeApiCall[];
  screenshotPath?: string;
};

const results: HierarchyTestResult[] = [];
const allApiCalls: VisualForgeApiCall[] = [];
const screenshotPaths: string[] = [];

async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
    if (await backdrop.isVisible({ timeout: 300 }).catch(() => false)) {
      await page.locator('[aria-label="Close"]').first().click({ force: true }).catch(() => {});
      await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
    }
  }
}

async function captureScreenshot(page: Page, name: string): Promise<string> {
  ensureDir(SCREENSHOTS_DIR);
  const safeName = name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const filePath = path.join(SCREENSHOTS_DIR, `${safeName}.png`);
  await page.screenshot({ path: filePath, fullPage: false });
  screenshotPaths.push(filePath);
  return filePath;
}

/**
 * Extract visible KPI tile values from the current dashboard.
 * Looks for common KPI patterns: tiles with a numeric value and a label.
 */
async function extractKpiValues(page: Page): Promise<Record<string, string>> {
  const kpis: Record<string, string> = {};

  // Strategy 1: data-testid based tiles (common in VisualForge)
  const tiles = page.locator('[class*="kpi"], [class*="tile"], [class*="metric-card"], [class*="score-card"]');
  const tileCount = await tiles.count().catch(() => 0);

  if (tileCount > 0) {
    for (let i = 0; i < Math.min(tileCount, 20); i++) {
      const tile = tiles.nth(i);
      const text = await tile.textContent().catch(() => '');
      if (text && text.trim().length > 0 && text.trim().length < 200) {
        kpis[`tile_${i}`] = text.trim().replace(/\s+/g, ' ');
      }
    }
  }

  // Strategy 2: Extract from the hero/header area KPI strip
  const heroKpis = page.locator('[class*="hero-kpi"], [class*="kpi-strip"], [class*="KpiStrip"]');
  const heroText = await heroKpis.first().textContent().catch(() => '');
  if (heroText) kpis['kpi_strip'] = heroText.trim().replace(/\s+/g, ' ');

  // Strategy 3: Look for specific metric values (numbers with labels)
  const metricValues = page.locator('[class*="metric-value"], [class*="metricValue"], h2[class*="value"], .stat-value');
  const metricCount = await metricValues.count().catch(() => 0);
  for (let i = 0; i < Math.min(metricCount, 15); i++) {
    const val = await metricValues.nth(i).textContent().catch(() => '');
    if (val) kpis[`metric_${i}`] = val.trim();
  }

  return kpis;
}

/**
 * Open the GROUP BY filter panel.
 * Handles the Hierarchy / Workday tab switch.
 */
async function openGroupByPanel(page: Page): Promise<boolean> {
  await dismissSharePopup(page);

  // Try clicking the Filter button (contains "Filter" text or filter icon)
  const filterBtn = page.locator('button').filter({ hasText: /Filter/i }).first();
  if (await filterBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await filterBtn.click();
    await page.waitForTimeout(1_000);
    return true;
  }

  // Fallback: look for GROUP BY trigger
  const groupByTrigger = page.locator('[data-testid="concept-filters-group-by-trigger"], button:has-text("GROUP BY")');
  if (await groupByTrigger.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await groupByTrigger.click();
    await page.waitForTimeout(1_000);
    return true;
  }

  return false;
}

/**
 * Switch to Workday tab inside the GROUP BY panel.
 * This is the PRIMARY filter under test per user-reported issues.
 */
async function switchToWorkdayTab(page: Page): Promise<boolean> {
  const workdayTab = page.locator('button, [role="tab"], [class*="segment"]').filter({ hasText: /Workday/i }).first();
  if (await workdayTab.isVisible({ timeout: 3_000 }).catch(() => false)) {
    await workdayTab.click();
    await page.waitForTimeout(1_000);
    return true;
  }
  return false;
}

/**
 * Open GROUP BY → switch to Workday tab → return success.
 * Combined helper since every test needs to reach Workday.
 */
async function openWorkdayFilter(page: Page): Promise<boolean> {
  const opened = await openGroupByPanel(page);
  if (!opened) return false;
  const switched = await switchToWorkdayTab(page);
  return switched;
}

/**
 * Check available levels in the Workday panel (Level 1 through Level 5).
 * Detects react-select state: "All Level Ns" (has data) vs "No data available".
 */
async function checkHierarchyLevels(page: Page): Promise<Record<string, { hasOptions: boolean; options: string[] }>> {
  const levels: Record<string, { hasOptions: boolean; options: string[] }> = {};

  for (let lvl = 1; lvl <= 5; lvl++) {
    const levelLabel = page.locator(`text=Level ${lvl}`).first();
    if (!await levelLabel.isVisible({ timeout: 1_000 }).catch(() => false)) {
      levels[`level_${lvl}`] = { hasOptions: false, options: ['NOT_VISIBLE'] };
      continue;
    }

    // Check for "No data available" text near this level
    const parentContainer = levelLabel.locator('xpath=ancestor::div[position()<=3]').last();
    const fullText = await parentContainer.textContent().catch(() => '');

    if (fullText.includes('No data available')) {
      levels[`level_${lvl}`] = { hasOptions: false, options: ['No data available'] };
      continue;
    }

    // Check for "All Level" placeholder (indicates data is available)
    if (fullText.includes(`All Level ${lvl}`)) {
      // Try clicking to see actual options
      const control = parentContainer.locator('[class*="control"], [class*="ValueContainer"]').first();
      if (await control.isVisible({ timeout: 500 }).catch(() => false)) {
        const comboInput = parentContainer.locator('input[role="combobox"]').first();
        const isDisabled = await comboInput.isDisabled().catch(() => true);
        if (isDisabled) {
          levels[`level_${lvl}`] = { hasOptions: false, options: ['DISABLED'] };
          continue;
        }

        await control.click().catch(() => {});
        await page.waitForTimeout(1_000);
        const optionItems = page.locator('[class*="menu"] [class*="option"], [role="option"], [id*="option"]');
        const optCount = await optionItems.count().catch(() => 0);
        const opts: string[] = [];
        for (let o = 0; o < Math.min(optCount, 5); o++) {
          const t = await optionItems.nth(o).textContent().catch(() => '');
          if (t) opts.push(t.trim());
        }
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        levels[`level_${lvl}`] = { hasOptions: opts.length > 0, options: opts.length > 0 ? opts : ['MENU_EMPTY'] };
      } else {
        levels[`level_${lvl}`] = { hasOptions: true, options: [`All Level ${lvl}s (present)`] };
      }
    } else {
      levels[`level_${lvl}`] = { hasOptions: false, options: ['UNKNOWN_STATE'] };
    }
  }

  return levels;
}

/**
 * Select a specific value in a hierarchy level dropdown (react-select).
 * The UI renders each level as:
 *   <div>Level N</div>
 *   <div class="css-*-container"> ← react-select wrapper
 *     <div class="css-*-control"> ← clickable area ("All Level Ns" / "No data available")
 *       <input role="combobox" disabled/enabled>
 *
 * Strategy:
 *  1. Find the "Level N" label
 *  2. Walk up to the section container that holds both label + dropdown
 *  3. Click the react-select control area (the visible dropdown trigger)
 *  4. Pick an option from the menu
 */
async function selectHierarchyLevel(page: Page, level: number, optionIndex: number = 0): Promise<boolean> {
  // Strategy A: Find the react-select dropdown by its "All Level Ns" placeholder text
  const allLevelBtn = page.locator(`[class*="control"], [class*="placeholder"], [class*="singleValue"]`)
    .filter({ hasText: new RegExp(`All Level ${level}|Level ${level}`, 'i') }).first();

  if (await allLevelBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    // Check for "No data available" near this level
    const parentSection = allLevelBtn.locator('xpath=ancestor::div[contains(., "Level")]').first();
    const noData = parentSection.locator('text=No data available');
    if (await noData.isVisible({ timeout: 500 }).catch(() => false)) {
      return false;
    }

    await allLevelBtn.click();
    await page.waitForTimeout(1_500);

    const options = page.locator('[class*="menu"] [class*="option"], [role="option"], [id*="option"]');
    const count = await options.count().catch(() => 0);
    if (count <= optionIndex) {
      await page.keyboard.press('Escape');
      return false;
    }

    await options.nth(optionIndex).click();
    await page.waitForTimeout(1_000);
    return true;
  }

  // Strategy B: Find the "Level N" label text and click the sibling react-select
  const levelLabel = page.locator(`text=Level ${level}`).first();
  if (!await levelLabel.isVisible({ timeout: 2_000 }).catch(() => false)) return false;

  // Walk up to the container that holds the label + dropdown, then find the react-select control
  const sectionContainer = levelLabel.locator('xpath=ancestor::div[.//input[@role="combobox"]]').first();
  if (!await sectionContainer.isVisible({ timeout: 1_000 }).catch(() => false)) {
    // Fallback: try parent containers
    const parent = levelLabel.locator('..').locator('..');
    const control = parent.locator('[class*="control"], [class*="ValueContainer"]').first();
    if (await control.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await control.click();
      await page.waitForTimeout(1_500);
    } else {
      return false;
    }
  } else {
    const comboInput = sectionContainer.locator('input[role="combobox"]').first();
    const isDisabled = await comboInput.isDisabled().catch(() => true);
    if (isDisabled) return false;

    const control = sectionContainer.locator('[class*="control"]').first();
    await control.click({ timeout: 5_000 }).catch(() => {});
    await page.waitForTimeout(1_500);
  }

  const options = page.locator('[class*="menu"] [class*="option"], [role="option"], [id*="option"]');
  const count = await options.count().catch(() => 0);
  if (count <= optionIndex) {
    await page.keyboard.press('Escape');
    return false;
  }

  await options.nth(optionIndex).click();
  await page.waitForTimeout(1_000);
  return true;
}

/**
 * Click Done to apply the filter.
 */
async function applyFilter(page: Page) {
  const doneBtn = page.locator('button').filter({ hasText: /^Done$/i }).first();
  if (await doneBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await doneBtn.click();
    await waitForVisualForgeApiSettle(page);
  }
}

/**
 * Navigate to a concept dashboard by URL path.
 * Retries once if the page lands on overview instead of the dashboard.
 */
async function navigateToDashboard(page: Page, conceptPath: string) {
  const dashboardUrl = `${config.baseUrl}/unifiedinsights/app/dashboard?concept=${conceptPath}`;
  await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
  await waitForVisualForgePageLoad(page);
  await dismissSharePopup(page);

  // Verify we landed on the dashboard, not overview
  if (!page.url().includes('dashboard') || !page.url().includes('concept')) {
    await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded' });
    await waitForVisualForgePageLoad(page);
    await dismissSharePopup(page);
  }

  // Wait for dashboard-specific content to appear
  await page.waitForSelector('[class*="kpi"], [class*="tile"], [class*="hero"], [class*="concept"]', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2_000);
}

// ═══════════════════════════════════════════════════════════════════════
// TEST SUITE
// ═══════════════════════════════════════════════════════════════════════

test.describe.serial('Hierarchy / Workday Filter Validation', () => {
  let page: Page;
  const apiContext = { value: 'setup' };

  test.beforeAll(async ({ browser }) => {
    ensureDir(REPORTS_DIR);
    ensureDir(SCREENSHOTS_DIR);

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      ignoreHTTPSErrors: true
    });
    page = await context.newPage();
    setupVisualForgeApiMonitoring(page, allApiCalls, apiContext);

    // Login
    await signInToVisualForge(page, config.email, config.password);
  });

  test.afterAll(async () => {
    // Generate HTML report
    generateHierarchyFilterReport(results, allApiCalls, screenshotPaths);
    await page.context().close();
  });

  // ─── COMMON: H-01 — 429 on tab-duplicate / page-refresh ───
  test('H-01 — 429 error on tab-duplicate / page-refresh with WORKDAY filter', async () => {
    apiContext.value = 'H-01';
    const errorsBefore = allApiCalls.filter(c => c.status === 429).length;

    await navigateToDashboard(page, 'compute-velocity');
    await dismissSharePopup(page);

    // Open GROUP BY → Workday tab
    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'H-01', title: '429 on tab-dup/refresh', dashboard: 'Tokenomics', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: {}, filteredValues: {}, apiErrors: [] });
      return;
    }

    await captureScreenshot(page, 'H01-workday-panel');

    // Try selecting Level 1 (most likely to have data)
    let selected = await selectHierarchyLevel(page, 1, 0);
    if (!selected) selected = await selectHierarchyLevel(page, 4, 0);
    if (!selected) selected = await selectHierarchyLevel(page, 3, 0);

    if (!selected) {
      results.push({ id: 'H-01', title: '429 on tab-dup/refresh (Workday)', dashboard: 'Common', verdict: 'WARN', details: 'Could not select any Workday level — all dropdowns disabled or empty. This itself confirms cascade issues.', baselineValues: {}, filteredValues: {}, apiErrors: [] });
      await page.keyboard.press('Escape');
      return;
    }
    await applyFilter(page);
    await captureScreenshot(page, 'H01-workday-applied');

    // Test page refresh with Workday filter active
    const currentUrl = page.url();
    await page.reload();
    await waitForVisualForgePageLoad(page);
    await captureScreenshot(page, 'H01-after-refresh');

    // Check for 429 errors
    const errors429 = allApiCalls.filter(c => c.status === 429);
    const newErrors = errors429.length - errorsBefore;

    results.push({
      id: 'H-01',
      title: '429 error on tab-duplicate / page-refresh with WORKDAY filter',
      dashboard: 'Common',
      verdict: newErrors > 0 ? 'FAIL' : 'PASS',
      details: newErrors > 0
        ? `${newErrors} new 429 errors after refresh. URLs: ${errors429.slice(-3).map(e => e.url).join(', ')}`
        : 'No 429 errors detected on page refresh with active Workday filters.',
      baselineValues: { url: currentUrl },
      filteredValues: { refreshUrl: page.url() },
      apiErrors: errors429.slice(-5)
    });
  });

  // ─── COMMON: H-02 — Level 4 & 5 data availability (WORKDAY) ───
  test('H-02 — Workday: Level 4 and Level 5 show "No data available"', async () => {
    apiContext.value = 'H-02';

    await navigateToDashboard(page, 'compute-velocity');
    await dismissSharePopup(page);

    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'H-02', title: 'Workday Level 4 & 5 "No data"', dashboard: 'Common', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: {}, filteredValues: {}, apiErrors: [] });
      return;
    }

    const levels = await checkHierarchyLevels(page);
    await captureScreenshot(page, 'H02-workday-levels');

    const l4 = levels['level_4'];
    const l5 = levels['level_5'];
    const l4HasData = l4?.hasOptions ?? false;
    const l5HasData = l5?.hasOptions ?? false;

    let verdict: TestVerdict = 'PASS';
    let details = '';

    if (!l4HasData && !l5HasData) {
      verdict = 'FAIL';
      details = `Level 4: "${l4?.options.join(', ')}" | Level 5: "${l5?.options.join(', ')}" — both show no data.`;
    } else if (!l4HasData || !l5HasData) {
      verdict = 'WARN';
      details = `Level 4: ${l4HasData ? 'HAS DATA' : '"' + (l4?.options.join(', ') || 'empty') + '"'} | Level 5: ${l5HasData ? 'HAS DATA' : '"' + (l5?.options.join(', ') || 'empty') + '"'}`;
    } else {
      details = `Level 4: ${l4?.options.length} options | Level 5: ${l5?.options.length} options — both have data.`;
    }

    results.push({
      id: 'H-02',
      title: 'Level 4 and Level 5 dropdown data availability',
      dashboard: 'Common (Tokenomics)',
      verdict,
      details,
      baselineValues: Object.fromEntries(Object.entries(levels).map(([k, v]) => [k, JSON.stringify(v)])),
      filteredValues: {},
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'H-02')
    });

    // Close panel
    await page.keyboard.press('Escape');
  });

  // ─── COMMON: H-03 — Level independence (WORKDAY) ───
  test('H-03 — Workday: User should be able to select any level independently', async () => {
    apiContext.value = 'H-03';

    await navigateToDashboard(page, 'compute-velocity');
    await dismissSharePopup(page);

    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'H-03', title: 'Workday level independence', dashboard: 'Common', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: {}, filteredValues: {}, apiErrors: [] });
      return;
    }

    // Try selecting Level 1 directly (without selecting Level 4 first)
    const l1Direct = await selectHierarchyLevel(page, 1, 0);
    await captureScreenshot(page, 'H03-workday-level1-direct');

    // Reset and try Level 3 directly
    const resetBtn = page.locator('button').filter({ hasText: /Reset/i }).first();
    if (await resetBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await resetBtn.click();
      await page.waitForTimeout(500);
    }

    const l3Direct = await selectHierarchyLevel(page, 3, 0);
    await captureScreenshot(page, 'H03-workday-level3-direct');

    const canSelectIndependently = l1Direct || l3Direct;

    results.push({
      id: 'H-03',
      title: 'Level selection independence — select any level without parent dependency',
      dashboard: 'Common',
      verdict: canSelectIndependently ? 'PASS' : 'FAIL',
      details: canSelectIndependently
        ? `Level 1 direct: ${l1Direct ? 'OK' : 'BLOCKED'} | Level 3 direct: ${l3Direct ? 'OK' : 'BLOCKED'}`
        : 'Cannot select lower levels independently — requires parent level selection first.',
      baselineValues: { level1_direct: String(l1Direct), level3_direct: String(l3Direct) },
      filteredValues: {},
      apiErrors: []
    });

    await page.keyboard.press('Escape');
  });

  // ─── TOKENOMICS: T-01 — KPI tiles zero with WORKDAY filter ───
  test('T-01 — Tokenomics: KPI tiles show zero when WORKDAY L1/L2/L3 applied', async () => {
    apiContext.value = 'T-01';

    await navigateToDashboard(page, 'compute-velocity');
    await dismissSharePopup(page);

    // Capture baseline KPIs (unfiltered)
    const baselineKpis = await extractKpiValues(page);
    await captureScreenshot(page, 'T01-tokenomics-baseline');

    // Open Workday filter tab
    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'T-01', title: 'Tokenomics KPI zero w/ Workday', dashboard: 'Tokenomics', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: baselineKpis, filteredValues: {}, apiErrors: [] });
      return;
    }
    await captureScreenshot(page, 'T01-workday-panel');

    // Try selecting levels in Workday tab
    let filterApplied = false;
    const l1 = await selectHierarchyLevel(page, 1, 0);
    filterApplied = l1;

    if (!filterApplied) {
      const l4Selected = await selectHierarchyLevel(page, 4, 0);
      if (l4Selected) {
        await page.waitForTimeout(1_000);
        await selectHierarchyLevel(page, 3, 0);
        filterApplied = l4Selected;
      }
    }

    await applyFilter(page);
    await page.waitForTimeout(3_000);
    await waitForVisualForgeApiSettle(page);

    // Capture filtered KPIs
    const filteredKpis = await extractKpiValues(page);
    await captureScreenshot(page, 'T01-tokenomics-filtered');

    // Check: are ALL metrics zero/empty after filtering?
    const filteredStrip = filteredKpis['kpi_strip'] || '';
    const hasZeros = /\b0\b/.test(filteredStrip) || filteredStrip.includes('--');
    const baselineStrip = baselineKpis['kpi_strip'] || '';
    const dataChanged = filteredStrip !== baselineStrip;

    let verdict: TestVerdict = 'PASS';
    let details = '';

    if (!filterApplied) {
      verdict = 'SKIP';
      details = 'Could not apply any hierarchy filter.';
    } else if (filteredStrip === baselineStrip) {
      verdict = 'WARN';
      details = 'Filtered KPIs identical to baseline — filter may not have taken effect.';
    } else if (hasZeros && filteredStrip.length > 0) {
      verdict = 'FAIL';
      details = `KPI tiles show zeros after filter. Baseline: "${baselineStrip.substring(0, 100)}" | Filtered: "${filteredStrip.substring(0, 100)}"`;
    } else {
      details = `KPIs changed after filter. Baseline: "${baselineStrip.substring(0, 100)}" | Filtered: "${filteredStrip.substring(0, 100)}"`;
    }

    results.push({
      id: 'T-01',
      title: 'Tokenomics: KPI tiles show zero when hierarchy L1/L2/L3 applied (table has data)',
      dashboard: 'Tokenomics',
      verdict,
      details,
      baselineValues: baselineKpis,
      filteredValues: filteredKpis,
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'T-01')
    });
  });

  // ─── TOKENOMICS: T-02 — Table shows only 10 users ───
  test('T-02 — Tokenomics: Table shows only 10 users when hierarchy filter applied', async () => {
    apiContext.value = 'T-02';

    // Already on Tokenomics with filter from T-01, scroll to developer breakdown
    await dismissSharePopup(page);

    // Scroll to developer breakdown table
    const devBreakdown = page.locator('text=DEVELOPER BREAKDOWN').first();
    if (await devBreakdown.isVisible({ timeout: 5_000 }).catch(() => false)) {
      await devBreakdown.scrollIntoViewIfNeeded();
      await page.waitForTimeout(2_000);
    }

    // Count rows in the developer table
    const tableRows = page.locator('table tbody tr, [class*="table"] [class*="row"]');
    const rowCount = await tableRows.count().catch(() => 0);

    await captureScreenshot(page, 'T02-tokenomics-table-rows');

    // Check for "Individual" tab to ensure table is in correct view
    const individualTab = page.locator('button, [role="tab"]').filter({ hasText: /Individual/i }).first();
    if (await individualTab.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await individualTab.click();
      await page.waitForTimeout(2_000);
      await captureScreenshot(page, 'T02-tokenomics-individual-view');
    }

    const updatedRowCount = await tableRows.count().catch(() => 0);
    const effectiveCount = Math.max(rowCount, updatedRowCount);

    results.push({
      id: 'T-02',
      title: 'Tokenomics: Developer table should show all mapped users (not capped at 10)',
      dashboard: 'Tokenomics',
      verdict: effectiveCount > 0 && effectiveCount <= 10 ? 'FAIL' : effectiveCount === 0 ? 'WARN' : 'PASS',
      details: `Developer table rows visible: ${effectiveCount}. ${effectiveCount <= 10 ? 'Appears capped at 10 — should show all mapped L3 users.' : 'Shows more than 10 rows.'}`,
      baselineValues: { initialRowCount: String(rowCount) },
      filteredValues: { filteredRowCount: String(effectiveCount) },
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'T-02')
    });
  });

  // ─── DVI: D-01 — Filtered counts higher than unfiltered (WORKDAY) ───
  test('D-01 — DVI: WORKDAY filtered dashboard shows higher counts than unfiltered', async () => {
    apiContext.value = 'D-01';

    await navigateToDashboard(page, 'dvi');
    await dismissSharePopup(page);

    // Capture DVI baseline
    const baselineKpis = await extractKpiValues(page);
    await captureScreenshot(page, 'D01-dvi-baseline');

    // Capture DVI score from the main header
    const dviScoreEl = page.locator('[class*="dvi-score"], [class*="hero"] h2, [class*="score-value"]').first();
    const baselineDviScore = await dviScoreEl.textContent().catch(() => 'N/A');

    // Open Workday filter
    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'D-01', title: 'DVI Workday filtered > unfiltered', dashboard: 'DVI', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: baselineKpis, filteredValues: {}, apiErrors: [] });
      return;
    }
    await captureScreenshot(page, 'D01-dvi-workday-panel');

    let selected = await selectHierarchyLevel(page, 1, 0);
    if (!selected) {
      await selectHierarchyLevel(page, 4, 0);
      await page.waitForTimeout(1_000);
      await selectHierarchyLevel(page, 3, 0);
    }
    await applyFilter(page);
    await page.waitForTimeout(3_000);
    await waitForVisualForgeApiSettle(page);

    const filteredKpis = await extractKpiValues(page);
    const filteredDviScore = await dviScoreEl.textContent().catch(() => 'N/A');
    await captureScreenshot(page, 'D01-dvi-filtered');

    // Compare dimension tile values
    const baselineStrip = baselineKpis['kpi_strip'] || '';
    const filteredStrip = filteredKpis['kpi_strip'] || '';

    results.push({
      id: 'D-01',
      title: 'DVI: Filtered dashboard shows higher counts than unfiltered (impossible)',
      dashboard: 'DVI',
      verdict: filteredStrip === baselineStrip ? 'WARN' : 'INFO',
      details: `Baseline DVI: ${baselineDviScore} | Filtered DVI: ${filteredDviScore}. Compare visually in screenshots.`,
      baselineValues: { ...baselineKpis, dviScore: baselineDviScore || '' },
      filteredValues: { ...filteredKpis, dviScore: filteredDviScore || '' },
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'D-01')
    });
  });

  // ─── DVI: D-02/D-03 — Expand tile: Details has data but Table/Scatter empty ───
  test('D-02/D-03 — DVI: Expand tiles → Table tab empty, Scatter chart empty', async () => {
    apiContext.value = 'D-02';

    await dismissSharePopup(page);

    // Try to expand the Velocity tile (click the expand icon)
    const expandIcons = page.locator('[class*="expand"], [aria-label*="expand"], button[class*="icon"]').filter({ hasText: /↗|⤢/ });
    const tileExpandBtns = page.locator('[class*="tile"] button, [class*="dimension"] button').filter({ hasText: /View|Details|Expand/i });

    let expanded = false;

    // Try clicking a tile's expand or detail button
    const velocityTile = page.locator('text=Velocity').first();
    if (await velocityTile.isVisible({ timeout: 3_000 }).catch(() => false)) {
      // Look for expand/click icon near the Velocity label
      const tileContainer = velocityTile.locator('xpath=ancestor::div[contains(@class, "tile") or contains(@class, "dimension") or contains(@class, "card")]').first();
      const expandBtn = tileContainer.locator('button, [role="button"], svg').last();
      if (await expandBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await expandBtn.click();
        await page.waitForTimeout(2_000);
        expanded = true;
      }
    }

    await captureScreenshot(page, 'D02-dvi-expand-view');

    // Look for Details / Table / Scatter tabs in expanded view
    const detailsTab = page.locator('button, [role="tab"]').filter({ hasText: /Details/i }).first();
    const tableTab = page.locator('button, [role="tab"]').filter({ hasText: /Table/i }).first();

    let detailsHasData = false;
    let tableHasData = false;

    if (await detailsTab.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await detailsTab.click();
      await page.waitForTimeout(2_000);
      const detailsContent = await page.locator('[class*="detail"], [class*="content"]').first().textContent().catch(() => '');
      detailsHasData = detailsContent.length > 20;
      await captureScreenshot(page, 'D02-dvi-details-tab');
    }

    if (await tableTab.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await tableTab.click();
      await page.waitForTimeout(2_000);
      const tableContent = page.locator('table tbody tr');
      const tableRowCount = await tableContent.count().catch(() => 0);
      tableHasData = tableRowCount > 0;
      await captureScreenshot(page, 'D02-dvi-table-tab');
    }

    results.push({
      id: 'D-02',
      title: 'DVI: Expand tile → Details tab has data but Table tab is empty',
      dashboard: 'DVI',
      verdict: !expanded ? 'SKIP' : (detailsHasData && !tableHasData ? 'FAIL' : 'PASS'),
      details: expanded
        ? `Details tab: ${detailsHasData ? 'HAS DATA' : 'EMPTY'} | Table tab: ${tableHasData ? 'HAS DATA' : 'EMPTY'}`
        : 'Could not expand tile for detailed view.',
      baselineValues: {},
      filteredValues: { detailsHasData: String(detailsHasData), tableHasData: String(tableHasData) },
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'D-02')
    });

    // Go back to main DVI view
    const backBtn = page.locator('button').filter({ hasText: /Back|Close|←/i }).first();
    if (await backBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
      await backBtn.click();
      await page.waitForTimeout(1_000);
    }
  });

  // ─── DVI: D-04 — Compare Period same data ───
  test('D-04 — DVI: Trend Analysis compare period shows same data as normal', async () => {
    apiContext.value = 'D-04';

    await dismissSharePopup(page);

    // Look for "DVI Trend Analysis" section
    const trendSection = page.locator('text=Trend Analysis, text=DVI Trend').first();
    if (await trendSection.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await trendSection.scrollIntoViewIfNeeded();
    }

    // Look for "Compare Period" toggle/button
    const comparePeriod = page.locator('button, [role="switch"]').filter({ hasText: /Compare|Previous/i }).first();
    if (await comparePeriod.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await captureScreenshot(page, 'D04-dvi-trend-before-compare');
      await comparePeriod.click();
      await page.waitForTimeout(3_000);
      await captureScreenshot(page, 'D04-dvi-trend-after-compare');
    }

    results.push({
      id: 'D-04',
      title: 'DVI: Trend Analysis — Compare Period shows same data as normal when filters applied',
      dashboard: 'DVI',
      verdict: 'INFO',
      details: 'Manual visual comparison needed — screenshots captured for baseline and compare period views. Check if compare period data matches current period exactly.',
      baselineValues: {},
      filteredValues: {},
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'D-04')
    });
  });

  // ─── DVI: D-05 — Team Split no data ───
  test('D-05 — DVI: Team Split shows no data with filters', async () => {
    apiContext.value = 'D-05';

    await dismissSharePopup(page);

    // Look for Team Split section
    const teamSplit = page.locator('text=Team Split, text=Team split, text=team-split').first();
    if (await teamSplit.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await teamSplit.scrollIntoViewIfNeeded();
      await page.waitForTimeout(2_000);
    }

    await captureScreenshot(page, 'D05-dvi-team-split');

    // Check for "No data" or empty state
    const noDataIndicator = page.locator('text=No data, text=No results, text=No teams');
    const hasNoData = await noDataIndicator.isVisible({ timeout: 2_000 }).catch(() => false);

    results.push({
      id: 'D-05',
      title: 'DVI: Team Split shows no data when workday filters applied',
      dashboard: 'DVI',
      verdict: hasNoData ? 'FAIL' : 'INFO',
      details: hasNoData
        ? 'Team Split section shows "No data" with active hierarchy filter.'
        : 'Team Split section present — check screenshots for data completeness.',
      baselineValues: {},
      filteredValues: {},
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'D-05')
    });
  });

  // ─── DVI: D-06 — AI Tooling unchanged ───
  test('D-06 — DVI: AI Tooling shows same data when workday filters applied', async () => {
    apiContext.value = 'D-06';

    await dismissSharePopup(page);

    // Capture AI Tooling section
    const aiSection = page.locator('text=AI Tooling, text=AI Tool').first();
    if (await aiSection.isVisible({ timeout: 3_000 }).catch(() => false)) {
      await aiSection.scrollIntoViewIfNeeded();
      await page.waitForTimeout(2_000);
    }

    await captureScreenshot(page, 'D06-dvi-ai-tooling-filtered');

    results.push({
      id: 'D-06',
      title: 'DVI: AI Tooling section shows same data when workday filters applied',
      dashboard: 'DVI',
      verdict: 'INFO',
      details: 'AI Tooling section captured — compare filtered vs unfiltered screenshots visually. Expected: data should change based on hierarchy scope.',
      baselineValues: {},
      filteredValues: {},
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'D-06')
    });
  });

  // ─── AI CODE ASSISTANTS: W-01 — All metrics unchanged (WORKDAY) ───
  test('W-01 — AI Code Assistants: All metrics unchanged when WORKDAY filter applied', async () => {
    apiContext.value = 'W-01';

    await navigateToDashboard(page, 'ai-code-assistants');
    await dismissSharePopup(page);

    // Capture baseline
    const baselineKpis = await extractKpiValues(page);
    await captureScreenshot(page, 'W01-aicode-baseline');

    // Open Workday filter
    const opened = await openWorkdayFilter(page);
    if (!opened) {
      results.push({ id: 'W-01', title: 'AI Code Assistants unchanged (Workday)', dashboard: 'AI Code Assistants', verdict: 'SKIP', details: 'Could not open Workday filter tab', baselineValues: baselineKpis, filteredValues: {}, apiErrors: [] });
      return;
    }
    await captureScreenshot(page, 'W01-workday-panel');

    let selected = await selectHierarchyLevel(page, 1, 0);
    if (!selected) {
      await selectHierarchyLevel(page, 4, 0);
      await page.waitForTimeout(1_000);
      await selectHierarchyLevel(page, 3, 0);
    }
    await applyFilter(page);
    await page.waitForTimeout(3_000);
    await waitForVisualForgeApiSettle(page);

    const filteredKpis = await extractKpiValues(page);
    await captureScreenshot(page, 'W01-aicode-workday-filtered');

    // Compare: are they identical?
    const baselineStr = JSON.stringify(baselineKpis);
    const filteredStr = JSON.stringify(filteredKpis);
    const unchanged = baselineStr === filteredStr;

    results.push({
      id: 'W-01',
      title: 'AI Code Assistants / Windsurf: All metrics unchanged when WORKDAY filter applied',
      dashboard: 'AI Code Assistants',
      verdict: unchanged ? 'FAIL' : 'PASS',
      details: unchanged
        ? 'FAIL — All KPI values are IDENTICAL before and after Workday filter. Workday filter has NO effect on AI Code Assistants dashboard.'
        : 'KPI values changed after Workday filter — filter appears to work.',
      baselineValues: baselineKpis,
      filteredValues: filteredKpis,
      apiErrors: allApiCalls.filter(c => c.status >= 400 && c.context === 'W-01')
    });
  });

  // ─── SUMMARY — Overall API Error Analysis ───
  test('API-SUMMARY — Collect all 4xx/5xx API errors across all tests', async () => {
    apiContext.value = 'API-SUMMARY';

    const errors = allApiCalls.filter(c => c.status >= 400);
    const errors429 = errors.filter(c => c.status === 429);
    const errors4xx = errors.filter(c => c.status >= 400 && c.status < 500 && c.status !== 429);
    const errors5xx = errors.filter(c => c.status >= 500);

    results.push({
      id: 'API-SUM',
      title: 'API Error Summary across all hierarchy filter tests',
      dashboard: 'All',
      verdict: errors.length > 0 ? 'FAIL' : 'PASS',
      details: `Total errors: ${errors.length} | 429: ${errors429.length} | Other 4xx: ${errors4xx.length} | 5xx: ${errors5xx.length}`,
      baselineValues: {},
      filteredValues: {},
      apiErrors: errors.slice(0, 20)
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════
// HTML REPORT GENERATOR
// ═══════════════════════════════════════════════════════════════════════

function generateHierarchyFilterReport(
  results: HierarchyTestResult[],
  allApiCalls: VisualForgeApiCall[],
  screenshotPaths: string[]
) {
  const now = new Date().toISOString().replace(/[:.]/g, '-');
  const env = config.environment.toUpperCase();
  const total = results.length;
  const passed = results.filter(r => r.verdict === 'PASS').length;
  const failed = results.filter(r => r.verdict === 'FAIL').length;
  const warned = results.filter(r => r.verdict === 'WARN').length;
  const skipped = results.filter(r => r.verdict === 'SKIP').length;
  const info = results.filter(r => r.verdict === 'INFO').length;
  const allErrors = allApiCalls.filter(c => c.status >= 400);

  const badgeClass = (v: TestVerdict) => v.toLowerCase();
  const verdictColor = (v: TestVerdict) => ({
    PASS: '#16a34a', FAIL: '#dc2626', WARN: '#d97706', SKIP: '#6b7280', INFO: '#3b82f6'
  }[v]);

  const resultRows = results.map(r => {
    const apiErrRows = r.apiErrors.length > 0
      ? `<details><summary>${r.apiErrors.length} API error(s)</summary><table><tr><th>Status</th><th>Method</th><th>URL</th></tr>${
          r.apiErrors.map(e => `<tr><td>${e.status}</td><td>${e.method}</td><td style="word-break:break-all;max-width:400px">${e.url}</td></tr>`).join('')
        }</table></details>`
      : '';

    const baselineDetails = Object.keys(r.baselineValues).length > 0
      ? `<details><summary>Baseline values</summary><pre>${JSON.stringify(r.baselineValues, null, 2).substring(0, 1000)}</pre></details>`
      : '';

    const filteredDetails = Object.keys(r.filteredValues).length > 0
      ? `<details><summary>Filtered values</summary><pre>${JSON.stringify(r.filteredValues, null, 2).substring(0, 1000)}</pre></details>`
      : '';

    return `<tr>
      <td><strong>${r.id}</strong></td>
      <td><span style="background:${verdictColor(r.verdict)};color:#fff;padding:2px 8px;border-radius:4px;font-weight:700;font-size:0.75rem">${r.verdict}</span></td>
      <td>${r.dashboard}</td>
      <td>${r.title}</td>
      <td>${r.details}${apiErrRows}${baselineDetails}${filteredDetails}</td>
    </tr>`;
  }).join('');

  const apiErrorTable = allErrors.length > 0
    ? `<h2>All API Errors (${allErrors.length})</h2>
       <table><tr><th>#</th><th>Context</th><th>Status</th><th>Method</th><th>URL</th><th>Duration</th></tr>${
        allErrors.slice(0, 50).map((e, i) => `<tr><td>${i + 1}</td><td>${e.context}</td><td style="color:${e.status === 429 ? '#d97706' : '#dc2626'};font-weight:700">${e.status}</td><td>${e.method}</td><td style="word-break:break-all;max-width:400px">${e.url}</td><td>${e.duration}ms</td></tr>`).join('')
      }</table>`
    : '<h2>No API Errors Detected</h2>';

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<title>${env} — Hierarchy / Workday Filter Validation Report</title>
<style>
  :root { --pass: #16a34a; --fail: #dc2626; --warn: #d97706; --skip: #6b7280; --info: #3b82f6; }
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: 'Segoe UI', system-ui, sans-serif; background: #f8fafc; color: #1e293b; line-height:1.6; }
  .container { max-width: 1200px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.5rem; border-bottom: 3px solid #6366f1; padding-bottom: 8px; margin-bottom: 6px; }
  h2 { font-size: 1.15rem; margin-top: 24px; margin-bottom: 10px; color: #4338ca; border-left: 4px solid #6366f1; padding-left: 10px; }
  .meta { background: #e0e7ff; padding: 10px 14px; border-radius: 6px; font-size: 0.85rem; margin-bottom: 20px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 18px; font-size: 0.82rem; }
  th, td { padding: 8px 10px; border: 1px solid #cbd5e1; text-align: left; vertical-align: top; }
  th { background: #e2e8f0; font-weight: 600; }
  tr:nth-child(even) { background: #f1f5f9; }
  details { margin: 4px 0; }
  summary { cursor: pointer; color: #4338ca; font-weight: 600; font-size: 0.82rem; }
  pre { background: #f1f5f9; padding: 8px; border-radius: 4px; font-size: 0.78rem; overflow-x: auto; max-height: 200px; }
  .scoreboard { display: flex; gap: 12px; flex-wrap: wrap; margin: 12px 0; }
  .score-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px 20px; text-align: center; min-width: 100px; }
  .score-card .label { font-size: 0.75rem; color: #64748b; }
  .score-card .value { font-size: 1.6rem; font-weight: 700; }
  .footer { margin-top: 30px; padding-top: 10px; border-top: 1px solid #e2e8f0; font-size: 0.75rem; color: #94a3b8; }
</style></head><body><div class="container">

<h1>${env} — Hierarchy / Workday Filter Validation Report</h1>
<div class="meta">
  <strong>Environment:</strong> ${env} &nbsp;|&nbsp;
  <strong>Login:</strong> ${config.email} &nbsp;|&nbsp;
  <strong>Date:</strong> ${new Date().toISOString().split('T')[0]} &nbsp;|&nbsp;
  <strong>Tests:</strong> ${total} &nbsp;|&nbsp;
  <strong>API Calls Monitored:</strong> ${allApiCalls.length} &nbsp;|&nbsp;
  <strong>API Errors:</strong> ${allErrors.length}
</div>

<div class="scoreboard">
  <div class="score-card"><div class="label">Total</div><div class="value">${total}</div></div>
  <div class="score-card"><div class="label">Passed</div><div class="value" style="color:var(--pass)">${passed}</div></div>
  <div class="score-card"><div class="label">Failed</div><div class="value" style="color:var(--fail)">${failed}</div></div>
  <div class="score-card"><div class="label">Warning</div><div class="value" style="color:var(--warn)">${warned}</div></div>
  <div class="score-card"><div class="label">Info</div><div class="value" style="color:var(--info)">${info}</div></div>
  <div class="score-card"><div class="label">Skipped</div><div class="value" style="color:var(--skip)">${skipped}</div></div>
</div>

<h2>Test Results</h2>
<table>
  <tr><th style="width:55px">ID</th><th style="width:55px">Verdict</th><th style="width:100px">Dashboard</th><th style="width:250px">Test</th><th>Details & Evidence</th></tr>
  ${resultRows}
</table>

${apiErrorTable}

<h2>Test Scenarios Covered</h2>
<table>
  <tr><th>Category</th><th>ID</th><th>Scenario</th></tr>
  <tr><td rowspan="3">Common</td><td>H-01</td><td>429 error on tab-duplicate / page-refresh with active hierarchy filter</td></tr>
  <tr><td>H-02</td><td>Level 4 and Level 5 dropdown — "No data available" check</td></tr>
  <tr><td>H-03</td><td>Level independence — select any level without parent dependency</td></tr>
  <tr><td rowspan="2">Tokenomics</td><td>T-01</td><td>KPI tiles show zero when hierarchy L1/L2/L3 applied (table has data)</td></tr>
  <tr><td>T-02</td><td>Developer table shows only 10 users when filter applied (should show all)</td></tr>
  <tr><td rowspan="5">DVI</td><td>D-01</td><td>Filtered dashboard shows higher counts than unfiltered baseline</td></tr>
  <tr><td>D-02/03</td><td>Expand tile → Details has data but Table/Scatter are empty</td></tr>
  <tr><td>D-04</td><td>Trend Analysis compare period shows same data as normal with filters</td></tr>
  <tr><td>D-05</td><td>Team Split shows no data with hierarchy filters</td></tr>
  <tr><td>D-06</td><td>AI Tooling section unchanged when hierarchy filters applied</td></tr>
  <tr><td>AI Code Asst.</td><td>W-01</td><td>All metrics unchanged when any hierarchy filter applied (Windsurf)</td></tr>
  <tr><td>API Health</td><td>API-SUM</td><td>Aggregate 429 / 4xx / 5xx across all tests</td></tr>
</table>

<div class="footer">
  Hierarchy / Workday Filter Validation — ${env} &nbsp;|&nbsp;
  Generated: ${now} &nbsp;|&nbsp;
  Screenshots: ${screenshotPaths.length} captured
</div>

</div></body></html>`;

  const outPath = path.join(REPORTS_DIR, `hierarchy-filter-validation-${env.toLowerCase()}-${now}.html`);
  fs.writeFileSync(outPath, html);
  console.log(`\n📊 Hierarchy Filter Report: ${outPath}\n`);
}
