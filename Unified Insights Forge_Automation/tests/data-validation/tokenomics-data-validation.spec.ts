/**
 * Tokenomics Data Validation — Databricks SQL vs API
 *
 * Validates the Compute Velocity (Tokenomics) data pipeline:
 *
 *   Databricks consumption_layer  →  ETL (syncComputeVelocity)  →  API
 *
 * Key constraints applied to match ETL logic:
 *   - org_name = 'OpseraEngineering' (ETL is per-org)
 *   - Merge commits excluded (is_merge_commit flag)
 *   - Dedup by commit_id (table has multiple rows per file extension)
 *
 * Metrics validated:
 *   1. COMMITS  — hard assertion, ≤25% tolerance (identity resolution)
 *   2. LOC      — diagnostic report (CL has per-extension LOC, ETL uses raw GitHub stats)
 *   3. PRs      — diagnostic report (CL dedup differs from raw PR table dedup)
 *   4. AI TOKENS — diagnostic report (Cursor-only raw vs merged Copilot+Cursor API)
 *
 * Run:  npm run test:data-validation:tokenomics
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createDatabricksClient, type DatabricksClient } from '../utils/databricks-sql-client';
import { createApiClientForCredentials, expectOkJson, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import {
  consumptionLayerDevSummaryQuery,
  rawCursorUsagePerUserQuery,
  consumptionLayerAiCommitsQuery,
  jiraIssuesPerAssigneeQuery,
  cursorAcceptedLocPerUserQuery,
  copilotUserMetricsQuery,
  claudeUserMetricsQuery,
  aiAssistedCommitsPerUserQuery,
  aiToolRequestsPerUserQuery,
  tableRowCountQuery,
  type DateRange,
} from '../utils/tokenomics-raw-queries';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

const envConfig = resolveVisualForgeEnvConfig();
const { environment } = envConfig;

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
const DATE_RANGE: DateRange = { fromDate, toDate };

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');

const CATALOG = process.env.DATABRICKS_CATALOG || 'opsera_test';
const TOP_N = 10;
const COMMIT_TOLERANCE = 0.25;

const LOC_MISMATCH_THRESHOLD   = 0.25;
const PR_MISMATCH_THRESHOLD    = 0.25;
const CYCLE_MISMATCH_THRESHOLD = 0.50;
const JIRA_MISMATCH_THRESHOLD  = 0.25;
const FEAT_MISMATCH_THRESHOLD  = 0.25;
const AI_LOC_MISMATCH_THRESHOLD = 0.30;

// ── Types ───────────────────────────────────────────────────────────────────

type DevRow = {
  author_email: string;
  commits: number;
  loc_added: number;
  loc_removed: number;
  prs_merged: number;
  avg_cycle_hours: number;
};

type CursorRow = { email: string; total_ai_requests: number; tokens_k: number };

type ApiDeveloper = {
  email?: string;
  login?: string;
  displayName?: string;
  committed?: number[];
  completed?: number[];
  cycleTime?: number[];
  prCycleHr?: number[];
  totalLoc?: number[];
  linesAdded?: number[];
  tokensK?: number[];
  claudeTokensK?: number[];
  jiraResolv?: number[];
  featShipped?: number[];
  storyPts?: number[];
  acceptedLoc?: number[];
  claudeAccepted?: number[];
  copilotAcceptedLoc?: number[];
  cursorAcceptedLoc?: number[];
  tabsShown?: number[];
  agentRequests?: number[];
  chatRequests?: number[];
  composerRequests?: number[];
  claudeSessions?: number[];
  windsurfSessions?: number[];
  geminiInteractions?: number[];
  copilotCommits?: number[];
  windsurfCommits?: number[];
  geminiCommits?: number[];
  costUSD?: number[];
};

type ApiResponse = {
  developers?: ApiDeveloper[];
  monthLabels?: string[];
};

type ValidationRow = {
  developer: string;
  metric: string;
  rawValue: number;
  apiValue: number;
  status: 'PASS' | 'FAIL' | 'SKIP' | 'INFO';
  diff: string;
  notes: string;
};

// ── Helpers ─────────────────────────────────────────────────────────────────

function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return parseFloat(v) || 0;
  return Number(v) || 0;
}

function sumArr(arr?: number[]): number {
  return (arr ?? []).reduce((a, b) => a + (b ?? 0), 0);
}

function avgNonZero(arr?: number[]): number {
  const vals = (arr ?? []).filter(v => v > 0);
  if (vals.length === 0) return 0;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function withinTolerance(actual: number, expected: number, tolerance: number): boolean {
  if (expected === 0 && actual === 0) return true;
  if (expected === 0) return actual <= 5;
  return Math.abs(actual - expected) / Math.max(Math.abs(expected), 1) <= tolerance;
}

function pctDiff(a: number, b: number): string {
  if (b === 0 && a === 0) return '0%';
  if (b === 0) return 'N/A';
  return `${((a - b) / Math.abs(b) * 100).toFixed(1)}%`;
}

function printReport(title: string, results: ValidationRow[]) {
  console.log('\n' + '='.repeat(120));
  console.log(title);
  console.log(`Environment: ${environment.toUpperCase()} | Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
  console.log('='.repeat(120));

  const grouped = new Map<string, ValidationRow[]>();
  for (const r of results) {
    const arr = grouped.get(r.developer) ?? [];
    arr.push(r);
    grouped.set(r.developer, arr);
  }

  for (const [dev, rows] of grouped) {
    console.log(`\n  ${dev}`);
    console.log('  ' + '-'.repeat(110));
    console.log(
      '  ' + 'Metric'.padEnd(25) +
      'Databricks'.padStart(14) +
      'API'.padStart(14) +
      'Status'.padStart(8) +
      'Diff'.padStart(10) +
      '  Notes'
    );
    console.log('  ' + '-'.repeat(110));
    for (const r of rows) {
      const rawStr = r.rawValue >= 0 ? String(Math.round(r.rawValue)) : '-';
      const apiStr = r.apiValue >= 0 ? String(Math.round(r.apiValue)) : '-';
      console.log(
        '  ' + r.metric.padEnd(25) +
        rawStr.padStart(14) +
        apiStr.padStart(14) +
        r.status.padStart(8) +
        r.diff.padStart(10) +
        '  ' + r.notes
      );
    }
  }

  const total = results.length;
  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const info = results.filter(r => r.status === 'INFO').length;
  const skipped = results.filter(r => r.status === 'SKIP').length;
  console.log('\n' + '='.repeat(120));
  console.log(`SUMMARY: ${passed} PASS | ${failed} FAIL | ${info} INFO | ${skipped} SKIP  (total: ${total})`);
  console.log('='.repeat(120) + '\n');
}

// ── Data validation summary (for Slack teardown) ────────────────────────────

type DataValidationDefect = {
  metric: string;
  threshold: string;
  affectedCount: number;
  samples: string[];
};

function writeDataValidationSummary(defects: DataValidationDefect[]) {
  const reportsDir = path.join(process.cwd(), 'reports');
  if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(
    path.join(reportsDir, 'data-validation-summary.json'),
    JSON.stringify({ timestamp: new Date().toISOString(), defects }, null, 2),
  );
}

// ── HTML Report Generator ───────────────────────────────────────────────────

function generateTokenomicsHtmlReport(
  allResults: ValidationRow[],
  screenshots: string[],
) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 16);
  const passed = allResults.filter(r => r.status === 'PASS').length;
  const failed = allResults.filter(r => r.status === 'FAIL').length;
  const info   = allResults.filter(r => r.status === 'INFO').length;
  const skipped = allResults.filter(r => r.status === 'SKIP').length;
  const total  = allResults.length;

  function badge(status: string): string {
    const c: Record<string, string> = { PASS: '#28a745', FAIL: '#dc3545', INFO: '#17a2b8', SKIP: '#6c757d' };
    return `<span style="display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;background:${c[status] ?? '#6c757d'};color:#fff">${status}</span>`;
  }

  const screenshotHtml = screenshots.map(s => {
    try {
      const imgData = fs.readFileSync(s);
      return `<div style="margin:12px 0">
        <p style="font-size:12px;color:#6b7280;margin-bottom:4px"><strong>${path.basename(s)}</strong></p>
        <img src="data:image/png;base64,${imgData.toString('base64')}" alt="${path.basename(s)}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px" />
      </div>`;
    } catch {
      const rel = path.relative(REPORTS_DIR, s);
      return `<div style="margin:12px 0">
        <p style="font-size:12px;color:#6b7280;margin-bottom:4px"><strong>${path.basename(s)}</strong></p>
        <img src="${rel}" alt="${path.basename(s)}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px" />
      </div>`;
    }
  }).join('\n');

  // Group results by developer
  const grouped = new Map<string, ValidationRow[]>();
  for (const r of allResults) {
    const arr = grouped.get(r.developer) ?? [];
    arr.push(r);
    grouped.set(r.developer, arr);
  }

  let tableRows = '';
  for (const [dev, rows] of grouped) {
    const shortDev = dev.split('@')[0];
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const devCell = i === 0 ? `<td rowspan="${rows.length}" style="font-weight:600">${shortDev}</td>` : '';
      const rawStr = r.rawValue >= 0 ? Math.round(r.rawValue).toLocaleString() : '—';
      const apiStr = r.apiValue >= 0 ? Math.round(r.apiValue).toLocaleString() : '—';
      tableRows += `<tr>${devCell}<td>${r.metric}</td><td style="text-align:right">${rawStr}</td><td style="text-align:right">${apiStr}</td><td style="text-align:center">${badge(r.status)}</td><td style="text-align:right">${r.diff}</td><td style="font-size:11px;color:#6b7280">${r.notes}</td></tr>\n`;
    }
  }

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Tokenomics Data Validation Report — ${environment.toUpperCase()} — ${ts}</title>
<style>
  :root { --pass: #28a745; --fail: #dc3545; --info: #17a2b8; --bg: #f8f9fa; --card: #fff; --border: #dee2e6; --text: #212529; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: var(--bg); color: var(--text); padding: 24px; line-height: 1.6; }
  h1 { font-size: 22px; margin-bottom: 4px; }
  h2 { font-size: 18px; margin: 28px 0 12px; border-bottom: 2px solid var(--border); padding-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; margin: 10px 0 16px; background: var(--card); border-radius: 6px; overflow: hidden; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--border); font-size: 13px; }
  th { background: #343a40; color: #fff; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .3px; }
  tr:last-child td { border-bottom: none; }
  .meta { font-size: 13px; color: #6c757d; margin-bottom: 4px; }
  code { background: #e9ecef; padding: 1px 5px; border-radius: 3px; font-size: 12px; }
  .summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(120px, 1fr)); gap: 12px; margin: 16px 0; }
  .summary-card { background: var(--card); border-radius: 8px; padding: 16px; text-align: center; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .summary-card .num { font-size: 32px; font-weight: 700; }
  .summary-card .label { font-size: 12px; color: #6c757d; margin-top: 4px; }
  .progress-bar { width: 100%; height: 24px; background: #e9ecef; border-radius: 12px; overflow: hidden; display: flex; margin: 10px 0; }
  .progress-bar .seg { height: 100%; display: flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: #fff; }
</style>
</head>
<body>
<h1>Tokenomics Data Validation Report</h1>
<p class="meta">Environment: <strong>${environment.toUpperCase()}</strong> &nbsp;|&nbsp; Catalog: <strong>${CATALOG}</strong> &nbsp;|&nbsp; Date Range: <strong>${fromDate} → ${toDate}</strong></p>
<p class="meta">Pipeline: Databricks <code>consumption_layer</code> → ETL (<code>syncComputeVelocity</code>) → API (<code>/compute-velocity</code>)</p>
<p class="meta">Generated: <strong>${new Date().toISOString()}</strong></p>

<div class="summary-grid">
  <div class="summary-card"><div class="num">${total}</div><div class="label">Total Checks</div></div>
  <div class="summary-card"><div class="num" style="color:var(--pass)">${passed}</div><div class="label">Passed</div></div>
  <div class="summary-card"><div class="num" style="color:var(--fail)">${failed}</div><div class="label">Failed</div></div>
  <div class="summary-card"><div class="num" style="color:var(--info)">${info}</div><div class="label">Info</div></div>
  <div class="summary-card"><div class="num" style="color:#6c757d">${skipped}</div><div class="label">Skipped</div></div>
</div>

<div class="progress-bar">
  ${passed > 0 ? `<div class="seg" style="width:${(passed / total * 100).toFixed(0)}%;background:var(--pass)">${passed} pass</div>` : ''}
  ${failed > 0 ? `<div class="seg" style="width:${(failed / total * 100).toFixed(0)}%;background:var(--fail)">${failed} fail</div>` : ''}
  ${info > 0 ? `<div class="seg" style="width:${(info / total * 100).toFixed(0)}%;background:var(--info)">${info} info</div>` : ''}
  ${skipped > 0 ? `<div class="seg" style="width:${(skipped / total * 100).toFixed(0)}%;background:#6c757d">${skipped} skip</div>` : ''}
</div>

<h2>1. Per-Developer Validation Details</h2>
<table>
  <tr><th>Developer</th><th>Metric</th><th>Databricks</th><th>API</th><th>Status</th><th>Diff</th><th>Notes</th></tr>
  ${tableRows}
</table>

${screenshots.length > 0 ? `
<h2>2. Dashboard Screenshots (${screenshots.length} captured)</h2>
<p class="meta">Screenshots cover: KPI Strip, Commits &amp; PRs, Issues, Cycle Time, AI Requests &amp; Completions, Team Breakdown, and Maker View</p>
${screenshotHtml}
` : '<h2>2. Dashboard Screenshots</h2><p class="meta">No screenshots captured (screenshot test may have been skipped)</p>'}

<p style="margin-top:30px;font-size:12px;color:#6c757d;border-top:1px solid var(--border);padding-top:12px;">
  Generated: ${new Date().toISOString()} &nbsp;|&nbsp; Environment: ${environment.toUpperCase()} &nbsp;|&nbsp; Catalog: ${CATALOG} &nbsp;|&nbsp; Automation: Playwright + Databricks SQL
</p>
</body>
</html>`;

  const reportPath = path.join(REPORTS_DIR, `tokenomics-data-validation-report-${ts}.html`);
  fs.writeFileSync(reportPath, html);
  console.log(`[Report] Tokenomics validation HTML report: ${reportPath} (${(fs.statSync(reportPath).size / 1024).toFixed(0)} KB)`);
}

// ── Tests ───────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[${environment.toUpperCase()}] Tokenomics Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  const screenshotPaths: string[] = [];
  const allReportResults: ValidationRow[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => {
      if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
    });
    db = await createDatabricksClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateTokenomicsHtmlReport(allReportResults, screenshotPaths);
    await db?.close();
    await api?.cleanup();
    console.log(`\n[Screenshots] Total captured: ${screenshotPaths.length}`);
    screenshotPaths.forEach(p => console.log(`  → ${p}`));
  });

  // ── Screenshot: Login & capture Tokenomics dashboard (all chart tabs) ──

  const CHART_TABS = [
    { label: 'Commits & PRs', slug: 'commits-prs' },
    { label: 'Issues', slug: 'issues' },
    { label: 'Cycle Time', slug: 'cycle-time' },
    { label: 'AI Requests & Completions', slug: 'ai-requests' },
  ];

  test('Capture Tokenomics dashboard screenshots — all chart tabs', async ({ browser }) => {
    test.setTimeout(300_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      await page.setViewportSize({ width: 1920, height: 1080 });

      const { baseUrl, entryPath, email, password } = envConfig;
      console.log(`[Screenshot] Signing in to ${baseUrl}${entryPath}`);
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const tokUrl = `${baseUrl}${entryPath}/app/dashboard?concept=compute-velocity`;
      console.log(`[Screenshot] Navigating to Tokenomics: ${tokUrl}`);
      await page.goto(tokUrl, { waitUntil: 'load', timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(10000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');

      // Screenshot 1: KPI strip (hero tiles) — viewport only, no scroll
      const kpiShot = path.join(SCREENSHOTS_DIR, `tokenomics-kpi-strip-${ts}.png`);
      await page.screenshot({ path: kpiShot, fullPage: false });
      screenshotPaths.push(kpiShot);
      console.log(`[Screenshot] KPI strip (viewport): ${kpiShot}`);

      // Screenshot 2: Full-page of default tab (Commits & PRs)
      const fullShot = path.join(SCREENSHOTS_DIR, `tokenomics-fullpage-commits-prs-${ts}.png`);
      await captureFullPageByScrolling(page, fullShot, { scrollDelay: 2000, bottomDelay: 4000 });
      screenshotPaths.push(fullShot);
      console.log(`[Screenshot] Full-page (Commits & PRs): ${fullShot}`);

      // Screenshots 3-5: Click each remaining chart tab and capture
      for (const tab of CHART_TABS.slice(1)) {
        try {
          const tabBtn = page.locator('button.dpt-metric-tab').filter({ hasText: tab.label });
          if (await tabBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
            await tabBtn.click();
            console.log(`[Screenshot] Clicked chart tab: ${tab.label}`);
            await page.waitForTimeout(5000);
            await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

            const tabShot = path.join(SCREENSHOTS_DIR, `tokenomics-fullpage-${tab.slug}-${ts}.png`);
            await captureFullPageByScrolling(page, tabShot, { scrollDelay: 2000, bottomDelay: 4000 });
            screenshotPaths.push(tabShot);
            console.log(`[Screenshot] Full-page (${tab.label}): ${tabShot}`);
          } else {
            console.warn(`[Screenshot] Tab "${tab.label}" not visible — skipping`);
          }
        } catch (tabErr) {
          console.warn(`[Screenshot] Tab "${tab.label}" capture failed: ${String(tabErr)}`);
        }
      }

      // Screenshot 6: Team Breakdown view
      try {
        const teamPill = page.locator('button').filter({ hasText: /By Team/i });
        if (await teamPill.isVisible({ timeout: 3000 }).catch(() => false)) {
          await teamPill.click();
          console.log('[Screenshot] Switched to Team Breakdown');
          await page.waitForTimeout(5000);
          await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

          const teamShot = path.join(SCREENSHOTS_DIR, `tokenomics-team-breakdown-${ts}.png`);
          await captureFullPageByScrolling(page, teamShot, { scrollDelay: 2000, bottomDelay: 3000 });
          screenshotPaths.push(teamShot);
          console.log(`[Screenshot] Team Breakdown: ${teamShot}`);

          // Switch back to Individual
          const indPill = page.locator('button').filter({ hasText: /Individual/i });
          if (await indPill.isVisible({ timeout: 2000 }).catch(() => false)) {
            await indPill.click();
            await page.waitForTimeout(2000);
          }
        }
      } catch (teamErr) {
        console.warn(`[Screenshot] Team Breakdown capture failed: ${String(teamErr)}`);
      }

      // Screenshot 7: Maker View panel for first developer
      try {
        // Switch back to Commits & PRs tab
        const commitTab = page.locator('button.dpt-metric-tab').filter({ hasText: 'Commits & PRs' });
        if (await commitTab.isVisible({ timeout: 3000 }).catch(() => false)) {
          await commitTab.click();
          await page.waitForTimeout(3000);
        }

        // Click "Maker View" toggle
        const makerToggle = page.locator('button').filter({ hasText: /Maker View/i });
        if (await makerToggle.isVisible({ timeout: 3000 }).catch(() => false)) {
          await makerToggle.click();
          console.log('[Screenshot] Switched to Maker View mode');
          await page.waitForTimeout(2000);

          // Click first developer row to expand Maker panel
          const firstDevRow = page.locator('tr[data-row-key], tr.dpt-dev-row').first();
          if (await firstDevRow.isVisible({ timeout: 3000 }).catch(() => false)) {
            await firstDevRow.click();
            console.log('[Screenshot] Expanded first developer Maker View');
            await page.waitForTimeout(5000);
            await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});

            const makerShot = path.join(SCREENSHOTS_DIR, `tokenomics-maker-view-${ts}.png`);
            await captureFullPageByScrolling(page, makerShot, { scrollDelay: 2000, bottomDelay: 4000 });
            screenshotPaths.push(makerShot);
            console.log(`[Screenshot] Maker View panel: ${makerShot}`);
          }
        }
      } catch (makerErr) {
        console.warn(`[Screenshot] Maker View capture failed: ${String(makerErr)}`);
      }

      await context.close();
      console.log(`[Screenshot] ✅ Captured ${screenshotPaths.length} screenshots total`);
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  test('Smoke: Databricks connectivity', async () => {
    const rows = await db.query<{ cnt: number }>(
      tableRowCountQuery(CATALOG, 'consumption_layer', 'commits_prs')
    );
    expect(rows.length).toBe(1);
    const cnt = toNum(rows[0].cnt);
    expect(cnt).toBeGreaterThan(0);
    console.log(`[Smoke] consumption_layer.commits_prs: ${cnt.toLocaleString()} rows`);
  });

  test('Commits: Databricks vs API — top 10 developers', async () => {
    const results: ValidationRow[] = [];

    const devSummarySQL = consumptionLayerDevSummaryQuery(CATALOG, DATE_RANGE, TOP_N);
    console.log('\n┌─── RAW DATA QUERY (Databricks SQL) ───────────────────────────────────────');
    console.log(devSummarySQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rawRows = await db.query<DevRow>(devSummarySQL);
    expect(rawRows.length, 'Databricks should return developers').toBeGreaterThan(0);

    const apiEndpoint = '/api/v1/databricks/compute-velocity';
    const apiParams = { startDate: fromDate, endDate: toDate };
    console.log(`┌─── API ENDPOINT ──────────────────────────────────────────────────────────`);
    console.log(`│ GET ${envConfig.baseUrl}${apiEndpoint}`);
    console.log(`│ Params: ${JSON.stringify(apiParams)}`);
    console.log(`└───────────────────────────────────────────────────────────────────────────\n`);

    const res = await api.get(apiEndpoint, { params: apiParams });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];
    expect(apiDevs.length, 'API should return developers').toBeGreaterThan(0);
    console.log(`[Data] ${rawRows.length} devs from Databricks, ${apiDevs.length} from API`);

    for (const raw of rawRows) {
      const email = raw.author_email;
      const apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);

      const rawCommits = toNum(raw.commits);
      const apiCommits = apiDev ? sumArr(apiDev.committed) : -1;

      const commitsMatch = apiDev && Math.round(apiCommits) === Math.round(rawCommits);
      results.push({
        developer: email,
        metric: 'Commits',
        rawValue: rawCommits,
        apiValue: apiCommits,
        status: !apiDev ? 'SKIP' : commitsMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiCommits, rawCommits),
        notes: !apiDev ? 'Not in API (identity resolution)' : !commitsMatch ? `DB=${Math.round(rawCommits)} ≠ API=${Math.round(apiCommits)}` : '',
      });

      const rawLoc   = toNum(raw.loc_added);
      const apiLoc   = apiDev ? sumArr(apiDev.linesAdded ?? apiDev.totalLoc) : -1;
      const rawPrs   = toNum(raw.prs_merged);
      const apiPrs   = apiDev ? sumArr(apiDev.completed) : -1;
      const rawCycle = toNum(raw.avg_cycle_hours);
      const apiCycle = apiDev ? Math.round(avgNonZero(apiDev.prCycleHr ?? apiDev.cycleTime) * 100) / 100 : -1;

      const locMatch = apiDev && Math.round(apiLoc) === Math.round(rawLoc);
      const prMatch  = apiDev && Math.round(apiPrs) === Math.round(rawPrs);

      results.push({
        developer: email,
        metric: 'LOC Added',
        rawValue: rawLoc,
        apiValue: apiLoc,
        status: !apiDev ? 'SKIP' : locMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiLoc, rawLoc),
        notes: !apiDev ? 'SKIP' : !locMatch ? 'CL per-extension vs ETL per-commit' : '',
      });

      results.push({
        developer: email,
        metric: 'PRs Merged',
        rawValue: rawPrs,
        apiValue: apiPrs,
        status: !apiDev ? 'SKIP' : prMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiPrs, rawPrs),
        notes: !apiDev ? 'SKIP' : !prMatch ? 'CL commit-linked vs ETL raw PR table' : '',
      });

      if (rawCycle > 0 && apiDev) {
        const cycleMatch = Math.round(apiCycle) === Math.round(rawCycle);
        results.push({
          developer: email,
          metric: 'Avg Cycle Time (hrs)',
          rawValue: rawCycle,
          apiValue: apiCycle,
          status: cycleMatch ? 'PASS' : 'FAIL',
          diff: pctDiff(apiCycle, rawCycle),
          notes: !cycleMatch ? `DB=${Math.round(rawCycle)}hrs ≠ API=${Math.round(apiCycle)}hrs` : '',
        });
      }
    }

    printReport('TOKENOMICS DATA VALIDATION — Full Developer Report', results);
    allReportResults.push(...results);

    const commitResults = results.filter(r => r.metric === 'Commits');
    const commitFails = commitResults.filter(r => r.status === 'FAIL');
    expect(
      commitFails.length,
      `${commitFails.length}/${commitResults.length} commit counts exceeded ${COMMIT_TOLERANCE * 100}% tolerance:\n` +
      commitFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);

    const locFails   = results.filter(r => r.metric === 'LOC Added' && r.status === 'FAIL');
    const prFails    = results.filter(r => r.metric === 'PRs Merged' && r.status === 'FAIL');
    const cycleFails = results.filter(r => r.metric === 'Avg Cycle Time (hrs)' && r.status === 'FAIL');

    expect.soft(
      locFails.length,
      `LOC mismatch (>${LOC_MISMATCH_THRESHOLD * 100}%) for ${locFails.length} devs:\n` +
      locFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue).toLocaleString()} API=${Math.round(f.apiValue).toLocaleString()} (${f.diff})`).join('\n')
    ).toBe(0);

    expect.soft(
      prFails.length,
      `PRs Merged mismatch (>${PR_MISMATCH_THRESHOLD * 100}%) for ${prFails.length} devs:\n` +
      prFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);

    expect.soft(
      cycleFails.length,
      `Cycle Time mismatch (>${CYCLE_MISMATCH_THRESHOLD * 100}%) for ${cycleFails.length} devs:\n` +
      cycleFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)}hrs API=${Math.round(f.apiValue)}hrs (${f.diff})`).join('\n')
    ).toBe(0);

    const dvDefects: DataValidationDefect[] = [];
    if (locFails.length > 0) {
      dvDefects.push({
        metric: 'LOC',
        threshold: `>${LOC_MISMATCH_THRESHOLD * 100}%`,
        affectedCount: locFails.length,
        samples: locFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue).toLocaleString()} vs API=${Math.round(f.apiValue).toLocaleString()} (${f.diff})`),
      });
    }
    if (prFails.length > 0) {
      dvDefects.push({
        metric: 'PRs Merged',
        threshold: `>${PR_MISMATCH_THRESHOLD * 100}%`,
        affectedCount: prFails.length,
        samples: prFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue)} vs API=${Math.round(f.apiValue)} (${f.diff})`),
      });
    }
    if (cycleFails.length > 0) {
      dvDefects.push({
        metric: 'Cycle Time',
        threshold: `>${CYCLE_MISMATCH_THRESHOLD * 100}%`,
        affectedCount: cycleFails.length,
        samples: cycleFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue)}hrs vs API=${Math.round(f.apiValue)}hrs (${f.diff})`),
      });
    }
    if (dvDefects.length > 0) writeDataValidationSummary(dvDefects);
  });

  test('AI Tokens: Cursor usage vs API — top 10 developers', async () => {
    const results: ValidationRow[] = [];

    const cursorSQL = rawCursorUsagePerUserQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — AI Tokens (Databricks SQL) ──────────────────────────');
    console.log(cursorSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rawCursor = await db.query<CursorRow>(cursorSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    for (const raw of rawCursor.slice(0, TOP_N)) {
      const email = raw.email;
      let apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);
      if (!apiDev) {
        const local = email.split('@')[0];
        apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase().startsWith(local + '@'));
      }

      const rawTokens = toNum(raw.tokens_k);
      const apiTokensTotal = apiDev ? sumArr(apiDev.tokensK) + sumArr(apiDev.claudeTokensK) : -1;
      const tokensMatch = apiDev && Math.round(apiTokensTotal) === Math.round(rawTokens);
      results.push({
        developer: email,
        metric: 'AI Tokens (K)',
        rawValue: rawTokens,
        apiValue: apiTokensTotal,
        status: !apiDev ? 'SKIP' : tokensMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiTokensTotal, rawTokens),
        notes: !apiDev ? 'Not matched to API dev' : !tokensMatch ? 'Cursor-only vs merged (Copilot+Cursor+Claude)' : '',
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI Tokens', results);
    allReportResults.push(...results);
  });

  test('AI Commits: consumption_layer vs API — top 10 developers', async () => {
    const results: ValidationRow[] = [];

    const aiCommitsSQL = consumptionLayerAiCommitsQuery(CATALOG, DATE_RANGE, TOP_N);
    console.log('\n┌─── RAW DATA QUERY — AI Commits (Databricks SQL) ─────────────────────────');
    console.log(aiCommitsSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type AiRow = { user_email: string; total_commits: number; copilot_commits: number; cursor_commits: number };
    const rawAi = await db.query<AiRow>(aiCommitsSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    for (const raw of rawAi) {
      const email = raw.user_email;
      const apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);

      results.push({
        developer: email,
        metric: 'Total Commits (CL)',
        rawValue: toNum(raw.total_commits),
        apiValue: apiDev ? sumArr(apiDev.committed) : -1,
        status: apiDev
          ? withinTolerance(sumArr(apiDev.committed), toNum(raw.total_commits), COMMIT_TOLERANCE) ? 'PASS' : 'INFO'
          : 'SKIP',
        diff: pctDiff(apiDev ? sumArr(apiDev.committed) : 0, toNum(raw.total_commits)),
        notes: !apiDev ? 'Not in API' : '',
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI Commits by Tool', results);
    allReportResults.push(...results);
  });

  // ── ISSUES: Jira resolved issues per assignee ─────────────────────────────

  test('Issues: Databricks (v_itsm_issues_hist) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const jiraSQL = jiraIssuesPerAssigneeQuery(CATALOG, DATE_RANGE, TOP_N);
    console.log('\n┌─── RAW DATA QUERY — Jira Issues (Databricks SQL) ────────────────────────');
    console.log(jiraSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type JiraRow = { assignee_email: string; issues_resolved: number; features_shipped: number; total_story_points: number };
    const rawJira = await db.query<JiraRow>(jiraSQL);

    const apiEndpoint = '/api/v1/databricks/compute-velocity';
    const apiParams = { startDate: fromDate, endDate: toDate };
    console.log(`┌─── API ENDPOINT ──────────────────────────────────────────────────────────`);
    console.log(`│ GET ${envConfig.baseUrl}${apiEndpoint}`);
    console.log(`│ Params: ${JSON.stringify(apiParams)}`);
    console.log(`└───────────────────────────────────────────────────────────────────────────\n`);

    const res = await api.get(apiEndpoint, { params: apiParams });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    console.log(`[Data] ${rawJira.length} assignees from Databricks, ${apiDevs.length} devs from API`);

    for (const raw of rawJira) {
      const email = raw.assignee_email;
      let apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);
      if (!apiDev && !email.includes('@')) {
        apiDev = apiDevs.find(d => {
          const devEmail = (d.email ?? '').toLowerCase();
          const devLocal = devEmail.split('@')[0];
          return devLocal === email || devEmail.includes(email);
        });
      }

      const rawIssues = toNum(raw.issues_resolved);
      const apiIssues = apiDev ? sumArr(apiDev.jiraResolv) : -1;
      const issuesMatch = apiDev && Math.round(apiIssues) === Math.round(rawIssues);

      results.push({
        developer: email,
        metric: 'Issues Resolved',
        rawValue: rawIssues,
        apiValue: apiIssues,
        status: !apiDev ? 'SKIP' : issuesMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiIssues, rawIssues),
        notes: !apiDev ? 'Not in API (assignee not resolved)' : !issuesMatch ? `DB=${Math.round(rawIssues)} ≠ API=${Math.round(apiIssues)}` : '',
      });

      const rawFeats = toNum(raw.features_shipped);
      const apiFeats = apiDev ? sumArr(apiDev.featShipped) : -1;
      const featsMatch = apiDev && Math.round(apiFeats) === Math.round(rawFeats);

      results.push({
        developer: email,
        metric: 'Features Shipped',
        rawValue: rawFeats,
        apiValue: apiFeats,
        status: !apiDev ? 'SKIP' : featsMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiFeats, rawFeats),
        notes: !apiDev ? 'Not in API' : !featsMatch ? `DB=${Math.round(rawFeats)} ≠ API=${Math.round(apiFeats)}` : '',
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — Jira Issues & Features Shipped', results);
    allReportResults.push(...results);

    const issueFails = results.filter(r => r.metric === 'Issues Resolved' && r.status === 'FAIL');
    const featFails  = results.filter(r => r.metric === 'Features Shipped' && r.status === 'FAIL');

    expect.soft(
      issueFails.length,
      `Issues FAIL for ${issueFails.length} devs (exact match required):\n` +
      issueFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);

    expect.soft(
      featFails.length,
      `Features Shipped FAIL for ${featFails.length} devs (exact match required):\n` +
      featFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);

    const dvDefects: DataValidationDefect[] = [];
    if (issueFails.length > 0) {
      dvDefects.push({
        metric: 'Issues Resolved',
        threshold: `>${JIRA_MISMATCH_THRESHOLD * 100}%`,
        affectedCount: issueFails.length,
        samples: issueFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue)} vs API=${Math.round(f.apiValue)} (${f.diff})`),
      });
    }
    if (featFails.length > 0) {
      dvDefects.push({
        metric: 'Features Shipped',
        threshold: `>${FEAT_MISMATCH_THRESHOLD * 100}%`,
        affectedCount: featFails.length,
        samples: featFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue)} vs API=${Math.round(f.apiValue)} (${f.diff})`),
      });
    }
    if (dvDefects.length > 0) {
      const reportsDir = path.join(process.cwd(), 'reports');
      if (!fs.existsSync(reportsDir)) fs.mkdirSync(reportsDir, { recursive: true });
      const existing = path.join(reportsDir, 'data-validation-summary.json');
      let allDefects = dvDefects;
      if (fs.existsSync(existing)) {
        try {
          const prev = JSON.parse(fs.readFileSync(existing, 'utf8'));
          allDefects = [...(prev.defects ?? []), ...dvDefects];
        } catch { /* ignore */ }
      }
      writeDataValidationSummary(allDefects);
    }
  });

  // ── AI Tab Completions / AI-accepted LOC ──────────────────────────────────

  test('AI Tab Completions (LOC All AI): Databricks vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const cursorLocSQL = cursorAcceptedLocPerUserQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Cursor Accepted LOC + Tabs (Databricks SQL) ─────────');
    console.log(cursorLocSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type CursorLocRow = { email: string; cursor_accepted_loc: number; cursor_total_loc: number; tabs_shown: number; tabs_accepted: number };
    const rawCursorLoc = await db.query<CursorLocRow>(cursorLocSQL);

    const copilotSQL = copilotUserMetricsQuery(CATALOG, DATE_RANGE);
    console.log('┌─── RAW DATA QUERY — Copilot User Metrics (Databricks SQL) ───────────────');
    console.log(copilotSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type CopilotRow = { user_login: string; copilot_interactions: number; copilot_accepted_loc: number };
    const rawCopilot = await db.query<CopilotRow>(copilotSQL);

    const claudeSQL = claudeUserMetricsQuery(CATALOG, DATE_RANGE);
    console.log('┌─── RAW DATA QUERY — Claude User Metrics (Databricks SQL) ────────────────');
    console.log(claudeSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type ClaudeRow = { email: string; claude_sessions: number; claude_tokens_k: number; claude_accepted: number };
    const rawClaude = await db.query<ClaudeRow>(claudeSQL);

    const apiEndpoint = '/api/v1/databricks/compute-velocity';
    const apiParams = { startDate: fromDate, endDate: toDate };
    console.log(`┌─── API ENDPOINT ──────────────────────────────────────────────────────────`);
    console.log(`│ GET ${envConfig.baseUrl}${apiEndpoint}`);
    console.log(`│ Params: ${JSON.stringify(apiParams)}`);
    console.log(`└───────────────────────────────────────────────────────────────────────────\n`);

    const res = await api.get(apiEndpoint, { params: apiParams });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    // Build Cursor LOC lookup
    const cursorLocMap = new Map(rawCursorLoc.map(r => [r.email, r]));

    // Build Claude lookup
    const claudeMap = new Map(rawClaude.map(r => [r.email, r]));

    console.log(`[Data] Cursor LOC: ${rawCursorLoc.length} users, Copilot: ${rawCopilot.length} users, Claude: ${rawClaude.length} users, API: ${apiDevs.length} devs`);

    // Validate for top API developers who have any AI LOC
    const devsWithAiLoc = apiDevs
      .filter(d => d.email && (sumArr(d.acceptedLoc) + sumArr(d.claudeAccepted) > 0))
      .slice(0, TOP_N);

    for (const apiDev of devsWithAiLoc) {
      const email = (apiDev.email ?? '').toLowerCase();
      const login = (apiDev.login ?? '').toLowerCase();

      const cursorData = cursorLocMap.get(email);
      const claudeData = claudeMap.get(email);
      const copilotData = rawCopilot.find(r => r.user_login === login);

      const rawCursorLOC = toNum(cursorData?.cursor_accepted_loc);
      const rawCopilotLOC = toNum(copilotData?.copilot_accepted_loc);
      const rawClaudeLOC = toNum(claudeData?.claude_accepted);
      const rawTotalAiLoc = rawCursorLOC + rawCopilotLOC + rawClaudeLOC;

      const apiAcceptedLoc = sumArr(apiDev.acceptedLoc) + sumArr(apiDev.claudeAccepted);

      const aiLocMatch = Math.round(apiAcceptedLoc) === Math.round(rawTotalAiLoc);

      results.push({
        developer: email,
        metric: 'LOC (All AI)',
        rawValue: rawTotalAiLoc,
        apiValue: apiAcceptedLoc,
        status: aiLocMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiAcceptedLoc, rawTotalAiLoc),
        notes: !aiLocMatch
          ? `Cursor=${rawCursorLOC} Copilot=${rawCopilotLOC} Claude=${rawClaudeLOC} — identity merge or LOC source difference`
          : '',
      });

      // Tab completions (Cursor-only, since Copilot/Claude don't report tabs)
      const rawTabsAccepted = toNum(cursorData?.tabs_accepted);
      const rawTabsShown = toNum(cursorData?.tabs_shown);
      const apiTabsShown = sumArr(apiDev.tabsShown);

      const tabsMatch = Math.round(apiTabsShown) === Math.round(rawTabsShown);
      results.push({
        developer: email,
        metric: 'AI Tab Completions',
        rawValue: rawTabsAccepted,
        apiValue: apiTabsShown,
        status: tabsMatch ? 'PASS' : 'FAIL',
        diff: `shown: DB=${Math.round(rawTabsShown)} API=${Math.round(apiTabsShown)}`,
        notes: 'UI shows tabsShown (not tabsAccepted); tabs are Cursor-only (no per-dev Copilot/Claude tabs)',
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI Tab Completions & LOC (All AI)', results);
    allReportResults.push(...results);

    const aiLocFails = results.filter(r => r.metric === 'LOC (All AI)' && r.status === 'FAIL');
    expect.soft(
      aiLocFails.length,
      `AI LOC mismatch (>${AI_LOC_MISMATCH_THRESHOLD * 100}%) for ${aiLocFails.length} devs:\n` +
      aiLocFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);
  });

  // ── AI Requests: Multi-tool tokens validation ─────────────────────────────

  test('AI Requests: Multi-tool tokens (Cursor+Copilot+Claude) vs API', async () => {
    const results: ValidationRow[] = [];

    const cursorSQL = rawCursorUsagePerUserQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Cursor Requests (Databricks SQL) ─────────────────────');
    console.log(cursorSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type CursorTokenRow = { email: string; total_ai_requests: number; tokens_k: number };
    const rawCursor = await db.query<CursorTokenRow>(cursorSQL);

    const copilotSQL = copilotUserMetricsQuery(CATALOG, DATE_RANGE);
    type CopilotRow = { user_login: string; copilot_interactions: number; copilot_accepted_loc: number };
    const rawCopilot = await db.query<CopilotRow>(copilotSQL);

    const claudeSQL = claudeUserMetricsQuery(CATALOG, DATE_RANGE);
    type ClaudeRow = { email: string; claude_sessions: number; claude_tokens_k: number; claude_accepted: number };
    const rawClaude = await db.query<ClaudeRow>(claudeSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    const cursorMap = new Map(rawCursor.map(r => [r.email, r]));
    const claudeMap = new Map(rawClaude.map(r => [r.email, r]));

    console.log(`[Data] Cursor: ${rawCursor.length}, Copilot: ${rawCopilot.length}, Claude: ${rawClaude.length}, API: ${apiDevs.length} devs`);

    const devsWithTokens = apiDevs
      .filter(d => d.email && (sumArr(d.tokensK) + sumArr(d.claudeTokensK) > 0))
      .slice(0, TOP_N);

    for (const apiDev of devsWithTokens) {
      const email = (apiDev.email ?? '').toLowerCase();
      const login = (apiDev.login ?? '').toLowerCase();

      const cursorData = cursorMap.get(email);
      const claudeData = claudeMap.get(email);
      const copilotData = rawCopilot.find(r => r.user_login === login);

      const rawCursorK = toNum(cursorData?.tokens_k);
      const rawCopilotInteractions = toNum(copilotData?.copilot_interactions);
      const rawClaudeK = toNum(claudeData?.claude_tokens_k);

      const apiTokensK = sumArr(apiDev.tokensK);
      const apiClaudeK = sumArr(apiDev.claudeTokensK);
      const apiTotalK = apiTokensK + apiClaudeK;

      const aiReqMatch = Math.round(apiTotalK) === Math.round(rawCursorK + rawClaudeK);
      results.push({
        developer: email,
        metric: 'AI Requests (Tokens K)',
        rawValue: rawCursorK + rawClaudeK,
        apiValue: apiTotalK,
        status: aiReqMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiTotalK, rawCursorK + rawClaudeK),
        notes: `Cursor=${rawCursorK}K Copilot=${rawCopilotInteractions} interactions Claude=${rawClaudeK}K — API merges Copilot into tokensK`,
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI Requests (Multi-tool Tokens)', results);
    allReportResults.push(...results);
  });

  // ── AI-Assisted Commits: per-tool commit flags vs API ─────────────────────

  test('AI-Assisted Commits: Databricks (commit flags) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const aiCommitSQL = aiAssistedCommitsPerUserQuery(CATALOG, DATE_RANGE, TOP_N);
    console.log('\n┌─── RAW DATA QUERY — AI-Assisted Commits (Databricks SQL) ──────────────────');
    console.log(aiCommitSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type AiAssistedRow = {
      author_email: string;
      copilot_commits: number;
      windsurf_commits: number;
      gemini_commits: number;
      ai_assisted_commits: number;
    };
    const rawAi = await db.query<AiAssistedRow>(aiCommitSQL);

    const apiEndpoint = '/api/v1/databricks/compute-velocity';
    const apiParams = { startDate: fromDate, endDate: toDate };
    console.log(`┌─── API ENDPOINT ──────────────────────────────────────────────────────────`);
    console.log(`│ GET ${envConfig.baseUrl}${apiEndpoint}`);
    console.log(`│ Params: ${JSON.stringify(apiParams)}`);
    console.log(`└───────────────────────────────────────────────────────────────────────────\n`);

    const res = await api.get(apiEndpoint, { params: apiParams });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    console.log(`[Data] ${rawAi.length} devs with AI commits from Databricks, ${apiDevs.length} from API`);

    for (const raw of rawAi) {
      const email = raw.author_email;
      const apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);

      const rawTotal = toNum(raw.ai_assisted_commits);
      const apiCopilot = apiDev ? sumArr(apiDev.copilotCommits) : 0;
      const apiWindsurf = apiDev ? sumArr(apiDev.windsurfCommits) : 0;
      const apiGemini = apiDev ? sumArr(apiDev.geminiCommits) : 0;
      const apiTotal = apiCopilot + apiWindsurf + apiGemini;

      const aiCommitMatch = apiDev && Math.round(apiTotal) === Math.round(rawTotal);

      results.push({
        developer: email,
        metric: 'AI-Assisted Commits',
        rawValue: rawTotal,
        apiValue: apiDev ? apiTotal : -1,
        status: !apiDev ? 'SKIP' : aiCommitMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiDev ? apiTotal : 0, rawTotal),
        notes: !apiDev
          ? 'Not in API (identity resolution)'
          : `Copilot=${toNum(raw.copilot_commits)}→${apiCopilot} Windsurf=${toNum(raw.windsurf_commits)}→${apiWindsurf} Gemini=${toNum(raw.gemini_commits)}→${apiGemini}`,
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI-Assisted Commits', results);
    allReportResults.push(...results);

    const aiCommitFails = results.filter(r => r.status === 'FAIL');
    expect.soft(
      aiCommitFails.length,
      `AI-Assisted Commits mismatch (>${COMMIT_TOLERANCE * 100}%) for ${aiCommitFails.length} devs:\n` +
      aiCommitFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);
  });

  // ── AI Tool Requests: Cursor billing vs API costUSD ───────────────────────

  test('AI Tool Requests: Databricks (v_cursor_usage_user_level) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const toolReqSQL = aiToolRequestsPerUserQuery(CATALOG, DATE_RANGE, TOP_N);
    console.log('\n┌─── RAW DATA QUERY — AI Tool Requests (Databricks SQL) ─────────────────────');
    console.log(toolReqSQL.trim());
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    type ToolReqRow = { email: string; tool_requests: number };
    const rawToolReq = await db.query<ToolReqRow>(toolReqSQL);

    const apiEndpoint = '/api/v1/databricks/compute-velocity';
    const apiParams = { startDate: fromDate, endDate: toDate };
    console.log(`┌─── API ENDPOINT ──────────────────────────────────────────────────────────`);
    console.log(`│ GET ${envConfig.baseUrl}${apiEndpoint}`);
    console.log(`│ Params: ${JSON.stringify(apiParams)}`);
    console.log(`└───────────────────────────────────────────────────────────────────────────\n`);

    const res = await api.get(apiEndpoint, { params: apiParams });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    console.log(`[Data] ${rawToolReq.length} devs from Databricks (v_cursor_usage_user_level), ${apiDevs.length} from API`);

    for (const raw of rawToolReq) {
      const email = raw.email;
      const apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);

      const rawReqs = toNum(raw.tool_requests);
      const apiReqs = apiDev ? sumArr(apiDev.costUSD) : -1;
      const toolReqMatch = apiDev && Math.round(apiReqs) === Math.round(rawReqs);

      results.push({
        developer: email,
        metric: 'AI Tool Requests',
        rawValue: rawReqs,
        apiValue: apiReqs,
        status: !apiDev ? 'SKIP' : toolReqMatch ? 'PASS' : 'FAIL',
        diff: pctDiff(apiReqs, rawReqs),
        notes: !apiDev ? 'Not in API (identity resolution)' : !toolReqMatch ? `DB=${Math.round(rawReqs)} ≠ API=${Math.round(apiReqs)}` : '',
      });
    }

    printReport('TOKENOMICS DATA VALIDATION — AI Tool Requests', results);
    allReportResults.push(...results);

    const toolReqFails = results.filter(r => r.status === 'FAIL');
    expect.soft(
      toolReqFails.length,
      `AI Tool Requests mismatch (>${LOC_MISMATCH_THRESHOLD * 100}%) for ${toolReqFails.length} devs:\n` +
      toolReqFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);
  });
});
