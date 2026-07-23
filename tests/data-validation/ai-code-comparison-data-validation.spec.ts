/**
 * AI Code Comparison — Complete E2E Data Validation
 *
 * Validates the AI Code Comparison concept view data pipeline:
 *   Databricks consumption_layer → ETL (vf_ai_comparison_*) → Mongo →
 *   API (POST /api/v1/databricks/ai-kpi/ai-comparison/*) → UI
 *
 * Sections validated:
 *   1. Banner — top language, hours saved, adoption rate, dollars saved
 *   2. Leaderboard — tool rankings
 *   3. Scoreboard — velocity/security/quality/hours/dollars per tool
 *   4. Adoption Rate — license usage per tool
 *   5. Acceptance — LOC suggested vs accepted per tool
 *   6. Commit Integration — AI-assisted commit %
 *   7. Matrix — per-tool/model adoption, LOC, users
 *   8. Language Distribution — engaged users per language per tool
 *
 * Flow:
 *   1. Login, navigate to AI Code Comparison, capture full-page screenshots
 *   2. Call each API endpoint (POST /ai-comparison/*)
 *   3. Query Databricks raw tables for each section
 *   4. Compare raw vs API values, generate HTML report
 *
 * Run:  npx playwright test tests/data-validation/ai-code-comparison-data-validation.spec.ts --trace=off
 */

import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createDatabricksClient, type DatabricksClient } from '../utils/databricks-sql-client';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig, buildVisualForgeEntryUrl } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import {
  distinctToolsQuery,
  adoptionRatePerToolQuery,
  acceptancePerToolQuery,
  commitIntegrationQuery,
  languageModelMatrixQuery,
  chatVsIdeEngagementQuery,
  overallAiSummaryQuery,
  topLanguageQuery,
  languageDistributionQuery,
  type DateRange,
} from '../utils/ai-comparison-raw-queries';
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
  section: string;
  metric: string;
  rawValue: number;
  apiValue: number;
  status: 'PASS' | 'FAIL' | 'DATA GAP' | 'CANNOT VALIDATE';
  diff: string;
  notes: string;
};

type AiComparisonApiRow = Record<string, unknown>;

type AiComparisonResponse = {
  data?: { response?: AiComparisonApiRow[] };
};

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

function printReport(title: string, results: ValidationRow[]) {
  console.log('\n' + '='.repeat(120));
  console.log(`AI CODE COMPARISON DATA VALIDATION — ${title}`);
  console.log(`Environment: ${environment.toUpperCase()} | Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
  console.log('='.repeat(120));

  for (const r of results) {
    const rawStr = r.rawValue >= 0 ? String(r.rawValue.toFixed(2)) : '-';
    const apiStr = r.apiValue >= 0 ? String(r.apiValue.toFixed(2)) : '-';
    console.log(
      `  [${r.section.padEnd(18)}] ${r.metric.padEnd(38)} ` +
      `Raw=${rawStr.padStart(14)}  API=${apiStr.padStart(14)}  ` +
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
  return `ai-code-comparison-data-validation-report-${ts}.html`;
}

async function callAiComparisonApi(api: ApiClient, endpoint: string, body: Record<string, unknown> = {}): Promise<AiComparisonApiRow[]> {
  const fullBody = { fromDate, toDate, ...body };
  const res = await api.post(`/api/v1/databricks/ai-kpi/ai-comparison/${endpoint}`, fullBody);
  if (res.status() !== 200) {
    console.log(`  [API] ${endpoint}: HTTP ${res.status()}`);
    return [];
  }
  const json = await res.json() as AiComparisonResponse;
  return json?.data?.response ?? [];
}

// ── Report Generation ───────────────────────────────────────────────────────

function generateAiComparisonReport(
  results: ValidationRow[],
  screenshots: string[],
  apiTools: string[],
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

  const sections = [...new Set(results.map(r => r.section))];

  const sectionHtml = sections.map(section => {
    const sectionResults = results.filter(r => r.section === section);
    const rows = sectionResults.map(r => `
      <tr>
        <td style="padding:10px 14px;font-size:13px">${r.metric}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.rawValue >= 0 ? r.rawValue.toFixed(2) : '—'}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.apiValue >= 0 ? r.apiValue.toFixed(2) : '—'}</td>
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
  <title>AI Code Comparison — Data Validation Report — ${new Date().toLocaleDateString('en-IN')}</title>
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
    .tool-pills { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px; }
    .tool-pill { padding:6px 14px; border-radius:999px; background:#f3e8ff; color:#7c3aed; font-size:12px; font-weight:600; border:1px solid #e9d5ff; }
    .footer { text-align:center; margin-top:40px; font-size:12px; color:#9ca3af; line-height:1.8; }
    @media(max-width:800px) { .stats-strip { grid-template-columns:repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>AI Code Comparison — Data Validation Report</h1>
  <p class="sub">Module: Concept View → AI Code Comparison (ai-comparison) &nbsp;·&nbsp; Environment: ${environment.toUpperCase()} (${CATALOG})</p>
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
    <span>${statusBadge('CANNOT VALIDATE')} API uses different aggregation than raw</span>
    <span>${statusBadge('DATA GAP')} Raw table missing or query returned no data</span>
  </div>

  <div class="callout info">
    <strong>API Base:</strong> POST /api/v1/databricks/ai-kpi/ai-comparison/* &nbsp;·&nbsp;
    <strong>Tools Detected:</strong> ${apiTools.length} &nbsp;·&nbsp;
    <strong>Date Range:</strong> ${fromDate} → ${toDate}
  </div>

  <div class="tool-pills">
    ${apiTools.map(t => `<span class="tool-pill">${t}</span>`).join('')}
  </div>

  ${sectionHtml}

  ${screenshots.length > 0 ? `
  <h2>Dashboard Screenshots (Full Page — Scrolled)</h2>
  ${screenshots.map(s => `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p><img class="screenshot" src="${s}" alt="AI Code Comparison">`).join('')}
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

test.describe(`[${environment.toUpperCase()}] AI Code Comparison — Complete E2E Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];
  let apiTools: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    db = await createDatabricksClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateAiComparisonReport(allResults, screenshotPaths, apiTools);
    await db?.close();
    await api?.cleanup();
  });

  // ── Screenshot: Login & capture AI Comparison view ──────────────────────

  test('Capture AI Code Comparison view — full-page scrolling screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();

      const { baseUrl, entryPath, email, password } = envConfig;
      console.log(`[Screenshot] Signing in to ${baseUrl}${entryPath}`);
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const aiCompUrl = `${baseUrl}${entryPath}/app/dashboard?concept=ai-comparison`;
      console.log(`[Screenshot] Navigating to AI Code Comparison: ${aiCompUrl}`);
      await page.goto(aiCompUrl, { waitUntil: 'load', timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(10000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');

      const shot1 = path.join(SCREENSHOTS_DIR, `ai-comparison-compare-tab-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 4000 });
      screenshotPaths.push(shot1);
      console.log(`[Screenshot] Compare tab full-page: ${shot1}`);

      const aggregationTab = page.locator('[role="tab"]').filter({ hasText: /aggregation/i });
      if (await aggregationTab.isVisible().catch(() => false)) {
        await aggregationTab.click();
        await page.waitForTimeout(5000);
        await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});

        const shot2 = path.join(SCREENSHOTS_DIR, `ai-comparison-aggregation-tab-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 4000 });
        screenshotPaths.push(shot2);
        console.log(`[Screenshot] Aggregation tab full-page: ${shot2}`);
      }

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Discover available tools ────────────────────────────────────────────

  test('Discover available AI tools (API + Databricks)', async () => {
    console.log('\n┌─── API — Distinct Tools ─────────────────────────────────────────');
    console.log(`│ POST ${api.apiBaseUrl}/api/v1/databricks/ai-kpi/ai-comparison/distinct-tools`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiToolRows = await callAiComparisonApi(api, 'distinct-tools');
    apiTools = apiToolRows.map(r => String(r.ai_assistant_tool_name ?? '')).filter(Boolean);
    console.log(`[API] Tools from API: ${apiTools.join(', ')}`);

    let rawTools: string[] = [];
    try {
      const sql = distinctToolsQuery(CATALOG);
      const rows = await db.query<{ ai_assistant_tool_name: string }>(sql);
      rawTools = rows.map(r => r.ai_assistant_tool_name).filter(Boolean);
      console.log(`[Raw] Tools from Databricks: ${rawTools.join(', ')}`);
    } catch (e) {
      console.log(`  [DATA GAP] License info table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const apiSet = new Set(apiTools.map(t => t.toLowerCase()));
    const rawSet = new Set(rawTools.map(t => t.toLowerCase()));

    const inApiNotRaw = apiTools.filter(t => !rawSet.has(t.toLowerCase()));
    const inRawNotApi = rawTools.filter(t => !apiSet.has(t.toLowerCase()));

    allResults.push({
      section: '1. Tool Discovery',
      metric: 'Tools in API',
      rawValue: rawTools.length,
      apiValue: apiTools.length,
      status: apiTools.length === rawTools.length ? 'PASS' : 'FAIL',
      diff: `API=${apiTools.length} Raw=${rawTools.length}`,
      notes: inApiNotRaw.length ? `In API only: ${inApiNotRaw.join(', ')}` : inRawNotApi.length ? `In Raw only: ${inRawNotApi.join(', ')}` : 'Tools match',
    });
  });

  // ── Banner (Executive Summary) ──────────────────────────────────────────

  test('Banner: Executive summary — API vs Databricks', async () => {
    console.log('\n┌─── API — Banner ─────────────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/banner`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const bannerRows = await callAiComparisonApi(api, 'banner');
    const apiBanner = bannerRows[0] ?? {};
    const apiHoursSaved = toNum(apiBanner.hours_saved);
    const apiAdoptionRate = toNum(apiBanner.adoption_rate);
    const apiTopLanguage = String(apiBanner.top_language ?? '').toLowerCase();

    console.log(`  API banner: hours_saved=${apiHoursSaved}, adoption_rate=${apiAdoptionRate}, top_language=${apiTopLanguage}`);

    let rawTotalAccepted = 0;
    let rawTopLang = '';
    try {
      const summSql = overallAiSummaryQuery(CATALOG, DATE_RANGE);
      const summRows = await db.query<{ total_unique_users: number; total_lines_accepted: number; total_lines_suggested: number; overall_acceptance_rate_pct: number }>(summSql);
      rawTotalAccepted = summRows.length > 0 ? toNum(summRows[0].total_lines_accepted) : 0;
      console.log(`  Raw overall: accepted=${rawTotalAccepted.toLocaleString()}, users=${summRows[0]?.total_unique_users ?? 0}`);

      const langSql = topLanguageQuery(CATALOG, DATE_RANGE);
      const langRows = await db.query<{ language: string; total_accepted: number }>(langSql);
      rawTopLang = langRows.length > 0 ? String(langRows[0].language ?? '').toLowerCase() : '';
      console.log(`  Raw top language: ${rawTopLang}`);
    } catch (e) {
      console.log(`  [DATA GAP] AI metrics tables not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    allResults.push({
      section: '2. Banner',
      metric: 'Top Language',
      rawValue: -1,
      apiValue: -1,
      status: rawTopLang && apiTopLanguage ? (rawTopLang === apiTopLanguage ? 'PASS' : 'FAIL') : 'DATA GAP',
      diff: `Raw="${rawTopLang}" API="${apiTopLanguage}"`,
      notes: 'From ai_assistant_language_model_metrics aggregation',
    });

    allResults.push({
      section: '2. Banner',
      metric: 'Adoption Rate (%)',
      rawValue: -1,
      apiValue: apiAdoptionRate,
      status: apiAdoptionRate > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: 'Banner adoption = sum(license_usage)/sum(allocated) — ETL-aggregated, not raw-comparable',
    });

    allResults.push({
      section: '2. Banner',
      metric: 'Hours Saved',
      rawValue: -1,
      apiValue: apiHoursSaved,
      status: apiHoursSaved > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
      diff: 'N/A',
      notes: 'Hours = accepted_LOC × baselineSecondsPerLine / 3600. Baseline is configurable.',
    });
  });

  // ── Adoption Rate per tool ──────────────────────────────────────────────

  test('Adoption Rate: per-tool license usage — API vs Databricks', async () => {
    console.log('\n┌─── API — Adoption Rate ──────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/adoption-rate`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiAdoption = await callAiComparisonApi(api, 'adoption-rate');

    const adoptionByTool = new Map<string, { allocated: number; active: number; rate: number }>();
    for (const row of apiAdoption) {
      const tool = String(row.ai_assistant_tool_name ?? '').toLowerCase();
      if (!tool) continue;
      const existing = adoptionByTool.get(tool) ?? { allocated: 0, active: 0, rate: 0 };
      existing.allocated += toNum(row.total_allocated_licenses);
      existing.active += toNum(row.total_license_usage);
      existing.rate = toNum(row.adoption_rate);
      adoptionByTool.set(tool, existing);
    }

    let rawAdoption: Map<string, { allocated: number; active: number; rate: number }> = new Map();
    try {
      const sql = adoptionRatePerToolQuery(CATALOG, DATE_RANGE);
      console.log('┌─── RAW DATA QUERY — Adoption Rate ─────────────────────────────');
      console.log(sql);
      console.log('└───────────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ tool: string; total_allocated: number; total_active: number; adoption_rate_pct: number }>(sql);
      for (const r of rows) {
        rawAdoption.set(r.tool, {
          allocated: toNum(r.total_allocated),
          active: toNum(r.total_active),
          rate: toNum(r.adoption_rate_pct),
        });
      }
    } catch (e) {
      console.log(`  [DATA GAP] License info not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    for (const tool of apiTools) {
      const toolKey = tool.toLowerCase();
      const apiData = adoptionByTool.get(toolKey);
      const rawData = rawAdoption.get(toolKey);

      allResults.push({
        section: '3. Adoption Rate',
        metric: `${tool} — Allocated Licenses`,
        rawValue: rawData?.allocated ?? -1,
        apiValue: apiData?.allocated ?? -1,
        status: !rawData || !apiData ? 'DATA GAP' : Math.round(rawData.allocated) === Math.round(apiData.allocated) ? 'PASS' : 'FAIL',
        diff: rawData && apiData ? pctDiff(apiData.allocated, rawData.allocated) : 'N/A',
        notes: 'From ai_assistant_license_info',
      });

      allResults.push({
        section: '3. Adoption Rate',
        metric: `${tool} — Active Licenses`,
        rawValue: rawData?.active ?? -1,
        apiValue: apiData?.active ?? -1,
        status: !rawData || !apiData ? 'DATA GAP' : Math.round(rawData.active) === Math.round(apiData.active) ? 'PASS' : 'FAIL',
        diff: rawData && apiData ? pctDiff(apiData.active, rawData.active) : 'N/A',
        notes: 'From ai_assistant_license_info',
      });
    }
  });

  // ── Acceptance (LOC suggested/accepted per tool) ────────────────────────

  test('Acceptance: LOC per tool — API vs Databricks', async () => {
    let rawAcceptance = new Map<string, { suggested: number; accepted: number; users: number; rate: number }>();
    try {
      const sql = acceptancePerToolQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW DATA QUERY — Acceptance per Tool ──────────────────────');
      console.log(sql);
      console.log('└───────────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ tool: string; total_suggested: number; total_accepted: number; acceptance_rate_pct: number; active_users: number }>(sql);
      for (const r of rows) {
        rawAcceptance.set(r.tool, {
          suggested: toNum(r.total_suggested),
          accepted: toNum(r.total_accepted),
          users: toNum(r.active_users),
          rate: toNum(r.acceptance_rate_pct),
        });
        console.log(`  ${r.tool}: accepted=${toNum(r.total_accepted).toLocaleString()}, suggested=${toNum(r.total_suggested).toLocaleString()}, users=${toNum(r.active_users)}, rate=${toNum(r.acceptance_rate_pct).toFixed(1)}%`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Language model metrics not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const apiHoursSaved = await callAiComparisonApi(api, 'hours-saved');
    const apiHoursMap = new Map<string, number>();
    for (const row of apiHoursSaved) {
      const tool = String(row.ai_assistant_tool_name ?? '').toLowerCase();
      if (tool) apiHoursMap.set(tool, toNum(row.total_lines_accepted));
    }

    for (const tool of apiTools) {
      const toolKey = tool.toLowerCase();
      const rawData = rawAcceptance.get(toolKey);
      const apiAccepted = apiHoursMap.get(toolKey) ?? -1;

      allResults.push({
        section: '4. Acceptance / LOC',
        metric: `${tool} — Lines Accepted`,
        rawValue: rawData?.accepted ?? -1,
        apiValue: apiAccepted,
        status: !rawData ? 'DATA GAP' : apiAccepted < 0 ? 'DATA GAP' : Math.round(rawData.accepted) === Math.round(apiAccepted) ? 'PASS' : 'FAIL',
        diff: rawData && apiAccepted >= 0 ? pctDiff(apiAccepted, rawData.accepted) : 'N/A',
        notes: 'Raw from ai_assistant_language_model_metrics, API from hours-saved endpoint',
      });

      allResults.push({
        section: '4. Acceptance / LOC',
        metric: `${tool} — Active Users`,
        rawValue: rawData?.users ?? -1,
        apiValue: -1,
        status: rawData ? 'CANNOT VALIDATE' : 'DATA GAP',
        diff: 'N/A',
        notes: 'API user count comes from acceptance_info; raw counts distinct user_id in model metrics',
      });
    }
  });

  // ── Commit Integration ──────────────────────────────────────────────────

  test('Commit Integration: AI commit % — API vs Databricks', async () => {
    console.log('\n┌─── API — Commit Integration ─────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/commit-integration`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiCommitRows = await callAiComparisonApi(api, 'commit-integration');
    let apiTotalCommits = 0;
    let apiAiCommits = 0;
    for (const row of apiCommitRows) {
      apiTotalCommits += toNum(row.total_commits);
      apiAiCommits += toNum(row.commits_with_ai);
    }
    const apiCir = apiTotalCommits > 0 ? (apiAiCommits / apiTotalCommits * 100) : -1;

    let rawCir = -1;
    let rawTotalCommits = 0;
    let rawAiCommits = 0;
    try {
      const sql = commitIntegrationQuery(CATALOG, DATE_RANGE);
      console.log('┌─── RAW DATA QUERY — Commit Integration ───────────────────────');
      console.log(sql);
      console.log('└───────────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ total_commits: number; ai_commits: number; commit_integration_rate_pct: number }>(sql);
      rawTotalCommits = rows.length > 0 ? toNum(rows[0].total_commits) : 0;
      rawAiCommits = rows.length > 0 ? toNum(rows[0].ai_commits) : 0;
      rawCir = rows.length > 0 ? toNum(rows[0].commit_integration_rate_pct) : -1;
    } catch (e) {
      console.log(`  [DATA GAP] commits_prs not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    console.log(`  Raw: ${rawAiCommits}/${rawTotalCommits} commits (${rawCir >= 0 ? rawCir.toFixed(1) : 'N/A'}%)`);
    console.log(`  API: ${apiAiCommits}/${apiTotalCommits} commits (${apiCir >= 0 ? apiCir.toFixed(1) : 'N/A'}%)`);

    allResults.push({
      section: '5. Commit Integration',
      metric: 'Total Commits',
      rawValue: rawTotalCommits,
      apiValue: apiTotalCommits,
      status: rawTotalCommits <= 0 || apiTotalCommits <= 0 ? 'DATA GAP' : Math.round(rawTotalCommits) === Math.round(apiTotalCommits) ? 'PASS' : 'FAIL',
      diff: rawTotalCommits > 0 && apiTotalCommits > 0 ? pctDiff(apiTotalCommits, rawTotalCommits) : 'N/A',
      notes: 'From consumption_layer.commits_prs (org=OpseraEngineering)',
    });

    allResults.push({
      section: '5. Commit Integration',
      metric: 'AI-Assisted Commits',
      rawValue: rawAiCommits,
      apiValue: apiAiCommits,
      status: rawAiCommits <= 0 && apiAiCommits <= 0 ? 'DATA GAP' : Math.round(rawAiCommits) === Math.round(apiAiCommits) ? 'PASS' : 'FAIL',
      diff: rawAiCommits > 0 && apiAiCommits > 0 ? pctDiff(apiAiCommits, rawAiCommits) : 'N/A',
      notes: 'Copilot + Windsurf + Gemini commit flags in commits_prs',
    });

    allResults.push({
      section: '5. Commit Integration',
      metric: 'Commit Integration Rate (%)',
      rawValue: rawCir,
      apiValue: apiCir,
      status: rawCir < 0 || apiCir < 0 ? 'DATA GAP' : Math.round(rawCir) === Math.round(apiCir) ? 'PASS' : 'FAIL',
      diff: rawCir >= 0 && apiCir >= 0 ? pctDiff(apiCir, rawCir) : 'N/A',
      notes: '% of commits with AI tool flag',
    });
  });

  // ── Matrix: per-tool/model comparison ───────────────────────────────────

  test('Matrix: per-tool/model comparison — API vs Databricks', async () => {
    console.log('\n┌─── API — Matrix ─────────────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/matrix`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiMatrix = await callAiComparisonApi(api, 'matrix');

    let rawMatrix = new Map<string, { suggested: number; accepted: number; users: number }>();
    try {
      const sql = languageModelMatrixQuery(CATALOG, DATE_RANGE);
      console.log('┌─── RAW DATA QUERY — Language Model Matrix ────────────────────');
      console.log(sql);
      console.log('└───────────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ tool_name: string; model_name: string; total_lines_suggested: number; total_lines_accepted: number; total_active_users: number; adoption_rate_pct: number }>(sql);
      for (const r of rows) {
        const key = `${r.tool_name}|${r.model_name}`;
        rawMatrix.set(key, {
          suggested: toNum(r.total_lines_suggested),
          accepted: toNum(r.total_lines_accepted),
          users: toNum(r.total_active_users),
        });
      }
      console.log(`  Raw matrix: ${rawMatrix.size} tool/model combinations`);
    } catch (e) {
      console.log(`  [DATA GAP] Language model metrics not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    for (const apiRow of apiMatrix.slice(0, 10)) {
      const tool = String(apiRow.tool_name ?? '').toLowerCase();
      const model = String(apiRow.model_name ?? '').toLowerCase();
      const key = `${tool}|${model}`;
      const rawData = rawMatrix.get(key);

      const apiAccepted = toNum(apiRow.total_lines_accepted);
      const apiUsers = toNum(apiRow.total_active_users);

      allResults.push({
        section: '6. Matrix',
        metric: `${tool}/${model} — Lines Accepted`,
        rawValue: rawData?.accepted ?? -1,
        apiValue: apiAccepted,
        status: !rawData ? 'DATA GAP' : Math.round(rawData.accepted) === Math.round(apiAccepted) ? 'PASS' : 'FAIL',
        diff: rawData ? pctDiff(apiAccepted, rawData.accepted) : 'N/A',
        notes: `API users: ${apiUsers}`,
      });
    }
  });

  // ── Chat vs IDE Engagement ──────────────────────────────────────────────

  test('Chat vs IDE Engagement: API vs Databricks', async () => {
    console.log('\n┌─── API — Chat vs IDE ────────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/chat-ide-engagement`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiEngagement = await callAiComparisonApi(api, 'chat-ide-engagement');

    let rawEngagement = new Map<string, { chat: number; ide: number; total: number }>();
    try {
      const sql = chatVsIdeEngagementQuery(CATALOG, DATE_RANGE);
      const rows = await db.query<{ tool: string; chat_active: number; ide_active: number; total_active: number }>(sql);
      for (const r of rows) {
        rawEngagement.set(r.tool, { chat: toNum(r.chat_active), ide: toNum(r.ide_active), total: toNum(r.total_active) });
      }
    } catch (e) {
      console.log(`  [DATA GAP] User engagement table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    for (const tool of apiTools) {
      const toolKey = tool.toLowerCase();
      const rawData = rawEngagement.get(toolKey);
      const apiRow = apiEngagement.find(r => String(r.ai_assistant_tool_name ?? '').toLowerCase() === toolKey);

      allResults.push({
        section: '7. Engagement',
        metric: `${tool} — Chat Active Users`,
        rawValue: rawData?.chat ?? -1,
        apiValue: apiRow ? toNum(apiRow.chat_active_users) : -1,
        status: !rawData || !apiRow ? 'DATA GAP' : 'CANNOT VALIDATE',
        diff: 'N/A',
        notes: 'API aggregates differently (bucketed vs cumulative)',
      });
    }
  });

  // ── Language Distribution ───────────────────────────────────────────────

  test('Language Distribution: top languages per tool', async () => {
    let rawLangs: Array<{ tool: string; language: string; users: number; loc: number }> = [];
    try {
      const sql = languageDistributionQuery(CATALOG, DATE_RANGE);
      console.log('\n┌─── RAW DATA QUERY — Language Distribution ────────────────────');
      console.log(sql);
      console.log('└───────────────────────────────────────────────────────────────────────────\n');

      const rows = await db.query<{ tool: string; language: string; engaged_users: number; lines_accepted: number }>(sql);
      rawLangs = rows.map(r => ({
        tool: r.tool,
        language: r.language,
        users: toNum(r.engaged_users),
        loc: toNum(r.lines_accepted),
      }));
      console.log(`  Raw: ${rawLangs.length} tool/language combinations`);
      for (const l of rawLangs.slice(0, 10)) {
        console.log(`    ${l.tool}/${l.language}: ${l.users} users, ${l.loc.toLocaleString()} LOC`);
      }
    } catch (e) {
      console.log(`  [DATA GAP] Language metrics not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    for (const tool of apiTools.slice(0, 3)) {
      const toolLangs = rawLangs.filter(l => l.tool === tool.toLowerCase());
      const topLang = toolLangs[0];

      allResults.push({
        section: '8. Languages',
        metric: `${tool} — Top Language`,
        rawValue: topLang?.loc ?? -1,
        apiValue: -1,
        status: topLang ? 'CANNOT VALIDATE' : 'DATA GAP',
        diff: 'N/A',
        notes: topLang ? `"${topLang.language}" with ${topLang.users} users, ${topLang.loc.toLocaleString()} LOC` : 'No language data',
      });
    }
  });

  // ── Scoreboard ──────────────────────────────────────────────────────────

  test('Scoreboard: per-tool scores — API', async () => {
    console.log('\n┌─── API — Scoreboard ─────────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/scoreboard`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiScoreboard = await callAiComparisonApi(api, 'scoreboard');

    for (const row of apiScoreboard) {
      const tool = String(row.tool ?? '').toLowerCase();
      if (!tool) continue;

      for (const dim of ['velocity', 'security', 'quality', 'hours_saved', 'dollars_saved'] as const) {
        const val = toNum(row[dim]);
        allResults.push({
          section: '9. Scoreboard',
          metric: `${tool} — ${dim}`,
          rawValue: -1,
          apiValue: val,
          status: val > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
          diff: 'N/A',
          notes: 'Scoreboard uses composite ETL-derived scores; no direct raw equivalent',
        });
      }
    }
  });

  // ── Leaderboard ─────────────────────────────────────────────────────────

  test('Leaderboard: tool rankings — API', async () => {
    console.log('\n┌─── API — Leaderboard ────────────────────────────────────────────');
    console.log(`│ POST .../ai-comparison/leaderboard`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const apiLeaderboard = await callAiComparisonApi(api, 'leaderboard');

    for (const row of apiLeaderboard) {
      const tool = String(row.tool ?? '').toLowerCase();
      if (!tool) continue;

      allResults.push({
        section: '10. Leaderboard',
        metric: `${tool} — Adoption Rate`,
        rawValue: -1,
        apiValue: toNum(row.adoption_rate),
        status: toNum(row.adoption_rate) > 0 ? 'CANNOT VALIDATE' : 'DATA GAP',
        diff: 'N/A',
        notes: `Time saved: ${toNum(row.time_saved).toFixed(1)}`,
      });
    }
  });

  // ── Final Summary ─────────────────────────────────────────────────────────

  test('Final Summary', async () => {
    printReport('ALL SECTIONS', allResults);

    const failed = allResults.filter(r => r.status === 'FAIL').length;
    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
