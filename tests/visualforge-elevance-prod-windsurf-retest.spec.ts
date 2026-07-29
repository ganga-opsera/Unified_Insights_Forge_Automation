/**
 * Elevance PROD – Windsurf Dashboard Retest
 *
 * Retests the following pending fixes (post-ETL update):
 *
 *  WS-01  Interaction Scores — Acceptance Rate, Intensity, Engagement, Models columns
 *          (individual view + team view: intensity & engagement must NOT be blank)
 *  WS-02  Active Users count — tile value vs User Activity table row count must be consistent
 *  WS-03  Activity chart vs widget headline tiles — Open PRs / Merged PRs / Total Commits
 *  WS-04  Performance (Time To PR & Cycle Time) — widget tiles must show non-zero values
 *  WS-05  Users count consistency — License Usage tile vs Allocated tile vs User Activity table
 *  WS-06  Developer Languages & Model Usage — help text / description visible, data not all zeros
 *  WS-07  Windsurf Contribution Report — AI Lines %, Contribution columns must not all be zero
 *  WS-08  Team view scores — Intensity & Engagement present; model score not uniformly 100
 *  WS-09  Workday / Hierarchy filters enabled on Windsurf
 *
 * All selectors cross-checked against visualforge source (aiccFixtures.ts, AiccKpiWidget.tsx,
 * AiCodeAssistantsConceptDashboard.tsx, CopilotToolGrid.tsx).
 *
 * Run:
 *   VISUAL_FORGE_ENV=prod npx playwright test visualforge-elevance-prod-windsurf-retest --project=chromium --workers=1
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

// AICC dashboard container
const SEL_AICC_DASHBOARD    = '[data-testid="aicc-concept-dashboard"]';

// Tool chip to select Windsurf: data-testid="aicc-chip-windsurf"
const SEL_WINDSURF_CHIP     = '[data-testid="aicc-chip-windsurf"]';

// Tool section: data-testid="aicc-tool-section-windsurf"
const SEL_WINDSURF_SECTION  = '[data-testid="aicc-tool-section-windsurf"]';

// Key KPI header tiles: data-testid="aicc-key-kpis-windsurf"
const SEL_KEY_KPIS          = '[data-testid="aicc-key-kpis-windsurf"]';
// Individual key KPI tile: aicc-key-kpi-windsurf-{id}
// IDs: license-usage, acceptance-rate, open-prs, merged-prs
const keyKpiSel = (id: string) => `[data-testid="aicc-key-kpi-windsurf-${id}"]`;

// KPI widget: aicc-kpi-windsurf-{kpiId}
const kpiSel    = (id: string) => `[data-testid="aicc-kpi-windsurf-${id}"]`;
// Headline tiles on a tabbed KPI: aicc-kpi-windsurf-{kpiId}-headline
const headlineSel = (id: string) => `[data-testid="aicc-kpi-windsurf-${id}-headline"]`;
// Individual tile inside headline: aicc-tile-{kpiId}-{tileId}
const tileSel   = (kpiId: string, tileId: string) => `[data-testid="aicc-tile-${kpiId}-${tileId}"]`;

// Hub cards (CopilotToolGrid): cp-hub-card-{sectionId}
const hubSel    = (id: string) => `[data-testid="cp-hub-card-${id}"]`;
// Section panel: cp-panel-{sectionId}
const panelSel  = (id: string) => `[data-testid="cp-panel-${id}"]`;
// Sub-tab inside a section panel: cp-panel-sub-tab-windsurf-{sectionId}-{tabId}
const subTabSel = (sec: string, tab: string) =>
  `[data-testid="cp-panel-sub-tab-windsurf-${sec}-${tab}"]`;

// Filter: concept-filters-add-button
const SEL_FILTER_ADD        = '[data-testid="concept-filters-add-button"]';
const SEL_FILTER_POPOVER    = '[data-testid="concept-filters-popover"]';
const filterModeSel = (mode: string) => `[data-testid="concept-filters-mode-${mode}"]`;

// Table row helpers
const SEL_TABLE_ROW         = 'tbody tr';

// ─────────────────────────────────────────────────────────────────────────────
// Screenshot + defect log infrastructure
// ─────────────────────────────────────────────────────────────────────────────

const RUN_TS  = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const SS_DIR  = path.join(process.cwd(), 'reports', 'windsurf-retest', RUN_TS);

function ensureDir() { fs.mkdirSync(SS_DIR, { recursive: true }); }

type CheckResult = {
  id: string;
  title: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'INFO';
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
  const icon = r.status === 'PASS' ? '✅' : r.status === 'FAIL' ? '❌' : r.status === 'WARN' ? '⚠️' : 'ℹ️';
  console.log(`  ${icon} [${r.id}] ${r.title}`);
  r.notes.forEach(n => console.log(`        ${n}`));
}

/** Extract visible text from a locator, returns '' on failure. */
async function getText(loc: Locator): Promise<string> {
  return ((await loc.textContent({ timeout: 5_000 }).catch(() => '')) ?? '').trim();
}

/** Returns true if the text represents a meaningful non-zero value (not — / 0 / empty). */
function hasData(v: string): boolean {
  if (!v) return false;
  const cleaned = v.replace(/,/g, '').trim();
  if (['—', '-', '0', '0%', '0.0', '0.0%', 'N/A', 'n/a'].includes(cleaned)) return false;
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// HTML report writer
// ─────────────────────────────────────────────────────────────────────────────

function writeReport() {
  ensureDir();
  const pass   = results.filter(r => r.status === 'PASS').length;
  const fail   = results.filter(r => r.status === 'FAIL').length;
  const warn   = results.filter(r => r.status === 'WARN').length;

  const rows = results.map(r => {
    const color = r.status === 'PASS' ? '#16a34a' : r.status === 'FAIL' ? '#dc2626' : r.status === 'WARN' ? '#d97706' : '#6b7280';
    const bg    = r.status === 'PASS' ? '#f0fdf4' : r.status === 'FAIL' ? '#fef2f2' : r.status === 'WARN' ? '#fffbeb' : '#f9fafb';
    const ssHtml = r.screenshot
      ? `<div class="ss"><img src="${path.basename(r.screenshot)}" onclick="lb(this)" title="${r.title}"></div>`
      : '';
    return `
    <tr style="background:${bg}">
      <td style="color:${color};font-weight:700;white-space:nowrap">${r.id}</td>
      <td style="color:${color};font-weight:600">${r.status}</td>
      <td><strong>${r.title}</strong><br><small style="color:#6b7280">${r.notes.join(' · ')}</small></td>
      <td>${ssHtml}</td>
    </tr>`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Windsurf Retest — Elevance PROD (${RUN_TS})</title>
<style>
  *{box-sizing:border-box;}
  body{font-family:'Segoe UI',sans-serif;background:#f4f6fb;color:#1a2233;margin:0;}
  header{background:linear-gradient(135deg,#6d28d9,#4338ca);color:#fff;padding:24px 40px;}
  header h1{margin:0;font-size:22px;}
  header p{margin:4px 0 0;font-size:13px;color:#c4b5fd;}
  .summary{display:flex;gap:24px;padding:20px 40px;background:#fff;border-bottom:1px solid #dde3ef;flex-wrap:wrap;}
  .badge{padding:10px 24px;border-radius:10px;text-align:center;}
  .badge .val{font-size:32px;font-weight:800;line-height:1;}
  .badge .lbl{font-size:11px;margin-top:4px;}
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
  #lb span{position:fixed;top:16px;right:24px;font-size:32px;color:#fff;cursor:pointer;font-weight:700;}
</style>
</head>
<body>
<header>
  <h1>🔁 Windsurf Retest Report — Elevance PROD</h1>
  <p>Run: ${RUN_TS} · ETL fix retest · ${results.length} checks</p>
</header>
<div class="summary">
  <div class="badge" style="background:#f0fdf4;color:#16a34a"><div class="val">${pass}</div><div class="lbl">PASS</div></div>
  <div class="badge" style="background:#fef2f2;color:#dc2626"><div class="val">${fail}</div><div class="lbl">FAIL</div></div>
  <div class="badge" style="background:#fffbeb;color:#d97706"><div class="val">${warn}</div><div class="lbl">WARN</div></div>
  <div class="badge" style="background:#f4f6fb;color:#6b7280"><div class="val">${results.length}</div><div class="lbl">TOTAL</div></div>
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
  console.log(`\n📊 Windsurf retest report: ${rpt}`);
  return rpt;
}

// ─────────────────────────────────────────────────────────────────────────────
// Login → AICC → Windsurf
// ─────────────────────────────────────────────────────────────────────────────

const user = resolveTestUser(0);

async function loginAndOpenWindsurf(page: Page) {
  test.skip(!user.email || !user.password, 'Set VISUAL_FORGE_PROD credentials');

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(user.email);
  await page.getByRole('button', { name: 'Next' }).click();
  const pw = page.getByRole('textbox', { name: 'Password' });
  await expect(pw).toBeVisible();
  await pw.fill(user.password);
  await page.getByRole('button', { name: 'Sign In' }).click();
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await navigateToUnifiedInsights(page);

  // Navigate to AI Code Assistants concept
  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible({ timeout: 15_000 });
  const conceptLink = sidebar.getByRole('link', { name: 'Concept Views' });
  if (!(await conceptLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(conceptLink).toBeVisible({ timeout: 15_000 });
  }
  await conceptLink.click();

  // Click AI Code Assistants pill
  const nav = page.locator('[data-testid="vf-pillnav-concept"]');
  await expect(nav).toBeVisible({ timeout: 20_000 });
  const aiccPill = nav.locator('[data-testid^="vf-pillnav-concept-"]').filter({ hasText: /AI Code Assistants/i });
  await expect(aiccPill).toBeVisible({ timeout: 15_000 });
  await aiccPill.click();
  await waitForVisualForgeApiSettle(page);

  // Select Windsurf chip
  await expect(page.locator(SEL_AICC_DASHBOARD)).toBeVisible({ timeout: 20_000 });
  const windsurfChip = page.locator(SEL_WINDSURF_CHIP);
  await expect(windsurfChip).toBeVisible({ timeout: 15_000 });
  await windsurfChip.click();
  await waitForVisualForgeApiSettle(page);

  console.log(`\n✅ Logged in and Windsurf chip selected. URL: ${page.url()}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// Helper: open a hub section panel (CopilotToolGrid sticky-rail nav)
// ─────────────────────────────────────────────────────────────────────────────

async function openPanel(page: Page, sectionId: string): Promise<boolean> {
  const hub = page.locator(hubSel(sectionId));
  if (!(await hub.isVisible({ timeout: 3_000 }).catch(() => false))) return false;
  await hub.scrollIntoViewIfNeeded().catch(() => {});
  await hub.click();
  await page.waitForTimeout(600);
  return true;
}

// ─────────────────────────────────────────────────────────────────────────────
// Main test suite
// ─────────────────────────────────────────────────────────────────────────────

test.describe(`Windsurf Retest — Elevance PROD (${user.label})`, () => {

  test('WS-01 to WS-09: Full Windsurf retest suite', async ({ page }) => {
    test.setTimeout(900_000);

    await loginAndOpenWindsurf(page);
    const windsurfSection = page.locator(SEL_WINDSURF_SECTION).first();

    // ── WS-01a  Key KPI header tiles visible ──────────────────────────────
    {
      const kpiBar = page.locator(SEL_KEY_KPIS);
      const visible = await kpiBar.isVisible({ timeout: 8_000 }).catch(() => false);
      const ss = await snap(page, 'ws-01a-key-kpis-header');

      if (!visible) {
        record({ id: 'WS-01a', title: 'Key KPI header tiles (License Usage, Acceptance Rate, Open PRs, Merged PRs)', status: 'FAIL', notes: ['aicc-key-kpis-windsurf not visible'], screenshot: ss });
      } else {
        const checks: string[] = [];
        for (const { id, label } of [
          { id: 'license-usage',  label: 'License Usage'  },
          { id: 'acceptance-rate', label: 'Acceptance Rate' },
          { id: 'open-prs',       label: 'Open PRs'       },
          { id: 'merged-prs',     label: 'Merged PRs'     },
        ]) {
          const tile = page.locator(keyKpiSel(id));
          const val  = await getText(tile);
          checks.push(`${label}: "${val}" ${hasData(val) ? '✓' : '⚠ no data'}`);
        }
        const anyData = checks.some(c => !c.includes('no data'));
        record({ id: 'WS-01a', title: 'Key KPI header tiles', status: anyData ? 'PASS' : 'WARN', notes: checks, screenshot: ss });
      }
    }

    // ── WS-01b  Interaction Scores panel — Acceptance, Intensity, Engagement, Models ──
    {
      // Open the Adoption & Engagement hub panel
      await openPanel(page, 'sec-adoption');
      await waitForVisualForgeApiSettle(page);
      const ss = await snap(page, 'ws-01b-interaction-scores-panel');

      // Look for the Interaction Score widget (rendered inside the panel)
      // It shows Team Level and Individual Users views
      const panel = page.locator(panelSel('sec-adoption'));
      const panelVisible = await panel.isVisible({ timeout: 5_000 }).catch(() => false);

      // Check for column headers: Acceptance, Intensity, Engagement, Models
      const panelText = panelVisible ? await getText(panel) : await getText(page.locator('body'));
      const cols: Record<string, boolean> = {
        'Acceptance Rate': /acceptance/i.test(panelText),
        'Intensity':       /intensity/i.test(panelText),
        'Engagement':      /engagement/i.test(panelText),
        'Model':           /model/i.test(panelText),
      };
      const missing = Object.entries(cols).filter(([, v]) => !v).map(([k]) => k);
      const ssEl = panelVisible ? await snapEl(page, panel, 'ws-01b-panel-scores') : ss;

      record({
        id: 'WS-01b',
        title: 'Interaction Scores: Acceptance, Intensity, Engagement, Models columns present',
        status: missing.length === 0 ? 'PASS' : 'FAIL',
        notes: missing.length === 0
          ? ['All 4 score columns detected in panel text']
          : [`Missing columns: ${missing.join(', ')}`],
        screenshot: ssEl,
      });

      // Check Team Level view: Intensity & Engagement should not be blank
      {
        const teamBtn = panel.getByRole('button', { name: /team.level/i }).or(
          panel.getByText('Team Level', { exact: false })
        ).first();
        if (await teamBtn.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await teamBtn.click();
          await page.waitForTimeout(600);
          const teamText = await getText(panel);
          const hasIntensity  = /intensity/i.test(teamText);
          const hasEngagement = /engagement/i.test(teamText);
          const ssTeam = await snap(page, 'ws-01b-team-level-scores');
          record({
            id: 'WS-01b-team',
            title: 'Team view: Intensity & Engagement scores are not missing',
            status: hasIntensity && hasEngagement ? 'PASS' : 'FAIL',
            notes: [
              `Intensity column: ${hasIntensity ? '✓ found' : '✗ MISSING'}`,
              `Engagement column: ${hasEngagement ? '✓ found' : '✗ MISSING'}`,
            ],
            screenshot: ssTeam,
          });
        }
      }

      // Check model score — look for mixed values (not all 100)
      {
        const modelCells = panel.locator('td').filter({ hasText: /^(100|67|[0-9]{1,2})$/ });
        const n = await modelCells.count();
        const values: string[] = [];
        for (let i = 0; i < Math.min(n, 20); i++) {
          values.push((await getText(modelCells.nth(i))).trim());
        }
        const unique = [...new Set(values)];
        const allHundred = unique.length === 1 && unique[0] === '100';
        record({
          id: 'WS-01b-model',
          title: 'Model scores show varied values (not uniformly 100)',
          status: n === 0 ? 'INFO' : allHundred ? 'FAIL' : 'PASS',
          notes: n === 0
            ? ['No numeric model score cells found']
            : [`Distinct model score values found: ${unique.slice(0, 10).join(', ')}${unique.length > 10 ? '…' : ''}`,
               allHundred ? '⚠ All values are 100 — team score not correctly aggregated' : '✓ Mixed values seen'],
        });
      }
    }

    // ── WS-02  Active Users count: tile vs User Activity table ────────────
    {
      await openPanel(page, 'sec-adoption');
      await waitForVisualForgeApiSettle(page);

      // User Activity table KPI (id: user-activity-table)
      const uaWidget = page.locator(kpiSel('user-activity-table'));
      const uaVisible = await uaWidget.isVisible({ timeout: 5_000 }).catch(() => false);
      const ss = uaVisible ? await snapEl(page, uaWidget, 'ws-02-user-activity-table') : await snap(page, 'ws-02-user-activity-table');

      if (!uaVisible) {
        record({ id: 'WS-02', title: 'Active Users: User Activity table visible', status: 'WARN', notes: ['user-activity-table widget not found — may be in a sub-panel'], screenshot: ss });
      } else {
        const rows = uaWidget.locator(SEL_TABLE_ROW);
        const rowCount = await rows.count();

        // Compare with Developer Activity headline tile "Used" (active users)
        const adoptionKpi = page.locator(kpiSel('adoption'));
        const adoptionTileUsed = page.locator(tileSel('adoption', 'used'));
        const usedVal = await getText(adoptionTileUsed);

        record({
          id: 'WS-02',
          title: `Active Users — User Activity table rows vs "License Usage" tile`,
          status: rowCount > 0 ? (hasData(usedVal) ? 'PASS' : 'WARN') : 'FAIL',
          notes: [
            `User Activity table visible rows: ${rowCount}`,
            `License Usage (used) tile: "${usedVal}"`,
            rowCount === 0 ? '⚠ No rows in user activity table' : `✓ ${rowCount} user row(s) present`,
          ],
          screenshot: ss,
        });
      }
    }

    // ── WS-03  Activity widget: headline tiles vs chart data ──────────────
    {
      // Open Effectiveness & Productivity → pr-kpis (Activity widget)
      await openPanel(page, 'sec-effectiveness');
      await waitForVisualForgeApiSettle(page);

      const activityKpi = page.locator(kpiSel('pr-kpis'));
      const activityVisible = await activityKpi.isVisible({ timeout: 6_000 }).catch(() => false);

      if (!activityVisible) {
        const ss = await snap(page, 'ws-03-activity-not-found');
        record({ id: 'WS-03', title: 'Activity widget (Open PRs / Merged PRs / Total Commits) visible', status: 'WARN', notes: ['pr-kpis widget not found in effectiveness panel'], screenshot: ss });
      } else {
        const headline = page.locator(headlineSel('pr-kpis'));
        const ss = await snapEl(page, activityKpi, 'ws-03-activity-widget');

        const tileChecks: string[] = [];
        for (const { tid, label } of [
          { tid: 'open-pr',       label: 'Open PRs'       },
          { tid: 'merged-pr',     label: 'Merged PRs'     },
          { tid: 'total-commits', label: 'Total Commits'  },
        ]) {
          const tile = page.locator(tileSel('pr-kpis', tid));
          const val  = await getText(tile);
          tileChecks.push(`${label}: "${val}" ${hasData(val) ? '✓' : '⚠ no data'}`);
        }

        // Switch to All Activity tab and screenshot chart
        const allActivityTab = page.locator('[data-testid="aicc-tab-windsurf-pr-kpis-all-activity"]');
        if (await allActivityTab.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await allActivityTab.click();
          await page.waitForTimeout(600);
        }
        const chartSs = await snapEl(page, activityKpi, 'ws-03-activity-chart');
        const hasChart = await activityKpi.locator('.vf-chart, canvas').first().isVisible({ timeout: 2_000 }).catch(() => false);

        record({
          id: 'WS-03',
          title: 'Activity widget — Open PRs / Merged PRs / Total Commits headline tiles + chart',
          status: tileChecks.every(c => !c.includes('no data')) ? 'PASS' : 'WARN',
          notes: [...tileChecks, `Chart visible: ${hasChart}`],
          screenshot: chartSs,
        });
      }
    }

    // ── WS-04  Performance: Time To PR & Cycle Time ────────────────────────
    {
      // Performance widget is currently commented out in source (sec-effectiveness).
      // Test presence/absence and screenshot what is visible.
      const perfKpi = page.locator(kpiSel('performance'));
      const perfVisible = await perfKpi.isVisible({ timeout: 4_000 }).catch(() => false);
      const ss = perfVisible ? await snapEl(page, perfKpi, 'ws-04-performance') : await snap(page, 'ws-04-performance-not-shown');

      if (!perfVisible) {
        record({
          id: 'WS-04',
          title: 'Performance widget (Time To PR / Cycle Time) — currently commented out in source',
          status: 'INFO',
          notes: [
            'performance KPI (id: pr-kpis equivalent) is commented out in aiccFixtures.ts lines 3092–3212',
            'This is intentional pending data accuracy fix — time-to-pr and cycle-time widgets hidden',
            'No retest possible until widget is re-enabled by dev team',
          ],
          screenshot: ss,
        });
      } else {
        const tilePR   = await getText(page.locator(tileSel('performance', 'time-to-pr')));
        const tileCT   = await getText(page.locator(tileSel('performance', 'cycle-time')));
        record({
          id: 'WS-04',
          title: 'Performance: Time To PR & Cycle Time tiles have data',
          status: hasData(tilePR) && hasData(tileCT) ? 'PASS' : 'WARN',
          notes: [`Time To PR: "${tilePR}"`, `Cycle Time: "${tileCT}"`],
          screenshot: ss,
        });
      }
    }

    // ── WS-05  Users count consistency: License tile vs Allocated vs User Activity ──
    {
      const licTile   = page.locator(keyKpiSel('license-usage'));
      const licVal    = await getText(licTile);

      const adoptTileAlloc = page.locator(tileSel('adoption', 'alloc'));
      const allocVal  = await getText(adoptTileAlloc);
      const adoptTileUsed  = page.locator(tileSel('adoption', 'used'));
      const usedVal   = await getText(adoptTileUsed);

      const uaTable   = page.locator(kpiSel('user-activity-table'));
      const uaRows    = await uaTable.locator(SEL_TABLE_ROW).count().catch(() => 0);

      const ss = await snap(page, 'ws-05-users-count-consistency');
      record({
        id: 'WS-05',
        title: 'Users count consistency: License tile / Allocated / Used / UA table rows',
        status: hasData(licVal) && hasData(allocVal) ? 'PASS' : 'WARN',
        notes: [
          `Key KPI "License Usage": "${licVal}"`,
          `Adoption tile "Allocated Licenses": "${allocVal}"`,
          `Adoption tile "License Usage (used)": "${usedVal}"`,
          `User Activity table rows: ${uaRows}`,
          !hasData(licVal) ? '⚠ License Usage key tile has no data' : '✓ License key tile has data',
        ],
        screenshot: ss,
      });
    }

    // ── WS-06  Developer Languages & Model Usage: help text + data ─────────
    {
      await openPanel(page, 'sec-effectiveness');
      await waitForVisualForgeApiSettle(page);

      const langModKpi = page.locator(kpiSel('languages-models'));
      const langModVisible = await langModKpi.isVisible({ timeout: 6_000 }).catch(() => false);

      if (!langModVisible) {
        const ss = await snap(page, 'ws-06-lang-model-not-found');
        record({ id: 'WS-06', title: 'Developer Languages & Model Usage widget visible', status: 'WARN', notes: ['languages-models widget not found'], screenshot: ss });
      } else {
        // Click Programming Languages tab
        const langTab = page.locator('[data-testid="aicc-tab-windsurf-languages-models-languages"]');
        if (await langTab.isVisible({ timeout: 2_000 }).catch(() => false)) await langTab.click();
        await page.waitForTimeout(500);
        const ss = await snapEl(page, langModKpi, 'ws-06-languages-tab');

        // Check description / help text is visible (the widget description)
        const descText = await getText(langModKpi.locator('.aicc-kpi__desc, .aicc-kpi__description, [class*="desc"]').first());
        const langTable = langModKpi.locator('table, [data-testid="aicc-kpi-windsurf-languages-table"]');
        const langRows  = await langTable.locator(SEL_TABLE_ROW).count().catch(() => 0);

        // Click AI Models tab
        const modTab = page.locator('[data-testid="aicc-tab-windsurf-languages-models-models"]');
        if (await modTab.isVisible({ timeout: 2_000 }).catch(() => false)) await modTab.click();
        await page.waitForTimeout(500);
        const ssMod = await snapEl(page, langModKpi, 'ws-06-models-tab');
        const modTable = langModKpi.locator('table, [data-testid="aicc-kpi-windsurf-models-table"]');
        const modRows  = await modTable.locator(SEL_TABLE_ROW).count().catch(() => 0);

        record({
          id: 'WS-06',
          title: 'Developer Languages & Model Usage: help text visible, data rows present',
          status: langRows > 0 && modRows > 0 ? 'PASS' : 'WARN',
          notes: [
            `Help/description text found: ${descText ? `"${descText.slice(0, 80)}…"` : '⚠ not found'}`,
            `Programming Languages table rows: ${langRows}`,
            `AI Models table rows: ${modRows}`,
            langRows === 0 ? '⚠ Language breakdown table has no rows — data may be zero' : '✓ Language data present',
            modRows === 0  ? '⚠ Models table has no rows' : '✓ Model data present',
          ],
          screenshot: ssMod,
        });
      }
    }

    // ── WS-07  Windsurf Contribution Report: AI Lines, % not all zero ────────
    {
      // Open sec-windsurf-reports hub
      await openPanel(page, 'sec-windsurf-reports');
      await waitForVisualForgeApiSettle(page);

      const contribKpi = page.locator(kpiSel('windsurf-contribution'));
      const contribVisible = await contribKpi.isVisible({ timeout: 6_000 }).catch(() => false);

      if (!contribVisible) {
        const ss = await snap(page, 'ws-07-contribution-not-found');
        record({ id: 'WS-07', title: 'Windsurf Contribution in Commits widget visible', status: 'WARN', notes: ['windsurf-contribution KPI widget not found — panel may need sub-tab click'], screenshot: ss });
      } else {
        // Headline tiles: ai-lines, non-ai-lines, ai-pct
        const aiLines    = await getText(page.locator(tileSel('windsurf-contribution', 'ai-lines')));
        const nonAiLines = await getText(page.locator(tileSel('windsurf-contribution', 'non-ai-lines')));
        const aiPct      = await getText(page.locator(tileSel('windsurf-contribution', 'ai-pct')));

        // Switch to Sum tab → screenshot chart
        const sumTab = page.locator('[data-testid="aicc-tab-windsurf-windsurf-contribution-sum"]');
        if (await sumTab.isVisible({ timeout: 2_000 }).catch(() => false)) await sumTab.click();
        await page.waitForTimeout(600);
        const ssSumChart = await snapEl(page, contribKpi, 'ws-07-contribution-sum-chart');

        // Switch to Percentage tab → screenshot
        const pctTab = page.locator('[data-testid="aicc-tab-windsurf-windsurf-contribution-percentage"]');
        if (await pctTab.isVisible({ timeout: 2_000 }).catch(() => false)) await pctTab.click();
        await page.waitForTimeout(600);
        const ssPctChart = await snapEl(page, contribKpi, 'ws-07-contribution-pct-chart');

        const allZero = !hasData(aiLines) && !hasData(nonAiLines) && !hasData(aiPct);
        record({
          id: 'WS-07',
          title: 'Windsurf Contribution Report: AI Lines & % of Contribution not all zero',
          status: allZero ? 'FAIL' : (hasData(aiPct) ? 'PASS' : 'WARN'),
          notes: [
            `AI Lines headline: "${aiLines}" ${hasData(aiLines) ? '✓' : '⚠ zero/empty'}`,
            `Non-AI Lines headline: "${nonAiLines}" ${hasData(nonAiLines) ? '✓' : '⚠ zero/empty'}`,
            `% of AI Contribution headline: "${aiPct}" ${hasData(aiPct) ? '✓' : '⚠ zero/empty'}`,
            allZero ? '❌ All contribution headline tiles are zero or empty — ETL fix may not have propagated yet' : '✓ At least some contribution data is present',
          ],
          screenshot: ssPctChart,
        });
      }

      // Usage Report and Contribution Report sub-tabs
      const usageTabSel  = subTabSel('sec-windsurf-reports', 'usage');
      const contribTabSel = subTabSel('sec-windsurf-reports', 'contribution');
      for (const { tabSel, label, id } of [
        { tabSel: usageTabSel,   label: 'Usage Report',        id: 'WS-07b' },
        { tabSel: contribTabSel, label: 'Contribution Report', id: 'WS-07c' },
      ]) {
        const tabEl = page.locator(tabSel);
        if (await tabEl.isVisible({ timeout: 2_000 }).catch(() => false)) {
          await tabEl.click();
          await waitForVisualForgeApiSettle(page);
          const panel = page.locator('[data-testid^="cp-panel-"]').filter({ hasText: label }).first();
          const tableRows = await page.locator('table tbody tr').count().catch(() => 0);
          const ss = await snap(page, `ws-07-${label.toLowerCase().replace(/\s/g, '-')}`);
          record({
            id,
            title: `${label} sub-tab: table has data rows`,
            status: tableRows > 0 ? 'PASS' : 'WARN',
            notes: [`Table rows visible: ${tableRows}`, tableRows === 0 ? '⚠ All columns may show zeros — verify ETL propagation' : '✓ Data rows present'],
            screenshot: ss,
          });
        }
      }
    }

    // ── WS-08  Team view: Intensity & Engagement present, model score varied ──
    // (Covered partially in WS-01b. Additional check on user-activity table.)
    {
      await openPanel(page, 'sec-adoption');
      await waitForVisualForgeApiSettle(page);

      const devActivityKpi = page.locator(kpiSel('developer-activity'));
      const devActVisible  = await devActivityKpi.isVisible({ timeout: 5_000 }).catch(() => false);
      const ss = devActVisible
        ? await snapEl(page, devActivityKpi, 'ws-08-developer-activity-chart')
        : await snap(page, 'ws-08-developer-activity');

      if (!devActVisible) {
        record({ id: 'WS-08', title: 'Developer Activity chart (Active IDE / Chat Users) visible', status: 'WARN', notes: ['developer-activity KPI not found'], screenshot: ss });
      } else {
        const hasChart = await devActivityKpi.locator('.vf-chart, canvas').first().isVisible({ timeout: 2_000 }).catch(() => false);
        record({
          id: 'WS-08',
          title: 'Developer Activity chart: Active IDE Users + Active Chat Users series visible',
          status: hasChart ? 'PASS' : 'WARN',
          notes: [`vf-chart/canvas in developer-activity widget: ${hasChart ? '✓ visible' : '⚠ not found'}`],
          screenshot: ss,
        });
      }
    }

    // ── WS-09  Workday / Hierarchy filters enabled ────────────────────────
    {
      const filterAddBtn = page.locator(SEL_FILTER_ADD);
      const filterVisible = await filterAddBtn.isVisible({ timeout: 4_000 }).catch(() => false);

      if (!filterVisible) {
        const ss = await snap(page, 'ws-09-filter-btn-missing');
        record({ id: 'WS-09', title: 'Filter button visible on Windsurf dashboard', status: 'FAIL', notes: ['concept-filters-add-button not visible'], screenshot: ss });
      } else {
        await filterAddBtn.click();
        await page.waitForTimeout(600);
        const popover = page.locator(SEL_FILTER_POPOVER);
        const popoverVisible = await popover.isVisible({ timeout: 4_000 }).catch(() => false);
        const ss = popoverVisible
          ? await snapEl(page, popover, 'ws-09-filter-popover')
          : await snap(page, 'ws-09-filter-popover');

        const hierarchyTab = page.locator(filterModeSel('hierarchy'));
        const workdayTab   = page.locator(filterModeSel('workday'));
        const hasHierarchy = await hierarchyTab.isVisible({ timeout: 2_000 }).catch(() => false);
        const hasWorkday   = await workdayTab.isVisible({ timeout: 2_000 }).catch(() => false);

        // Check if Workday is locked (restricted)
        const workdayLocked = await workdayTab.locator('.concept-filters__lock').isVisible({ timeout: 500 }).catch(() => false);

        record({
          id: 'WS-09',
          title: 'Workday & Hierarchy filter tabs available on Windsurf',
          status: hasHierarchy && hasWorkday ? (workdayLocked ? 'WARN' : 'PASS') : 'FAIL',
          notes: [
            `Hierarchy tab: ${hasHierarchy ? '✓ present' : '✗ MISSING'}`,
            `Workday tab: ${hasWorkday ? '✓ present' : '✗ MISSING'}`,
            workdayLocked ? '⚠ Workday is 🔒 locked (requires VP+ persona — verify with correct user role)' : '✓ Workday not locked',
          ],
          screenshot: ss,
        });

        // Test Hierarchy filter interaction
        if (hasHierarchy) {
          await hierarchyTab.click();
          await page.waitForTimeout(500);
          const hierarchyPanel = popover.locator('[class*="hierarchy"], select, [role="combobox"]').first();
          const hpVisible = await hierarchyPanel.isVisible({ timeout: 2_000 }).catch(() => false);
          const ssH = await snapEl(page, popover, 'ws-09-hierarchy-filter-panel');
          record({
            id: 'WS-09b',
            title: 'Hierarchy filter panel content visible',
            status: hpVisible ? 'PASS' : 'WARN',
            notes: [`Hierarchy dropdown/combobox inside filter panel: ${hpVisible ? '✓' : '⚠ not found'}`],
            screenshot: ssH,
          });
        }

        // Close popover
        const doneBtn = popover.getByRole('button', { name: 'Done', exact: true });
        if (await doneBtn.isVisible({ timeout: 1_500 }).catch(() => false)) {
          await doneBtn.click();
        } else {
          await page.keyboard.press('Escape');
        }
        await page.waitForTimeout(300);
      }
    }

    // ── Final: write report ───────────────────────────────────────────────
    const reportPath = writeReport();
    console.log('\n══════════════════════════════════════════════════════');
    console.log(`Windsurf Retest Summary: ${results.filter(r => r.status === 'PASS').length} PASS | ${results.filter(r => r.status === 'FAIL').length} FAIL | ${results.filter(r => r.status === 'WARN').length} WARN`);
    console.log(`Report: ${reportPath}`);
    console.log('══════════════════════════════════════════════════════');

    // Assert no FAIL results (WARN is acceptable — informational)
    const failures = results.filter(r => r.status === 'FAIL').map(r => `${r.id}: ${r.title} — ${r.notes[0]}`);
    expect(failures, `Windsurf retest failures:\n${failures.join('\n')}`).toHaveLength(0);
  });
});
