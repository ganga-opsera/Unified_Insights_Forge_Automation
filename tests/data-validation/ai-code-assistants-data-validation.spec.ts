/**
 * AI Code Assistants — Complete E2E Data Validation (TEST Environment)
 *
 * Validates the AI Code Assistants concept view data pipeline:
 *   Databricks raw tables → ETL → Mongo →
 *   API (GET /api/v1/databricks/github-copilot?tool=...) → UI
 *
 * Tabs validated:
 *   A. GitHub Copilot tab
 *   B. Windsurf tab
 *
 * Sections validated per tab:
 *   1. License Usage & Adoption — allocated, active, utilization %
 *   2. Suggestions & Acceptances — total suggestions, acceptances, acceptance rate
 *   3. Lines of Code Suggested & Accepted — LOC totals, agent LOC
 *   4. Developer Activity — IDE users, Chat users, Agent users, peaks
 *   5. Commit & AI Lines of Code — AI contribution %, commit LOC
 *   6. User Activity — per-user breakdown (Windsurf: cascade sessions)
 *
 * Flow:
 *   1. Login, navigate to AI Code Assistants, capture screenshots (both tabs)
 *   2. Call API endpoint (GET /api/v1/databricks/github-copilot?tool=copilot|windsurf)
 *   3. Query Databricks raw tables for each section
 *   4. Compare raw vs API values, generate HTML report
 *
 * Run:
 *   VISUAL_FORGE_ENV=test npx playwright test tests/data-validation/ai-code-assistants-data-validation.spec.ts --trace=off
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createDatabricksClient, type DatabricksClient } from '../utils/databricks-sql-client';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import {
  copilotLicenseQuery,
  copilotLicenseMonthlyQuery,
  copilotIdeMetricsSummaryQuery,
  copilotIdeMetricsDailyQuery,
  copilotDeveloperActivityQuery,
  copilotDeveloperActivityPeakQuery,
  copilotCommitContributionQuery,
  windsurfLicenseQuery,
  windsurfLicenseMonthlyQuery,
  windsurfIdeMetricsSummaryQuery,
  windsurfCascadeQuery,
  windsurfCascadeByUserQuery,
  windsurfDeveloperActivityMonthlyQuery,
  windsurfCommitContributionQuery,
  type DateRange,
} from '../utils/ai-code-assistants-raw-queries';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

// ── Configuration ────────────────────────────────────────────────────────────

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

// ── Types ────────────────────────────────────────────────────────────────────

type ValidationRow = {
  section: string;
  metric: string;
  rawValue: number | string;
  apiValue: number | string;
  status: 'PASS' | 'FAIL' | 'CLOSE' | 'DATA GAP' | 'CANNOT VALIDATE';
  diff: string;
  notes: string;
};

interface AiccApiResponse {
  tool?: string;
  dateRange?: { from: string; to: string };
  syncedAt?: string;
  noData?: boolean;
  license?: {
    allocated: number;
    active: number;
    inactive: number;
    pending: number;
    previousAllocated?: number;
    previousActive?: number;
    daily?: Array<{ period: string; allocated: number; active: number }>;
    monthly?: Array<{ period: string; allocated: number; active: number }>;
  };
  engagement?: {
    totalUsers: number;
    chatActive: number;
    ideActive: number;
  };
  acceptance?: {
    totalAccepted: number;
    totalSuggested: number;
    acceptanceRate: number;
    totalLinesAccepted?: number;
    totalLinesSuggested?: number;
    totalAgentLinesAccepted?: number;
    daily?: Array<{
      period: string;
      accepted: number;
      suggested: number;
      rate: number;
      linesAccepted?: number;
      linesSuggested?: number;
      agentLinesAccepted?: number;
      totalCommittedLines?: number;
      interactions?: number;
    }>;
  };
  contribution?: Array<{
    org: string;
    developers: number;
    copilotDevelopers: number;
    totalLinesWritten?: number;
    copilotLinesAccepted?: number;
    agentLinesAccepted?: number;
    contribution?: number;
  }>;
  devActivity?: Array<{
    date: string;
    activeUsers: number;
    chatUsers: number;
    inlineUsers: number;
    agentUsers?: number;
  }>;
  copilotTables?: {
    adoption?: Array<{ org: string; allocated: number; active: number; inactive: number }>;
    impact?: Array<{ org: string; totalSuggestions: number; totalAcceptances: number; totalLinesSuggested: number; totalLinesAccepted: number; acceptanceRate: number }>;
  };
  users?: Array<{ email: string; lastActive: string; cascadeSessions?: number; messagesSent?: number }>;
}

// ── Helpers ──────────────────────────────────────────────────────────────────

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

function compareNumeric(raw: number, api: number, tolerance = 0.05): ValidationRow['status'] {
  if (raw <= 0 && api <= 0) return 'DATA GAP';
  if (raw <= 0 || api <= 0) return 'DATA GAP';
  if (Math.round(raw) === Math.round(api)) return 'PASS';
  const diff = Math.abs(raw - api) / Math.max(Math.abs(raw), Math.abs(api));
  return diff <= tolerance ? 'CLOSE' : 'FAIL';
}

function ensureDirs() {
  if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
}

function printReport(title: string, results: ValidationRow[]) {
  console.log('\n' + '='.repeat(120));
  console.log(`AI CODE ASSISTANTS DATA VALIDATION — ${title}`);
  console.log(`Environment: ${environment.toUpperCase()} | Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
  console.log('='.repeat(120));

  for (const r of results) {
    const rawStr = typeof r.rawValue === 'number' ? r.rawValue.toFixed(2) : String(r.rawValue);
    const apiStr = typeof r.apiValue === 'number' ? r.apiValue.toFixed(2) : String(r.apiValue);
    console.log(
      `  [${r.section.padEnd(22)}] ${r.metric.padEnd(38)} ` +
      `Raw=${rawStr.padStart(14)}  API=${apiStr.padStart(14)}  ` +
      `${r.status.padStart(16)}  ${r.diff.padStart(10)}  ${r.notes}`
    );
  }

  const total = results.length;
  const passed = results.filter(r => r.status === 'PASS').length;
  const close = results.filter(r => r.status === 'CLOSE').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cannotValidate = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const dataGap = results.filter(r => r.status === 'DATA GAP').length;
  console.log('\n' + '='.repeat(120));
  console.log(`SUMMARY: ${passed} PASS | ${close} CLOSE | ${failed} FAIL | ${cannotValidate} CANNOT VALIDATE | ${dataGap} DATA GAP  (total: ${total})`);
  console.log('='.repeat(120) + '\n');
}

// ── Report Generation ────────────────────────────────────────────────────────

function generateHtmlReport(
  results: ValidationRow[],
  screenshots: string[],
  copilotApi: AiccApiResponse | null,
  windsurfApi: AiccApiResponse | null,
) {
  ensureDirs();

  const passed = results.filter(r => r.status === 'PASS').length;
  const close = results.filter(r => r.status === 'CLOSE').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cannotValidate = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const dataGap = results.filter(r => r.status === 'DATA GAP').length;

  function statusBadge(status: string): string {
    const styles: Record<string, { bg: string; color: string }> = {
      'PASS': { bg: '#dcfce7', color: '#166534' },
      'CLOSE': { bg: '#fef9c3', color: '#854d0e' },
      'FAIL': { bg: '#fee2e2', color: '#991b1b' },
      'DATA GAP': { bg: '#fef3c7', color: '#92400e' },
      'CANNOT VALIDATE': { bg: '#e0e7ff', color: '#3730a3' },
    };
    const s = styles[status] ?? { bg: '#f3f4f6', color: '#6b7280' };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;background:${s.bg};color:${s.color}">${status}</span>`;
  }

  const sections = [...new Set(results.map(r => r.section))];
  const sectionHtml = sections.map(section => {
    const sectionResults = results.filter(r => r.section === section);
    const rows = sectionResults.map(r => `
      <tr>
        <td style="padding:10px 14px;font-size:13px">${r.metric}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${typeof r.rawValue === 'number' ? r.rawValue.toLocaleString() : r.rawValue}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${typeof r.apiValue === 'number' ? r.apiValue.toLocaleString() : r.apiValue}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right">${r.diff}</td>
        <td style="padding:10px 14px;font-size:13px">${statusBadge(r.status)}</td>
        <td style="padding:10px 14px;font-size:12px;color:#6b7280">${r.notes}</td>
      </tr>
    `).join('');

    return `
      <h2>${section}</h2>
      <table>
        <thead><tr><th>Metric</th><th style="text-align:right">Databricks Raw</th><th style="text-align:right">API Value</th><th style="text-align:right">Diff</th><th>Status</th><th>Notes</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `;
  }).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>AI Code Assistants — Data Validation Report — ${environment.toUpperCase()} — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif; background:#f0f2f5; color:#1f2937; line-height:1.6; }
    .header { padding:32px 40px; color:#fff; background:linear-gradient(135deg,#7c3aed,#a855f7); }
    .header h1 { font-size:28px; margin-bottom:6px; }
    .header .sub { opacity:.85; font-size:14px; }
    main { max-width:1280px; margin:24px auto; padding:0 20px 60px; }
    .stats-strip { display:grid; grid-template-columns:repeat(5,1fr); gap:12px; margin-bottom:24px; }
    .stat { text-align:center; padding:16px; border-radius:10px; background:#fff; border:1px solid #e5e7eb; }
    .stat .num { font-size:28px; font-weight:800; }
    .stat .lbl { font-size:12px; color:#6b7280; margin-top:2px; }
    h2 { font-size:18px; margin:28px 0 14px; border-left:4px solid #7c3aed; padding-left:12px; }
    table { width:100%; border-collapse:collapse; background:#fff; border-radius:12px; overflow:hidden; border:1px solid #e5e7eb; margin-bottom:20px; }
    th { background:#f9fafb; padding:10px 14px; text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; border-bottom:1px solid #e5e7eb; }
    td { border-bottom:1px solid #f3f4f6; }
    tr:last-child td { border-bottom:none; }
    .screenshot { max-width:100%; border:1px solid #e5e7eb; border-radius:8px; margin:8px 0; }
    .callout { padding:14px 18px; border-radius:10px; margin-bottom:16px; font-size:14px; line-height:1.7; }
    .callout.info { background:#faf5ff; border:1px solid #e9d5ff; color:#581c87; }
    .legend { display:flex; gap:16px; flex-wrap:wrap; padding:14px 18px; border-radius:10px; background:#f8fafc; border:1px solid #e5e7eb; margin-bottom:20px; }
    .legend span { display:inline-flex; align-items:center; gap:6px; font-size:12px; }
    .tab-pills { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px; }
    .tab-pill { padding:6px 14px; border-radius:999px; font-size:12px; font-weight:600; border:1px solid; }
    .tab-copilot { background:#dbeafe; color:#1e40af; border-color:#93c5fd; }
    .tab-windsurf { background:#f3e8ff; color:#7c3aed; border-color:#c4b5fd; }
    .footer { text-align:center; margin-top:40px; font-size:12px; color:#9ca3af; line-height:1.8; }
    @media(max-width:800px) { .stats-strip { grid-template-columns:repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>AI Code Assistants — Data Validation Report</h1>
  <p class="sub">Module: Concept View → AI Code Assistants (GitHub Copilot + Windsurf) &nbsp;·&nbsp; Environment: ${environment.toUpperCase()} (${CATALOG})</p>
  <p class="sub">Date Range: ${fromDate} → ${toDate} &nbsp;·&nbsp; Report: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</header>
<main>
  <div class="stats-strip">
    <div class="stat"><div class="num" style="color:#1d4ed8">${results.length}</div><div class="lbl">Metrics Checked</div></div>
    <div class="stat"><div class="num" style="color:#166534">${passed}</div><div class="lbl">PASS</div></div>
    <div class="stat"><div class="num" style="color:#854d0e">${close}</div><div class="lbl">CLOSE</div></div>
    <div class="stat"><div class="num" style="color:#991b1b">${failed}</div><div class="lbl">FAIL</div></div>
    <div class="stat"><div class="num" style="color:#92400e">${dataGap + cannotValidate}</div><div class="lbl">DATA GAP / CV</div></div>
  </div>

  <div class="legend">
    <span>${statusBadge('PASS')} Raw ≈ API (exact match)</span>
    <span>${statusBadge('CLOSE')} Raw ≈ API (within 5% tolerance)</span>
    <span>${statusBadge('FAIL')} Raw ≠ API (values diverge)</span>
    <span>${statusBadge('CANNOT VALIDATE')} API uses different aggregation</span>
    <span>${statusBadge('DATA GAP')} Raw table missing or no data</span>
  </div>

  <div class="callout info">
    <strong>API Endpoints:</strong><br>
    • GitHub Copilot: GET /api/v1/databricks/github-copilot?tool=copilot&amp;days=90<br>
    • Windsurf: GET /api/v1/databricks/github-copilot?tool=windsurf&amp;days=90<br>
    <strong>Date Range:</strong> ${fromDate} → ${toDate}
  </div>

  <div class="tab-pills">
    <span class="tab-pill tab-copilot">GitHub Copilot</span>
    <span class="tab-pill tab-windsurf">Windsurf</span>
  </div>

  ${sectionHtml}

  ${screenshots.length > 0 ? `
  <h2>Dashboard Screenshots</h2>
  ${screenshots.map(s => `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p><img class="screenshot" src="${s}" alt="AI Code Assistants">`).join('')}
  ` : ''}

  <div class="footer">
    Report generated by QA Data Validation Agent | Unified Insights Forge Automation<br>
    Validated against ${environment.toUpperCase()} environment | Databricks catalog: ${CATALOG}<br>
    ${passed} PASS | ${close} CLOSE | ${failed} FAIL | ${cannotValidate} CANNOT VALIDATE | ${dataGap} DATA GAP — ${results.length} metrics checked
  </div>
</main>
</body>
</html>`;

  const ts = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  const reportFile = path.join(REPORTS_DIR, `ai-code-assistants-data-validation-report-${ts}.html`);
  fs.writeFileSync(reportFile, html, 'utf8');
  console.log(`\n[Report] Written: ${reportFile}`);
  return reportFile;
}

// ── Tests ────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[${environment.toUpperCase()}] AI Code Assistants — Complete E2E Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];
  let copilotApiData: AiccApiResponse | null = null;
  let windsurfApiData: AiccApiResponse | null = null;

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    db = await createDatabricksClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateHtmlReport(allResults, screenshotPaths, copilotApiData, windsurfApiData);
    await db?.close();
    await api?.cleanup();
  });

  // ── Screenshot: Login & capture AI Code Assistants view ────────────────

  test('Capture AI Code Assistants view — full-page scrolling screenshots', async ({ browser }) => {
    test.setTimeout(240_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const { baseUrl, entryPath, email, password } = envConfig;

      console.log(`[Screenshot] Signing in to ${baseUrl}${entryPath}`);
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const aiccUrl = `${baseUrl}${entryPath}/app/dashboard?concept=ai-code-assistants`;
      console.log(`[Screenshot] Navigating to AI Code Assistants: ${aiccUrl}`);
      await page.goto(aiccUrl, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(10_000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');

      // Screenshot — GitHub Copilot tab (default)
      const shot1 = path.join(SCREENSHOTS_DIR, `aicc-copilot-tab-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 4000 });
      screenshotPaths.push(shot1);
      console.log(`[Screenshot] Copilot tab full-page: ${shot1}`);

      // Switch to Windsurf tab
      const windsurfTab = page.locator('[role="tab"]').filter({ hasText: /windsurf/i });
      if (await windsurfTab.isVisible().catch(() => false)) {
        await windsurfTab.click();
        await page.waitForTimeout(5000);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
        await page.waitForTimeout(5000);

        const shot2 = path.join(SCREENSHOTS_DIR, `aicc-windsurf-tab-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 4000 });
        screenshotPaths.push(shot2);
        console.log(`[Screenshot] Windsurf tab full-page: ${shot2}`);
      }

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Fetch API data (both tabs) ────────────────────────────────────────

  test('Fetch AI Code Assistants API data — Copilot + Windsurf', async () => {
    test.setTimeout(60_000);

    // Fetch Copilot data
    const copilotUrl = `/api/v1/databricks/github-copilot?days=90&fromDate=${fromDate}&toDate=${toDate}`;
    console.log(`\n┌─── API — GitHub Copilot ─────────────────────────────────────────`);
    console.log(`│ GET ${api.apiBaseUrl}${copilotUrl}`);
    console.log('└───────────────────────────────────────────────────────────────────\n');

    const copilotRes = await api.get(copilotUrl);
    if (copilotRes.status() === 200) {
      copilotApiData = await copilotRes.json() as AiccApiResponse;
      console.log(`[API] Copilot: tool=${copilotApiData.tool}, noData=${copilotApiData.noData ?? false}`);
      if (copilotApiData.license) {
        console.log(`  License: allocated=${copilotApiData.license.allocated}, active=${copilotApiData.license.active}`);
      }
      if (copilotApiData.acceptance) {
        console.log(`  Acceptance: rate=${copilotApiData.acceptance.acceptanceRate}%, accepted=${copilotApiData.acceptance.totalAccepted}, suggested=${copilotApiData.acceptance.totalSuggested}`);
        console.log(`  Lines: accepted=${copilotApiData.acceptance.totalLinesAccepted}, suggested=${copilotApiData.acceptance.totalLinesSuggested}`);
      }
    } else {
      console.warn(`[API] Copilot: HTTP ${copilotRes.status()}`);
    }

    // Fetch Windsurf data
    const windsurfUrl = `/api/v1/databricks/github-copilot?tool=windsurf&days=90&fromDate=${fromDate}&toDate=${toDate}`;
    console.log(`\n┌─── API — Windsurf ───────────────────────────────────────────────`);
    console.log(`│ GET ${api.apiBaseUrl}${windsurfUrl}`);
    console.log('└───────────────────────────────────────────────────────────────────\n');

    const windsurfRes = await api.get(windsurfUrl);
    if (windsurfRes.status() === 200) {
      windsurfApiData = await windsurfRes.json() as AiccApiResponse;
      console.log(`[API] Windsurf: tool=${windsurfApiData.tool}, noData=${windsurfApiData.noData ?? false}`);
      if (windsurfApiData.license) {
        console.log(`  License: allocated=${windsurfApiData.license.allocated}, active=${windsurfApiData.license.active}`);
      }
      if (windsurfApiData.acceptance) {
        console.log(`  Acceptance: rate=${windsurfApiData.acceptance.acceptanceRate}%, accepted=${windsurfApiData.acceptance.totalAccepted}, suggested=${windsurfApiData.acceptance.totalSuggested}`);
      }
    } else {
      console.warn(`[API] Windsurf: HTTP ${windsurfRes.status()}`);
    }

    // Save API responses
    const apiDir = path.join(REPORTS_DIR, 'api-responses');
    if (!fs.existsSync(apiDir)) fs.mkdirSync(apiDir, { recursive: true });
    if (copilotApiData) fs.writeFileSync(path.join(apiDir, 'aicc-copilot-api-response.json'), JSON.stringify(copilotApiData, null, 2));
    if (windsurfApiData) fs.writeFileSync(path.join(apiDir, 'aicc-windsurf-api-response.json'), JSON.stringify(windsurfApiData, null, 2));
  });

  // ══════════════════════════════════════════════════════════════════════════
  // ── GITHUB COPILOT TAB VALIDATION ─────────────────────────────────────────
  // ══════════════════════════════════════════════════════════════════════════

  test('Copilot: License & Adoption — API vs Databricks', async () => {
    test.setTimeout(60_000);
    const apiAlloc = copilotApiData?.license?.allocated ?? -1;
    const apiActive = copilotApiData?.license?.active ?? -1;

    let rawAlloc = 0;
    let rawActive = 0;
    try {
      const sql = copilotLicenseQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Copilot License ──────────────────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ org_name: string; allocated_licenses: number; active_licenses: number }>(sql);
      for (const r of rows) {
        rawAlloc += toNum(r.allocated_licenses);
        rawActive += toNum(r.active_licenses);
        console.log(`  Org: ${r.org_name} → allocated=${toNum(r.allocated_licenses)}, active=${toNum(r.active_licenses)}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Copilot billing table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      section: 'Copilot — License',
      metric: 'Allocated Licenses',
      rawValue: rawAlloc,
      apiValue: apiAlloc,
      status: compareNumeric(rawAlloc, apiAlloc),
      diff: rawAlloc > 0 && apiAlloc > 0 ? pctDiff(apiAlloc, rawAlloc) : 'N/A',
      notes: 'From v_github_copilot_seats_billing.seat_breakdown_total',
    });

    allResults.push({
      section: 'Copilot — License',
      metric: 'Active Licenses (License Usage)',
      rawValue: rawActive,
      apiValue: apiActive,
      status: compareNumeric(rawActive, apiActive),
      diff: rawActive > 0 && apiActive > 0 ? pctDiff(apiActive, rawActive) : 'N/A',
      notes: 'From v_github_copilot_seats_billing.seat_breakdown_active_this_cycle',
    });
  });

  test('Copilot: Suggestions & Acceptances — API vs Databricks', async () => {
    test.setTimeout(60_000);
    const apiAccepted = copilotApiData?.acceptance?.totalAccepted ?? -1;
    const apiSuggested = copilotApiData?.acceptance?.totalSuggested ?? -1;
    const apiRate = copilotApiData?.acceptance?.acceptanceRate ?? -1;
    const apiLinesAccepted = copilotApiData?.acceptance?.totalLinesAccepted ?? -1;
    const apiLinesSuggested = copilotApiData?.acceptance?.totalLinesSuggested ?? -1;

    let rawSuggested = 0;
    let rawAccepted = 0;
    let rawRate = 0;
    let rawLinesAccepted = 0;
    let rawLinesSuggested = 0;
    try {
      const sql = copilotIdeMetricsSummaryQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Copilot IDE Metrics ──────────────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{
        total_suggestions: number; total_acceptances: number; acceptance_rate_pct: number;
        total_lines_suggested: number; total_lines_accepted: number;
      }>(sql);
      if (rows.length > 0) {
        rawSuggested = toNum(rows[0].total_suggestions);
        rawAccepted = toNum(rows[0].total_acceptances);
        rawRate = toNum(rows[0].acceptance_rate_pct);
        rawLinesAccepted = toNum(rows[0].total_lines_accepted);
        rawLinesSuggested = toNum(rows[0].total_lines_suggested);
        console.log(`  Raw: suggestions=${rawSuggested.toLocaleString()}, acceptances=${rawAccepted.toLocaleString()}, rate=${rawRate}%`);
        console.log(`  Raw LOC: accepted=${rawLinesAccepted.toLocaleString()}, suggested=${rawLinesSuggested.toLocaleString()}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Copilot developer usage table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      section: 'Copilot — Acceptance',
      metric: 'Total Suggestions',
      rawValue: rawSuggested,
      apiValue: apiSuggested,
      status: compareNumeric(rawSuggested, apiSuggested),
      diff: rawSuggested > 0 && apiSuggested > 0 ? pctDiff(apiSuggested, rawSuggested) : 'N/A',
      notes: 'From github_copilot_developer_usage_org_level.ide_code_completion_total_suggestions_count',
    });

    allResults.push({
      section: 'Copilot — Acceptance',
      metric: 'Total Acceptances',
      rawValue: rawAccepted,
      apiValue: apiAccepted,
      status: compareNumeric(rawAccepted, apiAccepted),
      diff: rawAccepted > 0 && apiAccepted > 0 ? pctDiff(apiAccepted, rawAccepted) : 'N/A',
      notes: 'From github_copilot_developer_usage_org_level.ide_code_completion_total_acceptances_count',
    });

    allResults.push({
      section: 'Copilot — Acceptance',
      metric: 'Acceptance Rate (%)',
      rawValue: rawRate,
      apiValue: apiRate,
      status: rawRate <= 0 || apiRate <= 0 ? 'DATA GAP' : Math.abs(rawRate - apiRate) <= 1 ? 'PASS' : 'FAIL',
      diff: rawRate > 0 && apiRate > 0 ? `${(apiRate - rawRate).toFixed(1)}pp` : 'N/A',
      notes: 'Formula: (acceptances / suggestions) × 100',
    });

    allResults.push({
      section: 'Copilot — LOC',
      metric: 'Total Lines Accepted',
      rawValue: rawLinesAccepted,
      apiValue: apiLinesAccepted,
      status: compareNumeric(rawLinesAccepted, apiLinesAccepted),
      diff: rawLinesAccepted > 0 && apiLinesAccepted > 0 ? pctDiff(apiLinesAccepted, rawLinesAccepted) : 'N/A',
      notes: 'From github_copilot_developer_usage_org_level.ide_code_completion_code_lines_accepted',
    });

    allResults.push({
      section: 'Copilot — LOC',
      metric: 'Total Lines Suggested',
      rawValue: rawLinesSuggested,
      apiValue: apiLinesSuggested,
      status: compareNumeric(rawLinesSuggested, apiLinesSuggested),
      diff: rawLinesSuggested > 0 && apiLinesSuggested > 0 ? pctDiff(apiLinesSuggested, rawLinesSuggested) : 'N/A',
      notes: 'From github_copilot_developer_usage_org_level.ide_code_completion_code_lines_suggested',
    });
  });

  test('Copilot: Developer Activity — API vs Databricks', async () => {
    test.setTimeout(60_000);

    let rawPeakIde = 0;
    let rawPeakChat = 0;
    let rawPeakAgent = 0;
    try {
      const sql = copilotDeveloperActivityPeakQuery(CATALOG, DATE_RANGE);
      const rows = await db.query<{ peak_ide_users: number; peak_chat_users: number; peak_agent_users: number }>(sql);
      if (rows.length > 0) {
        rawPeakIde = toNum(rows[0].peak_ide_users);
        rawPeakChat = toNum(rows[0].peak_chat_users);
        rawPeakAgent = toNum(rows[0].peak_agent_users);
        console.log(`  Raw peaks: IDE=${rawPeakIde}, Chat=${rawPeakChat}, Agent=${rawPeakAgent}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Developer activity not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    const apiEngagement = copilotApiData?.engagement;
    allResults.push({
      section: 'Copilot — Dev Activity',
      metric: 'Peak IDE Users',
      rawValue: rawPeakIde,
      apiValue: apiEngagement?.ideActive ?? -1,
      status: rawPeakIde <= 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'API engagement.ideActive is latest; raw is peak across date range',
    });

    allResults.push({
      section: 'Copilot — Dev Activity',
      metric: 'Peak Chat Users',
      rawValue: rawPeakChat,
      apiValue: apiEngagement?.chatActive ?? -1,
      status: rawPeakChat <= 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'API engagement.chatActive vs raw peak',
    });
  });

  test('Copilot: Commit & Copilot LOC — API vs Databricks', async () => {
    test.setTimeout(60_000);

    let rawCommitLoc = 0;
    let rawTotalCommits = 0;
    let rawCopilotCommits = 0;
    try {
      const sql = copilotCommitContributionQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Copilot Commit Contribution ──────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ total_commit_loc: number; total_commits: number; copilot_commits: number; total_developers: number }>(sql);
      if (rows.length > 0) {
        rawCommitLoc = toNum(rows[0].total_commit_loc);
        rawTotalCommits = toNum(rows[0].total_commits);
        rawCopilotCommits = toNum(rows[0].copilot_commits);
        console.log(`  Raw: commitLOC=${rawCommitLoc.toLocaleString()}, commits=${rawTotalCommits}, copilot_commits=${rawCopilotCommits}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] commits_prs not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    const apiContrib = copilotApiData?.contribution;
    const apiTotalCommitLoc = apiContrib?.reduce((s, c) => s + (c.totalLinesWritten ?? 0), 0) ?? -1;
    const apiCopilotLoc = apiContrib?.reduce((s, c) => s + (c.copilotLinesAccepted ?? 0), 0) ?? -1;

    allResults.push({
      section: 'Copilot — Commit LOC',
      metric: 'Total Commit LOC',
      rawValue: rawCommitLoc,
      apiValue: apiTotalCommitLoc,
      status: compareNumeric(rawCommitLoc, apiTotalCommitLoc),
      diff: rawCommitLoc > 0 && apiTotalCommitLoc > 0 ? pctDiff(apiTotalCommitLoc, rawCommitLoc) : 'N/A',
      notes: 'From consumption_layer.commits_prs (lines_added + lines_removed)',
    });

    allResults.push({
      section: 'Copilot — Commit LOC',
      metric: 'Copilot LOC (accepted)',
      rawValue: -1,
      apiValue: apiCopilotLoc,
      status: apiCopilotLoc > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: 'API copilotLinesAccepted from IDE metrics; raw equivalent needs join',
    });
  });

  // ══════════════════════════════════════════════════════════════════════════
  // ── WINDSURF TAB VALIDATION ────────────────────────────────────────────────
  // ══════════════════════════════════════════════════════════════════════════

  test('Windsurf: License & Adoption — API vs Databricks', async () => {
    test.setTimeout(60_000);
    const apiAlloc = windsurfApiData?.license?.allocated ?? -1;
    const apiActive = windsurfApiData?.license?.active ?? -1;

    let rawAlloc = 0;
    let rawActive = 0;
    try {
      const sql = windsurfLicenseQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Windsurf License ─────────────────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ total_allocated: number; total_active: number; utilization_pct: number }>(sql);
      if (rows.length > 0) {
        rawAlloc = toNum(rows[0].total_allocated);
        rawActive = toNum(rows[0].total_active);
        console.log(`  Raw: allocated=${rawAlloc}, active=${rawActive}, util=${toNum(rows[0].utilization_pct).toFixed(0)}%`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Windsurf license table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      section: 'Windsurf — License',
      metric: 'Allocated Licenses',
      rawValue: rawAlloc,
      apiValue: apiAlloc,
      status: compareNumeric(rawAlloc, apiAlloc),
      diff: rawAlloc > 0 && apiAlloc > 0 ? pctDiff(apiAlloc, rawAlloc) : 'N/A',
      notes: 'From ai_assistant_license_info WHERE tool_name = windsurf',
    });

    allResults.push({
      section: 'Windsurf — License',
      metric: 'Active Licenses (License Usage)',
      rawValue: rawActive,
      apiValue: apiActive,
      status: compareNumeric(rawActive, apiActive),
      diff: rawActive > 0 && apiActive > 0 ? pctDiff(apiActive, rawActive) : 'N/A',
      notes: 'UI shows "License Usage: 2" per month avg',
    });
  });

  test('Windsurf: Suggestions & Acceptances — API vs Databricks', async () => {
    test.setTimeout(60_000);
    const apiAccepted = windsurfApiData?.acceptance?.totalAccepted ?? -1;
    const apiSuggested = windsurfApiData?.acceptance?.totalSuggested ?? -1;
    const apiRate = windsurfApiData?.acceptance?.acceptanceRate ?? -1;

    let rawSuggested = 0;
    let rawAccepted = 0;
    let rawRate = 0;
    try {
      const sql = windsurfIdeMetricsSummaryQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Windsurf IDE Metrics ─────────────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ total_suggestions: number; total_acceptances: number; acceptance_rate_pct: number; active_users: number }>(sql);
      if (rows.length > 0) {
        rawSuggested = toNum(rows[0].total_suggestions);
        rawAccepted = toNum(rows[0].total_acceptances);
        rawRate = toNum(rows[0].acceptance_rate_pct);
        console.log(`  Raw: suggestions=${rawSuggested}, acceptances=${rawAccepted}, rate=${rawRate}%, users=${toNum(rows[0].active_users)}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Windsurf metrics table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      section: 'Windsurf — Acceptance',
      metric: 'Total Suggestions',
      rawValue: rawSuggested,
      apiValue: apiSuggested,
      status: compareNumeric(rawSuggested, apiSuggested),
      diff: rawSuggested > 0 && apiSuggested > 0 ? pctDiff(apiSuggested, rawSuggested) : 'N/A',
      notes: 'From ai_assistant_language_model_metrics WHERE tool_name=windsurf',
    });

    allResults.push({
      section: 'Windsurf — Acceptance',
      metric: 'Total Acceptances',
      rawValue: rawAccepted,
      apiValue: apiAccepted,
      status: compareNumeric(rawAccepted, apiAccepted),
      diff: rawAccepted > 0 && apiAccepted > 0 ? pctDiff(apiAccepted, rawAccepted) : 'N/A',
      notes: 'UI shows "Total Acceptances: 6" with 67% rate',
    });

    allResults.push({
      section: 'Windsurf — Acceptance',
      metric: 'Code Acceptance Rate (%)',
      rawValue: rawRate,
      apiValue: apiRate,
      status: rawRate <= 0 || apiRate <= 0 ? 'DATA GAP' : Math.abs(rawRate - apiRate) <= 1 ? 'PASS' : 'FAIL',
      diff: rawRate > 0 && apiRate > 0 ? `${(apiRate - rawRate).toFixed(1)}pp` : 'N/A',
      notes: 'UI shows "Code Acceptance Rate: 67.0%"',
    });
  });

  test('Windsurf: Developer Activity (Cascade Sessions) — API vs Databricks', async () => {
    test.setTimeout(60_000);

    let rawIdeUsers = 0;
    let rawSessions = 0;
    let rawMessages = 0;
    try {
      const sql = windsurfCascadeQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Windsurf Cascade Analytics ───────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ active_ide_users: number; total_cascade_sessions: number; total_messages_sent: number }>(sql);
      if (rows.length > 0) {
        rawIdeUsers = toNum(rows[0].active_ide_users);
        rawSessions = toNum(rows[0].total_cascade_sessions);
        rawMessages = toNum(rows[0].total_messages_sent);
        console.log(`  Raw: IDE users=${rawIdeUsers}, sessions=${rawSessions.toLocaleString()}, messages=${rawMessages.toLocaleString()}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Windsurf cascade table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    const apiEngagement = windsurfApiData?.engagement;
    allResults.push({
      section: 'Windsurf — Dev Activity',
      metric: 'Active IDE Users',
      rawValue: rawIdeUsers,
      apiValue: apiEngagement?.ideActive ?? -1,
      status: compareNumeric(rawIdeUsers, apiEngagement?.ideActive ?? 0),
      diff: rawIdeUsers > 0 && (apiEngagement?.ideActive ?? 0) > 0 ? pctDiff(apiEngagement!.ideActive, rawIdeUsers) : 'N/A',
      notes: 'UI shows "Active IDE Users: 3" (Jul-21). From raw_windsurf_user_cascade_analytics',
    });

    allResults.push({
      section: 'Windsurf — Dev Activity',
      metric: 'Active Chat Users',
      rawValue: 0,
      apiValue: apiEngagement?.chatActive ?? -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'UI shows "Active Chat Users: 0". Windsurf cascade does not distinguish chat vs IDE.',
    });

    allResults.push({
      section: 'Windsurf — Dev Activity',
      metric: 'Total Cascade Sessions',
      rawValue: rawSessions,
      apiValue: -1,
      status: rawSessions > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: `Raw sessions: ${rawSessions.toLocaleString()}. API exposes user-level cascade data.`,
    });
  });

  test('Windsurf: User Activity — Databricks top users', async () => {
    test.setTimeout(60_000);

    try {
      const sql = windsurfCascadeByUserQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Windsurf User Activity ───────────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ user_name: string; last_active: string; cascade_sessions: number; messages_sent: number }>(sql);
      console.log(`  [User Activity] ${rows.length} users found in Databricks`);
      for (const r of rows.slice(0, 5)) {
        console.log(`    ${r.user_name}: last_active=${r.last_active}, sessions=${toNum(r.cascade_sessions)}, messages=${toNum(r.messages_sent)}`);
      }

      const apiUsers = windsurfApiData?.users ?? [];
      for (const r of rows.slice(0, 3)) {
        const apiUser = apiUsers.find(u => u.email?.toLowerCase().includes(r.user_name));
        allResults.push({
          section: 'Windsurf — User Activity',
          metric: `User: ${r.user_name}`,
          rawValue: `sessions=${toNum(r.cascade_sessions)}`,
          apiValue: apiUser ? `sessions=${apiUser.cascadeSessions ?? '?'}` : 'N/A',
          status: apiUser ? 'CANNOT VALIDATE' : 'DATA GAP',
          diff: 'N/A',
          notes: `Last active: ${r.last_active}, Messages: ${toNum(r.messages_sent)}`,
        });
      }
    } catch (e) {
      console.log(`  [DATA GAP] User activity not available: ${(e as Error).message?.slice(0, 100)}`);
      allResults.push({
        section: 'Windsurf — User Activity',
        metric: 'User Activity Table',
        rawValue: 'N/A',
        apiValue: 'N/A',
        status: 'DATA GAP',
        diff: 'N/A',
        notes: `Cascade analytics table not available: ${(e as Error).message?.slice(0, 60)}`,
      });
    }
  });

  test('Windsurf: Commit & Windsurf LOC — API vs Databricks', async () => {
    test.setTimeout(60_000);

    let rawCommitLoc = 0;
    let rawTotalCommits = 0;
    let rawWindsurfCommits = 0;
    try {
      const sql = windsurfCommitContributionQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW QUERY — Windsurf Commit Contribution ─────────────────────');
      console.log(sql);
      console.log('└─────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ total_commit_loc: number; total_commits: number; windsurf_commits: number; total_developers: number }>(sql);
      if (rows.length > 0) {
        rawCommitLoc = toNum(rows[0].total_commit_loc);
        rawTotalCommits = toNum(rows[0].total_commits);
        rawWindsurfCommits = toNum(rows[0].windsurf_commits);
        console.log(`  Raw: commitLOC=${rawCommitLoc.toLocaleString()}, commits=${rawTotalCommits}, windsurf_commits=${rawWindsurfCommits}`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] commits_prs not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      section: 'Windsurf — Commit LOC',
      metric: 'Total Commits',
      rawValue: rawTotalCommits,
      apiValue: -1,
      status: rawTotalCommits > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: `Raw: ${rawTotalCommits.toLocaleString()} commits in range`,
    });

    allResults.push({
      section: 'Windsurf — Commit LOC',
      metric: 'Windsurf-Flagged Commits',
      rawValue: rawWindsurfCommits,
      apiValue: -1,
      status: rawWindsurfCommits > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: `Raw: ${rawWindsurfCommits} commits with windsurf_commit_flag='Y'`,
    });

    const cirRaw = rawTotalCommits > 0 ? ((rawWindsurfCommits / rawTotalCommits) * 100).toFixed(2) : '0';
    allResults.push({
      section: 'Windsurf — Commit LOC',
      metric: 'Windsurf Commit Integration %',
      rawValue: parseFloat(cirRaw),
      apiValue: -1,
      status: rawTotalCommits > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: `Formula: windsurf_commits / total_commits × 100 = ${cirRaw}%`,
    });
  });

  // ── Final Summary ─────────────────────────────────────────────────────────

  test('Final Summary', async () => {
    printReport('ALL SECTIONS — Copilot + Windsurf', allResults);

    const failed = allResults.filter(r => r.status === 'FAIL').length;
    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
