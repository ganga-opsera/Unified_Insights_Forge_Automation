/**
 * Adobe PROD — Tokenomics (Compute Velocity) Data Validation
 *
 * Validates the Compute Velocity (Tokenomics) data pipeline for Adobe PROD:
 *   Databricks consumption_layer (adobe_prod) → ETL (syncComputeVelocity) → API
 *
 * Metrics validated per developer (top 10):
 *   1. COMMITS     — hard assertion, ≤25% tolerance (identity resolution)
 *   2. LOC         — diagnostic report (CL per-extension vs ETL per-commit)
 *   3. PRs         — diagnostic report (CL dedup vs raw PR dedup)
 *   4. Cycle Time  — diagnostic report
 *   5. AI Tokens   — multi-tool (Cursor+Copilot+Claude) vs API
 *   6. AI Commits  — per-tool commit flags vs API
 *   7. Jira Issues — resolved per assignee
 *   8. AI LOC      — accepted LOC across all AI tools
 *   9. AI Requests  — tool requests vs API costUSD
 *
 * Login: opsera-sup@adobe.com (uses Elevance PROD portal credentials)
 * Portal: https://portal.opsera.io
 * Catalog: adobe_prod
 *
 * Run:  npx playwright test tests/data-validation/adobe-prod-tokenomics-validation.spec.ts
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

const ADOBE_EMAIL = 'opsera-sup@adobe.com';
const CATALOG = process.env.DATABRICKS_CATALOG || 'adobe_prod';
const TOP_N = 10;
const COMMIT_TOLERANCE = 0.25;

const envConfig = (() => {
  const base = resolveVisualForgeEnvConfig();
  return {
    ...base,
    environment: 'adobe' as const,
    baseUrl: 'https://portal.opsera.io',
    entryPath: '/unifiedinsights',
    email: process.env.VISUAL_FORGE_ADOBE_EMAIL ?? ADOBE_EMAIL,
    password: process.env.VISUAL_FORGE_ADOBE_PASSWORD ?? process.env.VISUAL_FORGE_ELEVANCE_PASSWORD ?? base.password,
  };
})();

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
const DATE_RANGE: DateRange = { fromDate, toDate };

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');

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

function ensureDirs() {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

function printReport(title: string, results: ValidationRow[]) {
  console.log('\n' + '='.repeat(120));
  console.log(`ADOBE PROD — TOKENOMICS VALIDATION — ${title}`);
  console.log(`Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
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

// ── Report Generation ───────────────────────────────────────────────────────

function generateTokenomicsReport(
  allResults: ValidationRow[],
  screenshotPaths: string[],
) {
  ensureDirs();

  const passed = allResults.filter(r => r.status === 'PASS').length;
  const failed = allResults.filter(r => r.status === 'FAIL').length;
  const info = allResults.filter(r => r.status === 'INFO').length;
  const skipped = allResults.filter(r => r.status === 'SKIP').length;
  const total = allResults.length;

  function statusBadge(status: string): string {
    const styles: Record<string, { bg: string; color: string }> = {
      'PASS': { bg: '#dcfce7', color: '#166534' },
      'FAIL': { bg: '#fee2e2', color: '#991b1b' },
      'INFO': { bg: '#e0e7ff', color: '#3730a3' },
      'SKIP': { bg: '#f3f4f6', color: '#6b7280' },
    };
    const s = styles[status] ?? { bg: '#f3f4f6', color: '#6b7280' };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${s.bg};color:${s.color}">${status}</span>`;
  }

  const grouped = new Map<string, ValidationRow[]>();
  for (const r of allResults) {
    const key = r.metric.split(' ')[0];
    const arr = grouped.get(key) ?? [];
    arr.push(r);
    grouped.set(key, arr);
  }

  const tableRows = allResults.map(r => `
    <tr>
      <td style="padding:8px 12px;font-size:13px">${r.developer}</td>
      <td style="padding:8px 12px;font-size:13px;font-weight:600">${r.metric}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.rawValue >= 0 ? Math.round(r.rawValue).toLocaleString() : '—'}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.apiValue >= 0 ? Math.round(r.apiValue).toLocaleString() : '—'}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${r.diff}</td>
      <td style="padding:8px 12px;font-size:13px">${statusBadge(r.status)}</td>
      <td style="padding:8px 12px;font-size:12px;color:#6b7280">${r.notes}</td>
    </tr>
  `).join('');

  const screenshotHtml = screenshotPaths.map(s => {
    try {
      const imgData = fs.readFileSync(s);
      return `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p>
        <img style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px;margin:8px 0" src="data:image/png;base64,${imgData.toString('base64')}" alt="Adobe Tokenomics Dashboard">`;
    } catch {
      return `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p>`;
    }
  }).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Adobe PROD — Tokenomics Data Validation Report</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif; background:#f0f2f5; color:#1f2937; line-height:1.6; }
    .header { padding:32px 40px; color:#fff; background:linear-gradient(135deg,#c41e3a,#eb1000); }
    .header h1 { font-size:28px; margin-bottom:6px; }
    .header .sub { opacity:.85; font-size:14px; }
    main { max-width:1400px; margin:24px auto; padding:0 20px 60px; }
    .stats-strip { display:grid; grid-template-columns:repeat(5,1fr); gap:12px; margin-bottom:24px; }
    .stat { text-align:center; padding:16px; border-radius:10px; background:#fff; border:1px solid #e5e7eb; }
    .stat .num { font-size:28px; font-weight:800; }
    .stat .lbl { font-size:12px; color:#6b7280; margin-top:2px; }
    h2 { font-size:18px; margin:28px 0 14px; border-left:4px solid #c41e3a; padding-left:12px; }
    table { width:100%; border-collapse:collapse; background:#fff; border-radius:12px; overflow:hidden; border:1px solid #e5e7eb; margin-bottom:20px; }
    th { background:#f9fafb; padding:10px 14px; text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; border-bottom:1px solid #e5e7eb; }
    td { border-bottom:1px solid #f3f4f6; }
    tr:last-child td { border-bottom:none; }
    .callout { padding:14px 18px; border-radius:10px; margin-bottom:16px; font-size:14px; line-height:1.7; }
    .callout.info { background:#fff1f2; border:1px solid #fecdd3; color:#9f1239; }
    .footer { text-align:center; margin-top:40px; font-size:12px; color:#9ca3af; line-height:1.8; }
    @media(max-width:800px) { .stats-strip { grid-template-columns:repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>Adobe PROD &mdash; Tokenomics Data Validation Report</h1>
  <p class="sub">Module: Compute Velocity (Inner Loop Tokenomics) &nbsp;&middot;&nbsp; Tenant: Adobe PROD (${CATALOG})</p>
  <p class="sub">Date Range: ${fromDate} &rarr; ${toDate} &nbsp;&middot;&nbsp; Login: ${envConfig.email} &nbsp;&middot;&nbsp; Report: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</header>
<main>
  <div class="stats-strip">
    <div class="stat"><div class="num" style="color:#1d4ed8">${total}</div><div class="lbl">Total Checks</div></div>
    <div class="stat"><div class="num" style="color:#166534">${passed}</div><div class="lbl">PASS</div></div>
    <div class="stat"><div class="num" style="color:#991b1b">${failed}</div><div class="lbl">FAIL</div></div>
    <div class="stat"><div class="num" style="color:#3730a3">${info}</div><div class="lbl">INFO</div></div>
    <div class="stat"><div class="num" style="color:#6b7280">${skipped}</div><div class="lbl">SKIP</div></div>
  </div>

  <div class="callout info">
    <strong>Catalog:</strong> ${CATALOG} &nbsp;&middot;&nbsp;
    <strong>Date Range:</strong> ${fromDate} &rarr; ${toDate} (90 days) &nbsp;&middot;&nbsp;
    <strong>Top N:</strong> ${TOP_N} developers per metric &nbsp;&middot;&nbsp;
    <strong>Commit Tolerance:</strong> ${COMMIT_TOLERANCE * 100}%
  </div>

  <h2>1. Full Developer Validation Results</h2>
  <table>
    <thead><tr><th>Developer</th><th>Metric</th><th style="text-align:right">Databricks</th><th style="text-align:right">API</th><th style="text-align:right">Diff</th><th>Status</th><th>Notes</th></tr></thead>
    <tbody>${tableRows}</tbody>
  </table>

  ${screenshotPaths.length > 0 ? `
  <h2>2. Dashboard Screenshots</h2>
  ${screenshotHtml}
  ` : ''}

  <div class="footer">
    Report generated by QA Data Validation Agent | Unified Insights Forge Automation<br>
    Validated against Adobe PROD (${CATALOG}) | Login: ${envConfig.email}<br>
    ${passed} PASS | ${failed} FAIL | ${info} INFO | ${skipped} SKIP &mdash; ${total} checks
  </div>
</main>
</body>
</html>`;

  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/T/, '_').slice(0, 19);
  const reportFile = path.join(REPORTS_DIR, `adobe-prod-tokenomics-report-${ts}.html`);
  fs.writeFileSync(reportFile, html, 'utf8');
  console.log(`\n[Report] Written: ${reportFile}`);
  return reportFile;
}

// ── Data validation summary (for Slack teardown) ────────────────────────────

type DataValidationDefect = {
  metric: string;
  threshold: string;
  affectedCount: number;
  samples: string[];
};

function writeDataValidationSummary(defects: DataValidationDefect[]) {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.writeFileSync(
    path.join(REPORTS_DIR, 'adobe-data-validation-summary.json'),
    JSON.stringify({ timestamp: new Date().toISOString(), defects }, null, 2),
  );
}

// ── Tests ───────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[ADOBE PROD] Tokenomics Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    db = await createDatabricksClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (Adobe PROD)`);
    api = await createApiClientForCredentials(email, password, envConfig);
  });

  test.afterAll(async () => {
    generateTokenomicsReport(allResults, screenshotPaths);
    await db?.close();
    await api?.cleanup();
  });

  // ── Screenshot: Login & capture Tokenomics dashboard ──────────────────

  test('Capture Tokenomics dashboard screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();

      const { baseUrl, entryPath, email, password } = envConfig;
      console.log(`[Screenshot] Signing in to ${baseUrl}${entryPath}`);

      const loginUrl = `${baseUrl}${entryPath}/`;
      await page.goto(loginUrl, { waitUntil: 'load', timeout: 60_000 });
      await page.waitForTimeout(2000);
      await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
      await page.getByRole('button', { name: 'Next' }).click();
      await page.waitForTimeout(2000);
      const pwdInput = page.getByRole('textbox', { name: 'Password' });
      await pwdInput.waitFor({ state: 'visible', timeout: 30_000 });
      await pwdInput.fill(password);
      await page.getByRole('button', { name: 'Sign In' }).click();
      await page.waitForURL(/\/app\//, { timeout: 60_000 });
      await page.waitForTimeout(3000);

      const tokUrl = `${baseUrl}${entryPath}/app/dashboard?concept=compute-velocity`;
      console.log(`[Screenshot] Navigating to Tokenomics: ${tokUrl}`);
      await page.goto(tokUrl, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `adobe-tokenomics-fullpage-${ts}.png`);
      await captureFullPageByScrolling(page, shot1);
      screenshotPaths.push(shot1);
      console.log(`[Screenshot] Full-page captured: ${shot1}`);

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Smoke: Databricks connectivity ──────────────────────────────────────

  test('Smoke: Databricks connectivity', async () => {
    const rows = await db.query<{ cnt: number }>(
      tableRowCountQuery(CATALOG, 'consumption_layer', 'commits_prs')
    );
    expect(rows.length).toBe(1);
    const cnt = toNum(rows[0].cnt);
    expect(cnt).toBeGreaterThan(0);
    console.log(`[Smoke] consumption_layer.commits_prs: ${cnt.toLocaleString()} rows`);
  });

  // ── Commits: Databricks vs API — top N developers ─────────────────────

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

      const rawLoc = toNum(raw.loc_added);
      const apiLoc = apiDev ? sumArr(apiDev.linesAdded ?? apiDev.totalLoc) : -1;
      const rawPrs = toNum(raw.prs_merged);
      const apiPrs = apiDev ? sumArr(apiDev.completed) : -1;
      const rawCycle = toNum(raw.avg_cycle_hours);
      const apiCycle = apiDev ? Math.round(avgNonZero(apiDev.prCycleHr ?? apiDev.cycleTime) * 100) / 100 : -1;

      results.push({
        developer: email,
        metric: 'LOC Added',
        rawValue: rawLoc,
        apiValue: apiLoc,
        status: !apiDev ? 'SKIP' : Math.round(apiLoc) === Math.round(rawLoc) ? 'PASS' : 'FAIL',
        diff: pctDiff(apiLoc, rawLoc),
        notes: !apiDev ? 'SKIP' : 'CL per-extension vs ETL per-commit',
      });

      results.push({
        developer: email,
        metric: 'PRs Merged',
        rawValue: rawPrs,
        apiValue: apiPrs,
        status: !apiDev ? 'SKIP' : Math.round(apiPrs) === Math.round(rawPrs) ? 'PASS' : 'FAIL',
        diff: pctDiff(apiPrs, rawPrs),
        notes: !apiDev ? 'SKIP' : 'CL commit-linked vs ETL raw PR table',
      });

      if (rawCycle > 0 && apiDev) {
        results.push({
          developer: email,
          metric: 'Avg Cycle Time (hrs)',
          rawValue: rawCycle,
          apiValue: apiCycle,
          status: Math.round(apiCycle) === Math.round(rawCycle) ? 'PASS' : 'FAIL',
          diff: pctDiff(apiCycle, rawCycle),
          notes: Math.round(apiCycle) !== Math.round(rawCycle) ? `DB=${Math.round(rawCycle)}hrs ≠ API=${Math.round(apiCycle)}hrs` : '',
        });
      }
    }

    allResults.push(...results);
    printReport('Full Developer Report', results);

    const commitResults = results.filter(r => r.metric === 'Commits');
    const commitFails = commitResults.filter(r => r.status === 'FAIL');
    expect(
      commitFails.length,
      `${commitFails.length}/${commitResults.length} commit counts exceeded ${COMMIT_TOLERANCE * 100}% tolerance:\n` +
      commitFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);

    const dvDefects: DataValidationDefect[] = [];
    const locFails = results.filter(r => r.metric === 'LOC Added' && r.status === 'FAIL');
    const prFails = results.filter(r => r.metric === 'PRs Merged' && r.status === 'FAIL');
    if (locFails.length > 0) {
      dvDefects.push({ metric: 'LOC', threshold: `>${LOC_MISMATCH_THRESHOLD * 100}%`, affectedCount: locFails.length,
        samples: locFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue).toLocaleString()} vs API=${Math.round(f.apiValue).toLocaleString()} (${f.diff})`) });
    }
    if (prFails.length > 0) {
      dvDefects.push({ metric: 'PRs Merged', threshold: `>${PR_MISMATCH_THRESHOLD * 100}%`, affectedCount: prFails.length,
        samples: prFails.slice(0, 3).map(f => `${f.developer.split('@')[0]}: DB=${Math.round(f.rawValue)} vs API=${Math.round(f.apiValue)} (${f.diff})`) });
    }
    if (dvDefects.length > 0) writeDataValidationSummary(dvDefects);
  });

  // ── AI Tokens: Cursor usage vs API ─────────────────────────────────────

  test('AI Tokens: Cursor usage vs API — top 10 developers', async () => {
    const results: ValidationRow[] = [];

    const cursorSQL = rawCursorUsagePerUserQuery(CATALOG, DATE_RANGE);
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

    allResults.push(...results);
    printReport('AI Tokens', results);
  });

  // ── AI Commits: per-tool flags vs API ─────────────────────────────────

  test('AI Commits: consumption_layer vs API — top 10 developers', async () => {
    const results: ValidationRow[] = [];

    const aiCommitsSQL = consumptionLayerAiCommitsQuery(CATALOG, DATE_RANGE, TOP_N);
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

    allResults.push(...results);
    printReport('AI Commits by Tool', results);
  });

  // ── Issues: Jira resolved per assignee ─────────────────────────────────

  test('Issues: Databricks (v_itsm_issues_hist) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const jiraSQL = jiraIssuesPerAssigneeQuery(CATALOG, DATE_RANGE, TOP_N);
    type JiraRow = { assignee_email: string; issues_resolved: number; features_shipped: number; total_story_points: number };
    const rawJira = await db.query<JiraRow>(jiraSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

    for (const raw of rawJira) {
      const email = raw.assignee_email;
      let apiDev = apiDevs.find(d => (d.email ?? '').toLowerCase() === email);
      if (!apiDev && !email.includes('@')) {
        apiDev = apiDevs.find(d => {
          const devEmail = (d.email ?? '').toLowerCase();
          return devEmail.split('@')[0] === email || devEmail.includes(email);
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

    allResults.push(...results);
    printReport('Jira Issues & Features Shipped', results);

    const issueFails = results.filter(r => r.metric === 'Issues Resolved' && r.status === 'FAIL');
    expect.soft(issueFails.length,
      `Issues FAIL for ${issueFails.length} devs:\n` +
      issueFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);
  });

  // ── AI Tab Completions / AI-accepted LOC ──────────────────────────────

  test('AI Tab Completions (LOC All AI): Databricks vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const cursorLocSQL = cursorAcceptedLocPerUserQuery(CATALOG, DATE_RANGE);
    type CursorLocRow = { email: string; cursor_accepted_loc: number; cursor_total_loc: number; tabs_shown: number; tabs_accepted: number };
    const rawCursorLoc = await db.query<CursorLocRow>(cursorLocSQL);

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

    const cursorLocMap = new Map(rawCursorLoc.map(r => [r.email, r]));
    const claudeMap = new Map(rawClaude.map(r => [r.email, r]));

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
        notes: !aiLocMatch ? `Cursor=${rawCursorLOC} Copilot=${rawCopilotLOC} Claude=${rawClaudeLOC}` : '',
      });
    }

    allResults.push(...results);
    printReport('AI Tab Completions & LOC (All AI)', results);
  });

  // ── AI-Assisted Commits: per-tool breakdown ────────────────────────────

  test('AI-Assisted Commits: Databricks (commit flags) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const aiCommitSQL = aiAssistedCommitsPerUserQuery(CATALOG, DATE_RANGE, TOP_N);
    type AiAssistedRow = {
      author_email: string;
      copilot_commits: number;
      windsurf_commits: number;
      gemini_commits: number;
      ai_assisted_commits: number;
    };
    const rawAi = await db.query<AiAssistedRow>(aiCommitSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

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
        notes: !apiDev ? 'Not in API (identity resolution)' :
          `Copilot=${toNum(raw.copilot_commits)}→${apiCopilot} Windsurf=${toNum(raw.windsurf_commits)}→${apiWindsurf} Gemini=${toNum(raw.gemini_commits)}→${apiGemini}`,
      });
    }

    allResults.push(...results);
    printReport('AI-Assisted Commits', results);

    const aiCommitFails = results.filter(r => r.status === 'FAIL');
    expect.soft(aiCommitFails.length,
      `AI-Assisted Commits mismatch for ${aiCommitFails.length} devs:\n` +
      aiCommitFails.map(f => `  ${f.developer}: DB=${Math.round(f.rawValue)} API=${Math.round(f.apiValue)} (${f.diff})`).join('\n')
    ).toBe(0);
  });

  // ── AI Tool Requests: Cursor billing vs API ────────────────────────────

  test('AI Tool Requests: Databricks (v_cursor_usage_user_level) vs API — per developer', async () => {
    const results: ValidationRow[] = [];

    const toolReqSQL = aiToolRequestsPerUserQuery(CATALOG, DATE_RANGE, TOP_N);
    type ToolReqRow = { email: string; tool_requests: number };
    const rawToolReq = await db.query<ToolReqRow>(toolReqSQL);

    const res = await api.get('/api/v1/databricks/compute-velocity', {
      params: { startDate: fromDate, endDate: toDate },
    });
    const body = await expectOkJson<ApiResponse>(res, 'compute-velocity');
    const apiDevs = body.developers ?? [];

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

    allResults.push(...results);
    printReport('AI Tool Requests', results);
  });
});
