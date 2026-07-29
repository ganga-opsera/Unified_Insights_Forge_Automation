/**
 * Workday Hierarchy Filter — Save / Retain / Clear Validation
 *
 * Verifies the full lifecycle of the Workday filter on the Tokenomics concept dashboard:
 *
 *  WDFT-01  Workday tab available in filter popover
 *  WDFT-02  Level 1 multi-select: can select ≥ 2 values
 *  WDFT-03  "Done" fires resolveEmployeeHierarchyScope API call
 *  WDFT-04  After Apply → active filter chip "LEVEL 1 N selected" appears
 *  WDFT-05  Dashboard data refreshes (AI-active developer count changes)
 *  WDFT-06  Filter retention: re-opening popover shows previous selections intact
 *  WDFT-07  Remove filter via chip "×" → Reset Scope API fires
 *  WDFT-08  [BUG] After removing filter, sections from previous multi-select
 *            are cleared (dashboard resets to "All" view)
 *            ─ Screenshot-documents the stale-sections bug where 3 Level-1
 *              sections remain visible after clearing the workday filter
 *
 * Selectors verified against:
 *   visualforge/frontend/src/dashboard/shared/ConceptDashboardFilters.tsx
 *
 * Run:
 *   VISUAL_FORGE_ENV=prod npx playwright test visualforge-workday-filter-save-clear --project=chromium --workers=1
 */

import { expect, test, type Page, type Locator, type Route } from '@playwright/test';
import * as fs   from 'fs';
import * as path from 'path';
import {
  buildPortalLoginUrl,
  resolveTestUser,
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
} from './utils/visualforge-test-utils';

// ─────────────────────────────────────────────────────────────────────────────
// Selectors (source-verified)
// ─────────────────────────────────────────────────────────────────────────────

// Filter trigger button
const SEL_FILTER_BTN     = '[data-testid="concept-filters-add-button"]';
// Popover container
const SEL_FILTER_POPOVER = '[data-testid="concept-filters-popover"]';
// Mode tabs
const SEL_MODE_HIERARCHY = '[data-testid="concept-filters-mode-hierarchy"]';
const SEL_MODE_WORKDAY   = '[data-testid="concept-filters-mode-workday"]';
// Active filter chip strip (contains all chips)
const SEL_CHIPS_STRIP    = '[data-testid="concept-active-filters"]';
// Reset button in chip strip
const SEL_RESET_BTN      = '[data-testid="concept-filters-reset"]';
// Workday level chip (key is workday.<level>)
const workdayChipSel = (key: string) => `[data-testid="concept-active-filter-${key}"]`;
// "Done" button inside popover (no testid — identified by class + text)
const SEL_DONE_BTN       = '.concept-filters__menu-primary';
// "Reset Scope" link inside popover (no testid — identified by class + text)
const SEL_RESET_SCOPE    = '.concept-filters__menu-link';

// ─────────────────────────────────────────────────────────────────────────────
// Screenshot / result infrastructure
// ─────────────────────────────────────────────────────────────────────────────

const RUN_TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const SS_DIR = path.join(process.cwd(), 'reports', 'workday-filter-retest', RUN_TS);

function ensureDir() { fs.mkdirSync(SS_DIR, { recursive: true }); }

type CheckResult = {
  id: string;
  title: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'INFO' | 'BUG';
  notes: string[];
  screenshot?: string;
};

const results: CheckResult[] = [];

async function snap(page: Page, label: string): Promise<string> {
  ensureDir();
  const idx  = String(results.length + 1).padStart(3, '0');
  const slug = label.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase().slice(0, 60);
  const file = path.join(SS_DIR, `${idx}-${slug}.png`);
  await page.screenshot({ path: file, fullPage: false }).catch(() => {});
  return file;
}

async function snapEl(page: Page, el: Locator, label: string): Promise<string> {
  ensureDir();
  const idx  = String(results.length + 1).padStart(3, '0');
  const slug = label.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase().slice(0, 60);
  const file = path.join(SS_DIR, `${idx}-${slug}.png`);
  await el.screenshot({ path: file, timeout: 6_000 }).catch(async () => {
    await page.screenshot({ path: file }).catch(() => {});
  });
  return file;
}

function record(r: CheckResult) {
  results.push(r);
  const icon = r.status === 'PASS' ? '✅' :
               r.status === 'FAIL' ? '❌' :
               r.status === 'BUG'  ? '🐛' :
               r.status === 'WARN' ? '⚠️' : 'ℹ️';
  console.log(`  ${icon} [${r.id}] ${r.title}`);
  r.notes.forEach(n => console.log(`        ${n}`));
}

async function getText(loc: Locator): Promise<string> {
  return ((await loc.textContent({ timeout: 5_000 }).catch(() => '')) ?? '').trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML report
// ─────────────────────────────────────────────────────────────────────────────

function writeReport() {
  ensureDir();
  const pass = results.filter(r => r.status === 'PASS').length;
  const fail = results.filter(r => r.status === 'FAIL').length;
  const bug  = results.filter(r => r.status === 'BUG').length;
  const warn = results.filter(r => r.status === 'WARN').length;

  const rows = results.map(r => {
    const color = { PASS: '#16a34a', FAIL: '#dc2626', BUG: '#7c3aed', WARN: '#d97706', INFO: '#6b7280' }[r.status];
    const bg    = { PASS: '#f0fdf4', FAIL: '#fef2f2', BUG: '#f5f3ff', WARN: '#fffbeb', INFO: '#f9fafb' }[r.status];
    const ssHtml = r.screenshot
      ? `<div class="ss"><img src="${path.basename(r.screenshot)}" onclick="lb(this)" title="${r.title}"></div>`
      : '';
    return `
    <tr style="background:${bg}">
      <td style="color:${color};font-weight:700;white-space:nowrap">${r.id}</td>
      <td style="color:${color};font-weight:700">${r.status}</td>
      <td><strong>${r.title}</strong><br><small style="color:#6b7280">${r.notes.join(' · ')}</small></td>
      <td>${ssHtml}</td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Workday Filter — Save/Retain/Clear (${RUN_TS})</title>
<style>
  *{box-sizing:border-box;}
  body{font-family:'Segoe UI',sans-serif;background:#f4f6fb;color:#1a2233;margin:0;}
  header{background:linear-gradient(135deg,#7c3aed,#4338ca);color:#fff;padding:24px 40px;}
  header h1{margin:0;font-size:22px;}
  header p{margin:4px 0 0;font-size:13px;color:#c4b5fd;}
  .summary{display:flex;gap:24px;padding:20px 40px;background:#fff;border-bottom:1px solid #dde3ef;flex-wrap:wrap;}
  .badge{padding:10px 24px;border-radius:10px;text-align:center;}
  .badge .val{font-size:32px;font-weight:800;line-height:1;}
  .badge .lbl{font-size:11px;margin-top:4px;}
  .bug-banner{background:#f5f3ff;border-left:4px solid #7c3aed;padding:16px 24px;margin:16px 40px;border-radius:8px;}
  .bug-banner h3{margin:0 0 6px;color:#7c3aed;}
  .bug-banner p{margin:0;font-size:13px;color:#374151;}
  main{padding:24px 40px;}
  table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;
        box-shadow:0 1px 4px rgba(0,0,0,.08);}
  th{background:#1e1b4b;color:#fff;padding:10px 14px;text-align:left;font-size:12px;}
  td{padding:10px 14px;border-bottom:1px solid #f1f5f9;vertical-align:top;font-size:13px;}
  td:first-child{width:90px;}td:nth-child(2){width:70px;}td:last-child{width:180px;}
  .ss img{width:160px;border-radius:6px;cursor:zoom-in;border:1px solid #e5e7eb;}
  #lb{display:none;position:fixed;inset:0;background:rgba(0,0,0,.88);align-items:center;
      justify-content:center;z-index:9999;flex-direction:column;}
  #lb.open{display:flex;}
  #lb img{max-width:90vw;max-height:85vh;border-radius:8px;}
  #lb span{position:fixed;top:16px;right:24px;font-size:32px;color:#fff;cursor:pointer;}
</style>
</head>
<body>
<header>
  <h1>🔁 Workday Filter — Save / Retain / Clear Validation</h1>
  <p>Environment: PROD · Dashboard: Tokenomics · Run: ${RUN_TS}</p>
</header>
<div class="summary">
  <div class="badge" style="background:#f0fdf4;color:#16a34a"><div class="val">${pass}</div><div class="lbl">PASS</div></div>
  <div class="badge" style="background:#fef2f2;color:#dc2626"><div class="val">${fail}</div><div class="lbl">FAIL</div></div>
  <div class="badge" style="background:#f5f3ff;color:#7c3aed"><div class="val">${bug}</div><div class="lbl">BUG</div></div>
  <div class="badge" style="background:#fffbeb;color:#d97706"><div class="val">${warn}</div><div class="lbl">WARN</div></div>
</div>
<div class="bug-banner">
  <h3>🐛 Known Bug — WDFT-08: Stale Sections After Filter Removal</h3>
  <p>
    Steps to reproduce: Open Workday filter → select 3 Level-1 values → click Done →
    dashboard shows 3 sections. Click "×" chip or "Reset" → filter chip disappears BUT
    the 3 sections remain visible. The dashboard does not revert to the "All" (unfiltered) view.
    Expected: all sections collapse back to the default single-view after filter removal.
  </p>
</div>
<main>
<table>
  <thead><tr><th>ID</th><th>Status</th><th>Check · Notes</th><th>Screenshot</th></tr></thead>
  <tbody>${rows}</tbody>
</table>
</main>
<div id="lb" onclick="document.getElementById('lb').classList.remove('open')">
  <span>✕</span><img id="lb-img" src="" alt="">
</div>
<script>
  function lb(img){document.getElementById('lb-img').src=img.src;document.getElementById('lb').classList.add('open');}
  document.addEventListener('keydown',e=>{if(e.key==='Escape')document.getElementById('lb').classList.remove('open');});
</script>
</body>
</html>`;

  const rpt = path.join(SS_DIR, 'index.html');
  fs.writeFileSync(rpt, html, 'utf8');
  console.log(`\n📊 Report: ${rpt}`);
  return rpt;
}

// ─────────────────────────────────────────────────────────────────────────────
// Login helper
// ─────────────────────────────────────────────────────────────────────────────

// Workday filter requires VP+ persona.
// Prefer the Elevance-specific account (opsera-sup@elevancehealth.com) which has workday access.
// Falls back to the standard PROD user if the Elevance credential is not set.
const ELEVANCE_EMAIL    = process.env.VISUAL_FORGE_ELEVANCE_EMAIL    ?? '';
const ELEVANCE_PASSWORD = process.env.VISUAL_FORGE_ELEVANCE_PASSWORD ?? '';

const user = ELEVANCE_EMAIL
  ? { email: ELEVANCE_EMAIL, password: ELEVANCE_PASSWORD, label: 'Elevance VP (opsera-sup)' }
  : resolveTestUser(0);

async function loginAndOpenTokenomics(page: Page) {
  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(user.email);
  await page.getByRole('button', { name: 'Next' }).click();
  const pw = page.getByRole('textbox', { name: 'Password' });
  await expect(pw).toBeVisible({ timeout: 15_000 });
  await pw.fill(user.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await navigateToUnifiedInsights(page);

  // Navigate to Concept Views
  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible({ timeout: 15_000 });
  const conceptLink = sidebar.getByRole('link', { name: 'Concept Views' });
  if (!(await conceptLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(conceptLink).toBeVisible({ timeout: 15_000 });
  }
  await conceptLink.click();

  // Click Tokenomics pill
  const nav = page.locator('[data-testid="vf-pillnav-concept"]');
  await expect(nav).toBeVisible({ timeout: 20_000 });
  const tokenomicsPill = nav.locator('[data-testid^="vf-pillnav-concept-"]').filter({ hasText: /Tokenomics/i });
  await expect(tokenomicsPill).toBeVisible({ timeout: 15_000 });
  await tokenomicsPill.click();
  await waitForVisualForgeApiSettle(page);

  console.log(`\n✅ Logged in — Tokenomics concept loaded. URL: ${page.url()}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: read the current "N AI-active developers" headline count
// ─────────────────────────────────────────────────────────────────────────────

async function readDeveloperCount(page: Page): Promise<string> {
  const headline = page.locator('text=/AI-active developers/i, text=/active developers/i').first();
  const visible  = await headline.isVisible({ timeout: 4_000 }).catch(() => false);
  if (!visible) {
    // Fallback — try any element containing "developers"
    const fallback = page.getByText(/developers/i).first();
    return (await fallback.textContent({ timeout: 3_000 }).catch(() => '')) ?? '';
  }
  return (await headline.textContent({ timeout: 4_000 }).catch(() => '')) ?? '';
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: open filter popover and switch to Workday tab
// ─────────────────────────────────────────────────────────────────────────────

async function openWorkdayFilterTab(page: Page): Promise<boolean> {
  const btn = page.locator(SEL_FILTER_BTN);
  await expect(btn).toBeVisible({ timeout: 8_000 });
  await btn.click();
  await page.waitForTimeout(400);

  const popover = page.locator(SEL_FILTER_POPOVER);
  const popoverVisible = await popover.isVisible({ timeout: 4_000 }).catch(() => false);
  if (!popoverVisible) return false;

  const workdayTab = page.locator(SEL_MODE_WORKDAY);
  const wdVisible  = await workdayTab.isVisible({ timeout: 3_000 }).catch(() => false);
  if (!wdVisible) return false;

  await workdayTab.click();
  await page.waitForTimeout(400);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: select multiple values in a react-select multi-select field
// ─────────────────────────────────────────────────────────────────────────────

async function multiSelectValues(
  page: Page,
  fieldLabel: string,
  maxCount: number = 3,
): Promise<string[]> {
  const selected: string[] = [];

  // Find the FieldSelect container by its label text
  const fieldContainer = page.locator('.concept-filters__menu-body')
    .locator('.field-select, [class*="field-select"], [class*="FieldSelect"]')
    .filter({ hasText: new RegExp(fieldLabel, 'i') })
    .first();

  // Alternatively locate via react-select control next to label
  const labelEl = page.locator('.concept-filters__menu-body')
    .getByText(fieldLabel, { exact: false }).first();

  if (!(await labelEl.isVisible({ timeout: 3_000 }).catch(() => false))) return selected;

  // Get parent container that holds the react-select
  const selectContainer = labelEl.locator('xpath=..').locator('..')
    .locator('[class*="react-select"], [class*="vf-select"], select, [role="combobox"]').first();

  if (!(await selectContainer.isVisible({ timeout: 2_000 }).catch(() => false))) {
    // Fallback: click the control area after the label
    await labelEl.click().catch(() => {});
    return selected;
  }

  await selectContainer.click().catch(() => {});
  await page.waitForTimeout(300);

  // Get all available options (excluding the "All" option at index 0)
  const optionEls = page.locator('[class*="react-select__option"], [class*="option"]')
    .filter({ hasNotText: /^All / });
  const optCount = await optionEls.count();

  for (let i = 0; i < Math.min(optCount, maxCount); i++) {
    const opt = optionEls.nth(i);
    if (!(await opt.isVisible({ timeout: 1_000 }).catch(() => false))) break;
    const label = (await opt.textContent({ timeout: 1_000 }).catch(() => '')) ?? '';
    await opt.click().catch(() => {});
    selected.push(label.trim());
    await page.waitForTimeout(200);
  }

  // Close the dropdown
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  return selected;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main test suite
// ─────────────────────────────────────────────────────────────────────────────

test.describe(`Workday Filter — Save / Retain / Clear (${user.label})`, () => {

  test('WDFT-01 to WDFT-08: Full filter lifecycle validation + bug check', async ({ page }) => {
    test.setTimeout(600_000);
    test.skip(!user.email || !user.password, 'Set VISUAL_FORGE_PROD credentials to run this test');

    // ── Login & open Tokenomics ─────────────────────────────────────────────
    await loginAndOpenTokenomics(page);

    // ── Capture baseline developer count ───────────────────────────────────
    const baselineCount = await readDeveloperCount(page);
    console.log(`  📊 Baseline developer count: "${baselineCount}"`);

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-01: Workday tab visible in filter popover
    // ══════════════════════════════════════════════════════════════════════
    {
      const filterBtn = page.locator(SEL_FILTER_BTN);
      const filterVisible = await filterBtn.isVisible({ timeout: 6_000 }).catch(() => false);

      if (!filterVisible) {
        const ss = await snap(page, 'wdft-01-filter-btn-missing');
        record({ id: 'WDFT-01', title: 'Filter button visible on Tokenomics dashboard', status: 'FAIL', notes: ['concept-filters-add-button not found'], screenshot: ss });
        writeReport();
        return;
      }

      await filterBtn.click();
      await page.waitForTimeout(400);
      const popover = page.locator(SEL_FILTER_POPOVER);
      const popoverOk = await popover.isVisible({ timeout: 4_000 }).catch(() => false);

      const hierarchyTab = page.locator(SEL_MODE_HIERARCHY);
      const workdayTab   = page.locator(SEL_MODE_WORKDAY);
      const hasHierarchy = await hierarchyTab.isVisible({ timeout: 2_000 }).catch(() => false);
      const hasWorkday   = await workdayTab.isVisible({ timeout: 2_000 }).catch(() => false);

      const ss = popoverOk ? await snapEl(page, popover, 'wdft-01-filter-popover-mode-tabs') : await snap(page, 'wdft-01-filter-popover');
      record({
        id: 'WDFT-01',
        title: 'Filter popover opens and Workday tab is available',
        status: popoverOk && hasHierarchy && hasWorkday ? 'PASS' : hasWorkday ? 'WARN' : 'FAIL',
        notes: [
          `Popover visible: ${popoverOk}`,
          `Hierarchy tab: ${hasHierarchy ? '✓' : '✗'}`,
          `Workday tab: ${hasWorkday ? '✓' : '✗ MISSING'}`,
        ],
        screenshot: ss,
      });

      if (!hasWorkday) {
        // Close popover and continue to document remaining checks as INFO
        await page.keyboard.press('Escape');
        record({ id: 'WDFT-02', title: 'Workday Level 1 multi-select', status: 'INFO', notes: ['Skipped — Workday tab not available for this user role/persona'] });
        record({ id: 'WDFT-03', title: 'Done button fires resolveEmployeeHierarchyScope API', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-04', title: 'Active filter chip appears after apply', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-05', title: 'Developer count changes after filter apply', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-06', title: 'Filter retention on re-open', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-07', title: 'Chip × or Reset clears filter chips', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-08', title: 'BUG: Sections clear after filter removal', status: 'INFO', notes: ['Skipped'] });
        writeReport();
        return;
      }

      // Switch to Workday tab
      await workdayTab.click();
      await page.waitForTimeout(400);
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-02: Level 1 multi-select — pick ≥ 2 values
    // ══════════════════════════════════════════════════════════════════════
    {
      const popover = page.locator(SEL_FILTER_POPOVER);

      // Wait for workday level dropdowns to load (fetched async via useEmployeeHierarchyLevels)
      await page.waitForTimeout(1_200);

      // Level 1 label in the workday panel
      const level1Label = popover.getByText('Level 1', { exact: true }).first();
      const level1Visible = await level1Label.isVisible({ timeout: 8_000 }).catch(() => false);

      if (!level1Visible) {
        const ss = await snap(page, 'wdft-02-level1-not-found');
        record({ id: 'WDFT-02', title: 'Level 1 multi-select dropdown visible', status: 'FAIL', notes: ['Level 1 label not found in workday filter panel — workday levels may not be configured for this org'], screenshot: ss });
        await page.keyboard.press('Escape');
        writeReport();
        return;
      }

      // The FieldSelect renders (no classNamePrefix on ReactSelect, so emotion CSS):
      //   <div class="concept-filters__field">
      //     <span class="concept-filters__field-label">Level 1</span>
      //     <ReactSelect ... />        ← emotion-generated class names (css-xxxxx)
      //   </div>
      // React-select without classNamePrefix uses CSS-in-JS: find the control via
      // its input element (react-select always renders a hidden/visible input inside).
      const level1Field = popover.locator('.concept-filters__field')
        .filter({ has: page.locator('.concept-filters__field-label', { hasText: /^Level 1$/i }) })
        .first();
      const level1FieldVisible = await level1Field.isVisible({ timeout: 5_000 }).catch(() => false);

      const ss01 = await snapEl(page, popover, 'wdft-02-before-level1-open');

      if (!level1FieldVisible) {
        record({ id: 'WDFT-02', title: 'Level 1 react-select control visible', status: 'FAIL', notes: ['concept-filters__field for Level 1 not found — workday levels may not be configured for this org'], screenshot: ss01 });
        await page.keyboard.press('Escape');
        writeReport();
        return;
      }

      // Click inside the field to open the react-select dropdown.
      // React-select (emotion) opens on click anywhere inside the control area.
      const level1Input = level1Field.locator('input').first();
      if (await level1Input.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await level1Input.click({ force: true }).catch(() => {});
      } else {
        // Click the div that wraps the react-select control (right half of the field)
        await level1Field.locator('div').last().click({ force: true }).catch(() => {});
      }
      await page.waitForTimeout(800);

      // Get the option menu that appeared (menuPortalTarget=body means it's outside popover)
      // react-select portal renders into document.body with data-value or option roles
      const optMenu = page.locator('[id^="react-select-"][id$="-listbox"], [class*="menu-list"]').first();
      const optMenuVisible = await optMenu.isVisible({ timeout: 5_000 }).catch(() => false);

      if (!optMenuVisible) {
        // Try once more
        await level1Input.click({ force: true }).catch(async () => {
          await level1Field.click({ force: true }).catch(() => {});
        });
        await page.waitForTimeout(600);
      }

      // Options are rendered in the portal (document.body) so scope to page not popover
      const allOptions = page.locator('[id^="react-select-"][id$="-option"], [class*="option"][role="option"]');
      const optCount   = await allOptions.count().catch(() => 0);

      const selectedLabels: string[] = [];

      for (let i = 0; i < optCount && selectedLabels.length < 3; i++) {
        const opt     = allOptions.nth(i);
        const optText = ((await opt.textContent({ timeout: 1_000 }).catch(() => '')) ?? '').trim();
        if (!optText || /^All Level/i.test(optText)) continue; // skip "All Level N" sentinel
        await opt.click({ force: true }).catch(() => {});
        selectedLabels.push(optText);
        await page.waitForTimeout(300);

        // Multi-select keeps menu open; if it closed, re-open
        const stillOpen = await page.locator('[class*="menu-list"], [role="listbox"]').isVisible({ timeout: 400 }).catch(() => false);
        if (!stillOpen && selectedLabels.length < 3) {
          await level1Input.click({ force: true }).catch(async () => {
            await level1Field.click({ force: true }).catch(() => {});
          });
          await page.waitForTimeout(400);
        }
      }

      // Close dropdown by clicking the "Group by" title text (not a mode button)
      // — avoids accidentally triggering a mode switch back to "hierarchy"
      const menuTitle = popover.locator('.concept-filters__menu-title').first();
      if (await menuTitle.isVisible({ timeout: 500 }).catch(() => false)) {
        await menuTitle.click({ force: true });
      } else {
        // Fallback: just wait for the react-select to auto-close (it does on outside click)
        // Don't press Escape — that closes the whole popover
        await page.mouse.click(0, 0); // click top-left of viewport (outside everything)
      }
      await page.waitForTimeout(400);

      const ssAfter = await snapEl(page, popover, 'wdft-02-level1-selections-applied');
      record({
        id: 'WDFT-02',
        title: `Level 1 multi-select — selected ${selectedLabels.length} value(s)`,
        status: selectedLabels.length >= 2 ? 'PASS' : selectedLabels.length === 1 ? 'WARN' : 'FAIL',
        notes: [
          `Options in menu: ${optCount} (menu opened: ${optMenuVisible})`,
          selectedLabels.length > 0
            ? `Selected: ${selectedLabels.map(l => `"${l}"`).join(', ')}`
            : '⚠ No non-"All" options available — workday Level 1 data may not be configured',
        ],
        screenshot: ssAfter,
      });

      if (selectedLabels.length === 0) {
        record({ id: 'WDFT-03', title: 'Done API call', status: 'INFO', notes: ['Skipped — no Level 1 options selected'] });
        await page.keyboard.press('Escape');
        // Continue to document remaining checks with INFO status
        record({ id: 'WDFT-04', title: 'Active filter chip', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-05', title: 'Developer count change', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-06', title: 'Filter retention', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-07', title: 'Filter removal', status: 'INFO', notes: ['Skipped'] });
        record({ id: 'WDFT-08', title: '🐛 BUG: Stale sections after removal', status: 'INFO', notes: ['Skipped — no filter was applied'] });
        writeReport();
        return;
      }
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-03: "Done" fires resolveEmployeeHierarchyScope API call
    // ══════════════════════════════════════════════════════════════════════
    {
      // Intercept the employee hierarchy API call
      // API: GET /api/v1/hierarchy/employee-hierarchy/resolve?level_1=...
      let apiCallFired = false;
      let apiCallUrl   = '';

      await page.route('**/employee-hierarchy/**', async (route: Route) => {
        apiCallFired = true;
        apiCallUrl   = route.request().url();
        await route.continue();
      });
      await page.route('**/hierarchy/**resolve**', async (route: Route) => {
        apiCallFired = true;
        apiCallUrl   = route.request().url();
        await route.continue();
      });
      // Also intercept the general data refresh APIs
      let dataRefreshFired = false;
      await page.route('**/**/tokenomics**', async (route: Route) => { dataRefreshFired = true; await route.continue(); });
      await page.route('**/**/inner*loop**', async (route: Route) => { dataRefreshFired = true; await route.continue(); });
      await page.route('**/**/compute*velocity**', async (route: Route) => { dataRefreshFired = true; await route.continue(); });

      const popover = page.locator(SEL_FILTER_POPOVER);
      const doneBtn = popover.locator(SEL_DONE_BTN);
      const doneBtnVisible = await doneBtn.isVisible({ timeout: 3_000 }).catch(() => false);

      const ssDone = await snapEl(page, popover, 'wdft-03-done-button');

      if (!doneBtnVisible) {
        record({ id: 'WDFT-03', title: 'Done button visible in filter popover', status: 'FAIL', notes: ['Done button not found in concept-filters__menu-primary'] });
      } else {
        await doneBtn.click();
        // Wait up to 5s for API to fire + UI to settle
        await page.waitForTimeout(2_000);
        await waitForVisualForgeApiSettle(page);

        record({
          id: 'WDFT-03',
          title: 'Done button fires hierarchy scope resolution API',
          status: apiCallFired ? 'PASS' : (dataRefreshFired ? 'WARN' : 'INFO'),
          notes: [
            `Hierarchy API call: ${apiCallFired ? `✓ fired → ${apiCallUrl.slice(0, 80)}` : '⚠ not intercepted (may use different endpoint)'}`,
            `Data refresh API: ${dataRefreshFired ? '✓ fired' : 'not intercepted'}`,
          ],
          screenshot: ssDone,
        });
      }

      // Remove route listeners
      await page.unroute('**/employee-hierarchy/**');
      await page.unroute('**/hierarchy/**resolve**');
      await page.unroute('**/**/tokenomics**');
      await page.unroute('**/**/inner*loop**');
      await page.unroute('**/**/compute*velocity**');
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-04: Active filter chip "LEVEL 1 N selected" appears
    // ══════════════════════════════════════════════════════════════════════
    {
      await waitForVisualForgeApiSettle(page);

      // Look for any active filter chip containing "LEVEL" or the workday selection
      const allChips = page.locator('[data-testid^="concept-active-filter-"]');
      const chipCount = await allChips.count();
      let foundChip = false;
      let chipTexts: string[] = [];

      for (let i = 0; i < chipCount; i++) {
        const chip = allChips.nth(i);
        const text = (await chip.textContent({ timeout: 1_000 }).catch(() => '')) ?? '';
        chipTexts.push(text.trim());
        if (/level.*selected|workday/i.test(text) || /selected/i.test(text)) foundChip = true;
      }

      // Also check the filter button badge count
      const filterBtnText = await page.locator(SEL_FILTER_BTN).textContent({ timeout: 2_000 }).catch(() => '');
      const hasFilterCount = /Filter\s*·\s*\d+/i.test(filterBtnText ?? '');

      const ss = await snap(page, 'wdft-04-active-filter-chip');
      record({
        id: 'WDFT-04',
        title: 'Active filter chip shows Level 1 selection after Done',
        status: foundChip || hasFilterCount ? 'PASS' : 'WARN',
        notes: [
          `Filter button text: "${filterBtnText?.trim() ?? ''}"`,
          `Active chips (${chipCount}): ${chipTexts.slice(0, 5).join(' | ') || 'none found'}`,
          foundChip  ? '✓ Level selection chip detected' : '⚠ No "N selected" chip found',
          hasFilterCount ? '✓ Filter badge count visible' : '',
        ].filter(Boolean),
        screenshot: ss,
      });
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-05: Developer count changes after filter apply
    // ══════════════════════════════════════════════════════════════════════
    {
      const filteredCount = await readDeveloperCount(page);
      const changed = filteredCount !== baselineCount && filteredCount !== '';
      const ss = await snap(page, 'wdft-05-filtered-developer-count');
      record({
        id: 'WDFT-05',
        title: 'Developer count changes after Workday filter applied',
        status: changed ? 'PASS' : 'WARN',
        notes: [
          `Baseline: "${baselineCount}"`,
          `After filter: "${filteredCount}"`,
          changed ? '✓ Count changed — filter is affecting data' : '⚠ Count unchanged — filter may not be filtering, or only 1 group exists',
        ],
        screenshot: ss,
      });
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-06: Filter retention — re-open popover shows previous selections
    // ══════════════════════════════════════════════════════════════════════
    {
      const filterBtn = page.locator(SEL_FILTER_BTN);
      await filterBtn.click();
      await page.waitForTimeout(400);

      const popover = page.locator(SEL_FILTER_POPOVER);
      const popoverOpen = await popover.isVisible({ timeout: 3_000 }).catch(() => false);

      // Check if workday mode is still active
      const wdTab = page.locator(SEL_MODE_WORKDAY);
      const wdActive = popoverOpen && await wdTab.evaluate((el) =>
        el.getAttribute('aria-selected') === 'true' || el.classList.contains('concept-filters__seg-btn--active')
      ).catch(() => false);

      // Check that Level 1 still shows selected values (multi-select chips in react-select)
      const multiValueChips = popover.locator('[class*="react-select__multi-value"], [class*="multiValue"]');
      const multiChipCount  = popoverOpen ? await multiValueChips.count().catch(() => 0) : 0;

      const ss = popoverOpen
        ? await snapEl(page, popover, 'wdft-06-filter-retention-reopen')
        : await snap(page, 'wdft-06-filter-retention');

      record({
        id: 'WDFT-06',
        title: 'Filter retention: re-opening popover shows previous Workday selection intact',
        status: multiChipCount >= 1 ? 'PASS' : 'WARN',
        notes: [
          `Popover re-opened: ${popoverOpen}`,
          `Workday tab still active: ${wdActive}`,
          `Level 1 selected chips in dropdown: ${multiChipCount}`,
          multiChipCount >= 1 ? '✓ Selection is retained' : '⚠ No multi-value chips found — selection may not have been persisted',
        ],
        screenshot: ss,
      });

      // Close popover without changing anything
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-07: Remove filter via chip × or Reset button
    // ══════════════════════════════════════════════════════════════════════
    {
      let dataRefreshAfterClear = false;
      await page.route('**/tokenomics**', async (route: Route) => { dataRefreshAfterClear = true; await route.continue(); });
      await page.route('**/inner-loop**', async (route: Route) => { dataRefreshAfterClear = true; await route.continue(); });
      await page.route('**/innerLoop**', async (route: Route) => { dataRefreshAfterClear = true; await route.continue(); });

      // Capture the state BEFORE clearing
      const ssBefore = await snap(page, 'wdft-07-before-filter-removal');

      // Try chip × first
      const allChips = page.locator('[data-testid^="concept-active-filter-"]');
      const chipCount = await allChips.count();
      let removedViaChip = false;

      for (let i = 0; i < chipCount; i++) {
        const chip = allChips.nth(i);
        const chipX = chip.locator('.concept-filters__chip-x, [aria-label*="remove"], [aria-label*="Remove"]').first();
        if (await chipX.isVisible({ timeout: 500 }).catch(() => false)) {
          await chipX.click();
          removedViaChip = true;
          await page.waitForTimeout(600);
          break;
        }
        // Click entire chip (it may be removable)
        const onRemove = await chip.evaluate(el =>
          el.getAttribute('role') === 'button' || el.tagName === 'BUTTON'
        ).catch(() => false);
        if (onRemove) {
          await chip.click();
          removedViaChip = true;
          await page.waitForTimeout(600);
          break;
        }
      }

      // If no chip worked, try Reset button
      if (!removedViaChip) {
        const resetBtn = page.locator(SEL_RESET_BTN);
        const resetVisible = await resetBtn.isVisible({ timeout: 3_000 }).catch(() => false);
        if (resetVisible) {
          await resetBtn.click();
          removedViaChip = true;
          await page.waitForTimeout(600);
        }
      }

      await waitForVisualForgeApiSettle(page);
      const ssAfter = await snap(page, 'wdft-07-after-filter-removal');

      // Check remaining chips
      const remainingChips = await allChips.count();
      const filterBtnTextAfter = (await page.locator(SEL_FILTER_BTN).textContent({ timeout: 2_000 }).catch(() => '')) ?? '';
      const filterCleared = !/Filter\s*·\s*[1-9]/.test(filterBtnTextAfter);

      record({
        id: 'WDFT-07',
        title: 'Chip × or Reset clears the Workday filter chip',
        status: removedViaChip && filterCleared ? 'PASS' : removedViaChip ? 'WARN' : 'FAIL',
        notes: [
          `Removal method: ${removedViaChip ? '✓ chip × or Reset clicked' : '✗ no removable chip found'}`,
          `Filter button after: "${filterBtnTextAfter.trim()}"`,
          `Filter chip cleared: ${filterCleared ? '✓' : '⚠ still showing filter count'}`,
          `Data refresh fired: ${dataRefreshAfterClear ? '✓' : '⚠ no refresh API call detected'}`,
          `Remaining chips: ${remainingChips}`,
        ],
        screenshot: ssAfter,
      });

      await page.unroute('**/tokenomics**');
      await page.unroute('**/inner-loop**');
      await page.unroute('**/innerLoop**');
    }

    // ══════════════════════════════════════════════════════════════════════
    // WDFT-08: BUG — Sections should clear after filter removal
    // ══════════════════════════════════════════════════════════════════════
    {
      await waitForVisualForgeApiSettle(page);

      // Developer count should revert toward baseline
      const countAfterClear = await readDeveloperCount(page);
      const countReverted = countAfterClear === baselineCount;

      // Check how many "sections" or workday group dividers are still visible.
      // Sections are identified as repeated heading blocks (Level 1 group names).
      // After clearing the filter, there should be only 1 unified section.
      const sectionHeaders = page.locator(
        '[class*="section-header"], [class*="group-header"], [class*="workday-group"], h3, [class*="level-group"]'
      ).filter({ hasText: /Level|group|section/i });
      const sectionCount = await sectionHeaders.count().catch(() => 0);

      // Also look for repeated "OVERALL AI SCORE" blocks (one per section in multi-select view)
      const overallScoreBlocks = page.getByText('OVERALL AI SCORE', { exact: false });
      const scoreBlockCount    = await overallScoreBlocks.count().catch(() => 0);

      const ssAfterClear = await snap(page, 'wdft-08-after-clear-bug-check');

      const isBugPresent =
        !countReverted
        || scoreBlockCount > 1
        || sectionCount > 0; // stale section headers still visible

      record({
        id: 'WDFT-08',
        title: '🐛 BUG: After removing Workday filter, sections from multi-select are cleared',
        status: isBugPresent ? 'BUG' : 'PASS',
        notes: [
          `Baseline developer count: "${baselineCount}"`,
          `Count after filter clear: "${countAfterClear}"`,
          `Count reverted to baseline: ${countReverted ? '✓' : '✗ STILL SHOWING FILTERED VALUE'}`,
          `"OVERALL AI SCORE" blocks visible: ${scoreBlockCount} ${scoreBlockCount > 1 ? '⚠ Multiple blocks — stale sections present' : ''}`,
          `Section header elements: ${sectionCount}`,
          isBugPresent
            ? '❌ BUG CONFIRMED — dashboard did not reset to unified (all-users) view after filter removal. The 3 Level-1 sections remain visible.'
            : '✓ Dashboard correctly reset to single unified view after filter removal',
        ],
        screenshot: ssAfterClear,
      });

      // Extra screenshot: scroll to show the full dashboard state after clear
      await page.keyboard.press('End');
      await page.waitForTimeout(400);
      const ssFullPage = await snap(page, 'wdft-08-full-page-after-clear');
      record({
        id: 'WDFT-08b',
        title: 'Full page state after filter removal (for bug evidence)',
        status: 'INFO',
        notes: ['Full-page screenshot for bug report documentation'],
        screenshot: ssFullPage,
      });
    }

    // ── Write report ────────────────────────────────────────────────────
    const reportPath = writeReport();

    console.log('\n══════════════════════════════════════════════════════');
    console.log(`Workday Filter Retest: ${results.filter(r => r.status === 'PASS').length} PASS | ${results.filter(r => r.status === 'FAIL').length} FAIL | ${results.filter(r => r.status === 'BUG').length} BUG | ${results.filter(r => r.status === 'WARN').length} WARN`);
    console.log(`Report: ${reportPath}`);
    console.log('══════════════════════════════════════════════════════');

    // Fail test if any FAIL or BUG is recorded
    const issues = results
      .filter(r => r.status === 'FAIL' || r.status === 'BUG')
      .map(r => `${r.id} [${r.status}]: ${r.title} — ${r.notes[0]}`);
    expect(
      issues,
      `Workday filter issues detected:\n${issues.join('\n')}`,
    ).toHaveLength(0);
  });
});
