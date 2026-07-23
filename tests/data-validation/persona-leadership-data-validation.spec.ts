/**
 * Persona Leadership — Data Validation
 *
 * Validates the Leadership persona view data pipeline:
 *   Databricks raw → ETL → MongoDB → API (/dashboards/me + /databricks/leadership) → UI
 *
 * Metrics validated:
 *   KPI Strip:    Engineering Health, Capacity Utilization, Capitalization Rate, Risk Indicators
 *   Hero Charts:  Deployment Frequency (Merged PRs), Avg LTFC, MTTR, Utilization, Cap Rate
 *   Leadership ETL: Velocity, Quality, Throughput (Say-Do), AI Adoption/Acceptance
 *   AI Adoption:  AI Commits, Pipeline Automation, Innovation Index
 *
 * Flow:
 *   1. Login to environment, navigate to Persona Leadership (CxO), capture full-page screenshots
 *   2. Call /api/v1/dashboards/me (persona API) and /api/v1/databricks/leadership (ETL snapshot)
 *   3. Query Databricks raw tables for each metric
 *   4. Compare raw vs API values, generate HTML report
 *
 * Run:  npx playwright test tests/data-validation/persona-leadership-data-validation.spec.ts --trace=off
 */

import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createDatabricksClient, type DatabricksClient } from '../utils/databricks-sql-client';
import { createApiClientForCredentials, type ApiClient, expectOkJson } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig, buildVisualForgeEntryUrl } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import {
  deploymentFrequencyQuery,
  leadTimeForChangesQuery,
  changeFailureRateQuery,
  mttrFromJiraQuery,
  capitalizationRateQuery,
  sayDoRatioQuery,
  p0IncidentsQuery,
  aiAdoptionSummaryQuery,
  contributorCountQuery,
  type DateRange,
} from '../utils/leadership-raw-queries';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

const envConfig = resolveVisualForgeEnvConfig();
const { environment } = envConfig;

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
const DATE_RANGE: DateRange = { fromDate, toDate };

const CATALOG = process.env.DATABRICKS_CATALOG || 'opsera_test';
const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');

// ── Types ───────────────────────────────────────────────────────────────────

type ValidationRow = {
  category: string;
  metric: string;
  rawValue: number;
  apiValue: number;
  status: 'PASS' | 'FAIL' | 'DATA GAP' | 'CANNOT VALIDATE';
  diff: string;
  notes: string;
};

type DashboardMeMetric = {
  metricType: string;
  value: number | string;
  numericValue?: number;
  history?: Array<{ date: string; value: number }>;
  metadata?: Record<string, unknown>;
  _vfDemo?: boolean;
};

type DashboardMeResponse = {
  metrics: DashboardMeMetric[];
  widgets?: Array<{ metricType: string }>;
  metadata?: { lastUpdated?: string; persona?: string };
};

type LeadershipDimensionPair = { current: number; previous: number };
type LeadershipSayDo = LeadershipDimensionPair & { completedSP: number; totalSP: number };
type LeadershipMttr = LeadershipDimensionPair & { totalIncidents: number; resolvedIncidents: number };
type LeadershipCfr = LeadershipDimensionPair & { totalChanges: number; totalFailures: number };
type LeadershipAi = LeadershipDimensionPair & { totalAcceptances?: number; totalSuggestions?: number };

type LeadershipApiResponse = {
  velocity: {
    deploymentFrequency: LeadershipDimensionPair & { trend: Array<{ month: string; deployments: number }> };
    leadTimeForChanges: LeadershipDimensionPair & { trend: Array<{ month: string; avgLtfcMinutes: number }> };
  };
  quality: { changeFailureRate: LeadershipCfr; mttr: LeadershipMttr };
  throughput: { sayDoRatio: LeadershipSayDo; defectDensity: LeadershipDimensionPair & { totalCommits: number; defects: number } };
  aiAssistant: { adoptionRate: LeadershipAi; acceptanceRate: LeadershipAi };
  dateRange: { from: string; to: string };
  syncedAt: string;
} | { noData: true };

// ── Helpers ─────────────────────────────────────────────────────────────────

function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return parseFloat(v) || 0;
  return Number(v) || 0;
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

function getMetricValue(metrics: DashboardMeMetric[], type: string): number {
  const m = metrics.find(m => m.metricType === type);
  if (!m) return -1;
  if (typeof m.numericValue === 'number') return m.numericValue;
  if (typeof m.value === 'number') return m.value;
  return parseFloat(String(m.value)) || -1;
}

function printReport(title: string, results: ValidationRow[]) {
  console.log('\n' + '='.repeat(120));
  console.log(`PERSONA LEADERSHIP DATA VALIDATION — ${title}`);
  console.log(`Environment: ${environment.toUpperCase()} | Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
  console.log('='.repeat(120));

  for (const r of results) {
    const rawStr = r.rawValue >= 0 ? String(r.rawValue.toFixed(2)) : '-';
    const apiStr = r.apiValue >= 0 ? String(r.apiValue.toFixed(2)) : '-';
    console.log(
      `  [${r.category.padEnd(18)}] ${r.metric.padEnd(35)} ` +
      `Raw=${rawStr.padStart(12)}  API=${apiStr.padStart(12)}  ` +
      `${r.status.padStart(16)}  ${r.diff.padStart(10)}  ${r.notes}`
    );
  }

  const total = results.length;
  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cannotValidate = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const dataGap = results.filter(r => r.status === 'DATA GAP').length;
  console.log('\n' + '='.repeat(120));
  console.log(`SUMMARY: ${passed} PASS | ${failed} FAIL | ${cannotValidate} CANNOT VALIDATE | ${dataGap} DATA GAP  (total: ${total})`);
  console.log('='.repeat(120) + '\n');
}

function generateTimestampedReportName(): string {
  const ts = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  return `persona-leadership-data-validation-report-${ts}.html`;
}

// ── Report Generation ───────────────────────────────────────────────────────

function generateLeadershipReport(
  dashboardMe: DashboardMeResponse | null,
  leadershipData: LeadershipApiResponse | null,
  results: ValidationRow[],
  screenshots: string[],
) {
  ensureDirs();

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cannotValidate = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const dataGap = results.filter(r => r.status === 'DATA GAP').length;

  function statusBadge(status: string): string {
    const styles: Record<string, { bg: string; color: string }> = {
      'PASS': { bg: '#dcfce7', color: '#166534' },
      'FAIL': { bg: '#fee2e2', color: '#991b1b' },
      'DATA GAP': { bg: '#fef3c7', color: '#92400e' },
      'CANNOT VALIDATE': { bg: '#e0e7ff', color: '#3730a3' },
    };
    const s = styles[status] ?? { bg: '#f3f4f6', color: '#6b7280' };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${s.bg};color:${s.color}">${status}</span>`;
  }

  const dimensionRows = results.map(r => `
    <tr>
      <td style="padding:10px 14px;font-size:13px;font-weight:600">${r.category}</td>
      <td style="padding:10px 14px;font-size:13px">${r.metric}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.rawValue >= 0 ? r.rawValue.toFixed(2) : '—'}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.apiValue >= 0 ? r.apiValue.toFixed(2) : '—'}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right">${r.diff}</td>
      <td style="padding:10px 14px;font-size:13px">${statusBadge(r.status)}</td>
      <td style="padding:10px 14px;font-size:12px;color:#6b7280">${r.notes}</td>
    </tr>
  `).join('');

  const leadershipCards = leadershipData && !('noData' in leadershipData)
    ? `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:24px">
        ${[
          { label: 'Deploy Frequency', val: leadershipData.velocity.deploymentFrequency.current },
          { label: 'LTFC (min)', val: leadershipData.velocity.leadTimeForChanges.current },
          { label: 'CFR (%)', val: leadershipData.quality.changeFailureRate.current },
          { label: 'MTTR', val: leadershipData.quality.mttr.current },
          { label: 'Say-Do (%)', val: leadershipData.throughput.sayDoRatio.current },
          { label: 'AI Adoption', val: leadershipData.aiAssistant.adoptionRate.current },
          { label: 'AI Acceptance', val: leadershipData.aiAssistant.acceptanceRate.current },
          { label: 'Defect Density', val: leadershipData.throughput.defectDensity.current },
        ].map(c => `
          <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:16px;text-align:center">
            <div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">${c.label}</div>
            <div style="font-size:24px;font-weight:800;color:#4f46e5">${typeof c.val === 'number' ? c.val.toFixed(2) : '—'}</div>
          </div>
        `).join('')}
      </div>`
    : '<div style="padding:20px;text-align:center;color:#6b7280">Leadership ETL: no data available</div>';

  const dashboardMetricsList = dashboardMe?.metrics
    ? dashboardMe.metrics
        .filter(m => !m._vfDemo)
        .slice(0, 20)
        .map(m => `
          <tr>
            <td style="padding:8px 12px;font-size:13px">${m.metricType}</td>
            <td style="padding:8px 12px;font-size:13px;text-align:right;font-weight:700">${typeof m.value === 'number' ? m.value.toFixed(2) : String(m.value)}</td>
            <td style="padding:8px 12px;font-size:13px;text-align:right">${m.numericValue != null ? m.numericValue.toFixed(2) : '—'}</td>
            <td style="padding:8px 12px;font-size:13px;text-align:center">${m.history ? m.history.length : '—'}</td>
          </tr>
        `).join('')
    : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Persona Leadership Data Validation — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif; background:#f0f2f5; color:#1f2937; line-height:1.6; }
    .header { padding:32px 40px; color:#fff; background:linear-gradient(135deg,#0f766e,#14b8a6); }
    .header h1 { font-size:28px; margin-bottom:6px; }
    .header .sub { opacity:.85; font-size:14px; }
    main { max-width:1280px; margin:24px auto; padding:0 20px 60px; }
    .stats-strip { display:grid; grid-template-columns:repeat(5,1fr); gap:12px; margin-bottom:24px; }
    .stat { text-align:center; padding:16px; border-radius:10px; background:#fff; border:1px solid #e5e7eb; }
    .stat .num { font-size:28px; font-weight:800; }
    .stat .lbl { font-size:12px; color:#6b7280; margin-top:2px; }
    h2 { font-size:18px; margin:28px 0 14px; border-left:4px solid #0f766e; padding-left:12px; }
    table { width:100%; border-collapse:collapse; background:#fff; border-radius:12px; overflow:hidden; border:1px solid #e5e7eb; margin-bottom:20px; }
    th { background:#f9fafb; padding:10px 14px; text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; border-bottom:1px solid #e5e7eb; }
    td { border-bottom:1px solid #f3f4f6; }
    tr:last-child td { border-bottom:none; }
    .screenshot { max-width:100%; border:1px solid #e5e7eb; border-radius:8px; margin:8px 0; }
    .callout { padding:14px 18px; border-radius:10px; margin-bottom:16px; font-size:14px; line-height:1.7; }
    .callout.info { background:#f0fdfa; border:1px solid #99f6e4; color:#134e4a; }
    .legend { display:flex; gap:16px; flex-wrap:wrap; padding:14px 18px; border-radius:10px; background:#f8fafc; border:1px solid #e5e7eb; margin-bottom:20px; }
    .legend span { display:inline-flex; align-items:center; gap:6px; font-size:12px; }
    .footer { text-align:center; margin-top:40px; font-size:12px; color:#9ca3af; line-height:1.8; }
    @media(max-width:800px) { .stats-strip { grid-template-columns:repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>Persona Leadership — Data Validation Report</h1>
  <p class="sub">Module: Persona Views → Leadership (CxO) &nbsp;·&nbsp; Environment: ${environment.toUpperCase()} (${CATALOG})</p>
  <p class="sub">Date Range: ${fromDate} → ${toDate} &nbsp;·&nbsp; Report: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</header>
<main>
  <div class="stats-strip">
    <div class="stat"><div class="num" style="color:#1d4ed8">${results.length}</div><div class="lbl">Metrics Checked</div></div>
    <div class="stat"><div class="num" style="color:#166534">${passed}</div><div class="lbl">PASS</div></div>
    <div class="stat"><div class="num" style="color:#991b1b">${failed}</div><div class="lbl">FAIL</div></div>
    <div class="stat"><div class="num" style="color:#3730a3">${cannotValidate}</div><div class="lbl">CANNOT VALIDATE</div></div>
    <div class="stat"><div class="num" style="color:#92400e">${dataGap}</div><div class="lbl">DATA GAP</div></div>
  </div>

  <div class="legend">
    <span>${statusBadge('PASS')} Raw ≈ API (exact match)</span>
    <span>${statusBadge('FAIL')} Raw ≠ API (values diverge)</span>
    <span>${statusBadge('CANNOT VALIDATE')} API field not directly comparable to raw</span>
    <span>${statusBadge('DATA GAP')} Raw table missing or query returned no data</span>
  </div>

  <div class="callout info">
    <strong>Persona:</strong> Leadership (CxO) &nbsp;·&nbsp;
    <strong>API Endpoints:</strong> GET /api/v1/dashboards/me, GET /api/v1/databricks/leadership &nbsp;·&nbsp;
    <strong>Dashboard Metrics:</strong> ${dashboardMe?.metrics?.filter(m => !m._vfDemo).length ?? 0} returned &nbsp;·&nbsp;
    <strong>Leadership ETL:</strong> ${'noData' in (leadershipData ?? {}) ? 'No data' : (leadershipData as any)?.syncedAt ?? 'unknown'}
  </div>

  <h2>1. Leadership ETL Snapshot — Key Dimensions</h2>
  ${leadershipCards}

  <h2>2. Raw vs API Validation — All Metrics</h2>
  <table>
    <thead><tr><th>Category</th><th>Metric</th><th style="text-align:right">Databricks Raw</th><th style="text-align:right">API Value</th><th style="text-align:right">Diff</th><th>Status</th><th>Notes</th></tr></thead>
    <tbody>${dimensionRows}</tbody>
  </table>

  ${dashboardMetricsList ? `
  <h2>3. Dashboard /me API — All Returned Metrics</h2>
  <table>
    <thead><tr><th>metricType</th><th style="text-align:right">Value</th><th style="text-align:right">numericValue</th><th style="text-align:center">History Pts</th></tr></thead>
    <tbody>${dashboardMetricsList}</tbody>
  </table>
  ` : ''}

  ${screenshots.length > 0 ? `
  <h2>4. Dashboard Screenshots (Full Page — Scrolled)</h2>
  ${screenshots.map(s => `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p><img class="screenshot" src="${s}" alt="Persona Leadership">`).join('')}
  ` : ''}

  <div class="footer">
    Report generated by QA Data Validation Agent | Unified Insights Forge Automation<br>
    Validated against ${environment.toUpperCase()} environment | Databricks catalog: ${CATALOG}<br>
    ${passed} PASS | ${failed} FAIL | ${cannotValidate} CANNOT VALIDATE | ${dataGap} DATA GAP — ${results.length} metrics checked
  </div>
</main>
</body>
</html>`;

  const reportFile = path.join(REPORTS_DIR, generateTimestampedReportName());
  fs.writeFileSync(reportFile, html, 'utf8');
  console.log(`\n[Report] Written: ${reportFile}`);
  return reportFile;
}

// ── Tests ───────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[${environment.toUpperCase()}] Persona Leadership Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  let dashboardMe: DashboardMeResponse | null = null;
  let leadershipData: LeadershipApiResponse | null = null;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    db = await createDatabricksClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateLeadershipReport(dashboardMe, leadershipData, allResults, screenshotPaths);
    await db?.close();
    await api?.cleanup();
  });

  // ── Screenshot: Login & capture Leadership persona view ─────────────────

  test('Capture Leadership persona view — full-page scrolling screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();

      const { baseUrl, entryPath, email, password } = envConfig;
      console.log(`[Screenshot] Signing in to ${baseUrl}${entryPath}`);
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const personaUrl = `${baseUrl}${entryPath}/app/dashboard?persona=CxO`;
      console.log(`[Screenshot] Navigating to Leadership persona: ${personaUrl}`);
      await page.goto(personaUrl, { waitUntil: 'load', timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');

      const shot1 = path.join(SCREENSHOTS_DIR, `persona-leadership-fullpage-${ts}.png`);
      await captureFullPageByScrolling(page, shot1);
      screenshotPaths.push(shot1);
      console.log(`[Screenshot] Full-page captured: ${shot1}`);

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Fetch Dashboard /me API ─────────────────────────────────────────────

  test('Fetch Dashboard /me API (Leadership persona)', async () => {
    console.log('\n┌─── API ENDPOINT ──────────────────────────────────────────────────────────');
    console.log(`│ GET ${api.apiBaseUrl}/api/v1/dashboards/me`);
    console.log(`│ Params: { days: 90 } (consolidated Leadership sends empty persona)`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const res = await api.get('/api/v1/dashboards/me', { params: { days: '90' } });
    expect(res.status()).toBe(200);
    dashboardMe = await res.json() as DashboardMeResponse;

    const nonDemo = dashboardMe.metrics?.filter(m => !m._vfDemo) ?? [];
    console.log(`[API] Dashboard /me: ${nonDemo.length} metrics returned (${dashboardMe.metrics?.length ?? 0} total, demo filtered)`);
    for (const m of nonDemo.slice(0, 15)) {
      console.log(`  ${m.metricType}: value=${m.value}, numericValue=${m.numericValue ?? '—'}, history=${m.history?.length ?? 0}pts`);
    }

    expect(dashboardMe.metrics).toBeTruthy();
  });

  // ── Fetch Leadership ETL API ────────────────────────────────────────────

  test('Fetch Leadership ETL snapshot (/databricks/leadership)', async () => {
    console.log('\n┌─── API ENDPOINT ──────────────────────────────────────────────────────────');
    console.log(`│ GET ${api.apiBaseUrl}/api/v1/databricks/leadership`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const res = await api.get('/api/v1/databricks/leadership');
    if (res.status() === 200) {
      leadershipData = await res.json() as LeadershipApiResponse;
      if ('noData' in leadershipData) {
        console.log('[API] Leadership ETL: noData response');
      } else {
        console.log(`[API] Leadership ETL snapshot received:`);
        console.log(`  Synced at: ${leadershipData.syncedAt}`);
        console.log(`  Date range: ${leadershipData.dateRange.from} → ${leadershipData.dateRange.to}`);
        console.log(`  Deployment Frequency: ${leadershipData.velocity.deploymentFrequency.current}`);
        console.log(`  LTFC: ${leadershipData.velocity.leadTimeForChanges.current} min`);
        console.log(`  CFR: ${leadershipData.quality.changeFailureRate.current}%`);
        console.log(`  MTTR: ${leadershipData.quality.mttr.current}`);
        console.log(`  Say-Do: ${leadershipData.throughput.sayDoRatio.current}%`);
        console.log(`  AI Adoption: ${leadershipData.aiAssistant.adoptionRate.current}`);
        console.log(`  AI Acceptance: ${leadershipData.aiAssistant.acceptanceRate.current}`);
      }
    } else {
      console.log(`[API] Leadership ETL: HTTP ${res.status()} — may not be available`);
    }
  });

  // ── Deployment Frequency ────────────────────────────────────────────────

  test('Deployment Frequency: Databricks (merged PRs) vs API', async () => {
    const sql = deploymentFrequencyQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Deployment Frequency ────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rows = await db.query<{ total_merged_prs: number; active_days: number; prs_per_day: number }>(sql);
    const rawMergedPrs = rows.length > 0 ? toNum(rows[0].total_merged_prs) : -1;
    const rawPrsPerDay = rows.length > 0 ? toNum(rows[0].prs_per_day) : -1;

    const apiMergedPrs = getMetricValue(dashboardMe?.metrics ?? [], 'merged_prs');
    const leadershipDeployFreq = leadershipData && !('noData' in leadershipData)
      ? leadershipData.velocity.deploymentFrequency.current : -1;

    console.log(`  Raw merged PRs: ${rawMergedPrs}, PRs/day: ${rawPrsPerDay}`);
    console.log(`  API merged_prs: ${apiMergedPrs}`);
    console.log(`  Leadership ETL deploy freq: ${leadershipDeployFreq}`);

    allResults.push({
      category: 'Velocity',
      metric: 'Merged PRs (total)',
      rawValue: rawMergedPrs,
      apiValue: apiMergedPrs,
      status: rawMergedPrs < 0 || apiMergedPrs < 0 ? 'DATA GAP' : Math.round(rawMergedPrs) === Math.round(apiMergedPrs) ? 'PASS' : 'FAIL',
      diff: rawMergedPrs >= 0 && apiMergedPrs >= 0 ? pctDiff(apiMergedPrs, rawMergedPrs) : 'N/A',
      notes: 'From /dashboards/me metricType=merged_prs',
    });

    allResults.push({
      category: 'Velocity',
      metric: 'Deploy Frequency (ETL)',
      rawValue: rawMergedPrs,
      apiValue: leadershipDeployFreq,
      status: leadershipDeployFreq < 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: leadershipDeployFreq >= 0 && rawMergedPrs >= 0 ? pctDiff(leadershipDeployFreq, rawMergedPrs) : 'N/A',
      notes: 'Leadership ETL uses KPI UUID; raw shows total count. Different aggregation.',
    });

    printReport('Deployment Frequency', allResults.filter(r => r.category === 'Velocity'));
  });

  // ── Lead Time for Changes ───────────────────────────────────────────────

  test('Lead Time for Changes (LTFC): Databricks vs API', async () => {
    const sql = leadTimeForChangesQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — LTFC ─────────────────────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rows = await db.query<{ total_prs: number; avg_ltfc_hours: number; median_ltfc_hours: number }>(sql);
    const rawAvgLtfc = rows.length > 0 ? toNum(rows[0].avg_ltfc_hours) : -1;
    const rawMedianLtfc = rows.length > 0 ? toNum(rows[0].median_ltfc_hours) : -1;

    const apiStCycleTime = getMetricValue(dashboardMe?.metrics ?? [], 'story_cycle_time');
    const leadershipLtfc = leadershipData && !('noData' in leadershipData)
      ? leadershipData.velocity.leadTimeForChanges.current : -1;

    console.log(`  Raw avg LTFC: ${rawAvgLtfc.toFixed(2)}h, median: ${rawMedianLtfc.toFixed(2)}h`);
    console.log(`  API story_cycle_time: ${apiStCycleTime}`);
    console.log(`  Leadership ETL LTFC: ${leadershipLtfc} (minutes)`);

    allResults.push({
      category: 'LTFC',
      metric: 'Avg PR Lead Time (hours)',
      rawValue: rawAvgLtfc,
      apiValue: apiStCycleTime,
      status: rawAvgLtfc < 0 || apiStCycleTime < 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: rawAvgLtfc >= 0 && apiStCycleTime >= 0 ? pctDiff(apiStCycleTime, rawAvgLtfc) : 'N/A',
      notes: 'API story_cycle_time may use Jira cycle time, not PR LTFC',
    });

    allResults.push({
      category: 'LTFC',
      metric: 'Leadership ETL LTFC (min)',
      rawValue: rawAvgLtfc >= 0 ? rawAvgLtfc * 60 : -1,
      apiValue: leadershipLtfc,
      status: leadershipLtfc < 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: leadershipLtfc >= 0 && rawAvgLtfc >= 0 ? pctDiff(leadershipLtfc, rawAvgLtfc * 60) : 'N/A',
      notes: 'ETL aggregates via KPI UUID; raw is direct PR table average',
    });
  });

  // ── Change Failure Rate ─────────────────────────────────────────────────

  test('Change Failure Rate: Databricks (GHA) vs Leadership ETL', async () => {
    const sql = changeFailureRateQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Change Failure Rate ─────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawCfr = -1;
    let rawTotal = 0;
    try {
      const rows = await db.query<{ total_runs: number; failed_runs: number; failure_rate_pct: number }>(sql);
      rawCfr = rows.length > 0 ? toNum(rows[0].failure_rate_pct) : -1;
      rawTotal = rows.length > 0 ? toNum(rows[0].total_runs) : 0;
    } catch (e) {
      console.log(`  [DATA GAP] GHA runs table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const leadershipCfr = leadershipData && !('noData' in leadershipData)
      ? leadershipData.quality.changeFailureRate.current : -1;

    allResults.push({
      category: 'Quality',
      metric: 'Change Failure Rate (%)',
      rawValue: rawCfr,
      apiValue: leadershipCfr,
      status: rawCfr < 0 || leadershipCfr < 0 ? 'DATA GAP' : Math.round(rawCfr) === Math.round(leadershipCfr) ? 'PASS' : 'FAIL',
      diff: rawCfr >= 0 && leadershipCfr >= 0 ? pctDiff(leadershipCfr, rawCfr) : 'N/A',
      notes: `${rawTotal} GHA runs. Leadership ETL uses KPI UUID-based aggregation.`,
    });
  });

  // ── MTTR ────────────────────────────────────────────────────────────────

  test('MTTR: Databricks (Jira bugs) vs API', async () => {
    const sql = mttrFromJiraQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — MTTR ─────────────────────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawMttrHrs = -1;
    let rawBugCount = 0;
    try {
      const rows = await db.query<{ total_bugs: number; resolved_bugs: number; avg_resolution_hours: number }>(sql);
      rawMttrHrs = rows.length > 0 ? toNum(rows[0].avg_resolution_hours) : -1;
      rawBugCount = rows.length > 0 ? toNum(rows[0].total_bugs) : 0;
    } catch (e) {
      console.log(`  [DATA GAP] ITSM table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const apiMttr = getMetricValue(dashboardMe?.metrics ?? [], 'mttr_hours');
    const leadershipMttr = leadershipData && !('noData' in leadershipData)
      ? leadershipData.quality.mttr.current : -1;

    allResults.push({
      category: 'Quality',
      metric: 'MTTR (avg resolution hours)',
      rawValue: rawMttrHrs,
      apiValue: apiMttr >= 0 ? apiMttr : leadershipMttr,
      status: rawMttrHrs < 0 ? 'DATA GAP' : apiMttr >= 0 ? (Math.round(rawMttrHrs) === Math.round(apiMttr) ? 'PASS' : 'FAIL') : 'CANNOT VALIDATE',
      diff: rawMttrHrs >= 0 && apiMttr >= 0 ? pctDiff(apiMttr, rawMttrHrs) : 'N/A',
      notes: `${rawBugCount} bugs/incidents from Jira. UI note: "Connect PagerDuty for true incident MTTR".`,
    });
  });

  // ── Capitalization Rate ─────────────────────────────────────────────────

  test('Capitalization Rate: Databricks (Jira) vs API', async () => {
    const sql = capitalizationRateQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Capitalization Rate ─────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawCapRate = -1;
    let rawTotalIssues = 0;
    try {
      const rows = await db.query<{ total_issues: number; capitalizable_issues: number; capitalization_rate_pct: number }>(sql);
      rawCapRate = rows.length > 0 ? toNum(rows[0].capitalization_rate_pct) : -1;
      rawTotalIssues = rows.length > 0 ? toNum(rows[0].total_issues) : 0;
    } catch (e) {
      console.log(`  [DATA GAP] Jira ITSM table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const apiCapRate = getMetricValue(dashboardMe?.metrics ?? [], 'capitalization_rate');

    allResults.push({
      category: 'KPI Strip',
      metric: 'Capitalization Rate (%)',
      rawValue: rawCapRate,
      apiValue: apiCapRate,
      status: rawCapRate < 0 || apiCapRate < 0 ? 'DATA GAP' : Math.round(rawCapRate) === Math.round(apiCapRate) ? 'PASS' : 'FAIL',
      diff: rawCapRate >= 0 && apiCapRate >= 0 ? pctDiff(apiCapRate, rawCapRate) : 'N/A',
      notes: `${rawTotalIssues} total Jira issues. Capitalizable = Story/Feature/Epic/Task/Sub-task.`,
    });
  });

  // ── Say-Do Ratio ────────────────────────────────────────────────────────

  test('Say-Do Ratio: Databricks (sprints) vs Leadership ETL', async () => {
    const sql = sayDoRatioQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Say-Do Ratio ────────────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawSayDo = -1;
    let rawSprints = 0;
    try {
      const rows = await db.query<{ sprints_tracked: number; total_committed_sp: number; total_completed_sp: number; say_do_ratio_pct: number }>(sql);
      rawSayDo = rows.length > 0 ? toNum(rows[0].say_do_ratio_pct) : -1;
      rawSprints = rows.length > 0 ? toNum(rows[0].sprints_tracked) : 0;
    } catch (e) {
      console.log(`  [DATA GAP] Sprint data not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const leadershipSayDo = leadershipData && !('noData' in leadershipData)
      ? leadershipData.throughput.sayDoRatio.current : -1;

    allResults.push({
      category: 'Throughput',
      metric: 'Say-Do Ratio (%)',
      rawValue: rawSayDo,
      apiValue: leadershipSayDo,
      status: rawSayDo < 0 || leadershipSayDo < 0 ? 'DATA GAP' : Math.round(rawSayDo) === Math.round(leadershipSayDo) ? 'PASS' : 'FAIL',
      diff: rawSayDo >= 0 && leadershipSayDo >= 0 ? pctDiff(leadershipSayDo, rawSayDo) : 'N/A',
      notes: `${rawSprints} sprints tracked. Leadership ETL uses KPI UUID aggregation.`,
    });
  });

  // ── P0 Incidents ────────────────────────────────────────────────────────

  test('Risk Indicators (P0 Incidents): Databricks vs API', async () => {
    const sql = p0IncidentsQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — P0 Incidents ────────────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawP0 = -1;
    try {
      const rows = await db.query<{ p0_incident_count: number }>(sql);
      rawP0 = rows.length > 0 ? toNum(rows[0].p0_incident_count) : -1;
    } catch (e) {
      console.log(`  [DATA GAP] ITSM table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const apiP0 = Math.max(
      getMetricValue(dashboardMe?.metrics ?? [], 'p0_incidents_itsm'),
      getMetricValue(dashboardMe?.metrics ?? [], 'p0_incident_count'),
      getMetricValue(dashboardMe?.metrics ?? [], 'p0_incidents_mtd'),
    );

    allResults.push({
      category: 'KPI Strip',
      metric: 'P0 / Critical Incidents',
      rawValue: rawP0,
      apiValue: apiP0,
      status: rawP0 < 0 || apiP0 < 0 ? 'DATA GAP' : Math.round(rawP0) === Math.round(apiP0) ? 'PASS' : 'FAIL',
      diff: rawP0 >= 0 && apiP0 >= 0 ? pctDiff(apiP0, rawP0) : 'N/A',
      notes: 'API tries p0_incidents_itsm, p0_incident_count, p0_incidents_mtd (first with data)',
    });
  });

  // ── AI Adoption / Acceptance ────────────────────────────────────────────

  test('AI Adoption: Databricks vs Leadership ETL', async () => {
    const sql = aiAdoptionSummaryQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — AI Adoption Summary ─────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    let rawTotalAccepted = 0;
    let rawTotalSuggested = 0;
    let rawActiveUsers = 0;
    try {
      const rows = await db.query<{ tool: string; total_accepted: number; total_suggested: number; active_users: number; acceptance_rate_pct: number }>(sql);
      for (const r of rows) {
        rawTotalAccepted += toNum(r.total_accepted);
        rawTotalSuggested += toNum(r.total_suggested);
        rawActiveUsers += toNum(r.active_users);
        console.log(`  ${r.tool}: accepted=${toNum(r.total_accepted).toLocaleString()}, suggested=${toNum(r.total_suggested).toLocaleString()}, users=${toNum(r.active_users)}, rate=${toNum(r.acceptance_rate_pct).toFixed(1)}%`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] AI metrics table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const rawAcceptanceRate = rawTotalSuggested > 0 ? (rawTotalAccepted / rawTotalSuggested * 100) : -1;

    const leadershipAiAdoption = leadershipData && !('noData' in leadershipData)
      ? leadershipData.aiAssistant.adoptionRate.current : -1;
    const leadershipAiAcceptance = leadershipData && !('noData' in leadershipData)
      ? leadershipData.aiAssistant.acceptanceRate.current : -1;

    allResults.push({
      category: 'AI Adoption',
      metric: 'AI Acceptance Rate (%)',
      rawValue: rawAcceptanceRate,
      apiValue: leadershipAiAcceptance,
      status: rawAcceptanceRate < 0 || leadershipAiAcceptance < 0 ? 'DATA GAP' : Math.round(rawAcceptanceRate) === Math.round(leadershipAiAcceptance) ? 'PASS' : 'FAIL',
      diff: rawAcceptanceRate >= 0 && leadershipAiAcceptance >= 0 ? pctDiff(leadershipAiAcceptance, rawAcceptanceRate) : 'N/A',
      notes: `Raw: ${rawTotalAccepted.toLocaleString()} accepted / ${rawTotalSuggested.toLocaleString()} suggested across ${rawActiveUsers} users`,
    });

    allResults.push({
      category: 'AI Adoption',
      metric: 'AI Adoption Rate (ETL)',
      rawValue: -1,
      apiValue: leadershipAiAdoption,
      status: leadershipAiAdoption < 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'ETL adoption rate uses KPI UUID; raw doesn\'t have a direct equivalent',
    });
  });

  // ── Contributor Count ───────────────────────────────────────────────────

  test('Contributor Count: Databricks vs API', async () => {
    const sql = contributorCountQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Contributor Count ────────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rows = await db.query<{ unique_pr_authors: number; total_prs: number }>(sql);
    const rawContributors = rows.length > 0 ? toNum(rows[0].unique_pr_authors) : -1;

    console.log(`  Raw unique PR authors: ${rawContributors}`);

    allResults.push({
      category: 'General',
      metric: 'Unique Contributors (PR authors)',
      rawValue: rawContributors,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'API contributor count comes from /workItems/contributors; not directly in /dashboards/me',
    });
  });

  // ── Final Summary ─────────────────────────────────────────────────────────

  test('Final Summary', async () => {
    printReport('ALL METRICS', allResults);

    const failed = allResults.filter(r => r.status === 'FAIL').length;
    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
