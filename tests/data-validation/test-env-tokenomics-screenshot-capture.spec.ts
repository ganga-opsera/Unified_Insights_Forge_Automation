/**
 * Test Env — Tokenomics Screenshot Capture
 *
 * Uses the same navigation pattern as the existing tab-validation tests:
 *   - Correct data-testid selectors (vf-pillnav-*, devprod-tab, dpt-metric-tab)
 *   - Dismisses share popup before every click
 *   - Collapses left sidebar before capturing
 *   - Clicks Inner Loop → Compute Velocity pill → each sub-tab
 *   - Screenshots the content panel only (not full page)
 *
 * Run:
 *   VISUAL_FORGE_ENV=test SKIP_ETL_PREREQUISITE=true \
 *   npx playwright test \
 *     tests/data-validation/test-env-tokenomics-screenshot-capture.spec.ts \
 *     --workers=1 --reporter=list --headed
 */

import { test, expect, type Page, type Locator } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { buildPortalLoginUrl, resolveTestUser } from '../utils/visualforge-env';
import { navigateToUnifiedInsights } from '../utils/visualforge-login-utils';
import { waitForVisualForgeApiSettle, waitForVisualForgePageLoad } from '../utils/visualforge-test-utils';

// ── Selectors (from tab-validation spec) ─────────────────────────────────────
const LOOP_INNER_TESTID   = 'vf-pillnav-loop-inner';
const CONCEPT_NAV_TESTID  = 'vf-pillnav-concept';
const SUBTAB_CONTAINER    = 'devprod-tab';
const SUBTAB_CLASS        = '.dpt-metric-tab';

// ── Output dir ────────────────────────────────────────────────────────────────
const TODAY     = new Date().toISOString().split('T')[0];
const SHOTS_DIR = path.join(
  process.cwd(), 'reports', 'screenshots', 'test-env-tokenomics', TODAY,
);
function ensureDir() {
  if (!fs.existsSync(SHOTS_DIR)) fs.mkdirSync(SHOTS_DIR, { recursive: true });
}

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Dismiss share popup if open (it intercepts all clicks). */
async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {});
  }
}

/** Collapse the left sidebar to give more content space in screenshots. */
async function collapseSidebar(page: Page) {
  const collapseBtn = page
    .locator('[aria-label*="collapse" i], [data-testid*="sidebar-collapse"], [class*="sidebar__toggle"], [class*="nav-toggle"]')
    .first();
  if (await collapseBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await collapseBtn.click();
    await page.waitForTimeout(800);
  }
}

/** Take a viewport screenshot — no full page, no sidebar junk if collapsed. */
async function shot(page: Page, name: string, waitMs = 1500): Promise<void> {
  await page.waitForTimeout(waitMs);
  const p = path.join(SHOTS_DIR, `${name}.png`);
  await page.screenshot({ path: p, fullPage: false, animations: 'disabled' });
  console.log(`  📸 ${name}.png`);
}

/** Screenshot just the main content panel (excludes sidebar). */
async function shotPanel(page: Page, name: string, waitMs = 1500): Promise<void> {
  await page.waitForTimeout(waitMs);
  // Main content area selector — try common patterns
  const panel = page
    .locator('[data-testid="devprod-main"], [class*="concept-view__content"], [class*="dashboard__content"], main')
    .first();
  const panelVisible = await panel.isVisible().catch(() => false);
  const p = path.join(SHOTS_DIR, `${name}.png`);
  if (panelVisible) {
    await panel.screenshot({ path: p, animations: 'disabled' });
  } else {
    await page.screenshot({ path: p, fullPage: false, animations: 'disabled' });
  }
  console.log(`  📸 ${name}.png`);
}

/** Get text label from a pill/tab locator. */
async function getLabel(loc: Locator): Promise<string> {
  const raw = (await loc.innerText().catch(() => '')).trim();
  return raw.replace(/\s+(inner|outer|new)$/i, '').trim();
}

// ═════════════════════════════════════════════════════════════════════════════
// TEST
// ═════════════════════════════════════════════════════════════════════════════

test.describe('Test Env — Tokenomics Screenshot Capture', () => {
  test.setTimeout(300_000);

  test('capture all Tokenomics sub-tabs + Ask AI', async ({ page }) => {
    ensureDir();

    // ── Set 1440×900 viewport for consistent screenshots ──────────────────
    await page.setViewportSize({ width: 1440, height: 900 });
    console.log(`\n📁 Output → ${SHOTS_DIR}\n`);

    // ── Login ──────────────────────────────────────────────────────────────
    const user = resolveTestUser(0);
    await page.goto(buildPortalLoginUrl());
    await waitForVisualForgePageLoad(page);

    await page.getByRole('textbox', { name: 'Email Address' }).fill(user.email);
    await page.getByRole('button', { name: 'Next' }).click();
    const pwInput = page.getByRole('textbox', { name: 'Password' });
    await expect(pwInput).toBeVisible();
    await pwInput.fill(user.password);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

    // ── Navigate to Unified Insights ──────────────────────────────────────
    await navigateToUnifiedInsights(page);

    // ── Navigate to Concept Views via sidebar ─────────────────────────────
    const sidebar = page.getByRole('complementary', { name: 'Primary' });
    await expect(sidebar).toBeVisible({ timeout: 15_000 });
    const conceptLink = sidebar.getByRole('link', { name: 'Concept Views' });
    if (!(await conceptLink.isVisible())) {
      await sidebar.getByText('Dashboards', { exact: true }).click();
      await expect(conceptLink).toBeVisible({ timeout: 15_000 });
    }
    await conceptLink.click();
    await expect(page).toHaveURL(/\/app\/dashboard.*concept/i, { timeout: 60_000 });
    await waitForVisualForgePageLoad(page);
    await page.waitForTimeout(2000);

    // ── Collapse sidebar ──────────────────────────────────────────────────
    await collapseSidebar(page);

    // ── 00: Landing overview ──────────────────────────────────────────────
    await shot(page, 'tokenomics-00-concept-views-landing', 2000);

    // ── Click Inner Loop tab ──────────────────────────────────────────────
    await dismissSharePopup(page);
    const innerLoopTab = page.getByTestId(LOOP_INNER_TESTID);
    if (await innerLoopTab.isVisible({ timeout: 5000 }).catch(() => false)) {
      await innerLoopTab.click();
      await waitForVisualForgeApiSettle(page);
    }

    // ── Discover concept pills (Compute Velocity / Tokenomics) ────────────
    const conceptNav  = page.getByTestId(CONCEPT_NAV_TESTID);
    const conceptPills = conceptNav.locator('[data-testid^="vf-pillnav-concept-"]');
    const pillCount    = await conceptPills.count();
    console.log(`  ℹ️  Found ${pillCount} concept pills`);

    // Find and click the Compute Velocity / Tokenomics pill
    let tokenomicsPill: Locator | null = null;
    for (let i = 0; i < pillCount; i++) {
      const pill  = conceptPills.nth(i);
      const label = await getLabel(pill);
      if (/compute.velocity|tokenomics/i.test(label)) {
        tokenomicsPill = pill;
        console.log(`  ✓ Found Tokenomics pill: "${label}"`);
        break;
      }
    }

    if (!tokenomicsPill) {
      // Fall back to first pill
      tokenomicsPill = conceptPills.first();
      console.log(`  ⚠️  Tokenomics pill not found — clicking first pill`);
    }

    await dismissSharePopup(page);
    await tokenomicsPill.click();
    await waitForVisualForgeApiSettle(page);
    await page.waitForTimeout(2000);

    // ── 01: Tokenomics landing ────────────────────────────────────────────
    await shot(page, 'tokenomics-01-landing', 2000);

    // ── Discover and click each sub-tab ───────────────────────────────────
    const tabContainer = page.getByTestId(SUBTAB_CONTAINER);
    let subTabs = tabContainer.locator(SUBTAB_CLASS);
    let tabCount = await subTabs.count();

    // Fallback selectors if .dpt-metric-tab not found
    if (tabCount === 0) {
      subTabs  = tabContainer.getByRole('tab');
      tabCount = await subTabs.count();
    }
    if (tabCount === 0) {
      subTabs  = tabContainer.getByRole('button');
      tabCount = await subTabs.count();
    }

    console.log(`  ℹ️  Found ${tabCount} sub-tabs`);

    for (let i = 0; i < tabCount; i++) {
      const tab   = subTabs.nth(i);
      const label = await getLabel(tab);
      if (!label || !(await tab.isVisible().catch(() => false))) continue;

      const safeName = label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
      console.log(`  → clicking tab: "${label}"`);

      await dismissSharePopup(page);
      await tab.scrollIntoViewIfNeeded().catch(() => {});
      await tab.click({ force: true });
      await waitForVisualForgeApiSettle(page);
      await page.waitForTimeout(1500);

      // Screenshot the main content panel
      await shotPanel(page, `tokenomics-tab-${String(i + 2).padStart(2, '0')}-${safeName}`);

      // Scroll down to capture charts below the fold
      await page.evaluate(() => window.scrollBy(0, 450));
      await page.waitForTimeout(800);
      await shotPanel(page, `tokenomics-tab-${String(i + 2).padStart(2, '0')}-${safeName}-charts`);
      await page.evaluate(() => window.scrollTo(0, 0));
    }

    // ── Ask AI / Hummingbird ──────────────────────────────────────────────
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1000);

    // KEY METRIC badge triggers the Ask AI panel
    const keyMetricBadge = page
      .locator('[class*="key-metric"], [data-testid*="key-metric"], text=KEY METRIC')
      .first();

    if (await keyMetricBadge.isVisible({ timeout: 3000 }).catch(() => false)) {
      await dismissSharePopup(page);
      await keyMetricBadge.click();
      await page.waitForTimeout(3000);
      await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
      await shot(page, 'tokenomics-ask-ai-panel-open');

      // Scroll Ask AI panel to see full response
      await page.evaluate(() => window.scrollBy(0, 300));
      await shot(page, 'tokenomics-ask-ai-panel-response', 1000);

      // Concise / Elaborate toggle
      const toggleBtn = page.locator('button:has-text("Concise"), button:has-text("Elaborate")').first();
      if (await toggleBtn.isVisible().catch(() => false)) {
        await toggleBtn.click();
        await page.waitForTimeout(2000);
        await shot(page, 'tokenomics-ask-ai-toggle', 500);
      }

      // Follow-up question
      const followUp = page.locator('[placeholder*="follow" i], [placeholder*="Ask a follow" i]').first();
      if (await followUp.isVisible().catch(() => false)) {
        await followUp.fill('What is driving this metric?');
        await page.keyboard.press('Enter');
        await page.waitForTimeout(5000);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
        await shot(page, 'tokenomics-ask-ai-followup-response');
      }
    } else {
      console.log('  ⚠️  KEY METRIC badge not found — trying Ask AI button directly');
      const askBtn = page.locator('button:has-text("Ask AI"), [class*="hummingbird"], text=Ask Hummingbird').first();
      if (await askBtn.isVisible().catch(() => false)) {
        await askBtn.click();
        await page.waitForTimeout(3000);
        await shot(page, 'tokenomics-ask-ai-panel-open');
      }
    }

    // ── Done ──────────────────────────────────────────────────────────────
    const files = fs.readdirSync(SHOTS_DIR);
    console.log(`\n✅ Done — ${files.length} screenshots saved:`);
    files.forEach(f => console.log(`   • ${f}`));
  });
});
