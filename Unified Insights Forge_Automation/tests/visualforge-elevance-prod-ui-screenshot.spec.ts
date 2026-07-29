/**
 * Elevance PROD — Comprehensive UI Screenshot Test
 *
 * All selectors are cross-referenced against the visualforge source code:
 *  - ConceptDashboardFilters.tsx  → filter bar, GROUP BY popover, mode tabs
 *  - DashboardSavedViewsBar.tsx   → Saved Filters / Opsera View
 *  - PersonaConceptPillBar.tsx    → pill nav
 *  - DevProdConceptDashboard.tsx  → Tokenomics / developer productivity
 *  - DviConceptDashboard.tsx      → DVI KPIs, dimension tiles, insight cards
 *  - KpiHelpTooltip.tsx           → info icons
 *  - VfMetricTile.tsx             → .vf-metric-tile cards
 *  - VfChart.tsx                  → .vf-chart chart containers
 *  - DevProdTab.tsx               → [data-testid="devprod-tab"]
 *
 * Screenshots saved to: test-results/elevance-prod-screenshots/<timestamp>/
 * HTML gallery report:  test-results/elevance-prod-screenshots/<timestamp>/index.html
 *
 * Run (PROD env):
 *   VISUAL_FORGE_ENV=prod npx playwright test visualforge-elevance-prod-ui-screenshot --project=chromium
 */

import { expect, test, type Page, type Locator } from '@playwright/test';
import * as fs   from 'fs';
import * as path from 'path';
import {
  buildPortalLoginUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad
} from './utils/visualforge-test-utils';

// ─────────────────────────────────────────────────────────────────────────────
// Source-verified selectors
// ─────────────────────────────────────────────────────────────────────────────

// PersonaConceptPillBar.tsx
const SEL_CONCEPT_NAV   = '[data-testid="vf-pillnav-concept"]';
const SEL_LOOP_INNER    = '[data-testid="vf-pillnav-loop-inner"]';
const SEL_LOOP_OUTER    = '[data-testid="vf-pillnav-loop-outer"]';

// ConceptDashboardFilters.tsx
const SEL_FILTER_ADD_BTN   = '[data-testid="concept-filters-add-button"]';
const SEL_FILTER_POPOVER   = '[data-testid="concept-filters-popover"]';
const SEL_FILTER_RESET     = '[data-testid="concept-filters-reset"]';
const SEL_DATE_BTN         = '[data-testid="concept-filters-date-button"]';
const SEL_DATE_CHIP        = '[data-testid="concept-active-filter-datePreset"]';
const SEL_ACTIVE_FILTERS   = '[data-testid="concept-active-filters"]';
// Filter mode tabs — testid is `concept-filters-mode-${mode}` where mode = 'hierarchy' | 'workday' | 'tool' | 'thresholds'
const FILTER_MODES = ['hierarchy', 'workday', 'tool', 'thresholds'] as const;

// DashboardSavedViewsBar.tsx
// testid = `saved-views-toggle-${dashboardId}` — match with contains
const SEL_SAVED_VIEWS_TOGGLE = '[data-testid^="saved-views-toggle-"]';
const SEL_OPSERA_VIEW_BTN    = '[data-testid^="saved-view-apply-"]';
const SEL_SHARE_POPUP        = '[data-testid="share-view-popup"]';

// DevProdConceptDashboard.tsx (Tokenomics)
const SEL_DEVPROD_DASHBOARD  = '[data-testid="devprod-dashboard"]';
const SEL_DEVPROD_IDENTITY   = '[data-testid="devprod-identity"]';
const SEL_DP_KPI_STRIP       = '.dp-kpi-strip';
const SEL_DP_BASELINE_PANEL  = '.dp-baseline-panel';

// VfMetricTile.tsx → class is always "vf-metric-tile" (with optional modifiers)
const SEL_METRIC_TILE = '.vf-metric-tile';

// VfChart.tsx → class is always "vf-chart"
const SEL_VF_CHART = '.vf-chart';

// DevProdTab.tsx
const SEL_DEVPROD_TAB     = '[data-testid="devprod-tab"]';
const SEL_HIERARCHY_BTN   = '[data-testid="devprod-hierarchy-view-btn"]';

// KpiHelpTooltip.tsx → testid = `kpi-help-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')...}`
const SEL_KPI_HELP = '[data-testid^="kpi-help-"]';

// DviConceptDashboard.tsx
const SEL_DVI_DASHBOARD  = '[data-testid="dvi-concept-dashboard"]';
const SEL_DVI_KPI_STRIP  = '[data-testid="dvi-kpi-strip"]';
const SEL_DVI_KPI        = '[data-testid^="dvi-kpi-"]';         // individual KPI cards
const SEL_DVI_KPI_TILE   = '[data-testid^="dvi-kpi-tile-"]';    // dimension category tiles
const SEL_DVI_INSIGHT    = '[data-testid^="dvi-insight-"]';     // insight cards per category
const SEL_DVI_TEAM_INS   = '[data-testid="dvi-team-insights"]';
const SEL_DVI_CONFIG     = '[data-testid="dvi-config-panel"]';

// Misc. toolbar buttons (text-matched from source)
const SEL_CONFIGURE_BASELINES = 'button:has-text("Configure Baselines")';
const SEL_CONFIGURE_BTN       = 'button:has-text("Configure")';     // DVI
const SEL_MORE_BTN            = '[data-testid="concept-filters-more-button"]';

// ─────────────────────────────────────────────────────────────────────────────
// Screenshot directory
// ─────────────────────────────────────────────────────────────────────────────

const RUN_TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
// Save to reports/ so Playwright's test-results cleanup never deletes the files
const SS_DIR = path.join(process.cwd(), 'reports', 'elevance-prod-screenshots', RUN_TS);

function ensureDir() { fs.mkdirSync(SS_DIR, { recursive: true }); }

let screenshotIndex = 0;
const screenshotLog: Array<{ file: string; label: string; section: string }> = [];

async function snap(page: Page, label: string, section: string, element?: Locator): Promise<string> {
  ensureDir();
  const idx  = String(++screenshotIndex).padStart(3, '0');
  const slug = label.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase().slice(0, 60);
  const file = path.join(SS_DIR, `${idx}-${slug}.png`);
  try {
    if (element) {
      await element.screenshot({ path: file, timeout: 8_000 }).catch(async () => {
        await page.screenshot({ path: file, fullPage: false });
      });
    } else {
      await page.screenshot({ path: file, fullPage: false });
    }
    screenshotLog.push({ file, label, section });
    console.log(`  📸 [${idx}] ${section} › ${label}`);
  } catch (e) {
    console.log(`  ⚠️  Screenshot skipped (${label}): ${(e as Error).message}`);
  }
  return file;
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML report generator
// ─────────────────────────────────────────────────────────────────────────────

function writeHtmlReport() {
  ensureDir();
  // Group by section, then by component label (strip trailing index numbers)
  const sections: Record<string, typeof screenshotLog> = {};
  for (const s of screenshotLog) { (sections[s.section] ??= []).push(s); }

  // Within a section, group shots by their "component heading"
  // e.g. "Info icon tooltip — kpi-help-ai-tokens" → "Info icon tooltips"
  function componentGroup(label: string): string {
    if (/^Info icon tooltip/i.test(label))           return 'Info Icon Tooltips';
    if (/^KPI tile/i.test(label))                    return 'KPI Metric Tiles';
    if (/^DVI KPI —/i.test(label))                   return 'DVI KPI Cards';
    if (/^DVI dimension/i.test(label))               return 'DVI Dimension Tiles (Velocity / Quality / Security / Throughput / Impact)';
    if (/^DVI insight/i.test(label))                 return 'DVI Insight Cards';
    if (/^DVI team insight/i.test(label))            return 'DVI Team Insights';
    if (/^DVI KPI strip/i.test(label))               return 'DVI KPI Strip';
    if (/^KPI strip/i.test(label))                   return 'KPI Strip (Tokenomics)';
    if (/^Filter panel.*hierarchy/i.test(label))     return 'Filter Panel — Hierarchy Tab';
    if (/^Filter panel.*workday/i.test(label))       return 'Filter Panel — Workday Tab';
    if (/^Filter panel.*tool/i.test(label))          return 'Filter Panel — Tool Tab';
    if (/^Filter panel.*thresholds/i.test(label))    return 'Filter Panel — Thresholds Tab';
    if (/^Filter panel.*custom/i.test(label))        return 'Filter Panel — Custom Tab';
    if (/^Filter panel/i.test(label))                return 'Filter Panel (GROUP BY)';
    if (/^Filter add button/i.test(label))           return 'Filter Toolbar';
    if (/^Active filters bar/i.test(label))          return 'Filter Toolbar';
    if (/^Filter reset/i.test(label))                return 'Filter Toolbar';
    if (/^Date filter/i.test(label))                 return 'Date Filter';
    if (/^Active date chip/i.test(label))            return 'Date Filter';
    if (/^Saved Filters/i.test(label))               return 'Saved Filters & Opsera View';
    if (/^Opsera View/i.test(label))                 return 'Saved Filters & Opsera View';
    if (/^Configure Baselines/i.test(label))         return 'Configure Baselines';
    if (/^Configure button/i.test(label))            return 'DVI Configure Panel';
    if (/^DVI config panel/i.test(label))            return 'DVI Configure Panel';
    if (/^Chart/i.test(label))                       return 'Charts & Graphs';
    if (/^Table/i.test(label))                       return 'Data Tables';
    if (/^Sub-tab bar/i.test(label))                 return 'Sub-tab Navigation';
    if (/^Hierarchy view/i.test(label))              return 'Sub-tab Navigation';
    if (/^Pill/i.test(label))                        return 'Pill Navigation Bar';
    if (/^Full viewport/i.test(label))               return 'Full Viewport';
    if (/scroll view|bottom of page|mid-page/i.test(label)) return 'Page Scroll Views';
    return 'Other Components';
  }

  const sectionHtml = Object.entries(sections).map(([sec, shots]) => {
    // Sub-group by component
    const groups: Record<string, typeof screenshotLog> = {};
    for (const s of shots) {
      const g = componentGroup(s.label);
      (groups[g] ??= []).push(s);
    }

    const groupHtml = Object.entries(groups).map(([grp, gShots]) => `
      <div class="component-group">
        <h3>${grp} <span class="badge">${gShots.length}</span></h3>
        <div class="grid">
          ${gShots.map(s => `
            <figure>
              <img src="${path.basename(s.file)}" loading="lazy" alt="${s.label}" title="${s.label}">
              <figcaption>${s.label}</figcaption>
            </figure>`).join('')}
        </div>
      </div>`).join('');

    return `
    <section>
      <h2>${sec} <span class="badge badge--section">${shots.length} screenshots</span></h2>
      ${groupHtml}
    </section>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Elevance PROD — UI Screenshot Report (${RUN_TS})</title>
<style>
  *{box-sizing:border-box;}
  body { font-family:'Segoe UI',sans-serif; background:#f4f6fb; color:#1a2233; margin:0; padding:0; }
  header { background:linear-gradient(135deg,#1a3c6e,#0e6b8f); color:#fff; padding:28px 48px; }
  header h1 { margin:0; font-size:24px; letter-spacing:-0.3px; }
  header p  { margin:6px 0 0; font-size:13px; color:#a8c0e0; }
  nav { background:#fff; border-bottom:1px solid #dde3ef; padding:10px 48px;
        display:flex; gap:12px; flex-wrap:wrap; position:sticky; top:0; z-index:100; }
  nav a { font-size:12px; color:#1a3c6e; text-decoration:none; padding:4px 10px;
          border:1px solid #c7d3e8; border-radius:20px; white-space:nowrap; }
  nav a:hover { background:#1a3c6e; color:#fff; }
  main { padding:28px 48px 60px; max-width:1600px; }
  .summary { background:#fff; border:1px solid #dde3ef; border-radius:12px;
             padding:20px 32px; display:flex; gap:40px; align-items:center; margin-bottom:32px; flex-wrap:wrap; }
  .summary .val { font-size:36px; font-weight:800; color:#1a3c6e; line-height:1; }
  .summary .lbl { font-size:12px; color:#6b7a99; margin-top:4px; }
  section { margin-bottom:40px; }
  h2 { font-size:20px; color:#fff; background:linear-gradient(90deg,#1a3c6e,#1759a6);
       padding:12px 20px; border-radius:10px; margin:0 0 16px; display:flex;
       align-items:center; justify-content:space-between; }
  .component-group { margin-bottom:28px; padding:0 4px; }
  h3 { font-size:14px; font-weight:700; color:#1a3c6e; margin:0 0 12px;
       padding:8px 16px; background:#e8eef8; border-left:4px solid #00c6d7;
       border-radius:0 6px 6px 0; display:flex; align-items:center; gap:10px; }
  .badge { background:#00c6d7; color:#fff; font-size:11px; padding:2px 8px;
           border-radius:12px; font-weight:700; }
  .badge--section { background:rgba(255,255,255,.25); font-size:12px; }
  .grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(340px,1fr)); gap:16px; }
  figure { background:#fff; border:1px solid #dde3ef; border-radius:10px;
           margin:0; padding:12px; transition:box-shadow .15s; }
  figure:hover { box-shadow:0 4px 20px rgba(0,0,0,.12); }
  figure img { width:100%; border-radius:6px; border:1px solid #eee;
               cursor:zoom-in; display:block; }
  figcaption { font-size:11px; color:#6b7a99; margin-top:8px; text-align:center;
               line-height:1.4; }
  #lb { display:none; position:fixed; inset:0; background:rgba(0,0,0,.88);
        align-items:center; justify-content:center; z-index:9999; flex-direction:column; }
  #lb.open { display:flex; }
  #lb img { max-width:90vw; max-height:85vh; border-radius:8px; object-fit:contain; }
  #lb-cap { color:#ccc; font-size:13px; margin-top:12px; max-width:80vw; text-align:center; }
  #lb-close { position:fixed; top:18px; right:28px; font-size:34px; color:#fff;
               cursor:pointer; font-weight:700; line-height:1; }
</style>
</head>
<body>
<header>
  <h1>🖼️ Elevance PROD — Comprehensive UI Screenshot Report</h1>
  <p>Run: ${RUN_TS} &nbsp;|&nbsp; Environment: PROD &nbsp;|&nbsp; Dashboards: Tokenomics (Inner Loop) + DVI (Outer Loop)</p>
</header>
<nav>
  ${Object.keys(sections).map(s => `<a href="#sec-${s.replace(/[^a-z0-9]/gi, '-').toLowerCase()}">${s}</a>`).join('')}
</nav>
<main>
  <div class="summary">
    <div><div class="val">${screenshotLog.length}</div><div class="lbl">Total Screenshots</div></div>
    <div><div class="val">${Object.keys(sections).length}</div><div class="lbl">Sections</div></div>
    <div><div class="val">${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</div><div class="lbl">Generated (IST)</div></div>
    <div><div class="val">${SS_DIR.split('/').pop()}</div><div class="lbl">Run ID</div></div>
  </div>
  ${sectionHtml.replace(/<section>/g, (_, offset, str) => {
    const secMatch = str.slice(offset).match(/<h2>([^<]+)/);
    const secId = secMatch ? secMatch[1].replace(/[^a-z0-9]/gi, '-').toLowerCase() : '';
    return `<section id="sec-${secId}">`;
  })}
</main>
<div id="lb" onclick="document.getElementById('lb').classList.remove('open')">
  <span id="lb-close">✕</span>
  <img id="lb-img" src="" alt="">
  <div id="lb-cap"></div>
</div>
<script>
  document.querySelectorAll('figure img').forEach(img => {
    img.onclick = e => {
      e.stopPropagation();
      document.getElementById('lb-img').src = img.src;
      document.getElementById('lb-cap').textContent = img.title || img.alt;
      document.getElementById('lb').classList.add('open');
    };
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') document.getElementById('lb').classList.remove('open');
  });
</script>
</body>
</html>`;

  const reportPath = path.join(SS_DIR, 'index.html');
  fs.writeFileSync(reportPath, html, 'utf8');
  console.log(`\n📊 Screenshot report: ${reportPath}`);
  return reportPath;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
  }
}

async function discoverPills(nav: Locator): Promise<Array<{ label: string; locator: Locator }>> {
  const pills = nav.locator('[data-testid^="vf-pillnav-concept-"]');
  const count = await pills.count();
  const result: Array<{ label: string; locator: Locator }> = [];
  for (let i = 0; i < count; i++) {
    const pill = pills.nth(i);
    if (!(await pill.isVisible().catch(() => false))) continue;
    const raw = ((await pill.innerText().catch(() => '')) ?? '').trim();
    const label = raw.replace(/\s+(inner|outer|new)$/i, '').trim();
    if (label) result.push({ label, locator: pill });
  }
  return result;
}

async function discoverSubTabs(page: Page): Promise<Array<{ label: string; locator: Locator }>> {
  const container = page.locator(SEL_DEVPROD_TAB).first();
  if (!(await container.isVisible({ timeout: 3_000 }).catch(() => false))) return [];

  // .dpt-metric-tab is the primary selector from source CSS
  let candidates = container.locator('.dpt-metric-tab');
  let count = await candidates.count();
  if (count === 0) { candidates = container.getByRole('tab');    count = await candidates.count(); }
  if (count === 0) { candidates = container.getByRole('button'); count = await candidates.count(); }

  const result: Array<{ label: string; locator: Locator }> = [];
  for (let i = 0; i < count; i++) {
    const tab = candidates.nth(i);
    if (!(await tab.isVisible().catch(() => false))) continue;
    const raw   = ((await tab.innerText().catch(() => '')) ?? '').trim();
    const label = raw.replace(/\s+(inner|outer|new)$/i, '').trim();
    if (label) result.push({ label, locator: tab });
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// Filter panel capture — source-verified flow
// ─────────────────────────────────────────────────────────────────────────────

async function captureFilterPanel(page: Page, section: string) {
  // Screenshot filter + date toolbar row before opening anything
  const activeFiltersBar = page.locator(SEL_ACTIVE_FILTERS);
  if (await activeFiltersBar.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Active filters bar (chips)', section, activeFiltersBar);
  }

  // Active date chip
  const dateChip = page.locator(SEL_DATE_CHIP);
  if (await dateChip.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Active date chip', section, dateChip);
  }

  // Date filter button — screenshot, then open dropdown
  const dateBtn = page.locator(SEL_DATE_BTN);
  if (await dateBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Date filter button', section, dateBtn);
    try {
      await dateBtn.click();
      await page.waitForTimeout(500);
      await snap(page, 'Date filter dropdown — all presets', section);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    } catch { /* skip if not clickable */ }
  }

  // "+ Filter" button (concept-filters-add-button)
  const filterAddBtn = page.locator(SEL_FILTER_ADD_BTN);
  if (!(await filterAddBtn.isVisible({ timeout: 2_000 }).catch(() => false))) {
    console.log('  ⚠️  "+ Filter" button not found — skipping filter panel capture');
    return;
  }
  await snap(page, 'Filter add button (+Filter)', section, filterAddBtn);

  // Open the filter popover
  await filterAddBtn.click();
  await page.waitForTimeout(700);

  const popover = page.locator(SEL_FILTER_POPOVER);
  if (!(await popover.isVisible({ timeout: 4_000 }).catch(() => false))) {
    await snap(page, 'Filter popover (failed to open)', section);
    return;
  }
  await snap(page, 'Filter popover — default state', section, popover);

  // Click each GROUP BY mode tab and screenshot
  for (const mode of FILTER_MODES) {
    const modeTab = page.locator(`[data-testid="concept-filters-mode-${mode}"]`);
    if (!(await modeTab.isVisible({ timeout: 1_000 }).catch(() => false))) continue;
    try {
      await modeTab.click();
      await page.waitForTimeout(500);
      await snap(page, `Filter panel — ${mode} tab`, section, popover);
    } catch { /* tab may be disabled/locked */ }
  }

  // Also capture any custom filter tab that may exist (e.g. Copilot Filters)
  // testid = concept-filters-mode-{customFilterTab.id}
  const allModeTabs = page.locator('[data-testid^="concept-filters-mode-"]');
  const modeTabCount = await allModeTabs.count();
  if (modeTabCount > FILTER_MODES.length) {
    for (let i = FILTER_MODES.length; i < modeTabCount; i++) {
      const extra = allModeTabs.nth(i);
      const label = ((await extra.textContent().catch(() => '')) ?? '').trim();
      try {
        await extra.click();
        await page.waitForTimeout(500);
        await snap(page, `Filter panel — custom tab: ${label}`, section, popover);
      } catch { /* skip */ }
    }
  }

  // Screenshot the Reset Scope button if present
  const resetBtn = page.locator(SEL_FILTER_RESET);
  if (await resetBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
    await snap(page, 'Filter reset button', section, resetBtn);
  }

  // Close via Done button
  const doneBtn = popover.getByRole('button', { name: 'Done', exact: true });
  if (await doneBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Filter panel — Done button', section, doneBtn);
    await doneBtn.click();
    await page.waitForTimeout(400);
  } else {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Toolbar buttons (Saved Filters, Opsera View, Configure, Configure Baselines)
// ─────────────────────────────────────────────────────────────────────────────

async function captureToolbarButtons(page: Page, section: string) {
  // Saved Filters / Opsera View toggle — testid starts with saved-views-toggle-
  const savedViewsToggle = page.locator(SEL_SAVED_VIEWS_TOGGLE).first();
  if (await savedViewsToggle.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Saved Filters button', section, savedViewsToggle);

    // Open saved views menu
    try {
      await savedViewsToggle.click();
      await page.waitForTimeout(500);
      await snap(page, 'Saved Filters menu open', section);

      // Opsera View button inside the menu
      const opseraViewBtn = page.locator(SEL_OPSERA_VIEW_BTN).first();
      if (await opseraViewBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
        await snap(page, 'Opsera View button (in saved menu)', section, opseraViewBtn);
      }
      // Close menu
      await page.keyboard.press('Escape');
      await page.waitForTimeout(300);
    } catch { /* menu may not open */ }
  }

  // "More" button (⋯ menu) — concept-filters-more-button
  const moreBtn = page.locator(SEL_MORE_BTN);
  if (await moreBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
    await snap(page, 'More (⋯) button', section, moreBtn);
  }

  // Configure Baselines (Tokenomics / DevProd)
  const configBaselines = page.locator(SEL_CONFIGURE_BASELINES).first();
  if (await configBaselines.isVisible({ timeout: 1_500 }).catch(() => false)) {
    await snap(page, 'Configure Baselines button', section, configBaselines);
    // Open panel
    try {
      await configBaselines.click();
      await page.waitForTimeout(600);
      const panel = page.locator(SEL_DP_BASELINE_PANEL);
      if (await panel.isVisible({ timeout: 2_000 }).catch(() => false)) {
        await snap(page, 'Configure Baselines panel open', section, panel);
      } else {
        await snap(page, 'Configure Baselines panel (full page)', section);
      }
      // Close
      const closeBtn = page.locator('.dp-baseline-panel__close, button[aria-label="Close"]').first();
      if (await closeBtn.isVisible({ timeout: 1_000 }).catch(() => false)) {
        await closeBtn.click();
      } else {
        await page.keyboard.press('Escape');
      }
      await page.waitForTimeout(300);
    } catch { /* skip */ }
  }

  // Configure button (DVI)
  const configBtn = page.locator(SEL_CONFIGURE_BTN).first();
  if (await configBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
    const label = ((await configBtn.textContent().catch(() => '')) ?? '').trim();
    if (label === 'Configure') {
      await snap(page, 'Configure button (DVI)', section, configBtn);
      // Open DVI config panel
      try {
        await configBtn.click();
        await page.waitForTimeout(600);
        const dviConfig = page.locator(SEL_DVI_CONFIG);
        if (await dviConfig.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await snap(page, 'DVI config panel open', section, dviConfig);
        } else {
          await snap(page, 'DVI config panel (full page)', section);
        }
        // Close
        await configBtn.click();
        await page.waitForTimeout(300);
      } catch { /* skip */ }
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// KPI help info icons (source: KpiHelpTooltip.tsx — data-testid="kpi-help-*")
// ─────────────────────────────────────────────────────────────────────────────

async function captureInfoIcons(page: Page, section: string) {
  const icons = page.locator(SEL_KPI_HELP);
  const n = await icons.count();
  if (n === 0) {
    console.log('  (no kpi-help-* info icons found)');
    return;
  }
  console.log(`  Found ${n} info icon(s) [kpi-help-*]`);
  for (let i = 0; i < Math.min(n, 15); i++) {
    const icon = icons.nth(i);
    if (!(await icon.isVisible().catch(() => false))) continue;
    try {
      await icon.scrollIntoViewIfNeeded().catch(() => {});
      await icon.hover({ timeout: 3_000 });
      await page.waitForTimeout(700);
      const testid = await icon.getAttribute('data-testid').catch(() => '');
      await snap(page, `Info icon tooltip — ${testid ?? i + 1}`, section);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(200);
    } catch { /* tooltip may not render */ }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Per-state complete component capture — all sections
// ─────────────────────────────────────────────────────────────────────────────

async function captureAllComponents(page: Page, section: string) {
  await waitForVisualForgeApiSettle(page);

  // ── 1. Full viewport ──────────────────────────────────────────────────────
  await snap(page, 'Full viewport', section);

  // ── 2. Toolbar buttons (Saved Filters, Opsera View, Configure *) ──────────
  await captureToolbarButtons(page, section);

  // ── 3. Filter panel (+ Filter, GROUP BY tabs, Level dropdowns) ────────────
  await captureFilterPanel(page, section);
  await waitForVisualForgeApiSettle(page);

  // ── 4. KPI strip (Tokenomics: .dp-kpi-strip → VfMetricTile cards) ─────────
  const dpKpiStrip = page.locator(SEL_DP_KPI_STRIP).first();
  if (await dpKpiStrip.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'KPI strip (Tokenomics)', section, dpKpiStrip);
  }

  // Individual VfMetricTile cards (.vf-metric-tile)
  const tiles = page.locator(SEL_METRIC_TILE);
  const tileCount = await tiles.count();
  if (tileCount > 0) {
    console.log(`  Found ${tileCount} .vf-metric-tile card(s)`);
    for (let i = 0; i < Math.min(tileCount, 12); i++) {
      const tile = tiles.nth(i);
      if (!(await tile.isVisible().catch(() => false))) continue;
      const label = ((await tile.locator('.vf-metric-tile__label').textContent().catch(() => '')) ?? '').trim();
      const value = ((await tile.locator('.vf-metric-tile__value').textContent().catch(() => '')) ?? '').trim();
      await snap(page, `KPI tile — ${label || 'tile'} ${value}`, section, tile);
    }
  }

  // ── 5. DVI KPI strip ──────────────────────────────────────────────────────
  const dviKpiStrip = page.locator(SEL_DVI_KPI_STRIP);
  if (await dviKpiStrip.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'DVI KPI strip', section, dviKpiStrip);
  }

  // DVI individual KPI cards — dvi-kpi-{id}
  const dviKpis = page.locator(SEL_DVI_KPI);
  const dviKpiCount = await dviKpis.count();
  if (dviKpiCount > 0) {
    console.log(`  Found ${dviKpiCount} DVI KPI card(s)`);
    for (let i = 0; i < Math.min(dviKpiCount, 10); i++) {
      const kpi = dviKpis.nth(i);
      if (!(await kpi.isVisible().catch(() => false))) continue;
      const testid = await kpi.getAttribute('data-testid').catch(() => '');
      const label  = ((await kpi.locator('.dvi2-kpi__label').textContent().catch(() => '')) ?? '').trim();
      await snap(page, `DVI KPI — ${label || testid || i + 1}`, section, kpi);
    }
  }

  // ── 6. DVI dimension / category tiles (dvi-kpi-tile-velocity etc.) ────────
  const dviDimTiles = page.locator(SEL_DVI_KPI_TILE);
  const dimCount = await dviDimTiles.count();
  if (dimCount > 0) {
    console.log(`  Found ${dimCount} DVI dimension tile(s)`);
    for (let i = 0; i < dimCount; i++) {
      const tile = dviDimTiles.nth(i);
      if (!(await tile.isVisible().catch(() => false))) continue;
      const testid = await tile.getAttribute('data-testid').catch(() => '');
      const label  = ((await tile.locator('.dvi2-dim__label').textContent().catch(() => '')) ?? '').trim();
      await snap(page, `DVI dimension — ${label || testid || i + 1}`, section, tile);
    }
  }

  // ── 7. DVI insight cards (dvi-insight-velocity / risk / trend / forecast) ──
  const dviInsights = page.locator(SEL_DVI_INSIGHT);
  const insightCount = await dviInsights.count();
  if (insightCount > 0) {
    console.log(`  Found ${insightCount} DVI insight card(s)`);
    for (let i = 0; i < insightCount; i++) {
      const ins = dviInsights.nth(i);
      if (!(await ins.isVisible().catch(() => false))) continue;
      const testid = await ins.getAttribute('data-testid').catch(() => '');
      const title  = ((await ins.locator('.dvi2-insight__title').textContent().catch(() => '')) ?? '').trim().slice(0, 40);
      await ins.scrollIntoViewIfNeeded().catch(() => {});
      await snap(page, `DVI insight — ${title || testid || i + 1}`, section, ins);
    }
  }

  // DVI team insights section
  const dviTeamIns = page.locator(SEL_DVI_TEAM_INS);
  if (await dviTeamIns.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'DVI team insights section', section, dviTeamIns);
  }

  // ── 8. Charts (.vf-chart containers) ─────────────────────────────────────
  const charts = page.locator(SEL_VF_CHART);
  const chartCount = await charts.count();
  if (chartCount > 0) {
    console.log(`  Found ${chartCount} .vf-chart container(s)`);
    for (let i = 0; i < Math.min(chartCount, 8); i++) {
      const chart = charts.nth(i);
      if (!(await chart.isVisible().catch(() => false))) continue;
      await chart.scrollIntoViewIfNeeded().catch(() => {});
      await page.waitForTimeout(400);
      await snap(page, `Chart ${i + 1}`, section, chart);
    }
  }

  // ── 9. Info icons (KpiHelpTooltip — data-testid="kpi-help-*") ────────────
  await captureInfoIcons(page, section);

  // ── 10. Sub-tab bar (devprod-tab container) ───────────────────────────────
  const subTabContainer = page.locator(SEL_DEVPROD_TAB).first();
  if (await subTabContainer.isVisible({ timeout: 2_000 }).catch(() => false)) {
    await snap(page, 'Sub-tab bar (devprod-tab)', section, subTabContainer);
  }

  // Hierarchy view button inside devprod-tab
  const hierarchyBtn = page.locator(SEL_HIERARCHY_BTN).first();
  if (await hierarchyBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
    await snap(page, 'Hierarchy view button', section, hierarchyBtn);
  }

  // ── 11. Developer breakdown table ────────────────────────────────────────
  const tables = page.locator('table, .dpt-table-wrap, [data-testid="hw-hierarchy-table"], [data-testid="pr-survey-hierarchy"]');
  const tableCount = await tables.count();
  if (tableCount > 0) {
    console.log(`  Found ${tableCount} table(s)`);
    for (let i = 0; i < Math.min(tableCount, 4); i++) {
      const tbl = tables.nth(i);
      if (!(await tbl.isVisible().catch(() => false))) continue;
      await tbl.scrollIntoViewIfNeeded().catch(() => {});
      await snap(page, `Table ${i + 1}`, section, tbl);
    }
  }

  // ── 12. Scroll views (content below the fold) ────────────────────────────
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
  await page.waitForTimeout(600);
  await snap(page, 'Mid-page scroll view', section);

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(600);
  await snap(page, 'Bottom of page', section);

  await page.evaluate(() => window.scrollTo(0, 0));
}

// ─────────────────────────────────────────────────────────────────────────────
// Login helper
// ─────────────────────────────────────────────────────────────────────────────

const user = resolveTestUser(0);

async function loginAndGoToConceptViews(page: Page) {
  test.skip(!user.email || !user.password, 'Set VISUAL_FORGE_PROD credentials to run Elevance screenshot tests');

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(user.email);
  await page.getByRole('button', { name: 'Next' }).click();

  const pwInput = page.getByRole('textbox', { name: 'Password' });
  await expect(pwInput).toBeVisible();
  await pwInput.fill(user.password);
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
  await waitForVisualForgeApiSettle(page);
}

// ─────────────────────────────────────────────────────────────────────────────
// Tests
// ─────────────────────────────────────────────────────────────────────────────

test.describe(`Elevance PROD — UI Screenshots (${user.label})`, () => {

  // ── Tokenomics ─────────────────────────────────────────────────────────────
  test('SC-TOK: Inner Loop Tokenomics — screenshot every UI component', async ({ page }) => {
    test.setTimeout(600_000);
    await loginAndGoToConceptViews(page);

    const nav = page.locator(SEL_CONCEPT_NAV);
    const innerTab = page.locator(SEL_LOOP_INNER);
    await expect(innerTab).toBeVisible({ timeout: 15_000 });
    if ((await innerTab.getAttribute('aria-selected')) !== 'true') {
      await innerTab.click();
      await waitForVisualForgeApiSettle(page);
    }

    await snap(page, 'Inner Loop landing', 'Tokenomics – Landing');

    const pills = await discoverPills(nav);
    console.log(`\nInner Loop pills: ${pills.map(p => p.label).join(', ')}`);

    const tokPill = pills.find(p => p.label.toLowerCase().includes('tokenomics'));
    const targetPills = tokPill ? [tokPill] : pills;

    for (const pill of targetPills) {
      await dismissSharePopup(page);
      await pill.locator.scrollIntoViewIfNeeded();
      await pill.locator.click();
      await waitForVisualForgeApiSettle(page);
      console.log(`\n▶ Pill: ${pill.label}`);

      // Screenshot pill nav bar
      await snap(page, 'Pill navigation bar', `Tokenomics – ${pill.label}`, nav);

      const subTabs = await discoverSubTabs(page);
      console.log(`  Sub-tabs: ${subTabs.length > 0 ? subTabs.map(s => s.label).join(', ') : '(none)'}`);

      if (subTabs.length === 0) {
        await captureAllComponents(page, `Tokenomics – ${pill.label}`);
      } else {
        for (const subTab of subTabs) {
          await dismissSharePopup(page);
          await subTab.locator.scrollIntoViewIfNeeded();
          await subTab.locator.click();
          await waitForVisualForgeApiSettle(page);
          await captureAllComponents(page, `Tokenomics › ${subTab.label}`);
        }
      }
    }

    writeHtmlReport();
    expect(screenshotLog.filter(s => s.section.startsWith('Tokenomics')).length).toBeGreaterThan(0);
  });

  // ── DVI ────────────────────────────────────────────────────────────────────
  test('SC-DVI: Outer Loop DVI — screenshot every UI component', async ({ page }) => {
    test.setTimeout(600_000);
    await loginAndGoToConceptViews(page);

    const nav = page.locator(SEL_CONCEPT_NAV);
    const outerTab = page.locator(SEL_LOOP_OUTER);
    await expect(outerTab).toBeVisible({ timeout: 15_000 });
    await dismissSharePopup(page);
    await outerTab.click();
    await waitForVisualForgeApiSettle(page);

    await snap(page, 'Outer Loop landing', 'DVI – Landing');

    const pills = await discoverPills(nav);
    console.log(`\nOuter Loop pills: ${pills.map(p => p.label).join(', ')}`);

    const dviPill = pills.find(p =>
      p.label.toLowerCase().includes('dvi') ||
      p.label.toLowerCase().includes('developer velocity') ||
      p.label.toLowerCase().includes('velocity index')
    );
    const targetPills = dviPill ? [dviPill] : pills;

    for (const pill of targetPills) {
      await dismissSharePopup(page);
      await pill.locator.scrollIntoViewIfNeeded();
      await pill.locator.click();
      await waitForVisualForgeApiSettle(page);
      console.log(`\n▶ Pill: ${pill.label}`);

      await snap(page, 'Pill navigation bar', `DVI – ${pill.label}`, nav);

      const subTabs = await discoverSubTabs(page);
      console.log(`  Sub-tabs: ${subTabs.length > 0 ? subTabs.map(s => s.label).join(', ') : '(none)'}`);

      if (subTabs.length === 0) {
        await captureAllComponents(page, `DVI – ${pill.label}`);
      } else {
        for (const subTab of subTabs) {
          await dismissSharePopup(page);
          await subTab.locator.scrollIntoViewIfNeeded();
          await subTab.locator.click();
          await waitForVisualForgeApiSettle(page);
          await captureAllComponents(page, `DVI › ${subTab.label}`);
        }
      }
    }

    writeHtmlReport();
    expect(screenshotLog.filter(s => s.section.startsWith('DVI')).length).toBeGreaterThan(0);
  });

  // ── Full sweep ─────────────────────────────────────────────────────────────
  test('SC-FULL: Full sweep — every pill + sub-tab in both loops', async ({ page }) => {
    test.setTimeout(1_200_000);
    await loginAndGoToConceptViews(page);

    const nav = page.locator(SEL_CONCEPT_NAV);

    for (const { tabSel, loopName } of [
      { tabSel: SEL_LOOP_INNER, loopName: 'Inner Loop' },
      { tabSel: SEL_LOOP_OUTER, loopName: 'Outer Loop' },
    ]) {
      const loopTab = page.locator(tabSel);
      if (!(await loopTab.isVisible({ timeout: 10_000 }).catch(() => false))) continue;

      await dismissSharePopup(page);
      if ((await loopTab.getAttribute('aria-selected')) !== 'true') {
        await loopTab.click();
        await waitForVisualForgeApiSettle(page);
      }

      await snap(page, `${loopName} landing`, `${loopName} – Overview`);

      const pills = await discoverPills(nav);
      console.log(`\n${loopName}: ${pills.map(p => p.label).join(', ')}`);

      for (const pill of pills) {
        await dismissSharePopup(page);
        await pill.locator.scrollIntoViewIfNeeded();
        await pill.locator.click();
        await waitForVisualForgeApiSettle(page);

        await snap(page, 'Pill bar', `${loopName} › ${pill.label}`, nav);

        const subTabs = await discoverSubTabs(page);
        if (subTabs.length === 0) {
          await captureAllComponents(page, `${loopName} › ${pill.label}`);
        } else {
          for (const subTab of subTabs) {
            await dismissSharePopup(page);
            await subTab.locator.scrollIntoViewIfNeeded();
            await subTab.locator.click();
            await waitForVisualForgeApiSettle(page);
            await captureAllComponents(page, `${loopName} › ${pill.label} › ${subTab.label}`);
          }
        }
      }
    }

    const reportPath = writeHtmlReport();
    console.log(`\n✅ Full sweep — ${screenshotLog.length} screenshots. Report: ${reportPath}`);
    expect(screenshotLog.length).toBeGreaterThan(5);
  });
});
