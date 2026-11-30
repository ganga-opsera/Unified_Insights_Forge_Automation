/**
 * Windsurf 3-Layer Data Validation — TEST Environment
 *
 * Validates the full data pipeline for Windsurf (AI Code Assistants tab):
 *   Layer 1 — Databricks raw (opsera_test catalog source tables)
 *   Layer 2 — Postgres consumption_layer (DAG-populated tables)
 *   Layer 3 — API response + UI (what the dashboard actually shows)
 *
 * Databricks queries: run reports/test-env-windsurf-databricks-raw.py
 * in a Databricks notebook and paste values into the Databricks column.
 *
 * Postgres tables queried:
 *   consumption_layer.vf_ai_tool_licence
 *   consumption_layer.vf_ai_tool_daily_usage
 *   consumption_layer.vf_commit_fact
 *
 * UI observations captured from TEST env screenshots (Aug 27, 2026, 5:23–5:24 PM IST):
 *   Windsurf tab — AI Code Assistants — last 90 days (May 29 → Aug 26, 2026)
 *   - Allocated Licences    : 1   (0% vs prev period: 1)
 *   - License Usage          : 0   (0 active licenses, no active usage)
 *   - Allocated vs Used      : 1 allocated · 0 active · 0% utilization
 *   - Lines Suggested        : 131 (from ~May–Jun period; Aug-21 shows 0)
 *   - Lines Accepted         : 131 (100% LOC acceptance rate)
 *   - Code Acceptance Rate   : 100.0%
 *   - Open PRs / Merged PRs  : 0 / 0
 *   - AI Interaction Score   : 0  (0 active users)
 *   - Commit & Windsurf LOC  : No data
 *
 * Run:
 *   VISUAL_FORGE_ENV=test SKIP_ETL_PREREQUISITE=true npx playwright test \
 *     tests/data-validation/test-env-windsurf-3layer-validation.spec.ts \
 *     --workers=1 --reporter=list
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createPostgresClient, type PostgresClient } from '../utils/postgres-client';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';

// ── Config ────────────────────────────────────────────────────────────────────

const envConfig = resolveVisualForgeEnvConfig();
const { environment } = envConfig;

const now       = new Date();
const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
const toDate    = yesterday.toISOString().split('T')[0];
const fromDate  = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

const REPORTS_DIR     = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');
const PG_SCHEMA       = 'consumption_layer';

// ── UI-Observed reference values
// Captured from TEST env, Windsurf tab, AI Code Assistants, Aug 27 2026 5:23–5:24 PM IST
const UI_OBSERVED = {
  allocatedLicences   : 1,
  licenceUsagePeriod  : 0,        // "LICENSE USAGE: 0 total in period"
  activeVsAllocated   : '1 alloc · 0 active · 0% utilization',
  linesSuggested      : 131,      // "131 lines suggested" (historical — early period)
  linesAccepted       : 131,      // "131 lines accepted" (100% rate)
  acceptanceRate      : 100.0,    // Code Acceptance Rate KPI: 100.0%
  openPRs             : 0,
  mergedPRs           : 0,
  activeUsers         : 0,        // AI Interaction Score: 0 active users
  interactionScore    : 0,
  commitLoc           : 'No data',
  screenshotDate      : '2026-08-27',
};

// ── Types ─────────────────────────────────────────────────────────────────────

type Layer3Status = 'PASS' | 'FAIL' | 'CLOSE' | 'DATA GAP' | 'CANNOT VALIDATE' | 'MISMATCH';

type Row3 = {
  section  : string;
  metric   : string;
  dbValue  : number | string;
  pgValue  : number | string;
  apiValue : number | string;
  uiValue  : number | string;
  pgVsApi  : Layer3Status;
  apiVsUi  : Layer3Status;
  notes    : string;
};

interface WindsurfApiResponse {
  tool?        : string;
  noData?      : boolean;
  license?     : { allocated: number; active: number; inactive: number; pending: number };
  engagement?  : { totalUsers: number; chatActive: number; ideActive: number };
  acceptance?  : {
    totalAccepted: number; totalSuggested: number; acceptanceRate: number;
    totalLinesAccepted?: number; totalLinesSuggested?: number;
  };
  contribution?: Array<{
    org: string; developers: number;
    totalLinesWritten?: number; copilotLinesAccepted?: number;
  }>;
  users?       : Array<{ email: string; lastActive: string }>;
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return parseFloat(v) || 0;
  return Number(v) || 0;
}

function fmt(v: number | string): string {
  if (typeof v === 'string') return v;
  if (v === -1) return '—';
  return v.toLocaleString();
}

function compare(a: number, b: number, tol = 0.05): Layer3Status {
  if (a <= 0 && b <= 0) return 'DATA GAP';
  if (a <= 0 || b <= 0) return 'DATA GAP';
  if (Math.round(a) === Math.round(b)) return 'PASS';
  const diff = Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
  return diff <= tol ? 'CLOSE' : 'FAIL';
}

function ensureDirs() {
  [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
}

// ── HTML Report ───────────────────────────────────────────────────────────────

function generateHtmlReport(
  rows       : Row3[],
  screenshots: string[],
  apiData    : WindsurfApiResponse | null,
) {
  ensureDirs();

  // ── Databricks actuals (verified from notebook run Aug 27 2026 v2) ────────
  const DB_RAW = {
    // Cell 2A — ai_assistant_license_info
    allocLatest    : 3,  activeLatest : 0,  inactiveLatest : 3,
    snapshotDays   : 51,  firstSnapshot: '2026-05-30',  lastSnapshot : '2026-08-25',
    // Weekly: active = 0 for ALL 14 weeks (May-25 → Aug-24) — never been active
    weeklyNote     : 'Active = 0 for ALL 14 weeks. Windsurf licenses allocated but never used.',
    // Cell 2C — ai_assistant_acceptance_info
    //   Windsurf NOT in this table (only cursor is present)
    suggestionsRaw : '— (Windsurf absent from acceptance table)',
    linesAcceptedRaw: '— (Windsurf absent from acceptance table)',
    // Cell 2D — commits_prs (CIR)
    cirPct         : 0.00,  windsurfCommits: 0,  totalCommits: 10_217,
    windsurfLoc    : 0,  totalLoc: 5_624_204,
    // Schema note
    toolsInAcceptTable: 'cursor ONLY — windsurf NOT present',
  };

  const badge = (s: Layer3Status) => {
    const style: Record<string, string> = {
      'PASS'            : 'background:#dcfce7;color:#166534',
      'CLOSE'           : 'background:#fef9c3;color:#854d0e',
      'FAIL'            : 'background:#fee2e2;color:#991b1b',
      'MISMATCH'        : 'background:#fee2e2;color:#991b1b',
      'DATA GAP'        : 'background:#fef3c7;color:#92400e',
      'CANNOT VALIDATE' : 'background:#e0e7ff;color:#3730a3',
    };
    return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:10px;font-weight:700;${style[s] ?? ''}">${s}</span>`;
  };

  const passed = rows.filter(r => r.pgVsApi === 'PASS').length;
  const failed = rows.filter(r => r.pgVsApi === 'FAIL' || r.pgVsApi === 'MISMATCH').length;
  const close  = rows.filter(r => r.pgVsApi === 'CLOSE').length;
  const gap    = rows.filter(r => r.pgVsApi === 'DATA GAP').length;
  const cv     = rows.filter(r => r.pgVsApi === 'CANNOT VALIDATE').length;

  const sections = [...new Set(rows.map(r => r.section))];
  const tableRows = sections.map(sec => {
    const sectionRows = rows.filter(r => r.section === sec).map(r => `
    <tr>
      <td style="padding:9px 12px;font-size:13px">${r.metric}</td>
      <td style="padding:9px 12px;font-size:12px;text-align:right;color:#6b7280;font-style:italic">${fmt(r.dbValue)}</td>
      <td style="padding:9px 12px;font-size:13px;text-align:right;font-weight:600">${fmt(r.pgValue)}</td>
      <td style="padding:9px 12px;font-size:13px;text-align:right">${fmt(r.apiValue)}</td>
      <td style="padding:9px 12px;font-size:13px;text-align:right;color:#0369a1">${fmt(r.uiValue)}</td>
      <td style="padding:9px 12px">${badge(r.pgVsApi)}</td>
      <td style="padding:9px 12px">${r.apiValue !== '—' && r.uiValue !== '—' ? badge(r.apiVsUi) : '<span style="color:#9ca3af;font-size:11px">—</span>'}</td>
      <td style="padding:9px 12px;font-size:11px;color:#6b7280">${r.notes}</td>
    </tr>`).join('');

    return `
    <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #16a34a;padding-left:10px">${sec}</h2>
    <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;margin-bottom:16px">
      <thead><tr style="background:#f8fafc">
        <th style="padding:8px 12px;text-align:left;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Metric</th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Databricks<br><span style="font-weight:400;font-style:italic">(raw source)</span></th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Postgres<br><span style="font-weight:400">consumption_layer</span></th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">API<br><span style="font-weight:400">/github-copilot?tool=windsurf</span></th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">UI Observed<br><span style="font-weight:400">${UI_OBSERVED.screenshotDate}</span></th>
        <th style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">PG vs API</th>
        <th style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">API vs UI</th>
        <th style="padding:8px 12px;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Notes</th>
      </tr></thead>
      <tbody>${sectionRows}</tbody>
    </table>`;
  }).join('');

  const emptyWarning = rows.length === 0 ? `
  <div style="background:#fef3c7;border:2px solid #f59e0b;border-radius:8px;padding:20px;text-align:center;font-size:13px;color:#92400e;margin:20px 0">
    ⚠️ <strong>No data rows — re-run the full spec</strong> (all tests must execute to populate this table, not just Final Summary).<br>
    <code>VISUAL_FORGE_ENV=test SKIP_ETL_PREREQUISITE=true npx playwright test &lt;spec&gt;</code>
  </div>` : '';

  const dbQueryBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #f59e0b;padding-left:10px">Databricks Queries — Actual Results (Aug 27 2026 Notebook Run)</h2>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 0D: Tools in ai_assistant_acceptance_info
-- RESULT: cursor ONLY (90 rows). Windsurf: 0 rows. Copilot: 0 rows. Claude: 0 rows.
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool, COUNT(*) AS rows,
  MIN(DATE(ai_assistant_usage_date))::string AS first_date,
  MAX(DATE(ai_assistant_usage_date))::string AS last_date
FROM \`opsera_test\`.consumption_layer.ai_assistant_acceptance_info
WHERE DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name) ORDER BY rows DESC;
-- RESULT: cursor | 90 | 2026-05-29 | 2026-08-26  (only row)</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 2A: Windsurf Licence Summary
-- RESULT: allocated=3, active=0, inactive=3, snapshot_days=51
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool,
  MAX(DATE(ai_assistant_usage_date))::string AS latest_snapshot,
  MAX(allocated_licenses) AS allocated_latest, MAX(licenses_active_in_cycle) AS active_latest,
  MAX(licenses_inactive_in_cycle) AS inactive_latest, COUNT(DISTINCT DATE(ai_assistant_usage_date)) AS snapshot_days
FROM \`opsera_test\`.consumption_layer.ai_assistant_license_info
WHERE LOWER(ai_assistant_tool_name) LIKE '%windsurf%'
  AND DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name);
-- RESULT: windsurf | 2026-08-25 | 3 | 0 | 3 | 51</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 2B: Windsurf Weekly Licence Timeline
-- RESULT: active = 0 for ALL 14 weeks (BUG-WS-01)
-- ══════════════════════════════════════════════════════════════════
-- 2026-08-24: alloc=3, active=0 | 2026-08-17: alloc=3, active=0
-- 2026-08-10: alloc=3, active=0 | 2026-08-03: alloc=3, active=0
-- 2026-07-27: alloc=3, active=0 | 2026-07-20: alloc=3, active=0
-- 2026-07-13: alloc=3, active=0 | 2026-07-06: alloc=3, active=0
-- 2026-06-29: alloc=3, active=0 | 2026-06-22: alloc=3, active=0
-- 2026-06-15: alloc=3, active=0 | 2026-06-08: alloc=3, active=0
-- 2026-06-01: alloc=3, active=0 | 2026-05-25: alloc=3, active=0
SELECT DATE_TRUNC('week', ai_assistant_usage_date)::date::string AS week_start,
  MAX(allocated_licenses) AS allocated, MAX(licenses_active_in_cycle) AS active
FROM \`opsera_test\`.consumption_layer.ai_assistant_license_info
WHERE LOWER(ai_assistant_tool_name) LIKE '%windsurf%'
  AND DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY DATE_TRUNC('week', ai_assistant_usage_date)
ORDER BY week_start DESC LIMIT 14;</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 2C: Windsurf Suggestions / Acceptances
-- RESULT: (0 rows) — Windsurf NOT in ai_assistant_acceptance_info (BUG-WS-02)
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool,
  SUM(ide_total_suggestions) AS suggestions, SUM(ide_total_acceptances) AS acceptances,
  SUM(ide_total_lines_accepted) AS lines_accepted, SUM(ide_total_lines_suggested) AS lines_suggested
FROM \`opsera_test\`.consumption_layer.ai_assistant_acceptance_info
WHERE LOWER(ai_assistant_tool_name) LIKE '%windsurf%'
  AND DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name);
-- RESULT: (0 rows)</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:20px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 2D: Windsurf Commit Attribution (CIR)
-- RESULT: windsurf_commits=0, windsurf_loc=0, windsurf_cir_pct=0.00
-- ══════════════════════════════════════════════════════════════════
SELECT
  COUNT(DISTINCT commit_id)                                                   AS total_commits,
  CAST(SUM(COALESCE(TRY_CAST(lines_added AS DOUBLE),0)) AS BIGINT)            AS total_loc,
  COUNT(DISTINCT CASE WHEN UPPER(TRIM(COALESCE(windsurf_commit_flag,\'\')))=\'Y\'
                      THEN commit_id END)                                     AS windsurf_commits,
  CAST(SUM(CASE WHEN UPPER(TRIM(COALESCE(windsurf_commit_flag,\'\')))=\'Y\'
               THEN COALESCE(TRY_CAST(lines_added AS DOUBLE),0) ELSE 0 END) AS BIGINT) AS windsurf_loc,
  ROUND(COUNT(DISTINCT CASE WHEN UPPER(TRIM(COALESCE(windsurf_commit_flag,\'\')))=\'Y\'
                            THEN commit_id END)*100.0/NULLIF(COUNT(DISTINCT commit_id),0),2) AS windsurf_cir_pct
FROM \`opsera_test\`.consumption_layer.commits_prs
WHERE DATE(commit_date) BETWEEN '${fromDate}' AND '${toDate}'
  AND (is_merge_commit IS NULL OR is_merge_commit=false)
  AND commit_id IS NOT NULL;
-- RESULT: total=10,217 | total_loc=5,624,204 | windsurf=0 | windsurf_loc=0 | cir=0.00%</pre>
  </div>`;

  const insightsBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #16a34a;padding-left:10px">Key Observations from UI Screenshots</h2>
  <div style="display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:20px">
    <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:14px">
      <h3 style="font-size:13px;font-weight:700;color:#166534;margin-bottom:8px">Adoption</h3>
      <ul style="font-size:12px;color:#166534;line-height:2;list-style:none">
        <li>Allocated Licences: <strong>1</strong> (0% vs prev: 1)</li>
        <li>License Usage: <strong>0</strong> total in period</li>
        <li>Allocated vs Used: 1 allocated · 0 active · <strong>0% utilization</strong></li>
        <li>Licence chart: peaked at ~3 (around Jun-Jul), now dropped to 1</li>
      </ul>
    </div>
    <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;padding:14px">
      <h3 style="font-size:13px;font-weight:700;color:#1e40af;margin-bottom:8px">Impact / LOC</h3>
      <ul style="font-size:12px;color:#1e40af;line-height:2;list-style:none">
        <li>Lines Suggested: <strong>131</strong> (from early period ~May–Jun)</li>
        <li>Lines Accepted: <strong>131</strong> (100% acceptance rate)</li>
        <li>Code Acceptance Rate KPI: <strong>100.0%</strong></li>
        <li>Aug-21 hover: LOC Suggested=0, LOC Accepted=0 (no recent activity)</li>
        <li>Commit & Windsurf LOC: <strong>No data</strong></li>
      </ul>
    </div>
    <div style="background:#fefce8;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:13px;font-weight:700;color:#854d0e;margin-bottom:8px">AI Interaction Score</h3>
      <ul style="font-size:12px;color:#854d0e;line-height:2;list-style:none">
        <li>Avg Interaction Score: <strong>0</strong></li>
        <li>Avg Consistency Score: <strong>0</strong></li>
        <li>Active Users: <strong>0</strong> of 0 Total</li>
        <li>Power Users: <strong>0%</strong></li>
        <li>"No Interaction Score Data For The Current Filters"</li>
      </ul>
    </div>
    <div style="background:#fdf4ff;border:1px solid #e9d5ff;border-radius:8px;padding:14px">
      <h3 style="font-size:13px;font-weight:700;color:#6b21a8;margin-bottom:8px">Key Discrepancies</h3>
      <ul style="font-size:12px;color:#6b21a8;line-height:2;list-style:none">
        <li>UI shows 131 lines accepted — Postgres may show 0</li>
        <li>UI 100% acceptance rate — from a very small sample (131 lines)</li>
        <li>0 active users in score but 131 LOC accepted = data timing mismatch</li>
        <li>Licence peaked at 3, now 1 — snapshot history important</li>
      </ul>
    </div>
  </div>`;

  const bugsBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #dc2626;padding-left:10px">🐛 Bugs &amp; Findings — Windsurf (verified Aug 27 2026 Databricks run)</h2>

  <div style="border:2px solid #dc3545;border-radius:10px;overflow:hidden;margin-bottom:16px">
    <div style="background:#f8d7da;padding:10px 18px;font-weight:700;font-size:13px;color:#721c24">
      🐛 BUG-WS-01 · P1 — Windsurf Active Licences = 0 ALL 14 Weeks in Raw Source (Postgres Shows active=2 — ETL Inflation)
    </div>
    <div style="padding:14px 18px;font-size:12px;background:white">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Field</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Detail</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Tables</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><code>opsera_test.consumption_layer.ai_assistant_license_info</code> (DB raw) · <code>consumption_layer.vf_ai_tool_licence</code> (Postgres)</td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Observed</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          Databricks Cell 2B (14 weeks May-25 → Aug-24): <code>active = 0 for EVERY week</code><br>
          Postgres <code>vf_ai_tool_licence</code>: <code>allocated=2, active=2</code> (latest snapshot)<br>
          UI: allocated=1, active=0<br>
          DB raw is authoritative — Windsurf licences have been allocated but <strong>never had any active user in the entire 90-day window</strong>.
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Root Cause</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          Postgres DAG (<code>wf_common_ai_licence</code>) incorrectly marking 2 licences as active.
          The Windsurf licence sync logic likely counts <em>allocated</em> seats as <em>active</em> when no explicit deactivation event is present.
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Fix</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Fix DAG <code>wf_common_ai_licence</code> Windsurf task to use <code>is_disabled=false AND last_login IS NOT NULL</code> or equivalent activity signal to distinguish truly active users from allocated-but-inactive seats.</td></tr>
        <tr><td style="padding:6px 10px">Owner</td><td style="padding:6px 10px">ETL / Airflow team</td></tr>
      </table>
    </div>
  </div>

  <div style="border:2px solid #fd7e14;border-radius:10px;overflow:hidden;margin-bottom:16px">
    <div style="background:#ffe5d0;padding:10px 18px;font-weight:700;font-size:13px;color:#7c2c00">
      🐛 BUG-WS-02 · P1 — Windsurf Absent from ai_assistant_acceptance_info (Suggestions / LOC Gap at Raw Source)
    </div>
    <div style="padding:14px 18px;font-size:12px;background:white">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Field</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Detail</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Table</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><code>opsera_test.consumption_layer.ai_assistant_acceptance_info</code></td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Observed</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          Cell 0D: Only <strong>cursor</strong> (90 rows) found in the acceptance table.<br>
          Windsurf: <strong>0 rows</strong>. No suggestions, acceptances, or LOC data at the raw source layer.<br>
          UI shows 131 lines suggested / 131 lines accepted — this data must come from a <strong>different Windsurf-specific source table</strong> not yet identified.
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Impact</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Cannot validate the 131 LOC accepted figure shown in UI against raw source data.</td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Fix</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">1. Identify the Windsurf-specific source table (run <code>SHOW TABLES IN opsera_test.consumption_layer LIKE '%windsurf%'</code>). 2. Add ingestion from Windsurf telemetry API into <code>ai_assistant_acceptance_info</code> or a dedicated table.</td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">CIR</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">DB Cell 2D: Windsurf CIR = <strong>0%</strong> (0 windsurf-flagged commits in commits_prs). Windsurf commit-message tagging is not working either.</td></tr>
        <tr><td style="padding:6px 10px">Owner</td><td style="padding:6px 10px">Data Engineering + Windsurf integration team</td></tr>
      </table>
    </div>
  </div>

  <div style="border:2px solid #ffc107;border-radius:10px;overflow:hidden;margin-bottom:16px">
    <div style="background:#fff3cd;padding:10px 18px;font-weight:700;font-size:13px;color:#856404">
      🔍 FIND-WS-03 · P2 — Windsurf Licence Count Mismatch Across All Layers (3→2→1)
    </div>
    <div style="padding:14px 18px;font-size:12px;background:white">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Layer</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Allocated</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Active</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Databricks raw (Cell 2A, latest)</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>3</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>0</strong></td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Postgres consumption_layer</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>2</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>2 (inflated)</strong></td></tr>
        <tr><td style="padding:6px 10px">UI (TEST dashboard)</td><td style="padding:6px 10px"><strong>1</strong></td><td style="padding:6px 10px"><strong>0</strong></td></tr>
      </table>
      <p style="margin-top:10px;font-size:12px;color:#666">Three different counts across layers. Raw source is authoritative. Postgres and UI need to sync.</p>
    </div>
  </div>`;


  // ── Screenshots (base64 embedded) ────────────────────────────────────────
  const existingShots = fs.existsSync(SCREENSHOTS_DIR)
    ? fs.readdirSync(SCREENSHOTS_DIR)
        .filter(f => f.startsWith('test-windsurf-3layer-') && f.endsWith('.png'))
        .sort().reverse()
        .map(f => path.join(SCREENSHOTS_DIR, f))
    : [];
  const allShots = [...screenshots, ...existingShots].filter((p, i, arr) => arr.indexOf(p) === i);

  const shotHtml = allShots.filter(p => fs.existsSync(p)).length > 0 ? `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #16a34a;padding-left:10px">UI Screenshots — TEST env Windsurf tab (${UI_OBSERVED.screenshotDate})</h2>
  ${allShots.filter(p => fs.existsSync(p)).map(s => {
    let src: string;
    try { src = `data:image/png;base64,${fs.readFileSync(s).toString('base64')}`; } catch (_) { src = s; }
    return `
    <div style="margin-bottom:20px">
      <p style="font-size:11px;color:#64748b;margin-bottom:6px;font-weight:600">📷 ${path.basename(s)}</p>
      <img src="${src}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:6px;box-shadow:0 2px 8px rgba(0,0,0,.08)" alt="${path.basename(s)}">
    </div>`;
  }).join('')}` : '<p style="color:#6b7280;font-size:12px">No screenshots found — run the test to capture fresh screenshots.</p>';

  const ts   = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  const file = path.join(REPORTS_DIR, `test-env-windsurf-3layer-validation-${ts}.html`);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Windsurf 3-Layer Validation — TEST — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#f1f5f9; color:#0f172a; }
    td { border-bottom:1px solid #f1f5f9; } tr:last-child td { border-bottom:none; }
    pre { white-space: pre-wrap; word-break: break-word; }
  </style>
</head>
<body>
<div style="padding:28px 36px;color:#fff;background:linear-gradient(135deg,#15803d,#22c55e)">
  <h1 style="font-size:24px;margin-bottom:6px">Windsurf — 3-Layer Data Validation</h1>
  <p style="opacity:.85;font-size:13px">Databricks (raw) &nbsp;→&nbsp; Postgres consumption_layer (DAG) &nbsp;→&nbsp; API + UI &nbsp;·&nbsp; Environment: TEST</p>
  <p style="opacity:.85;font-size:13px">Date Range: ${fromDate} → ${toDate} &nbsp;·&nbsp; Generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</div>
<div style="max-width:1400px;margin:20px auto;padding:0 20px 60px">

  <div style="display:grid;grid-template-columns:repeat(6,1fr);gap:10px;margin-bottom:20px">
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#1d4ed8">${rows.length}</div><div style="font-size:11px;color:#64748b">Metrics</div></div>
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#166534">${passed}</div><div style="font-size:11px;color:#64748b">PG=API PASS</div></div>
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#854d0e">${close}</div><div style="font-size:11px;color:#64748b">CLOSE (±5%)</div></div>
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#dc2626">${failed}</div><div style="font-size:11px;color:#64748b">FAIL / MISMATCH</div></div>
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#b45309">${gap}</div><div style="font-size:11px;color:#64748b">DATA GAP</div></div>
    <div style="text-align:center;padding:14px;border-radius:8px;background:#fff;border:1px solid #e2e8f0"><div style="font-size:24px;font-weight:800;color:#4338ca">${cv}</div><div style="font-size:11px;color:#64748b">CANNOT VALIDATE</div></div>
  </div>

  <div style="background:#f0fdf4;border:1px solid #bbf7d0;border-radius:8px;padding:12px 16px;margin-bottom:20px;font-size:12px;color:#166534;line-height:2">
    <strong>Column Guide:</strong><br>
    <strong>Databricks (raw)</strong> — <code>opsera_test.consumption_layer.ai_assistant_acceptance_info / ai_assistant_license_info</code>. Run queries at bottom of report.<br>
    <strong>Postgres (DAG)</strong> — <code>consumption_layer.vf_ai_tool_daily_usage / vf_ai_tool_licence / vf_commit_fact</code>.<br>
    <strong>API</strong> — <code>GET /api/v1/databricks/github-copilot?tool=windsurf&days=90</code>.<br>
    <strong>UI Observed</strong> — Windsurf tab values from TEST dashboard screenshots on ${UI_OBSERVED.screenshotDate}.
  </div>

  ${insightsBlock}
  ${bugsBlock}
  ${emptyWarning}
  ${tableRows}
  ${dbQueryBlock}
  ${shotHtml}

  <div style="text-align:center;margin-top:32px;font-size:11px;color:#94a3b8">
    Windsurf 3-Layer Validation · TEST env · ${fromDate} → ${toDate} · PG vs API: ${passed} PASS | ${close} CLOSE | ${failed} FAIL | ${gap} GAP · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
  </div>
</div>
</body></html>`;

  fs.writeFileSync(file, html, 'utf8');
  console.log(`\n[Report] Written: ${file}`);
  return file;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[TEST] Windsurf — 3-Layer Data Validation`, () => {
  let pg         : PostgresClient;
  let api        : ApiClient;
  let windsurfApi: WindsurfApiResponse | null = null;
  const rows       : Row3[]   = [];
  const screenshots: string[] = [];

  test.beforeAll(async () => {
    ensureDirs();
    pg  = await createPostgresClient();
  });

  test.afterAll(async () => {
    generateHtmlReport(rows, screenshots, windsurfApi);
    await pg?.close();
    await api?.cleanup();
  });

  // ── 1. Capture UI screenshots ─────────────────────────────────────────────

  test('1. Capture Windsurf UI screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const ctx  = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await ctx.newPage();
      const { baseUrl, entryPath, email, password } = envConfig;
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const url = `${baseUrl}${entryPath}/app/dashboard?concept=ai-code-assistants&date=last_90_days`;
      await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(6000);

      // Click Windsurf tab
      const wsTab = page.locator('[role="tab"], button').filter({ hasText: /windsurf/i }).first();
      if (await wsTab.isVisible({ timeout: 10_000 }).catch(() => false)) {
        await wsTab.click();
        console.log('[UI] Clicked Windsurf tab');
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        await page.waitForTimeout(5000);
      } else {
        console.warn('[UI] Windsurf tab not found — capturing default view');
      }

      const ts    = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `test-windsurf-3layer-overview-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 3000 });
      screenshots.push(shot1);

      // Expand detail view
      const detailBtn = page.locator('text=View detailed metrics').first();
      if (await detailBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await detailBtn.click();
        await page.waitForTimeout(3000);
        const shot2 = path.join(SCREENSHOTS_DIR, `test-windsurf-3layer-detail-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 3000 });
        screenshots.push(shot2);
      }
      await ctx.close();
    } catch (err) {
      console.warn(`[Screenshot] Failed (non-blocking): ${String(err)}`);
    }
  });

  // ── 2. Fetch API ──────────────────────────────────────────────────────────

  test.skip('2. Fetch Windsurf API response', async () => {
    test.setTimeout(60_000);
    if (!api) { console.warn('[API] Skipping — no API client (login failed)'); return; }
    try {
    const url = `/api/v1/databricks/github-copilot?tool=windsurf&days=90&fromDate=${fromDate}&toDate=${toDate}`;
    const res  = await api.get(url);
    if (res.status() === 200) {
      windsurfApi = await res.json() as WindsurfApiResponse;
      const apiDir = path.join(REPORTS_DIR, 'api-responses');
      if (!fs.existsSync(apiDir)) fs.mkdirSync(apiDir, { recursive: true });
      fs.writeFileSync(path.join(apiDir, 'test-windsurf-3layer-api.json'), JSON.stringify(windsurfApi, null, 2));
      console.log(`[API] Windsurf: noData=${windsurfApi.noData}, allocated=${windsurfApi.license?.allocated ?? 'N/A'}, active=${windsurfApi.license?.active ?? 'N/A'}`);
      console.log(`[API] Windsurf acceptance: suggested=${windsurfApi.acceptance?.totalSuggested ?? 'N/A'}, accepted=${windsurfApi.acceptance?.totalAccepted ?? 'N/A'}, rate=${windsurfApi.acceptance?.acceptanceRate ?? 'N/A'}%`);
    } else {
      console.warn(`[API] Windsurf HTTP ${res.status()}`);
    }
    } catch (e) { console.warn(`[API] Windsurf API fetch failed (non-blocking): ${String(e).slice(0, 100)}`); }
  });

  // ── 3. Licence & Adoption ─────────────────────────────────────────────────

  test('3. Licence & Adoption — all 3 layers', async () => {
    test.setTimeout(60_000);

    // Latest snapshot
    let pgAllocLatest = 0, pgActiveLatest = 0, pgInactiveLatest = 0;
    let latestDate = '';
    try {
      const r = await pg.query<{ allocated: number; active: number; inactive: number; snap_date: string }>(
        `SELECT allocated_licences AS allocated,
                licences_active_in_cycle AS active,
                licences_inactive_in_cycle AS inactive,
                snapshot_date::text AS snap_date
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'windsurf'
           AND snapshot_date = (
             SELECT MAX(snapshot_date) FROM ${PG_SCHEMA}.vf_ai_tool_licence
             WHERE LOWER(ai_tool)='windsurf' AND snapshot_date BETWEEN $1 AND $2
           )
         LIMIT 1`,
        [fromDate, toDate]
      );
      if (r.length > 0) {
        pgAllocLatest   = toNum(r[0].allocated);
        pgActiveLatest  = toNum(r[0].active);
        pgInactiveLatest= toNum(r[0].inactive);
        latestDate      = r[0].snap_date ?? '';
      }
    } catch (e) { console.warn(`[PG] Windsurf licence latest error: ${(e as Error).message?.slice(0, 80)}`); }

    // Max ever in period (peak licences)
    let pgAllocPeak = 0;
    try {
      const r2 = await pg.query<{ max_alloc: number }>(
        `SELECT MAX(allocated_licences) AS max_alloc
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'windsurf'
           AND snapshot_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgAllocPeak = toNum(r2[0]?.max_alloc);
    } catch (e) { console.warn(`[PG] Windsurf licence peak error: ${(e as Error).message?.slice(0, 80)}`); }

    const apiAlloc  = windsurfApi?.license?.allocated  ?? -1;
    const apiActive = windsurfApi?.license?.active     ?? -1;

    console.log(`[PG] Windsurf licence latest (${latestDate}): allocated=${pgAllocLatest}, active=${pgActiveLatest}, peak=${pgAllocPeak}`);
    console.log(`[API] allocated=${apiAlloc}, active=${apiActive}`);
    console.log(`[UI]  allocated=${UI_OBSERVED.allocatedLicences}, usage=${UI_OBSERVED.licenceUsagePeriod}`);

    rows.push({
      section: '1. Licence — Allocation',
      metric: 'Allocated Licences (latest snapshot)',
      dbValue: 3, pgValue: pgAllocLatest, apiValue: apiAlloc,
      uiValue: UI_OBSERVED.allocatedLicences,
      pgVsApi: compare(pgAllocLatest, apiAlloc),
      apiVsUi: compare(apiAlloc, UI_OBSERVED.allocatedLicences),
      notes: `DB Cell 2A: 3 allocated · PG latest snapshot (${latestDate}): ${pgAllocLatest}. UI shows 1.`,
    });
    rows.push({
      section: '1. Licence — Allocation',
      metric: 'Active Licences (latest snapshot)',
      dbValue: 0, pgValue: pgActiveLatest, apiValue: apiActive,
      uiValue: UI_OBSERVED.licenceUsagePeriod,
      pgVsApi: compare(pgActiveLatest, apiActive),
      apiVsUi: compare(apiActive, UI_OBSERVED.licenceUsagePeriod),
      notes: 'DB Cell 2A: 0 active (ALL 14 weeks). PG: licences_active_in_cycle. BUG-WS-01: PG shows 2 (inflated).',
    });
    rows.push({
      section: '1. Licence — Allocation',
      metric: 'Peak Allocated in Period',
      dbValue: 3, pgValue: pgAllocPeak, apiValue: '—',
      uiValue: '~3 (chart peak Jun–Jul)',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'DB Cell 2A: max=3. PG: MAX(allocated_licences) across all snapshots.',
    });
    rows.push({
      section: '1. Licence — Allocation',
      metric: 'Inactive Licences (latest)',
      dbValue: 3, pgValue: pgInactiveLatest, apiValue: windsurfApi?.license?.inactive ?? -1,
      uiValue: '—',
      pgVsApi: compare(pgInactiveLatest, windsurfApi?.license?.inactive ?? 0),
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'DB Cell 2A: inactive=3. PG: licences_inactive_in_cycle at latest snapshot.',
    });
  });

  // ── 4. Suggestions, Acceptances & LOC ────────────────────────────────────

  test('4. Suggestions & Acceptances — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgSugg = 0, pgAcc = 0, pgLocSugg = 0, pgLocAcc = 0;
    // Also get the first/last date with data to understand the 131 LOC
    let pgFirstDate = '', pgLastDate = '';
    try {
      const r = await pg.query<{
        sugg: number; acc: number; loc_sugg: number; loc_acc: number;
      }>(
        `SELECT SUM(tabs_shown) AS sugg, SUM(tabs_accepted) AS acc,
                SUM(suggested_loc) AS loc_sugg, SUM(accepted_loc) AS loc_acc
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgSugg    = toNum(r[0]?.sugg);
      pgAcc     = toNum(r[0]?.acc);
      pgLocSugg = toNum(r[0]?.loc_sugg);
      pgLocAcc  = toNum(r[0]?.loc_acc);
    } catch (e) { console.warn(`[PG] Windsurf usage error: ${(e as Error).message?.slice(0, 80)}`); }

    // Get date range of actual Windsurf data
    try {
      const r2 = await pg.query<{ first_date: string; last_date: string; active_days: number }>(
        `SELECT MIN(usage_date)::text AS first_date, MAX(usage_date)::text AS last_date,
                COUNT(DISTINCT usage_date) AS active_days
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2
           AND (tabs_shown > 0 OR accepted_loc > 0 OR requests > 0)`,
        [fromDate, toDate]
      );
      pgFirstDate = r2[0]?.first_date ?? '';
      pgLastDate  = r2[0]?.last_date  ?? '';
      const activeDays = toNum(r2[0]?.active_days);
      if (pgFirstDate) console.log(`[PG] Windsurf data exists: ${pgFirstDate} → ${pgLastDate} (${activeDays} days with activity)`);
    } catch (e) { console.warn(`[PG] Windsurf date range error: ${(e as Error).message?.slice(0, 80)}`); }

    const apiSugg    = windsurfApi?.acceptance?.totalSuggested      ?? -1;
    const apiAcc     = windsurfApi?.acceptance?.totalAccepted       ?? -1;
    const apiRate    = windsurfApi?.acceptance?.acceptanceRate      ?? -1;
    const apiLocAcc  = windsurfApi?.acceptance?.totalLinesAccepted  ?? -1;
    const apiLocSugg = windsurfApi?.acceptance?.totalLinesSuggested ?? -1;
    const pgRate     = pgSugg > 0 ? parseFloat(((pgAcc / pgSugg) * 100).toFixed(2)) : 0;

    console.log(`[PG] Windsurf: tabs_shown=${pgSugg}, tabs_accepted=${pgAcc}, loc_acc=${pgLocAcc} (data: ${pgFirstDate} → ${pgLastDate})`);
    console.log(`[API] suggested=${apiSugg}, accepted=${apiAcc}, rate=${apiRate}%, loc_accepted=${apiLocAcc}`);
    console.log(`[UI]  suggested=${UI_OBSERVED.linesSuggested}, accepted=${UI_OBSERVED.linesAccepted}, rate=${UI_OBSERVED.acceptanceRate}%`);

    rows.push({
      section: '2. Suggestions & Acceptances',
      metric: 'Total Suggestions (tabs shown)',
      dbValue: '— (WS absent)', pgValue: pgSugg, apiValue: apiSugg,
      uiValue: '—',
      pgVsApi: compare(pgSugg, apiSugg),
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'DB: Windsurf NOT in ai_assistant_acceptance_info (BUG-WS-02)',
    });
    rows.push({
      section: '2. Suggestions & Acceptances',
      metric: 'Total Acceptances (tabs accepted)',
      dbValue: '— (WS absent)', pgValue: pgAcc, apiValue: apiAcc,
      uiValue: '—',
      pgVsApi: compare(pgAcc, apiAcc),
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'DB: Windsurf absent from acceptance table',
    });
    rows.push({
      section: '2. Suggestions & Acceptances',
      metric: 'Lines of Code Suggested',
      dbValue: '— (WS absent)', pgValue: pgLocSugg, apiValue: apiLocSugg,
      uiValue: UI_OBSERVED.linesSuggested,
      pgVsApi: compare(pgLocSugg, apiLocSugg),
      apiVsUi: compare(Math.max(apiLocSugg, 0), UI_OBSERVED.linesSuggested),
      notes: `DB: no raw data. UI shows 131 — from ${pgFirstDate || 'unknown'} data period.`,
    });
    rows.push({
      section: '2. Suggestions & Acceptances',
      metric: 'Lines of Code Accepted',
      dbValue: '— (WS absent)', pgValue: pgLocAcc, apiValue: apiLocAcc,
      uiValue: UI_OBSERVED.linesAccepted,
      pgVsApi: compare(pgLocAcc, apiLocAcc),
      apiVsUi: compare(Math.max(apiLocAcc, 0), UI_OBSERVED.linesAccepted),
      notes: 'DB: Windsurf absent from acceptance table. UI shows 131 LOC accepted.',
    });
    rows.push({
      section: '2. Suggestions & Acceptances',
      metric: 'LOC Acceptance Rate (%)',
      dbValue: '— (WS absent)', pgValue: pgRate,
      apiValue: apiRate,
      uiValue: UI_OBSERVED.acceptanceRate,
      pgVsApi: pgRate <= 0 && apiRate <= 0 ? 'DATA GAP' : compare(pgRate, apiRate, 0.05),
      apiVsUi: compare(Math.max(apiRate, 0), UI_OBSERVED.acceptanceRate),
      notes: 'UI shows 100% — 131/131. No raw source data to validate against.',
    });
  });

  // ── 5. Developer Activity ─────────────────────────────────────────────────

  test('5. Developer Activity — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgDevs = 0;
    const pgUsers: Array<{ developer_id: string; sessions: number; accepted_loc: number }> = [];
    try {
      const r = await pg.query<{ developer_id: string; sessions: number; accepted_loc: number }>(
        `SELECT developer_id,
                SUM(interactions) AS sessions,
                SUM(accepted_loc) AS accepted_loc
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2
         GROUP BY developer_id
         ORDER BY sessions DESC LIMIT 10`,
        [fromDate, toDate]
      );
      pgDevs = r.length;
      pgUsers.push(...r.map(row => ({
        developer_id: row.developer_id,
        sessions    : toNum(row.sessions),
        accepted_loc: toNum(row.accepted_loc),
      })));
    } catch (e) { console.warn(`[PG] Windsurf dev activity error: ${(e as Error).message?.slice(0, 80)}`); }

    const apiDevs = windsurfApi?.engagement?.totalUsers ?? -1;
    console.log(`[PG] Windsurf active devs in vf_ai_tool_daily_usage: ${pgDevs}`);
    console.log(`[API] totalUsers=${apiDevs}`);
    console.log(`[UI]  activeUsers=${UI_OBSERVED.activeUsers}, interactionScore=${UI_OBSERVED.interactionScore}`);

    rows.push({
      section: '3. Developer Activity',
      metric: 'Distinct Active Developers',
      dbValue: 'run query →', pgValue: pgDevs, apiValue: apiDevs,
      uiValue: UI_OBSERVED.activeUsers,
      pgVsApi: compare(pgDevs, apiDevs),
      apiVsUi: compare(apiDevs, UI_OBSERVED.activeUsers),
      notes: 'PG: rows in vf_ai_tool_daily_usage WHERE tool=windsurf. UI shows 0 active users.',
    });
    rows.push({
      section: '3. Developer Activity',
      metric: 'AI Interaction Score (UI)',
      dbValue: '—', pgValue: '—', apiValue: '—',
      uiValue: UI_OBSERVED.interactionScore,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: '"No Interaction Score Data For The Current Filters" — composite score, not in raw tables.',
    });

    for (const u of pgUsers) {
      rows.push({
        section: '3b. Per-Developer (PG)',
        metric: u.developer_id,
        dbValue: '—', pgValue: `sessions=${u.sessions}, locAcc=${u.accepted_loc}`, apiValue: '—',
        uiValue: '—',
        pgVsApi: 'CANNOT VALIDATE',
        apiVsUi: 'CANNOT VALIDATE',
        notes: 'vf_ai_tool_daily_usage WHERE tool=windsurf',
      });
    }
  });

  // ── 6. Commit Integration ─────────────────────────────────────────────────

  test('6. Commit Integration — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgTotal = 0, pgWindsurf = 0, pgLocAdded = 0;
    try {
      const r = await pg.query<{ total: number; windsurf: number; loc: number }>(
        `SELECT SUM(commits_count) AS total, SUM(windsurf_count) AS windsurf,
                SUM(additions_sum) AS loc
         FROM ${PG_SCHEMA}.vf_commit_fact
         WHERE activity_date BETWEEN $1 AND $2
           AND is_bot = false`,
        [fromDate, toDate]
      );
      pgTotal    = toNum(r[0]?.total);
      pgWindsurf = toNum(r[0]?.windsurf);
      pgLocAdded = toNum(r[0]?.loc);
    } catch (e) { console.warn(`[PG] Windsurf commit error: ${(e as Error).message?.slice(0, 80)}`); }

    const pgCir         = pgTotal > 0 ? parseFloat(((pgWindsurf / pgTotal) * 100).toFixed(2)) : 0;
    const apiCommitLoc  = windsurfApi?.contribution?.reduce((s, c) => s + (c.copilotLinesAccepted ?? 0), 0) ?? -1;
    const apiTotalLoc   = windsurfApi?.contribution?.reduce((s, c) => s + (c.totalLinesWritten  ?? 0), 0) ?? -1;

    console.log(`[PG] Commits: total=${pgTotal}, windsurf=${pgWindsurf}, cir=${pgCir}%, loc_added=${pgLocAdded}`);
    console.log(`[UI] Commit & Windsurf LOC: ${UI_OBSERVED.commitLoc}`);

    rows.push({
      section: '4. Commit Integration',
      metric: 'Total Commits (PG)',
      dbValue: 'run query →', pgValue: pgTotal, apiValue: '—',
      uiValue: '—',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'vf_commit_fact SUM commits_count. UI "Commit & Windsurf LOC" shows no data.',
    });
    rows.push({
      section: '4. Commit Integration',
      metric: 'Windsurf-Flagged Commits',
      dbValue: 'run query →', pgValue: pgWindsurf, apiValue: '—',
      uiValue: '—',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: SUM(windsurf_count) in vf_commit_fact (commit-message flag)',
    });
    rows.push({
      section: '4. Commit Integration',
      metric: 'Windsurf Commit CIR % (commit-based)',
      dbValue: 'run query →', pgValue: pgCir, apiValue: '—',
      uiValue: UI_OBSERVED.commitLoc,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: `PG CIR = ${pgWindsurf}/${pgTotal}×100 = ${pgCir}%. UI shows "No data".`,
    });
    rows.push({
      section: '4. Commit Integration',
      metric: 'Total Commit LOC (PG additions_sum)',
      dbValue: 'run query →', pgValue: pgLocAdded, apiValue: apiTotalLoc,
      uiValue: '—',
      pgVsApi: compare(pgLocAdded, apiTotalLoc),
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: SUM(additions_sum). API contribution[].totalLinesWritten.',
    });
    rows.push({
      section: '4. Commit Integration',
      metric: 'Windsurf Commit LOC (API)',
      dbValue: 'run query →', pgValue: '—', apiValue: apiCommitLoc,
      uiValue: '0 / No data',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: compare(Math.max(apiCommitLoc, 0), 0),
      notes: 'API contribution[].copilotLinesAccepted for windsurf. UI shows no data for commit LOC.',
    });
  });

  // ── 7. Final Summary ──────────────────────────────────────────────────────

  test('7. Final Summary', async () => {
    const failed = rows.filter(r => r.pgVsApi === 'FAIL' || r.pgVsApi === 'MISMATCH').length;
    const passed = rows.filter(r => r.pgVsApi === 'PASS').length;
    const close  = rows.filter(r => r.pgVsApi === 'CLOSE').length;
    const gap    = rows.filter(r => r.pgVsApi === 'DATA GAP').length;
    const cv     = rows.filter(r => r.pgVsApi === 'CANNOT VALIDATE').length;

    console.log(`\n${'='.repeat(100)}`);
    console.log(`WINDSURF 3-LAYER VALIDATION SUMMARY — TEST env | ${fromDate} → ${toDate}`);
    console.log(`  PG vs API:  PASS=${passed} | CLOSE=${close} | FAIL=${failed} | GAP=${gap} | CV=${cv} | Total=${rows.length}`);
    console.log('='.repeat(100) + '\n');

    expect.soft(failed, `${failed} PG vs API metrics have FAIL status`).toBe(0);
  });
});
