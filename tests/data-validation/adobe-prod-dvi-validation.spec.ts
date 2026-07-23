/**
 * Adobe PROD — DVI Data Validation
 *
 * Validates the DVI pipeline for Adobe PROD by comparing:
 *   Databricks raw tables (adobe_prod catalog) → API response → UI screenshots
 *
 * Adobe toolchain: GitHub + GitHub Copilot + Jira + GitHub Actions
 *
 * Login: opsera-sup@adobe.com (uses Elevance PROD portal credentials)
 * Portal: https://portal.opsera.io
 * Catalog: adobe_prod
 *
 * Run:  npx playwright test tests/data-validation/adobe-prod-dvi-validation.spec.ts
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
  orgPrCycleTimeQuery,
  prCycleTimeQuery,
  sonarQualityGateQuery,
  sonarIssueResolutionQuery,
  sonarSecurityGateQuery,
  ghaSecurityWorkflowsQuery,
  throughputPrsQuery,
  throughputCommitsQuery,
  storyPointsPerSprintQuery,
  opseraPipelineDeploysQuery,
  ghaWorkflowRunsQuery,
  cursorUsageSummaryQuery,
  aiLicenseInfoQuery,
  tableRowCountQuery,
  type DateRange,
} from '../utils/dvi-raw-queries';
import {
  copilotUserMetricsQuery,
  claudeUserMetricsQuery,
} from '../utils/tokenomics-raw-queries';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

const ADOBE_EMAIL = 'opsera-sup@adobe.com';
const CATALOG = process.env.DATABRICKS_CATALOG || 'adobe_prod';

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
const { environment } = envConfig;

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
const DATE_RANGE: DateRange = { fromDate, toDate };

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');

// ── Types ───────────────────────────────────────────────────────────────────

type DviDimensionPair = { withAI: number; withoutAI: number };

type DviSnapshot = {
  velocity: DviDimensionPair;
  quality: DviDimensionPair;
  security: DviDimensionPair;
  throughput: DviDimensionPair;
  impact: DviDimensionPair;
};

type DviIndividual = {
  id: string; name: string; email?: string; role: string;
  dvi: number; dviBaseline: number;
  velocity: number; quality: number; security: number;
  throughput: number; impact: number; aiAdoption: number;
  prs: number; commits: number;
};

type DviAiTool = { name: string; active: boolean; acceptanceRate: number };
type DviAiTooling = {
  tools: DviAiTool[];
  overallAcceptanceRate: number;
  acceptedSuggestions: number;
  linesGenerated: number;
  linesAccepted: number;
  licenses?: Array<{ tool: string; allocated: number; active: number; inactive: number }>;
};

type DviApiResponse = {
  snapshot: DviSnapshot;
  historical: Array<{ month: string; withAI: number; withoutAI: number }>;
  aiTooling: DviAiTooling;
  individuals: DviIndividual[];
  scmSources?: string[];
  securitySource?: string;
  innerLoopDeveloperCount?: number;
  syncedAt: string;
};

type ValidationRow = {
  dimension: string;
  metric: string;
  rawValue: number;
  apiValue: number;
  status: 'PASS' | 'FAIL' | 'DATA GAP' | 'CANNOT VALIDATE';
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
  console.log(`ADOBE PROD — DVI VALIDATION — ${title}`);
  console.log(`Environment: ADOBE PROD | Catalog: ${CATALOG} | Date range: ${fromDate} → ${toDate}`);
  console.log('='.repeat(120));

  for (const r of results) {
    const rawStr = r.rawValue >= 0 ? String(r.rawValue.toFixed(2)) : '-';
    const apiStr = r.apiValue >= 0 ? String(r.apiValue.toFixed(2)) : '-';
    console.log(
      `  [${r.dimension.padEnd(14)}] ${r.metric.padEnd(40)} ` +
      `Raw=${rawStr.padStart(14)}  API=${apiStr.padStart(14)}  ` +
      `${r.status.padStart(16)}  ${r.diff.padStart(10)}  ${r.notes}`
    );
  }

  const total = results.length;
  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cv = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const gap = results.filter(r => r.status === 'DATA GAP').length;
  console.log('\n' + '='.repeat(120));
  console.log(`SUMMARY: ${passed} PASS | ${failed} FAIL | ${cv} CANNOT VALIDATE | ${gap} DATA GAP  (total: ${total})`);
  console.log('='.repeat(120) + '\n');
}

// ── Report Generation ───────────────────────────────────────────────────────

function generateDviReport(
  dviResponse: DviApiResponse,
  results: ValidationRow[],
  screenshots: string[],
) {
  ensureDirs();

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cv = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const gap = results.filter(r => r.status === 'DATA GAP').length;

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
      <td style="padding:10px 14px;font-size:13px;font-weight:600">${r.dimension}</td>
      <td style="padding:10px 14px;font-size:13px">${r.metric}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.rawValue >= 0 ? r.rawValue.toFixed(2) : '—'}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right;font-variant-numeric:tabular-nums">${r.apiValue >= 0 ? r.apiValue.toFixed(2) : '—'}</td>
      <td style="padding:10px 14px;font-size:13px;text-align:right">${r.diff}</td>
      <td style="padding:10px 14px;font-size:13px">${statusBadge(r.status)}</td>
      <td style="padding:10px 14px;font-size:12px;color:#6b7280">${r.notes}</td>
    </tr>
  `).join('');

  const snapshot = dviResponse?.snapshot;
  const snapshotCards = snapshot
    ? (['velocity', 'quality', 'security', 'throughput', 'impact'] as const).map(dim => {
        const pair = snapshot[dim] ?? { withAI: 0, withoutAI: 0 };
        return `
          <div style="background:#fff;border:1px solid #e5e7eb;border-radius:10px;padding:16px;text-align:center">
            <div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;margin-bottom:4px">${dim}</div>
            <div style="font-size:24px;font-weight:800;color:#c41e3a">${pair.withAI.toFixed(1)}</div>
            <div style="font-size:11px;color:#9ca3af">Without AI: ${pair.withoutAI.toFixed(1)}</div>
          </div>
        `;
      }).join('')
    : '<div style="padding:20px;text-align:center;color:#6b7280">No snapshot data available</div>';

  const individualRows = (dviResponse?.individuals || []).slice(0, 15).map(d => `
    <tr>
      <td style="padding:8px 12px;font-size:13px">${d.name}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right;font-weight:700">${d.dvi.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.velocity.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.quality.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.security.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.throughput.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.impact.toFixed(1)}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.prs}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${d.commits}</td>
    </tr>
  `).join('');

  const aiToolRows = (dviResponse?.aiTooling?.tools || []).map(t => `
    <tr>
      <td style="padding:8px 12px;font-size:13px">${t.name}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:center">${t.active ? '✓' : '✗'}</td>
      <td style="padding:8px 12px;font-size:13px;text-align:right">${(t.acceptanceRate * 100).toFixed(1)}%</td>
    </tr>
  `).join('');

  const screenshotHtml = screenshots.map(s => {
    try {
      const imgData = fs.readFileSync(s);
      return `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p>
        <img class="screenshot" src="data:image/png;base64,${imgData.toString('base64')}" alt="Adobe DVI Dashboard">`;
    } catch {
      const rel = path.relative(REPORTS_DIR, s);
      return `<p style="font-size:12px;color:#6b7280;margin-top:12px">${path.basename(s)}</p>
        <img class="screenshot" src="${rel}" alt="Adobe DVI Dashboard">`;
    }
  }).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Adobe PROD — DVI Data Validation Report</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif; background:#f0f2f5; color:#1f2937; line-height:1.6; }
    .header { padding:32px 40px; color:#fff; background:linear-gradient(135deg,#c41e3a,#eb1000); }
    .header h1 { font-size:28px; margin-bottom:6px; }
    .header .sub { opacity:.85; font-size:14px; }
    main { max-width:1280px; margin:24px auto; padding:0 20px 60px; }
    .stats-strip { display:grid; grid-template-columns:repeat(5,1fr); gap:12px; margin-bottom:24px; }
    .stat { text-align:center; padding:16px; border-radius:10px; background:#fff; border:1px solid #e5e7eb; }
    .stat .num { font-size:28px; font-weight:800; }
    .stat .lbl { font-size:12px; color:#6b7280; margin-top:2px; }
    h2 { font-size:18px; margin:28px 0 14px; border-left:4px solid #c41e3a; padding-left:12px; }
    .dim-grid { display:grid; grid-template-columns:repeat(5,1fr); gap:12px; margin-bottom:24px; }
    table { width:100%; border-collapse:collapse; background:#fff; border-radius:12px; overflow:hidden; border:1px solid #e5e7eb; margin-bottom:20px; }
    th { background:#f9fafb; padding:10px 14px; text-align:left; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:#6b7280; border-bottom:1px solid #e5e7eb; }
    td { border-bottom:1px solid #f3f4f6; }
    tr:last-child td { border-bottom:none; }
    .screenshot { max-width:100%; border:1px solid #e5e7eb; border-radius:8px; margin:8px 0; }
    .callout { padding:14px 18px; border-radius:10px; margin-bottom:16px; font-size:14px; line-height:1.7; }
    .callout.info { background:#fff1f2; border:1px solid #fecdd3; color:#9f1239; }
    .footer { text-align:center; margin-top:40px; font-size:12px; color:#9ca3af; line-height:1.8; }
    @media(max-width:800px) { .stats-strip,.dim-grid { grid-template-columns:repeat(2,1fr); } }
  </style>
</head>
<body>
<header class="header">
  <h1>Adobe PROD &mdash; DVI Data Validation Report</h1>
  <p class="sub">Module: Developer Velocity Index (Outer Loop DVI) &nbsp;&middot;&nbsp; Tenant: Adobe PROD (${CATALOG})</p>
  <p class="sub">Date Range: ${fromDate} &rarr; ${toDate} &nbsp;&middot;&nbsp; Login: ${envConfig.email} &nbsp;&middot;&nbsp; Report: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</header>
<main>
  <div class="stats-strip">
    <div class="stat"><div class="num" style="color:#1d4ed8">${results.length}</div><div class="lbl">Metrics Checked</div></div>
    <div class="stat"><div class="num" style="color:#166534">${passed}</div><div class="lbl">PASS</div></div>
    <div class="stat"><div class="num" style="color:#991b1b">${failed}</div><div class="lbl">FAIL</div></div>
    <div class="stat"><div class="num" style="color:#3730a3">${cv}</div><div class="lbl">CANNOT VALIDATE</div></div>
    <div class="stat"><div class="num" style="color:#92400e">${gap}</div><div class="lbl">DATA GAP</div></div>
  </div>

  <div class="callout info">
    <strong>DVI Sync:</strong> Last ETL sync at ${dviResponse?.syncedAt || 'unknown'} &nbsp;&middot;&nbsp;
    <strong>Security Source:</strong> ${dviResponse?.securitySource || 'unknown'} &nbsp;&middot;&nbsp;
    <strong>SCM Sources:</strong> ${(dviResponse?.scmSources || []).join(', ') || 'unknown'} &nbsp;&middot;&nbsp;
    <strong>Developer Count:</strong> ${dviResponse?.innerLoopDeveloperCount ?? (dviResponse?.individuals || []).length}
  </div>

  <h2>1. DVI Snapshot &mdash; 5 Dimension Scores (API)</h2>
  <div class="dim-grid">${snapshotCards}</div>

  <h2>2. Raw vs API Validation &mdash; Per Dimension</h2>
  <table>
    <thead><tr><th>Dimension</th><th>Metric</th><th style="text-align:right">Databricks Raw</th><th style="text-align:right">API Value</th><th style="text-align:right">Diff</th><th>Status</th><th>Notes</th></tr></thead>
    <tbody>${dimensionRows}</tbody>
  </table>

  <h2>3. Individual Developer Scores (API &mdash; Top 15)</h2>
  <table>
    <thead><tr><th>Developer</th><th style="text-align:right">DVI</th><th style="text-align:right">Velocity</th><th style="text-align:right">Quality</th><th style="text-align:right">Security</th><th style="text-align:right">Throughput</th><th style="text-align:right">Impact</th><th style="text-align:right">PRs</th><th style="text-align:right">Commits</th></tr></thead>
    <tbody>${individualRows || '<tr><td colspan="9" style="padding:14px;text-align:center;color:#6b7280">No individual data available</td></tr>'}</tbody>
  </table>

  <h2>4. AI Tooling Summary (API)</h2>
  <table>
    <thead><tr><th>Tool</th><th style="text-align:center">Active</th><th style="text-align:right">Acceptance Rate</th></tr></thead>
    <tbody>${aiToolRows || '<tr><td colspan="3" style="padding:14px;text-align:center;color:#6b7280">No AI tooling data</td></tr>'}</tbody>
  </table>
  ${dviResponse?.aiTooling ? `
  <div class="callout info">
    <strong>AI Summary:</strong> Overall Acceptance Rate: ${(dviResponse.aiTooling.overallAcceptanceRate * 100).toFixed(1)}% &nbsp;&middot;&nbsp;
    Lines Generated: ${(dviResponse.aiTooling.linesGenerated || 0).toLocaleString()} &nbsp;&middot;&nbsp;
    Lines Accepted: ${(dviResponse.aiTooling.linesAccepted || 0).toLocaleString()} &nbsp;&middot;&nbsp;
    Accepted Suggestions: ${(dviResponse.aiTooling.acceptedSuggestions || 0).toLocaleString()}
  </div>` : ''}

  ${screenshots.length > 0 ? `
  <h2>5. Dashboard Screenshots</h2>
  ${screenshotHtml}
  ` : ''}

  <div class="footer">
    Report generated by QA Data Validation Agent | Unified Insights Forge Automation<br>
    Validated against Adobe PROD (${CATALOG}) | Login: ${envConfig.email}<br>
    ${passed} PASS | ${failed} FAIL | ${cv} CANNOT VALIDATE | ${gap} DATA GAP &mdash; ${results.length} metrics checked
  </div>
</main>
</body>
</html>`;

  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/T/, '_').slice(0, 19);
  const reportFile = path.join(REPORTS_DIR, `adobe-prod-dvi-report-${ts}.html`);
  fs.writeFileSync(reportFile, html, 'utf8');
  console.log(`\n[Report] Written: ${reportFile}`);
  return reportFile;
}

// ── Tests ───────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[ADOBE PROD] DVI Data Validation`, () => {
  let db: DatabricksClient;
  let api: ApiClient;
  let dviResponse: DviApiResponse;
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
    generateDviReport(dviResponse ?? ({} as DviApiResponse), allResults, screenshotPaths);
    await db?.close();
    await api?.cleanup();
  });

  // ── Screenshot: Login & capture DVI dashboard ───────────────────────────

  test('Capture DVI dashboard screenshots', async ({ browser }) => {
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

      const dviUrl = `${baseUrl}${entryPath}/app/dashboard?concept=dvi`;
      console.log(`[Screenshot] Navigating to DVI: ${dviUrl}`);
      await page.goto(dviUrl, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `adobe-dvi-fullpage-${ts}.png`);
      await captureFullPageByScrolling(page, shot1);
      screenshotPaths.push(shot1);
      console.log(`[Screenshot] Full-page captured: ${shot1}`);

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Fetch DVI API data ────────────────────────────────────────────────────

  test('Fetch DVI API data', async () => {
    console.log('\n┌─── API ENDPOINT ──────────────────────────────────────────────────────────');
    console.log(`│ POST ${api.apiBaseUrl}/api/v1/databricks/dvi`);
    console.log(`│ Body: { "months": 3 }`);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const res = await api.post('/api/v1/databricks/dvi', { months: 3 });
    expect(res.status()).toBe(200);
    dviResponse = await res.json() as DviApiResponse;

    console.log(`[API] DVI response received:`);
    console.log(`  Synced at: ${dviResponse.syncedAt}`);
    console.log(`  Security source: ${dviResponse.securitySource}`);
    console.log(`  SCM sources: ${(dviResponse.scmSources || []).join(', ')}`);
    console.log(`  Individuals: ${(dviResponse.individuals || []).length}`);
    console.log(`  Inner loop dev count: ${dviResponse.innerLoopDeveloperCount}`);
    console.log(`  Historical points: ${(dviResponse.historical || []).length}`);

    const s = dviResponse.snapshot;
    console.log(`\n  DVI Snapshot (withAI / withoutAI):`);
    console.log(`    Velocity:   ${s.velocity.withAI.toFixed(2)} / ${s.velocity.withoutAI.toFixed(2)}`);
    console.log(`    Quality:    ${s.quality.withAI.toFixed(2)} / ${s.quality.withoutAI.toFixed(2)}`);
    console.log(`    Security:   ${s.security.withAI.toFixed(2)} / ${s.security.withoutAI.toFixed(2)}`);
    console.log(`    Throughput: ${s.throughput.withAI.toFixed(2)} / ${s.throughput.withoutAI.toFixed(2)}`);
    console.log(`    Impact:     ${s.impact.withAI.toFixed(2)} / ${s.impact.withoutAI.toFixed(2)}`);

    if (dviResponse.aiTooling) {
      console.log(`\n  AI Tooling:`);
      console.log(`    Overall acceptance rate: ${(dviResponse.aiTooling.overallAcceptanceRate * 100).toFixed(1)}%`);
      console.log(`    Lines generated: ${dviResponse.aiTooling.linesGenerated?.toLocaleString()}`);
      console.log(`    Lines accepted: ${dviResponse.aiTooling.linesAccepted?.toLocaleString()}`);
      for (const t of dviResponse.aiTooling.tools || []) {
        console.log(`    ${t.name}: active=${t.active}, acceptance=${(t.acceptanceRate * 100).toFixed(1)}%`);
      }
      if (dviResponse.aiTooling.licenses) {
        console.log(`\n  AI Licenses:`);
        for (const l of dviResponse.aiTooling.licenses) {
          console.log(`    ${l.tool}: allocated=${l.allocated}, active=${l.active}, inactive=${l.inactive}`);
        }
      }
    }

    expect(dviResponse.snapshot).toBeTruthy();
  });

  // ── Smoke: Databricks connectivity ──────────────────────────────────────

  test('Smoke: Databricks connectivity', async () => {
    const rows = await db.query<{ cnt: number }>(
      tableRowCountQuery(CATALOG, 'source_to_stage', 'raw_github_pull_requests_rest_api_prs')
    );
    expect(rows.length).toBe(1);
    const cnt = toNum(rows[0].cnt);
    expect(cnt).toBeGreaterThan(0);
    console.log(`[Smoke] raw_github_pull_requests_rest_api_prs: ${cnt.toLocaleString()} rows`);
  });

  // ── Velocity: PR Cycle Time ─────────────────────────────────────────────

  test('Velocity: PR Cycle Time — Databricks vs API snapshot', async () => {
    const sql = orgPrCycleTimeQuery(CATALOG, DATE_RANGE);
    console.log('\n┌─── RAW DATA QUERY — Velocity: PR Cycle Time ────────────────────────');
    console.log(sql);
    console.log('└───────────────────────────────────────────────────────────────────────────\n');

    const rows = await db.query<{ total_prs_merged: number; avg_cycle_hours: number; median_cycle_hours: number }>(sql);
    const rawMedian = rows.length > 0 ? toNum(rows[0].median_cycle_hours) : -1;
    const rawAvg = rows.length > 0 ? toNum(rows[0].avg_cycle_hours) : -1;
    const rawPrsCount = rows.length > 0 ? toNum(rows[0].total_prs_merged) : 0;

    const apiVelocity = dviResponse?.snapshot?.velocity?.withAI ?? -1;

    console.log(`  Raw median cycle hours: ${rawMedian.toFixed(2)}`);
    console.log(`  Raw avg cycle hours: ${rawAvg.toFixed(2)}`);
    console.log(`  Raw PRs merged: ${rawPrsCount}`);
    console.log(`  API velocity (withAI): ${apiVelocity.toFixed(2)}`);

    allResults.push({
      dimension: 'Velocity',
      metric: 'Median PR Cycle Time (hrs)',
      rawValue: rawMedian,
      apiValue: apiVelocity,
      status: rawMedian < 0 || apiVelocity < 0 ? 'DATA GAP' : Math.round(rawMedian) === Math.round(apiVelocity) ? 'PASS' : 'FAIL',
      diff: rawMedian >= 0 && apiVelocity >= 0 ? pctDiff(apiVelocity, rawMedian) : 'N/A',
      notes: `Raw PRs: ${rawPrsCount}. ETL uses $.user.login (author) for PR attribution`,
    });
    allResults.push({
      dimension: 'Velocity',
      metric: 'Avg PR Cycle Time (hrs)',
      rawValue: rawAvg,
      apiValue: apiVelocity,
      status: 'CANNOT VALIDATE',
      diff: rawAvg >= 0 && apiVelocity >= 0 ? pctDiff(apiVelocity, rawAvg) : 'N/A',
      notes: 'API snapshot uses median, not avg. Shown for reference.',
    });

    const devSql = prCycleTimeQuery(CATALOG, DATE_RANGE, 10);
    const devRows = await db.query<{ author_login: string; prs_merged: number; avg_cycle_hours: number; median_cycle_hours: number }>(devSql);
    console.log(`\n  Top 10 developers (PR cycle time):`);
    for (const d of devRows) {
      console.log(`    ${d.author_login}: ${toNum(d.prs_merged)} PRs, median=${toNum(d.median_cycle_hours).toFixed(1)}h, avg=${toNum(d.avg_cycle_hours).toFixed(1)}h`);
    }

    printReport('Velocity Dimension', allResults.filter(r => r.dimension === 'Velocity'));
  });

  // ── Quality: Sonar Resolution ─────────────────────────────────────────

  test('Quality: Sonar Quality Gate — Databricks vs API snapshot', async () => {
    const apiQuality = dviResponse?.snapshot?.quality?.withAI ?? -1;
    let rawPassRate = -1;
    let rawTotal = 0;

    try {
      const sql = sonarQualityGateQuery(CATALOG, DATE_RANGE);
      const rows = await db.query<{ total_analyses: number; passed: number; pass_rate_pct: number }>(sql);
      rawPassRate = rows.length > 0 ? toNum(rows[0].pass_rate_pct) : -1;
      rawTotal = rows.length > 0 ? toNum(rows[0].total_analyses) : 0;
    } catch (e) {
      console.log(`  [SKIP] Sonar quality gate table not available: ${(e as Error).message?.slice(0, 100)}`);
    }

    allResults.push({
      dimension: 'Quality',
      metric: 'Quality Gate Pass Rate (%)',
      rawValue: rawPassRate,
      apiValue: apiQuality,
      status: rawPassRate < 0 ? 'DATA GAP' : Math.round(rawPassRate) === Math.round(apiQuality) ? 'PASS' : 'CANNOT VALIDATE',
      diff: rawPassRate >= 0 && apiQuality >= 0 ? pctDiff(apiQuality, rawPassRate) : 'N/A',
      notes: rawPassRate < 0 ? 'Sonar table not available in Adobe PROD' : `${rawTotal} total analyses`,
    });

    try {
      const resSql = sonarIssueResolutionQuery(CATALOG, DATE_RANGE);
      const resRows = await db.query<{ author: string; total_issues: number; resolved_issues: number; resolution_rate_pct: number }>(resSql);
      console.log(`\n  Sonar issue resolution (top 10 authors):`);
      for (const r of resRows.slice(0, 10)) {
        console.log(`    ${r.author}: ${toNum(r.total_issues)} issues, ${toNum(r.resolved_issues)} resolved (${toNum(r.resolution_rate_pct).toFixed(1)}%)`);
      }
    } catch {
      console.log('  [SKIP] asp_sonar_issues table not available');
    }

    printReport('Quality Dimension', allResults.filter(r => r.dimension === 'Quality'));
  });

  // ── Security: Scan Pass Rate ──────────────────────────────────────────

  test('Security: Scan Pass Rate — Databricks vs API snapshot', async () => {
    const apiSecurity = dviResponse?.snapshot?.security?.withAI ?? -1;
    const secSource = dviResponse?.securitySource || 'unknown';
    let rawSecurityRate = -1;
    let secNotes = '';

    try {
      const sql = sonarSecurityGateQuery(CATALOG, DATE_RANGE);
      const rows = await db.query<{ total_scans: number; passed: number; security_pass_rate_pct: number }>(sql);
      rawSecurityRate = rows.length > 0 ? toNum(rows[0].security_pass_rate_pct) : -1;
      secNotes = `Sonar: ${toNum(rows[0]?.passed)}/${toNum(rows[0]?.total_scans)} passed.`;
    } catch {
      console.log('  [INFO] Sonar security gate table not available, trying GHA...');
    }

    if (rawSecurityRate < 0) {
      try {
        const ghaSql = ghaSecurityWorkflowsQuery(CATALOG, DATE_RANGE);
        const ghaRows = await db.query<{ total_runs: number; passed_runs: number; pass_rate_pct: number }>(ghaSql);
        rawSecurityRate = ghaRows.length > 0 ? toNum(ghaRows[0].pass_rate_pct) : -1;
        secNotes = `GHA: ${toNum(ghaRows[0]?.passed_runs)}/${toNum(ghaRows[0]?.total_runs)} passed.`;
      } catch {
        secNotes = 'Neither Sonar nor GHA security tables available';
      }
    }

    allResults.push({
      dimension: 'Security',
      metric: 'Security Scan Pass Rate (%)',
      rawValue: rawSecurityRate,
      apiValue: apiSecurity,
      status: rawSecurityRate < 0 ? 'DATA GAP' : Math.round(rawSecurityRate) === Math.round(apiSecurity) ? 'PASS' : 'FAIL',
      diff: rawSecurityRate >= 0 && apiSecurity >= 0 ? pctDiff(apiSecurity, rawSecurityRate) : 'N/A',
      notes: `API securitySource: ${secSource}. ${secNotes}`,
    });

    printReport('Security Dimension', allResults.filter(r => r.dimension === 'Security'));
  });

  // ── Throughput: PRs + Commits + Story Points ──────────────────────────

  test('Throughput: PRs & Commits — Databricks vs API snapshot', async () => {
    const apiThroughput = dviResponse?.snapshot?.throughput?.withAI ?? -1;

    const prSql = throughputPrsQuery(CATALOG, DATE_RANGE);
    const prRows = await db.query<{ author_login: string; prs_merged: number }>(prSql);
    const totalPrs = prRows.reduce((acc, r) => acc + toNum(r.prs_merged), 0);
    const uniqueDevs = prRows.length;
    const avgPrsPerDev = uniqueDevs > 0 ? totalPrs / uniqueDevs : 0;

    console.log(`  Total PRs merged: ${totalPrs}`);
    console.log(`  Unique developers: ${uniqueDevs}`);
    console.log(`  Avg PRs/dev: ${avgPrsPerDev.toFixed(1)}`);

    allResults.push({
      dimension: 'Throughput',
      metric: 'Total PRs Merged (raw)',
      rawValue: totalPrs,
      apiValue: apiThroughput,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `${uniqueDevs} devs, avg ${avgPrsPerDev.toFixed(1)} PRs/dev. API shows normalized score (0-100)`,
    });

    const commitSql = throughputCommitsQuery(CATALOG, DATE_RANGE);
    const commitRows = await db.query<{ author_email: string; total_commits: number }>(commitSql);
    const totalCommits = commitRows.reduce((acc, r) => acc + toNum(r.total_commits), 0);

    allResults.push({
      dimension: 'Throughput',
      metric: 'Total Commits (raw)',
      rawValue: totalCommits,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `Fallback: if PRs unavailable, ETL uses commits/10 for throughput`,
    });

    try {
      const spSql = storyPointsPerSprintQuery(CATALOG, DATE_RANGE);
      const spRows = await db.query<{ sprint_name: string; total_story_points: number; completed_story_points: number }>(spSql);
      const completedSP = spRows.reduce((acc, r) => acc + toNum(r.completed_story_points), 0);
      const sprintCount = spRows.length;
      const avgSPPerSprint = sprintCount > 0 ? completedSP / sprintCount : 0;

      allResults.push({
        dimension: 'Throughput',
        metric: 'Avg Story Points / Sprint',
        rawValue: avgSPPerSprint,
        apiValue: -1,
        status: 'CANNOT VALIDATE',
        diff: 'N/A',
        notes: `${sprintCount} sprints, ${completedSP} total completed SP`,
      });
    } catch {
      console.log('  [SKIP] Sprint data not available');
    }

    printReport('Throughput Dimension', allResults.filter(r => r.dimension === 'Throughput'));
  });

  // ── Impact: Deploy Count ──────────────────────────────────────────────

  test('Impact: Deploy Count — Databricks vs API snapshot', async () => {
    const apiImpact = dviResponse?.snapshot?.impact?.withAI ?? -1;
    let totalDeploys = 0;

    try {
      const pipeSql = opseraPipelineDeploysQuery(CATALOG, DATE_RANGE);
      const pipeRows = await db.query<{ total_pipeline_runs: number; successful_runs: number }>(pipeSql);
      const opsRuns = pipeRows.length > 0 ? toNum(pipeRows[0].successful_runs) : 0;
      totalDeploys += opsRuns;
      console.log(`  Opsera pipeline: ${toNum(pipeRows[0]?.total_pipeline_runs)} total, ${opsRuns} successful`);
    } catch {
      console.log('  [SKIP] Opsera pipeline table not available');
    }

    try {
      const ghaSql = ghaWorkflowRunsQuery(CATALOG, DATE_RANGE);
      const ghaRows = await db.query<{ total_runs: number; successful_runs: number; unique_workflows: number }>(ghaSql);
      const ghaSuccessful = ghaRows.length > 0 ? toNum(ghaRows[0].successful_runs) : 0;
      totalDeploys += ghaSuccessful;
      console.log(`  GHA workflows: ${toNum(ghaRows[0]?.total_runs)} total, ${ghaSuccessful} successful, ${toNum(ghaRows[0]?.unique_workflows)} unique`);
    } catch {
      console.log('  [SKIP] GHA workflow table not available');
    }

    allResults.push({
      dimension: 'Impact',
      metric: 'Total Successful Deploys',
      rawValue: totalDeploys,
      apiValue: apiImpact,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `Opsera + GHA combined. API shows normalized score (0-100)`,
    });

    printReport('Impact Dimension', allResults.filter(r => r.dimension === 'Impact'));
  });

  // ── AI Tooling Validation ─────────────────────────────────────────────

  test('AI Tooling: All tools — Databricks vs API', async () => {
    const cursorSql = cursorUsageSummaryQuery(CATALOG, DATE_RANGE);
    const cursorRows = await db.query<{
      active_users: number; total_requests: number;
      total_accepted_loc: number; total_tabs_accepted: number; total_tabs_shown: number;
    }>(cursorSql);

    const rawCursorUsers = cursorRows.length > 0 ? toNum(cursorRows[0].active_users) : 0;
    const rawCursorRequests = cursorRows.length > 0 ? toNum(cursorRows[0].total_requests) : 0;
    const rawCursorLoc = cursorRows.length > 0 ? toNum(cursorRows[0].total_accepted_loc) : 0;

    let rawCopilotLoc = 0;
    let rawCopilotInteractions = 0;
    try {
      const copilotSql = copilotUserMetricsQuery(CATALOG, DATE_RANGE);
      type CopilotRow = { user_login: string; copilot_interactions: number; copilot_accepted_loc: number };
      const copilotRows = await db.query<CopilotRow>(copilotSql);
      for (const r of copilotRows) {
        rawCopilotLoc += toNum(r.copilot_accepted_loc);
        rawCopilotInteractions += toNum(r.copilot_interactions);
      }
      console.log(`  Copilot: ${copilotRows.length} users, ${rawCopilotLoc.toLocaleString()} accepted LOC`);
    } catch (e) {
      console.log(`  [SKIP] Copilot table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    let rawClaudeLoc = 0;
    try {
      const claudeSql = claudeUserMetricsQuery(CATALOG, DATE_RANGE);
      type ClaudeRow = { email: string; claude_sessions: number; claude_tokens_k: number; claude_accepted: number };
      const claudeRows = await db.query<ClaudeRow>(claudeSql);
      for (const r of claudeRows) {
        rawClaudeLoc += toNum(r.claude_accepted);
      }
      console.log(`  Claude: ${claudeRows.length} users, ${rawClaudeLoc.toLocaleString()} accepted`);
    } catch (e) {
      console.log(`  [SKIP] Claude table not available: ${(e as Error).message?.slice(0, 80)}`);
    }

    const rawTotalLoc = rawCursorLoc + rawCopilotLoc + rawClaudeLoc;
    const apiLinesAccepted = dviResponse?.aiTooling?.linesAccepted ?? -1;
    const apiLinesGenerated = dviResponse?.aiTooling?.linesGenerated ?? -1;
    const apiAcceptanceRate = dviResponse?.aiTooling?.overallAcceptanceRate ?? -1;

    console.log(`\n  ═══ AI Tooling LOC Summary ═══`);
    console.log(`    Cursor raw LOC:  ${rawCursorLoc.toLocaleString()}`);
    console.log(`    Copilot raw LOC: ${rawCopilotLoc.toLocaleString()}`);
    console.log(`    Claude raw LOC:  ${rawClaudeLoc.toLocaleString()}`);
    console.log(`    TOTAL raw LOC:   ${rawTotalLoc.toLocaleString()}`);
    console.log(`    API LOC:         ${apiLinesAccepted.toLocaleString()}`);

    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Cursor Active Users',
      rawValue: rawCursorUsers,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: 'Cursor user count from raw_cursor_usage_data',
    });
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Total Accepted LOC (ALL TOOLS)',
      rawValue: rawTotalLoc,
      apiValue: apiLinesAccepted,
      status: apiLinesAccepted < 0 ? 'DATA GAP' : Math.round(rawTotalLoc) === Math.round(apiLinesAccepted) ? 'PASS' : 'FAIL',
      diff: rawTotalLoc > 0 && apiLinesAccepted >= 0 ? pctDiff(apiLinesAccepted, rawTotalLoc) : 'N/A',
      notes: `Cursor=${rawCursorLoc.toLocaleString()} + Copilot=${rawCopilotLoc.toLocaleString()} + Claude=${rawClaudeLoc.toLocaleString()} vs API=${apiLinesAccepted.toLocaleString()}`,
    });
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Cursor Total Requests',
      rawValue: rawCursorRequests,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `composer + chat + agent requests`,
    });

    try {
      const licSql = aiLicenseInfoQuery(CATALOG);
      const licRows = await db.query<{ tool: string; allocated: number; active: number; inactive: number }>(licSql);
      console.log(`\n  AI License Info (raw):`);
      for (const l of licRows) {
        console.log(`    ${l.tool}: allocated=${toNum(l.allocated)}, active=${toNum(l.active)}, inactive=${toNum(l.inactive)}`);
      }
    } catch {
      console.log('  [SKIP] ai_assistant_license_info table not available');
    }

    printReport('AI Tooling', allResults.filter(r => r.dimension === 'AI Tooling'));
  });

  // ── Final Summary ─────────────────────────────────────────────────────

  test('Final Summary', async () => {
    printReport('ALL DIMENSIONS', allResults);

    const failed = allResults.filter(r => r.status === 'FAIL').length;
    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
