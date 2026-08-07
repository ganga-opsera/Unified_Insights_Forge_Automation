/**
 * Elevance PROD — DVI Data Validation
 *
 * Validates the DVI pipeline for Elevance PROD by comparing:
 *   Pre-captured Databricks raw data (elevance_prod catalog) → API response → UI screenshots
 *
 * Raw data was captured from a Databricks Notebook session (no direct SQL connection
 * available due to security restrictions). The captured results are stored in
 * elevance-prod-raw-data.json alongside this file.
 *
 * Elevance toolchain: Bitbucket On-Prem + GitHub Copilot + Jira
 * (No Cursor, Claude, Windsurf, SonarQube, or GitLab)
 *
 * Run:  npx playwright test tests/data-validation/elevance-prod-dvi-validation.spec.ts
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig, buildVisualForgeEntryUrl } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

// Always use Elevance PROD — this test is Elevance-specific regardless of .env
const envConfig = (() => {
  const base = resolveVisualForgeEnvConfig();
  return {
    ...base,
    environment: 'elevance' as const,
    baseUrl: 'https://portal.opsera.io',
    entryPath: '/unifiedinsights',
    email: process.env.VISUAL_FORGE_ELEVANCE_EMAIL ?? base.email,
    password: process.env.VISUAL_FORGE_ELEVANCE_PASSWORD ?? base.password,
  };
})();
const { environment } = envConfig;

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');
const RAW_DATA_PATH = path.join(__dirname, 'elevance-prod-raw-data.json');

type ElevanceRawData = {
  metadata: { catalog: string; captured_at: string; date_range: { fromDate: string; toDate: string } };
  source_tools: {
    scm: { primary: string; bitbucket: { raw_prs: number; raw_commits: number; raw_repos: number; raw_users: number; status: string }; github: { raw_commits: number; raw_prs: number } };
    ai_tools: { copilot: { active_users: number; total_interactions: number; total_accepted_loc: number; licensed_users: number; teams: number }; cursor: { status: string }; claude: { status: string }; windsurf: { status: string } };
    quality_security: { sonarqube: { status: string } };
    cicd: { github_actions_runs: number; pipeline_activities: number };
    project_management: { jira: { issues: number; sprints: number; sprint_issues: number } };
  };
  consumption_layer: {
    commits_prs: { rows: number };
    pull_requests: { rows: number };
    pr_metric_view: { rows: number };
    ai_code_assistant_usage_user_level: { rows: number };
    ai_assistant_license_info: { rows: number };
    ai_assistant_acceptance_info: { rows: number };
    copilot_team_metrics: { rows: number };
    team_members_relation: { rows: number };
  };
  validation_runner_output: Record<string, Record<string, unknown>>;
};

// ── Types ───────────────────────────────────────────────────────────────────

type DviDimensionPair = { withAI: number; withoutAI: number };

type DviSnapshot = {
  velocity: DviDimensionPair;
  quality: DviDimensionPair;
  security: DviDimensionPair;
  throughput: DviDimensionPair;
  impact: DviDimensionPair;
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
  individuals: Array<{
    id: string; name: string; email?: string; role: string;
    dvi: number; velocity: number; quality: number; security: number;
    throughput: number; impact: number; aiAdoption: number; prs: number; commits: number;
  }>;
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
  status: 'PASS' | 'FAIL' | 'DATA GAP' | 'CANNOT VALIDATE' | 'NO SOURCE';
  diff: string;
  notes: string;
};

// ── Helpers ─────────────────────────────────────────────────────────────────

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
  console.log(`ELEVANCE PROD — DVI VALIDATION — ${title}`);
  console.log(`Environment: ${environment.toUpperCase()} | Catalog: elevance_prod | Raw data: pre-captured`);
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
  const noSrc = results.filter(r => r.status === 'NO SOURCE').length;
  console.log('\n' + '='.repeat(120));
  console.log(`SUMMARY: ${passed} PASS | ${failed} FAIL | ${cv} CANNOT VALIDATE | ${gap} DATA GAP | ${noSrc} NO SOURCE  (total: ${total})`);
  console.log('='.repeat(120) + '\n');
}

// ── Report Generation ───────────────────────────────────────────────────────

function generateReport(
  rawData: ElevanceRawData,
  dviResponse: DviApiResponse,
  results: ValidationRow[],
  screenshots: string[],
): string {
  ensureDirs();

  const passed = results.filter(r => r.status === 'PASS').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cv = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const gap = results.filter(r => r.status === 'DATA GAP').length;
  const noSrc = results.filter(r => r.status === 'NO SOURCE').length;
  const total = results.length;
  const ts = new Date().toISOString().replace(/[:.]/g, '-').replace(/T/, '_').slice(0, 19);

  const screenshotHtml = screenshots.map(s => {
    const rel = path.relative(REPORTS_DIR, s);
    return `<div class="screenshot"><img src="${rel}" alt="screenshot" style="max-width:100%;border:1px solid #ccc;border-radius:6px;"/></div>`;
  }).join('\n');

  const sourceToolRows = [
    ['Bitbucket (SCM)', 'ACTIVE', `${rawData.source_tools.scm.bitbucket.raw_prs} PRs, ${rawData.source_tools.scm.bitbucket.raw_commits} commits, ${rawData.source_tools.scm.bitbucket.raw_repos} repos`],
    ['GitHub (SCM)', 'MINIMAL', `${rawData.source_tools.scm.github.raw_commits} commits, ${rawData.source_tools.scm.github.raw_prs} PRs`],
    ['GitHub Copilot', 'ACTIVE', `${rawData.source_tools.ai_tools.copilot.active_users.toLocaleString()} users, ${rawData.source_tools.ai_tools.copilot.total_accepted_loc.toLocaleString()} LOC, ${rawData.source_tools.ai_tools.copilot.total_interactions.toLocaleString()} interactions`],
    ['Cursor', rawData.source_tools.ai_tools.cursor.status, 'No data — not used by Elevance'],
    ['Claude', rawData.source_tools.ai_tools.claude.status, 'Table not found in elevance_prod'],
    ['Windsurf', rawData.source_tools.ai_tools.windsurf.status, 'No data — not used by Elevance'],
    ['SonarQube', rawData.source_tools.quality_security.sonarqube.status, 'Not integrated — no Quality/Security data'],
    ['Jira', 'ACTIVE', `${rawData.source_tools.project_management.jira.issues.toLocaleString()} issues, ${rawData.source_tools.project_management.jira.sprints} sprints`],
    ['GitHub Actions', 'ACTIVE', `${rawData.source_tools.cicd.github_actions_runs.toLocaleString()} runs`],
  ];

  const sourceToolHtml = sourceToolRows.map(([tool, status, detail]) => {
    const cls = status === 'ACTIVE' ? 'pass' : status === 'MINIMAL' ? 'warn' : 'fail';
    return `<tr><td><strong>${tool}</strong></td><td class="${cls}">${status}</td><td>${detail}</td></tr>`;
  }).join('\n');

  const resultRows = results.map(r => {
    const cls = r.status === 'PASS' ? 'pass' : r.status === 'FAIL' ? 'fail' : r.status === 'NO SOURCE' ? 'no-source' : 'warn';
    const rawStr = r.rawValue >= 0 ? r.rawValue.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—';
    const apiStr = r.apiValue >= 0 ? r.apiValue.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—';
    return `<tr><td>${r.dimension}</td><td>${r.metric}</td><td class="mono">${rawStr}</td><td class="mono">${apiStr}</td><td class="${cls}"><strong>${r.status}</strong></td><td class="mono">${r.diff}</td><td>${r.notes}</td></tr>`;
  }).join('\n');

  const s = dviResponse?.snapshot;
  const snapshotHtml = s ? `
    <table>
      <tr><th>Dimension</th><th>With AI</th><th>Without AI</th><th>Lift</th></tr>
      ${(['velocity', 'quality', 'security', 'throughput', 'impact'] as const).map(d => {
        const w = s[d]?.withAI ?? 0;
        const wo = s[d]?.withoutAI ?? 0;
        const lift = wo > 0 ? ((w - wo) / wo * 100).toFixed(1) + '%' : 'N/A';
        return `<tr><td><strong>${d.charAt(0).toUpperCase() + d.slice(1)}</strong></td><td class="mono">${w.toFixed(2)}</td><td class="mono">${wo.toFixed(2)}</td><td class="mono">${lift}</td></tr>`;
      }).join('\n')}
    </table>` : '<p>No snapshot data available</p>';

  const toolsHtml = dviResponse?.aiTooling?.tools?.map(t =>
    `<tr><td><strong>${t.name}</strong></td><td>${t.active ? '✅ Active' : '❌ Inactive'}</td><td class="mono">${(t.acceptanceRate * 100).toFixed(1)}%</td></tr>`
  ).join('\n') || '';

  const licenseHtml = (dviResponse?.aiTooling?.licenses ?? []).length > 0
    ? (dviResponse?.aiTooling?.licenses ?? []).map(l => {
        const util = l.allocated > 0 ? (l.active / l.allocated * 100).toFixed(1) + '%' : 'N/A';
        return `<tr><td><strong>${l.tool}</strong></td><td class="mono">${l.allocated.toLocaleString()}</td><td class="mono">${l.active.toLocaleString()}</td><td class="mono">${l.inactive.toLocaleString()}</td><td class="mono">${util}</td></tr>`;
      }).join('\n')
    : '';

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Elevance PROD — DVI Data Validation Report</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; margin: 20px; background: #f8f9fa; color: #212529; }
  .container { max-width: 1400px; margin: 0 auto; }
  h1 { color: #1a237e; border-bottom: 3px solid #1a237e; padding-bottom: 10px; }
  h2 { color: #283593; margin-top: 32px; border-left: 4px solid #283593; padding-left: 12px; }
  .meta { background: #e8eaf6; padding: 16px; border-radius: 8px; margin: 16px 0; }
  .meta strong { color: #1a237e; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; }
  th, td { border: 1px solid #ccc; padding: 8px 12px; text-align: left; font-size: 14px; }
  th { background: #e8eaf6; font-weight: 600; }
  .pass { background: #e8f5e9; color: #2e7d32; font-weight: bold; }
  .fail { background: #ffebee; color: #c62828; font-weight: bold; }
  .warn { background: #fff3e0; color: #e65100; }
  .no-source { background: #f3e5f5; color: #6a1b9a; font-weight: bold; }
  .mono { font-family: 'SF Mono', Consolas, monospace; }
  .summary-grid { display: flex; gap: 16px; margin: 20px 0; flex-wrap: wrap; }
  .summary-card { flex: 1; min-width: 140px; background: #fff; border-radius: 10px; padding: 16px; text-align: center; box-shadow: 0 2px 6px rgba(0,0,0,0.1); }
  .summary-card .value { font-size: 28px; font-weight: bold; }
  .summary-card .label { font-size: 12px; color: #666; margin-top: 4px; }
  .card-green { border-top: 4px solid #4caf50; }
  .card-red { border-top: 4px solid #f44336; }
  .card-orange { border-top: 4px solid #ff9800; }
  .card-blue { border-top: 4px solid #2196f3; }
  .card-purple { border-top: 4px solid #9c27b0; }
  .critical { background: #ffebee; border-left: 4px solid #c62828; padding: 14px 18px; border-radius: 0 8px 8px 0; margin: 10px 0; }
  .critical strong { color: #c62828; }
  .finding { background: #fff; border: 1px solid #ddd; border-radius: 8px; padding: 16px; margin: 12px 0; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
  .screenshot { margin: 12px 0; }
  .footnote { font-size: 12px; color: #888; margin-top: 40px; border-top: 1px solid #ddd; padding-top: 10px; }
</style>
</head>
<body>
<div class="container">

<h1>Elevance PROD &mdash; DVI Data Validation Report</h1>

<div class="meta">
  <strong>Date:</strong> ${new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })} &nbsp;|&nbsp;
  <strong>Environment:</strong> Elevance PROD (portal.opsera.io) &nbsp;|&nbsp;
  <strong>Login:</strong> ${envConfig.email} &nbsp;|&nbsp;
  <strong>Raw Data Catalog:</strong> elevance_prod &nbsp;|&nbsp;
  <strong>Raw Data Captured:</strong> ${rawData.metadata.captured_at} &nbsp;|&nbsp;
  <strong>Date Range:</strong> ${rawData.metadata.date_range.fromDate} → ${rawData.metadata.date_range.toDate} (90 days)
</div>

<div class="summary-grid">
  <div class="summary-card card-green"><div class="value">${passed}</div><div class="label">PASS</div></div>
  <div class="summary-card card-red"><div class="value">${failed}</div><div class="label">FAIL</div></div>
  <div class="summary-card card-orange"><div class="value">${cv}</div><div class="label">CANNOT VALIDATE</div></div>
  <div class="summary-card card-blue"><div class="value">${gap}</div><div class="label">DATA GAP</div></div>
  <div class="summary-card card-purple"><div class="value">${noSrc}</div><div class="label">NO SOURCE</div></div>
</div>

<h2>1. Source Tool Availability (Elevance PROD)</h2>
<div class="finding">
<p><strong>Primary SCM:</strong> Bitbucket On-Prem &nbsp;|&nbsp; <strong>Primary AI:</strong> GitHub Copilot &nbsp;|&nbsp; <strong>Project Mgmt:</strong> Jira</p>
<table>
  <tr><th>Tool</th><th>Status</th><th>Details</th></tr>
  ${sourceToolHtml}
</table>
</div>

<h2>2. DVI API Snapshot</h2>
<div class="finding">
${snapshotHtml}

<h3 style="margin-top:16px">AI Tools (from API)</h3>
<table>
  <tr><th>Tool</th><th>Status</th><th>Acceptance Rate</th></tr>
  ${toolsHtml}
</table>
<p><strong>Overall Acceptance Rate (API):</strong> <span class="mono">${dviResponse?.aiTooling ? (dviResponse.aiTooling.overallAcceptanceRate * 100).toFixed(1) + '%' : 'N/A'}</span>
&nbsp;|&nbsp; <strong>Lines Generated:</strong> <span class="mono">${dviResponse?.aiTooling?.linesGenerated?.toLocaleString() ?? 'N/A'}</span>
&nbsp;|&nbsp; <strong>Lines Accepted:</strong> <span class="mono">${dviResponse?.aiTooling?.linesAccepted?.toLocaleString() ?? 'N/A'}</span>
&nbsp;|&nbsp; <strong>SCM Sources:</strong> ${(dviResponse?.scmSources || []).join(', ') || 'N/A'}
&nbsp;|&nbsp; <strong>Individuals:</strong> ${dviResponse?.individuals?.length ?? 0}
</p>
</div>

<h2>3. Raw vs API Validation Results</h2>
<div class="finding">
<table>
  <tr><th>Dimension</th><th>Metric</th><th>Raw (Databricks)</th><th>API</th><th>Status</th><th>Diff</th><th>Notes</th></tr>
  ${resultRows}
</table>
</div>

${screenshots.length > 0 ? `
<h2>4. DVI Dashboard Screenshots</h2>
<div class="finding">
${screenshotHtml}
</div>` : ''}

<h2>5. AI License Data (from API)</h2>
<div class="finding">
${licenseHtml ? `
<table>
  <tr><th>Tool</th><th>Allocated</th><th>Active</th><th>Inactive</th><th>Utilization</th></tr>
  ${licenseHtml}
</table>` : `
<div class="critical">
  <strong>No license data returned by the DVI API.</strong><br>
  The API did not include license information in its response, yet the <code>ai_assistant_license_info</code> table in
  <code>elevance_prod</code> has <strong>288 rows</strong> and <code>copilot_licensed_users</code> has <strong>2,229 users</strong>.
  <br><br>
  <strong>Expected from raw data:</strong> Copilot &mdash; 2,229 allocated seats, 1,414 active users (63.4% utilization).
  <br>The DVI API endpoint may not be querying the license tables for this tenant.
</div>`}
</div>

<h2>6. Action Plans for Dev Team</h2>

<div class="finding" style="border-left: 4px solid #c62828; border-radius: 0 8px 8px 0;">
<h3 style="color:#c62828; margin-top:0;">P0 &mdash; Critical (Must Fix Before Next Release)</h3>
<table>
  <tr><th style="width:40px">#</th><th style="width:280px">Issue</th><th>Details</th><th style="width:120px">Owner</th><th style="width:100px">Validation</th></tr>
  <tr>
    <td><strong>1</strong></td>
    <td><strong>Copilot Accepted LOC &mdash; 65x Discrepancy</strong></td>
    <td>
      Raw (<code>elevance_prod</code>): <strong>20,078,069 LOC</strong><br>
      API response: <strong>308,443 LOC</strong><br>
      The API is returning only ~1.5% of actual LOC. Trace the aggregation path:<br>
      <code>raw_github_copilot_28_days_user_metrics_variant_temp</code> (309K rows) &rarr;
      <code>ai_code_assistant_usage_user_level</code> (1.3M rows) &rarr; API <code>linesAccepted</code>.<br>
      Check if the API sums <code>loc_added_sum</code> or a different field. Also verify date filter and tenant isolation.
    </td>
    <td>Backend Dev</td>
    <td>Re-run this test</td>
  </tr>
  <tr>
    <td><strong>2</strong></td>
    <td><strong>Acceptance Rate &times;100 Bug</strong></td>
    <td>
      API returns <code>overallAcceptanceRate = 19.96</code> (displayed as 1996%).<br>
      Correct value: <strong>20.0%</strong> (308,443 / 1,545,104).<br>
      The rate is already a fraction (0.1996) but gets multiplied by 100 twice &mdash; once in the backend and once in the frontend.<br>
      Fix: Ensure the API returns the rate as a decimal (0.1996) and the UI multiplies once.
    </td>
    <td>Backend Dev</td>
    <td>Re-run this test</td>
  </tr>
  <tr>
    <td><strong>3</strong></td>
    <td><strong>Quality Score Shown Without SonarQube</strong></td>
    <td>
      API returns <code>quality.withAI = 100.00</code> but <strong>no SonarQube tables exist</strong> in <code>elevance_prod</code>.<br>
      This misleads users &mdash; a score of 100 implies perfect quality when no data was analyzed.<br>
      Fix: When quality source tables are missing, return <code>null</code> or a sentinel value, and the UI should display &ldquo;Not Configured&rdquo; instead of a score.
    </td>
    <td>Backend + Frontend</td>
    <td>Re-run this test</td>
  </tr>
  <tr>
    <td><strong>4</strong></td>
    <td><strong>Security Score Shown Without Scan Data</strong></td>
    <td>
      API returns <code>security.withAI = 39.52</code> with <code>securitySource = "gha"</code>.<br>
      However, <strong>all security-related tables are empty</strong> (code scanning, secret scanning, dependabot &mdash; all 0 rows).<br>
      The GHA workflow runs (57K) exist but no security-specific workflow data is present.<br>
      Fix: Validate that the security source actually has relevant data before computing a score.
    </td>
    <td>Backend + Frontend</td>
    <td>Re-run this test</td>
  </tr>
</table>
</div>

<div class="finding" style="border-left: 4px solid #e65100; border-radius: 0 8px 8px 0;">
<h3 style="color:#e65100; margin-top:0;">P1 &mdash; High (Fix Within Sprint)</h3>
<table>
  <tr><th style="width:40px">#</th><th style="width:280px">Issue</th><th>Details</th><th style="width:120px">Owner</th></tr>
  <tr>
    <td><strong>5</strong></td>
    <td><strong>Per-Tenant Tool Detection</strong></td>
    <td>
      The UI should dynamically detect which tools are available per tenant instead of showing all tools.<br>
      Elevance only uses: <strong>Bitbucket + Copilot + Jira + GitHub Actions</strong>.<br>
      Cursor (0 rows), Claude (table missing), Windsurf (0 rows), SonarQube (missing) should not appear.<br>
      Implement a <code>/api/v1/tenant/available-tools</code> endpoint that scans raw tables and returns active sources.
    </td>
    <td>Platform Team</td>
  </tr>
  <tr>
    <td><strong>6</strong></td>
    <td><strong>License Data Not Returned by DVI API</strong></td>
    <td>
      The <code>/api/v1/databricks/dvi</code> endpoint returned an <strong>empty licenses array</strong>.<br>
      Yet <code>ai_assistant_license_info</code> has 288 rows and <code>copilot_licensed_users</code> has 2,229 users.<br>
      Expected: Copilot &mdash; 2,229 allocated, ~1,414 active (63.4% utilization).<br>
      Fix: Ensure the DVI API queries the license tables for this tenant.
    </td>
    <td>Backend Dev</td>
  </tr>
  <tr>
    <td><strong>7</strong></td>
    <td><strong>Copilot Active Users Mismatch (1,414 vs 1,357)</strong></td>
    <td>
      Raw data: <strong>1,414</strong> distinct users in <code>raw_github_copilot_28_days_user_metrics_variant_temp</code>.<br>
      API <code>innerLoopDeveloperCount</code>: <strong>1,357</strong> (4% less).<br>
      Possible causes: different date window, user deduplication logic, or filtering criteria.<br>
      Investigate: Does the API exclude certain user types (bots, service accounts)?
    </td>
    <td>Backend Dev</td>
  </tr>
  <tr>
    <td><strong>8</strong></td>
    <td><strong>Schema Compatibility for elevance_prod</strong></td>
    <td>
      The <code>commits_prs</code> table in <code>elevance_prod</code> uses <code>commit_author</code> instead of <code>author_email</code>.<br>
      Queries targeting <code>author_email</code> fail with <code>UNRESOLVED_COLUMN</code>.<br>
      Also: <code>is_cursor_commit</code> does not exist &mdash; use <code>copilot_commit_flag</code> / <code>cursor_commit_flag</code>.<br>
      Fix: Make ETL queries schema-aware or use column aliasing.
    </td>
    <td>Data Engineering</td>
  </tr>
</table>
</div>

<div class="finding" style="border-left: 4px solid #1565c0; border-radius: 0 8px 8px 0;">
<h3 style="color:#1565c0; margin-top:0;">P2 &mdash; Medium (Plan for Next Sprint)</h3>
<table>
  <tr><th style="width:40px">#</th><th style="width:280px">Issue</th><th>Details</th><th style="width:120px">Owner</th></tr>
  <tr>
    <td><strong>9</strong></td>
    <td><strong>Bitbucket PR Cycle Time Validation</strong></td>
    <td>
      API Velocity = 0.10 (very low). Raw shows 1,039 Bitbucket PRs and 103 rows in <code>pr_metric_view</code>.<br>
      Need to run specific queries against <code>elevance_prod.consumption_layer.commits_prs</code> filtering for merged Bitbucket PRs to compute actual cycle time.<br>
      Verify the ETL maps <code>pr_created_datetime</code> &rarr; <code>pr_merged_datetime</code> correctly for Bitbucket source.
    </td>
    <td>QA + Data Eng</td>
  </tr>
  <tr>
    <td><strong>10</strong></td>
    <td><strong>Pipeline Stats Consumption Layer Empty</strong></td>
    <td>
      <code>pipeline_stats_metric_view</code> has <strong>0 rows</strong> despite 57K GHA runs and 55K pipeline activities in raw.<br>
      The ETL may not be processing pipeline data into the consumption view for Elevance.<br>
      Impact: The Impact/Deploy dimension may be using a fallback calculation.
    </td>
    <td>Data Engineering</td>
  </tr>
  <tr>
    <td><strong>11</strong></td>
    <td><strong>Elevance-Specific Raw Data Validation Queries</strong></td>
    <td>
      Current validation queries are designed for Opsera/GitHub schema. Need Bitbucket-specific queries:<br>
      &bull; PR cycle time from <code>raw_bitbucket_pull_requests_rest_api_prs</code><br>
      &bull; Commits from <code>raw_bitbucket_commits_rest_api</code> using <code>commit_author</code><br>
      &bull; Deploy frequency from merged Bitbucket PRs in <code>commits_prs WHERE pipeline_source = 'bitbucket'</code>
    </td>
    <td>QA</td>
  </tr>
</table>
</div>

<div class="footnote">
  Report generated: ${new Date().toISOString()} &nbsp;|&nbsp;
  Test: elevance-prod-dvi-validation.spec.ts &nbsp;|&nbsp;
  Raw data source: Databricks Notebook (elevance_prod catalog, captured ${rawData.metadata.captured_at})
</div>

</div>
</body>
</html>`;

  const reportFile = path.join(REPORTS_DIR, `elevance-prod-dvi-report-${ts}.html`);
  fs.writeFileSync(reportFile, html, 'utf8');
  console.log(`\n[Report] Written: ${reportFile}`);
  return reportFile;
}

// ── Tests ───────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[ELEVANCE PROD] DVI Data Validation`, () => {
  let api: ApiClient;
  let rawData: ElevanceRawData;
  let dviResponse: DviApiResponse;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();

    rawData = JSON.parse(fs.readFileSync(RAW_DATA_PATH, 'utf8')) as ElevanceRawData;
    console.log(`[Raw Data] Loaded from ${RAW_DATA_PATH}`);
    console.log(`[Raw Data] Catalog: ${rawData.metadata.catalog}, captured: ${rawData.metadata.captured_at}`);
    console.log(`[Raw Data] Primary SCM: ${rawData.source_tools.scm.primary}`);
    console.log(`[Raw Data] Copilot users: ${rawData.source_tools.ai_tools.copilot.active_users}, LOC: ${rawData.source_tools.ai_tools.copilot.total_accepted_loc.toLocaleString()}`);

    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password, envConfig);
  });

  test.afterAll(async () => {
    generateReport(rawData ?? ({} as ElevanceRawData), dviResponse ?? ({} as DviApiResponse), allResults, screenshotPaths);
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
      await page.waitForURL(/\/app\//, { timeout: 30_000 });
      await page.waitForTimeout(3000);

      const dviUrl = `${baseUrl}${entryPath}/app/dashboard?concept=dvi`;
      console.log(`[Screenshot] Navigating to DVI: ${dviUrl}`);
      await page.goto(dviUrl, { waitUntil: 'load', timeout: 90000 });
      await page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `elevance-dvi-fullpage-${ts}.png`);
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
      console.log(`    Accepted suggestions: ${dviResponse.aiTooling.acceptedSuggestions?.toLocaleString()}`);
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

  // ── Velocity: PR Cycle Time ─────────────────────────────────────────────

  test('Velocity: Bitbucket PRs — Raw vs API', async () => {
    const apiVelocity = dviResponse?.snapshot?.velocity?.withAI ?? -1;
    const rawBbPrs = rawData.source_tools.scm.bitbucket.raw_prs;
    const consumptionPrs = rawData.consumption_layer.pull_requests.rows;
    const prMetricView = rawData.consumption_layer.pr_metric_view.rows;

    console.log(`\n  ═══ Velocity (PR Cycle Time) ═══`);
    console.log(`    Raw Bitbucket PRs:        ${rawBbPrs.toLocaleString()}`);
    console.log(`    Consumption pull_requests: ${consumptionPrs.toLocaleString()}`);
    console.log(`    pr_metric_view rows:       ${prMetricView}`);
    console.log(`    API Velocity (withAI):     ${apiVelocity.toFixed(2)}`);
    console.log(`    Note: Velocity raw query returned 0 because it targeted GitHub PRs.`);
    console.log(`          Elevance uses Bitbucket On-Prem. ${rawBbPrs} Bitbucket PRs are available.`);

    allResults.push({
      dimension: 'Velocity',
      metric: 'Bitbucket PRs (raw source)',
      rawValue: rawBbPrs,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `1,039 Bitbucket PRs in raw tables. ETL should map these to velocity score.`,
    });
    allResults.push({
      dimension: 'Velocity',
      metric: 'PR Metric View (consumption)',
      rawValue: prMetricView,
      apiValue: apiVelocity,
      status: apiVelocity <= 0 && prMetricView === 0 ? 'DATA GAP' : 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `${prMetricView} rows in pr_metric_view. API score is normalized (0-100).`,
    });

    printReport('Velocity Dimension', allResults.filter(r => r.dimension === 'Velocity'));
  });

  // ── Quality: No SonarQube ─────────────────────────────────────────────

  test('Quality: SonarQube — Not Available', async () => {
    const apiQuality = dviResponse?.snapshot?.quality?.withAI ?? -1;

    console.log(`\n  ═══ Quality ═══`);
    console.log(`    SonarQube status: TABLE_NOT_FOUND in elevance_prod`);
    console.log(`    API Quality (withAI): ${apiQuality.toFixed(2)}`);
    console.log(`    Verdict: No quality tool configured for Elevance.`);

    allResults.push({
      dimension: 'Quality',
      metric: 'Quality Gate Pass Rate',
      rawValue: -1,
      apiValue: apiQuality,
      status: 'NO SOURCE',
      diff: 'N/A',
      notes: `SonarQube not integrated in Elevance. If API shows score > 0, it may be a default/placeholder.`,
    });

    if (apiQuality > 0) {
      allResults.push({
        dimension: 'Quality',
        metric: 'API Quality Score (no raw data)',
        rawValue: -1,
        apiValue: apiQuality,
        status: 'FAIL',
        diff: 'N/A',
        notes: `API returns quality=${apiQuality.toFixed(2)} but NO SonarQube data exists. This value should not be shown.`,
      });
    }

    printReport('Quality Dimension', allResults.filter(r => r.dimension === 'Quality'));
  });

  // ── Security: No Scanning Tools ─────────────────────────────────────────

  test('Security: Scan Tools — Not Available', async () => {
    const apiSecurity = dviResponse?.snapshot?.security?.withAI ?? -1;
    const secSource = dviResponse?.securitySource || 'unknown';

    console.log(`\n  ═══ Security ═══`);
    console.log(`    SonarQube: NOT FOUND`);
    console.log(`    GitHub Code Scanning: EMPTY (0 rows)`);
    console.log(`    GitHub Secret Scanning: EMPTY (0 rows)`);
    console.log(`    API Security (withAI): ${apiSecurity.toFixed(2)}`);
    console.log(`    API securitySource: ${secSource}`);

    allResults.push({
      dimension: 'Security',
      metric: 'Security Scan Coverage',
      rawValue: -1,
      apiValue: apiSecurity,
      status: 'NO SOURCE',
      diff: 'N/A',
      notes: `No security scanning tools integrated. API reports securitySource="${secSource}".`,
    });

    if (apiSecurity > 0) {
      allResults.push({
        dimension: 'Security',
        metric: 'API Security Score (no raw data)',
        rawValue: -1,
        apiValue: apiSecurity,
        status: 'FAIL',
        diff: 'N/A',
        notes: `API returns security=${apiSecurity.toFixed(2)} but NO security scan data exists. This value should not be shown.`,
      });
    }

    printReport('Security Dimension', allResults.filter(r => r.dimension === 'Security'));
  });

  // ── Throughput: PRs + Commits ──────────────────────────────────────────

  test('Throughput: Bitbucket PRs & Commits — Raw vs API', async () => {
    const apiThroughput = dviResponse?.snapshot?.throughput?.withAI ?? -1;
    const rawBbPrs = rawData.source_tools.scm.bitbucket.raw_prs;
    const rawBbCommits = rawData.source_tools.scm.bitbucket.raw_commits;
    const consumptionPrs = rawData.consumption_layer.commits_prs.rows;
    const basePrs = rawData.consumption_layer.pull_requests.rows;

    console.log(`\n  ═══ Throughput ═══`);
    console.log(`    Raw Bitbucket PRs:     ${rawBbPrs.toLocaleString()}`);
    console.log(`    Raw Bitbucket Commits: ${rawBbCommits.toLocaleString()}`);
    console.log(`    consumption.commits_prs: ${consumptionPrs.toLocaleString()} rows`);
    console.log(`    base.pull_requests:      ${basePrs.toLocaleString()} rows`);
    console.log(`    API Throughput (withAI):  ${apiThroughput.toFixed(2)}`);

    allResults.push({
      dimension: 'Throughput',
      metric: 'Total Bitbucket PRs (raw)',
      rawValue: rawBbPrs,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `1,039 PRs from Bitbucket On-Prem (source_to_stage). API score is normalized.`,
    });
    allResults.push({
      dimension: 'Throughput',
      metric: 'Consumption commits_prs rows',
      rawValue: consumptionPrs,
      apiValue: apiThroughput,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `3,552 unified commit+PR records (includes Bitbucket data). API maps to 0-100 score.`,
    });
    allResults.push({
      dimension: 'Throughput',
      metric: 'Total Bitbucket Commits (raw)',
      rawValue: rawBbCommits,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `2,855 commits from raw_bitbucket_commits_rest_api`,
    });

    printReport('Throughput Dimension', allResults.filter(r => r.dimension === 'Throughput'));
  });

  // ── Impact: Deploy Count ──────────────────────────────────────────────

  test('Impact: Deployments — Raw vs API', async () => {
    const apiImpact = dviResponse?.snapshot?.impact?.withAI ?? -1;
    const ghaRuns = rawData.source_tools.cicd.github_actions_runs;
    const pipelineActivities = rawData.source_tools.cicd.pipeline_activities;

    console.log(`\n  ═══ Impact (Deployment Frequency) ═══`);
    console.log(`    GHA Workflow Runs (raw):    ${ghaRuns.toLocaleString()}`);
    console.log(`    Pipeline Activities (base): ${pipelineActivities.toLocaleString()}`);
    console.log(`    API Impact (withAI):        ${apiImpact.toFixed(2)}`);

    allResults.push({
      dimension: 'Impact',
      metric: 'GHA Workflow Runs (raw)',
      rawValue: ghaRuns,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `57,628 GHA runs in source_to_stage. Note: pipeline_stats_metric_view is EMPTY (0 rows).`,
    });
    allResults.push({
      dimension: 'Impact',
      metric: 'Pipeline Activities (base)',
      rawValue: pipelineActivities,
      apiValue: apiImpact,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `55,651 pipeline activity records. API score is normalized (0-100).`,
    });

    printReport('Impact Dimension', allResults.filter(r => r.dimension === 'Impact'));
  });

  // ── AI Tooling: Copilot (Primary) ─────────────────────────────────────

  test('AI Tooling: Copilot — Raw vs API (primary comparison)', async () => {
    const copilot = rawData.source_tools.ai_tools.copilot;

    const apiLinesAccepted = dviResponse?.aiTooling?.linesAccepted ?? -1;
    const apiLinesGenerated = dviResponse?.aiTooling?.linesGenerated ?? -1;
    const apiAcceptanceRate = dviResponse?.aiTooling?.overallAcceptanceRate ?? -1;

    const apiCopilotTool = dviResponse?.aiTooling?.tools?.find(
      t => t.name.toLowerCase().includes('copilot')
    );

    console.log(`\n  ═══ AI Tooling — Copilot (PRIMARY) ═══`);
    console.log(`    Raw Copilot Users:        ${copilot.active_users.toLocaleString()}`);
    console.log(`    Raw Copilot Interactions:  ${copilot.total_interactions.toLocaleString()}`);
    console.log(`    Raw Copilot LOC Accepted:  ${copilot.total_accepted_loc.toLocaleString()}`);
    console.log(`    Raw Copilot Licensed:      ${copilot.licensed_users.toLocaleString()}`);
    console.log(`    API Lines Accepted:        ${apiLinesAccepted.toLocaleString()}`);
    console.log(`    API Lines Generated:       ${apiLinesGenerated.toLocaleString()}`);
    console.log(`    API Acceptance Rate:       ${apiAcceptanceRate >= 0 ? (apiAcceptanceRate * 100).toFixed(1) + '%' : 'N/A'}`);

    if (apiAcceptanceRate >= 0) {
      const correctRate = apiLinesGenerated > 0 ? (apiLinesAccepted / apiLinesGenerated) : 0;
      console.log(`    Correct Acceptance Rate:   ${(correctRate * 100).toFixed(1)}%`);
      if (apiAcceptanceRate > 1) {
        console.log(`    ⚠️  API acceptance rate > 100% — likely x100 bug (${(apiAcceptanceRate * 100).toFixed(1)}%)`);
      }
    }

    // Copilot LOC comparison (the critical one)
    const locDiff = apiLinesAccepted > 0 ? copilot.total_accepted_loc / apiLinesAccepted : 0;
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Copilot Accepted LOC',
      rawValue: copilot.total_accepted_loc,
      apiValue: apiLinesAccepted,
      status: apiLinesAccepted < 0 ? 'DATA GAP'
        : Math.abs(copilot.total_accepted_loc - apiLinesAccepted) < apiLinesAccepted * 0.05 ? 'PASS'
        : 'FAIL',
      diff: apiLinesAccepted > 0 ? pctDiff(apiLinesAccepted, copilot.total_accepted_loc) : 'N/A',
      notes: `Raw: ${copilot.total_accepted_loc.toLocaleString()} vs API: ${apiLinesAccepted.toLocaleString()}. ${locDiff > 1 ? `${locDiff.toFixed(1)}x discrepancy.` : ''}`,
    });

    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Copilot Active Users',
      rawValue: copilot.active_users,
      apiValue: dviResponse?.innerLoopDeveloperCount ?? -1,
      status: dviResponse?.innerLoopDeveloperCount === copilot.active_users ? 'PASS'
        : dviResponse?.innerLoopDeveloperCount ? 'FAIL' : 'CANNOT VALIDATE',
      diff: dviResponse?.innerLoopDeveloperCount ? pctDiff(dviResponse.innerLoopDeveloperCount, copilot.active_users) : 'N/A',
      notes: `Raw: ${copilot.active_users} users. Licensed: ${copilot.licensed_users}.`,
    });

    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Copilot Interactions',
      rawValue: copilot.total_interactions,
      apiValue: -1,
      status: 'CANNOT VALIDATE',
      diff: 'N/A',
      notes: `2,655,237 interactions from raw_github_copilot_28_days_user_metrics_variant_temp`,
    });

    // Acceptance rate check
    if (apiAcceptanceRate >= 0) {
      const isX100Bug = apiAcceptanceRate > 1;
      allResults.push({
        dimension: 'AI Tooling',
        metric: 'Overall Acceptance Rate',
        rawValue: -1,
        apiValue: apiAcceptanceRate * 100,
        status: isX100Bug ? 'FAIL' : apiAcceptanceRate <= 1 ? 'PASS' : 'CANNOT VALIDATE',
        diff: 'N/A',
        notes: isX100Bug
          ? `API reports ${(apiAcceptanceRate * 100).toFixed(1)}% — x100 bug. Should be ${apiLinesGenerated > 0 ? (apiLinesAccepted / apiLinesGenerated * 100).toFixed(1) : '?'}%.`
          : `API: ${(apiAcceptanceRate * 100).toFixed(1)}%. Correct if lines_accepted/lines_generated.`,
      });
    }

    // Cursor — should NOT show
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Cursor Accepted LOC',
      rawValue: 0,
      apiValue: -1,
      status: 'NO SOURCE',
      diff: 'N/A',
      notes: `Cursor not used by Elevance. raw_cursor_usage_data is EMPTY. Must not show in UI.`,
    });

    // Claude — should NOT show
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Claude Accepted LOC',
      rawValue: -1,
      apiValue: -1,
      status: 'NO SOURCE',
      diff: 'N/A',
      notes: `Claude table not found in elevance_prod. Must not show in UI.`,
    });

    // Windsurf — should NOT show
    allResults.push({
      dimension: 'AI Tooling',
      metric: 'Windsurf Accepted LOC',
      rawValue: 0,
      apiValue: -1,
      status: 'NO SOURCE',
      diff: 'N/A',
      notes: `Windsurf not used by Elevance. All windsurf tables are EMPTY.`,
    });

    // Check if API incorrectly lists inactive tools as having data
    const apiTools = dviResponse?.aiTooling?.tools || [];
    for (const t of apiTools) {
      const toolLower = t.name.toLowerCase();
      if ((toolLower.includes('cursor') || toolLower.includes('claude') || toolLower.includes('windsurf'))
          && t.active) {
        allResults.push({
          dimension: 'AI Tooling',
          metric: `${t.name} incorrectly active`,
          rawValue: 0,
          apiValue: t.acceptanceRate * 100,
          status: 'FAIL',
          diff: 'N/A',
          notes: `API shows ${t.name} as active with ${(t.acceptanceRate * 100).toFixed(1)}% acceptance, but NO raw data exists.`,
        });
      }
    }

    printReport('AI Tooling', allResults.filter(r => r.dimension === 'AI Tooling'));
  });

  // ── Source Tool Availability Check ────────────────────────────────────

  test('Source Tool Availability: API vs Raw', async () => {
    const apiScmSources = dviResponse?.scmSources || [];
    const apiSecSource = dviResponse?.securitySource || 'none';

    console.log(`\n  ═══ Source Tool Cross-Check ═══`);
    console.log(`    API SCM sources: ${apiScmSources.join(', ') || 'none reported'}`);
    console.log(`    API security source: ${apiSecSource}`);
    console.log(`    Raw: Bitbucket On-Prem is primary SCM`);
    console.log(`    Raw: No security tools configured`);

    if (apiScmSources.length > 0) {
      const hasBitbucket = apiScmSources.some(s => s.toLowerCase().includes('bitbucket'));
      allResults.push({
        dimension: 'Source Check',
        metric: 'API reports Bitbucket as SCM',
        rawValue: 1,
        apiValue: hasBitbucket ? 1 : 0,
        status: hasBitbucket ? 'PASS' : 'FAIL',
        diff: 'N/A',
        notes: `API SCM: [${apiScmSources.join(', ')}]. Expected: bitbucket.`,
      });
    }

    printReport('Source Tool Check', allResults.filter(r => r.dimension === 'Source Check'));
  });

  // ── Final Summary ─────────────────────────────────────────────────────

  test('Final Summary', async () => {
    printReport('ALL DIMENSIONS', allResults);

    const failed = allResults.filter(r => r.status === 'FAIL').length;
    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
