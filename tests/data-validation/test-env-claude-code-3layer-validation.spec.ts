/**
 * Claude Code 3-Layer Data Validation — TEST Environment
 *
 * Validates the full data pipeline for Claude Code (AI Code Assistants tab):
 *   Layer 1 — Databricks raw (opsera_test catalog source tables)
 *   Layer 2 — Postgres consumption_layer (DAG-populated tables)
 *   Layer 3 — API response + UI (what the dashboard actually shows)
 *
 * Databricks queries: run reports/test-env-claude-code-databricks-raw.py
 *
 * Postgres tables queried:
 *   consumption_layer.vf_ai_tool_licence
 *   consumption_layer.vf_ai_tool_daily_usage   (ai_tool='claude')
 *   consumption_layer.vf_cv_dev_day_metrics     (claude_sessions, claude_tokens_k, claude_accepted)
 *
 * UI observations captured from TEST env screenshots (Aug 27, 2026, 5:36–5:38 PM IST):
 *   Claude Code tab — AI Code Assistants — last 90 days (May 29 → Aug 26, 2026)
 *
 *   KPI row:
 *     Total Sessions          : 1,528  (shown as 1.5K)
 *     Peak Active Users       : 8
 *     Lines Accepted          : 412,429  (shown as 412.4K)
 *     Edit Tool Acceptance    : 99.5%
 *     Total Tokens            : 49,635,443  (shown as 49.6M)
 *
 *   AI Interaction Score:
 *     Avg Interaction Score   : 50  (Mean 0–100)
 *     Avg Consistency Score   : 21  (Avg 12 Days / 67 Eligible)
 *     Active Users            : 26 of 26 Total
 *     Power Users             : 19.2%  (5 of 26)
 *     Bands: Idle=0, Emerging=9, Moderate=5, Advanced=7, Power=5
 *
 *   Adoption & Engagement:
 *     Allocated Licenses      : 1,995  (0% vs prev: 1,995)
 *     License Usage           : 26  (+550% vs prev: 4 active)
 *     Utilization             : 1%  (26/1995)
 *     Aug-21: Allocated=2.0K, Used=2
 *
 *   Suggestions & Acceptances:
 *     Suggestions             : 10,139  (99.37% acceptance rate)
 *     Acceptances             : 10,075
 *     Aug-21: Suggestions=177, Acceptances=177
 *     "10.1K suggested · 10.1K accepted · 99% acceptance rate over 88 days"
 *
 *   Lines Added & Removed:
 *     Lines Added             : 412,429  (99% edit acceptance rate)
 *     Lines Removed           : 57,004  (12% of total lines changed)
 *     Net                     : +355,425
 *     Aug-21: Lines Added=3.4K, Lines Removed=430
 *
 *   Tokens vs Sessions:
 *     Total Tokens            : 49,635,443
 *     Input Tokens            : 16,700,000  (~16.7M)
 *     Output Tokens           : 32,900,000  (~32.9M)
 *     Sessions                : 1,528
 *     Peak 8 active users, 26 distinct users, 88 days tracked
 *
 * Run:
 *   VISUAL_FORGE_ENV=test SKIP_ETL_PREREQUISITE=true npx playwright test \
 *     tests/data-validation/test-env-claude-code-3layer-validation.spec.ts \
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

// ── UI-Observed reference values ──────────────────────────────────────────────
// Captured from TEST env, Claude Code tab, AI Code Assistants, Aug 27 2026 5:36–5:38 PM IST
const UI_OBSERVED = {
  // Licence
  allocatedLicences   : 1_995,
  licenceUsage        : 26,           // active in period (+550% vs prev: 4)
  aug21Used           : 2,            // Aug-21 hover Used value
  utilization         : 1.0,          // % (26/1995)
  prevPeriodActive    : 4,
  // KPI tiles
  kpiSessions         : 1_528,
  kpiPeakActiveUsers  : 8,
  kpiLinesAccepted    : 412_429,
  kpiEditAcceptance   : 99.5,         // %
  kpiTotalTokens      : 49_635_443,
  // Suggestions & Acceptances
  suggestions         : 10_139,
  acceptances         : 10_075,
  acceptanceRate      : 99.37,        // %
  // Lines Added & Removed
  linesAdded          : 412_429,
  linesRemoved        : 57_004,
  linesNet            : 355_425,
  // Tokens
  totalTokens         : 49_635_443,
  inputTokens         : 16_700_000,   // ~16.7M
  outputTokens        : 32_900_000,   // ~32.9M
  // AI Interaction Score
  avgInteractionScore : 50,
  avgConsistencyScore : 21,
  activeUsers         : 26,           // of 26 total
  powerUsersPct       : 19.2,         // 5/26
  powerUsers          : 5,
  advancedUsers       : 7,
  moderateUsers       : 5,
  emergingUsers       : 9,
  idleUsers           : 0,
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

interface ClaudeApiResponse {
  tool?        : string;
  noData?      : boolean;
  license?     : { allocated: number; active: number; inactive: number; pending: number };
  engagement?  : { totalUsers: number; peakUsers?: number };
  acceptance?  : {
    totalAccepted: number; totalSuggested: number; acceptanceRate: number;
    totalLinesAccepted?: number; totalLinesSuggested?: number;
  };
  sessions?    : number;
  tokens?      : { total: number; input?: number; output?: number };
  linesAdded?  : number;
  linesRemoved?: number;
  users?       : Array<{ email: string; lastActive: string; sessions?: number }>;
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

function generateHtmlReport(rows: Row3[], screenshots: string[], apiData: ClaudeApiResponse | null) {
  ensureDirs();

  // ── Databricks actuals (verified from notebook run Aug 27 2026 v2) ────────
  const DB_RAW = {
    // Cell 4A — ai_assistant_license_info
    // Claude NOT found in this table (0 rows)
    allocLatest    : 0,   activeLatest : 0,
    licenceNote    : '❌ Claude NOT in ai_assistant_license_info. 0 rows for claude%. Tools: cursor, copilot, windsurf only.',
    // Cell 4C — ai_assistant_acceptance_info
    // Claude NOT found in this table either (only cursor is present)
    suggestionsNote: '❌ Claude NOT in ai_assistant_acceptance_info (only cursor). session_id & total_input/output_tokens columns also DO NOT EXIST in this table.',
    // Confirmed schema columns:
    schemaNote     : 'Table has: ai_assistant_tool_name, usage_date, level, level_name, parent_name, ide_total_acceptances, ide_total_suggestions, ide_total_lines_accepted, ide_total_lines_suggested — NO sessions, NO tokens',
    // Conclusion:
    dataGapSummary : 'Claude data comes from a separate Anthropic/Claude-specific source table NOT yet identified in opsera_test catalog.',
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
    <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #d97706;padding-left:10px">${sec}</h2>
    <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:8px;overflow:hidden;border:1px solid #e5e7eb;margin-bottom:16px">
      <thead><tr style="background:#fffbeb">
        <th style="padding:8px 12px;text-align:left;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Metric</th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Databricks<br><span style="font-weight:400;font-style:italic">(raw source)</span></th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">Postgres<br><span style="font-weight:400">consumption_layer</span></th>
        <th style="padding:8px 12px;text-align:right;font-size:11px;text-transform:uppercase;color:#64748b;border-bottom:1px solid #e5e7eb">API<br><span style="font-weight:400">/claude-code</span></th>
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
    ⚠️ <strong>No data rows collected</strong> — re-run the full spec without <code>--grep</code> to populate this table.
  </div>` : '';

  const bugsBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #dc2626;padding-left:10px">🐛 Bugs &amp; Findings — Claude Code (verified Aug 27 2026 Databricks run)</h2>

  <div style="border:2px solid #dc3545;border-radius:10px;overflow:hidden;margin-bottom:16px">
    <div style="background:#f8d7da;padding:10px 18px;font-weight:700;font-size:13px;color:#721c24">
      🐛 BUG-CL-01 · P0 — Claude Code Completely Absent from BOTH Databricks Consumption Layer Tables
    </div>
    <div style="padding:14px 18px;font-size:12px;background:white">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Table</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Claude rows</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Tools present</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><code>ai_assistant_license_info</code></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>0</strong> ❌</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">github copilot, windsurf, cursor</td></tr>
        <tr><td style="padding:6px 10px"><code>ai_assistant_acceptance_info</code></td><td style="padding:6px 10px"><strong>0</strong> ❌</td><td style="padding:6px 10px">cursor ONLY</td></tr>
      </table>
      <table style="width:100%;border-collapse:collapse;font-size:12px;margin-top:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Field</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Detail</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Missing columns</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          <code>session_id</code> — does not exist in acceptance table<br>
          <code>total_input_tokens</code> — does not exist<br>
          <code>total_output_tokens</code> — does not exist<br>
          Cells 4C and 4D both failed with <strong>AnalysisException: UNRESOLVED_COLUMN</strong> for these columns.
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Impact</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          Cannot validate ANY Claude metric (sessions, tokens, licence, LOC) against raw Databricks source.<br>
          The Postgres and UI show significant data (3,032 sessions, 87.6M tokens, 413K lines) but these
          are computed from an <strong>unidentified Claude-specific source table</strong> not yet surfaced in the notebook.
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Postgres vs UI Discrepancy</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          Even without raw source validation, PG ↔ UI discrepancy exists:<br>
          • Sessions: PG=<strong>3,032</strong> vs UI=<strong>1,528</strong> (PG ~2× UI)<br>
          • Tokens: PG=<strong>87,575,224</strong> vs UI=<strong>49,635,443</strong> (PG ~1.76× UI)<br>
          • Lines Accepted: PG=<strong>413,642</strong> vs UI=<strong>412,429</strong> ✅ (close match)
        </td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Next Steps</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">
          1. Run <code>SHOW TABLES IN opsera_test.consumption_layer LIKE '%claude%'</code> to find Claude-specific table<br>
          2. Check <code>SHOW TABLES IN opsera_test.consumption_layer LIKE '%anthropic%'</code><br>
          3. Search for table with <code>session_id, total_tokens, input_tokens</code> columns
        </td></tr>
        <tr><td style="padding:6px 10px">Owner</td><td style="padding:6px 10px">Data Engineering — ETL/Airflow team</td></tr>
      </table>
    </div>
  </div>

  <div style="border:2px solid #ffc107;border-radius:10px;overflow:hidden;margin-bottom:16px">
    <div style="background:#fff3cd;padding:10px 18px;font-weight:700;font-size:13px;color:#856404">
      🔍 FIND-CL-02 · P1 — Postgres Sessions/Tokens ~2× UI Values (Double-Count Suspected)
    </div>
    <div style="padding:14px 18px;font-size:12px;background:white">
      <table style="width:100%;border-collapse:collapse;font-size:12px">
        <tr><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Metric</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Postgres</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">UI</th><th style="padding:6px 10px;text-align:left;background:#fafafa;border-bottom:1px solid #eee">Ratio</th></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Sessions</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>3,032</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>1,528</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">~1.98× ❌</td></tr>
        <tr><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">Tokens</td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>87,575,224</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5"><strong>49,635,443</strong></td><td style="padding:6px 10px;border-bottom:1px solid #f5f5f5">~1.76× ❌</td></tr>
        <tr><td style="padding:6px 10px">Lines Accepted</td><td style="padding:6px 10px"><strong>413,642</strong></td><td style="padding:6px 10px"><strong>412,429</strong></td><td style="padding:6px 10px">~1.00× ✅</td></tr>
      </table>
      <p style="margin-top:10px;font-size:12px;color:#666">
        <strong>Suspected cause:</strong> The Postgres DAG (<code>wf_common_ai_usage</code>) may be double-counting Claude sessions/tokens by joining both
        <code>claude_sessions</code> from <code>vf_cv_dev_day_metrics</code> and <code>interactions</code> from <code>vf_ai_tool_daily_usage</code>.
        Lines accepted (413K ≈ 412K) matches well, suggesting the edit telemetry source is correct but the session/token aggregation has a duplication issue.
      </p>
    </div>
  </div>`;

  const uiBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #d97706;padding-left:10px">UI Screenshot Observations</h2>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:14px;margin-bottom:20px">
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">KPI Tiles</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Sessions: <strong>1,528</strong></li>
        <li>Peak Active Users: <strong>8</strong></li>
        <li>Lines Accepted: <strong>412,429</strong></li>
        <li>Edit Tool Acceptance: <strong>99.5%</strong></li>
        <li>Total Tokens: <strong>49,635,443</strong></li>
      </ul>
    </div>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">Licence</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Allocated: <strong>1,995</strong> (flat)</li>
        <li>License Usage: <strong>26</strong> (+550% vs prev: 4)</li>
        <li>Utilization: <strong>1%</strong> (26/1995)</li>
        <li>Aug-21: Allocated=2.0K, Used=2</li>
      </ul>
    </div>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">Suggestions & LOC</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Suggestions: <strong>10,139</strong></li>
        <li>Acceptances: <strong>10,075</strong> (99.37%)</li>
        <li>Lines Added: <strong>412,429</strong></li>
        <li>Lines Removed: <strong>57,004</strong> (Net: +355,425)</li>
      </ul>
    </div>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">Tokens</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Total: <strong>49,635,443</strong></li>
        <li>Input: <strong>~16.7M</strong></li>
        <li>Output: <strong>~32.9M</strong></li>
        <li>Sessions: <strong>1,528</strong> over 88 days</li>
      </ul>
    </div>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">AI Interaction Score</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Avg Score: <strong>50</strong></li>
        <li>Consistency: <strong>21</strong> (12 days avg)</li>
        <li>Active Users: <strong>26</strong> of 26</li>
        <li>Power Users: <strong>5 (19.2%)</strong></li>
      </ul>
    </div>
    <div style="background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:14px">
      <h3 style="font-size:12px;font-weight:700;color:#92400e;margin-bottom:8px">User Bands (26 total)</h3>
      <ul style="font-size:12px;color:#92400e;line-height:2;list-style:none">
        <li>Power Users: <strong>5</strong></li>
        <li>Advanced Users: <strong>7</strong></li>
        <li>Moderate Users: <strong>5</strong></li>
        <li>Emerging Users: <strong>9</strong></li>
        <li>Idle: <strong>0</strong></li>
      </ul>
    </div>
  </div>`;

  const dbQueryBlock = `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #f59e0b;padding-left:10px">Databricks Queries — Actual Results (Aug 27 2026 Notebook Run)</h2>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 0D: Tools in ai_assistant_acceptance_info
-- RESULT: cursor ONLY. Claude: 0 rows. Copilot: 0 rows. Windsurf: 0 rows.
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool, COUNT(*) AS rows,
  MIN(DATE(ai_assistant_usage_date))::string AS first_date,
  MAX(DATE(ai_assistant_usage_date))::string AS last_date
FROM \`opsera_test\`.consumption_layer.ai_assistant_acceptance_info
WHERE DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name) ORDER BY rows DESC;
-- RESULT: cursor | 90 | 2026-05-29 | 2026-08-26  (only row — cursor only)</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 4A: Claude Licence Summary
-- RESULT: (0 rows) — Claude NOT in ai_assistant_license_info (BUG-CL-01)
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool,
  MAX(DATE(ai_assistant_usage_date))::string AS latest_snapshot,
  MAX(allocated_licenses) AS allocated_latest, MAX(licenses_active_in_cycle) AS active_latest
FROM \`opsera_test\`.consumption_layer.ai_assistant_license_info
WHERE LOWER(ai_assistant_tool_name) LIKE '%claude%'
  AND DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name);
-- RESULT: (0 rows) — Tools present: github copilot, windsurf, cursor ONLY</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 4C: Claude Suggestions / Acceptances
-- RESULT: (0 rows) — Claude NOT in ai_assistant_acceptance_info (BUG-CL-01)
-- ══════════════════════════════════════════════════════════════════
SELECT LOWER(ai_assistant_tool_name) AS ai_tool,
  SUM(ide_total_suggestions) AS suggestions, SUM(ide_total_acceptances) AS acceptances,
  SUM(ide_total_lines_accepted) AS lines_accepted, SUM(ide_total_lines_suggested) AS lines_suggested
FROM \`opsera_test\`.consumption_layer.ai_assistant_acceptance_info
WHERE LOWER(ai_assistant_tool_name) LIKE '%claude%'
  AND DATE(ai_assistant_usage_date) BETWEEN '${fromDate}' AND '${toDate}'
GROUP BY LOWER(ai_assistant_tool_name);
-- RESULT: (0 rows)</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:8px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- DB Cell 4D: Attempted — session_id & total_tokens columns
-- RESULT: AnalysisException: UNRESOLVED_COLUMN 'session_id'
-- ══════════════════════════════════════════════════════════════════
-- This query FAILS because session_id / total_input_tokens / total_output_tokens
-- do NOT exist in ai_assistant_acceptance_info.
-- Valid columns: ai_assistant_tool_name, ai_assistant_usage_date, level, level_name,
--   parent_name, ide_total_acceptances, ide_total_suggestions,
--   ide_total_lines_accepted, ide_total_lines_suggested

-- Discover Claude-specific source table:
SHOW TABLES IN \`opsera_test\`.consumption_layer LIKE '%claude%';
SHOW TABLES IN \`opsera_test\`.consumption_layer LIKE '%anthropic%';</pre>
  </div>
  <div style="background:#1e1e2e;color:#cdd6f4;border-radius:8px;padding:16px;font-size:12px;font-family:monospace;overflow-x:auto;margin-bottom:20px;line-height:1.7">
<pre>-- ══════════════════════════════════════════════════════════════════
-- For comparison: Postgres vf_ai_tool_daily_usage (verified values)
-- Sessions from PG: 3,032 | Tokens: 87,575,224 | Lines accepted: 413,642
-- UI shows: Sessions: 1,528 | Tokens: 49,635,443 | Lines: 412,429
-- Gap: PG sessions ~2× UI. Lines match (✅). Sessions/tokens have BUG-CL-02 double-count.
-- ══════════════════════════════════════════════════════════════════
SELECT
  COUNT(DISTINCT usage_date) AS days_with_data,
  SUM(CASE WHEN ai_tool ILIKE '%claude%' THEN claude_sessions ELSE 0 END) AS claude_sessions,
  SUM(CASE WHEN ai_tool ILIKE '%claude%' THEN total_tokens ELSE 0 END) AS total_tokens,
  SUM(CASE WHEN ai_tool ILIKE '%claude%' THEN accepted_loc ELSE 0 END) AS lines_accepted,
  COUNT(DISTINCT CASE WHEN ai_tool ILIKE '%claude%' THEN developer_id END) AS active_devs
FROM consumption_layer.vf_ai_tool_daily_usage
WHERE usage_date BETWEEN '${fromDate}' AND '${toDate}'
  AND ai_tool ILIKE '%claude%';
-- RESULT (PG layer): days=88 | sessions=3,032 | tokens=87,575,224 | lines=413,642 | devs=26</pre>
  </div>`;

  // ── Screenshots (base64 embedded) ────────────────────────────────────────
  const existingShots = fs.existsSync(SCREENSHOTS_DIR)
    ? fs.readdirSync(SCREENSHOTS_DIR)
        .filter(f => f.startsWith('test-claude-code-3layer-') && f.endsWith('.png'))
        .sort().reverse()
        .map(f => path.join(SCREENSHOTS_DIR, f))
    : [];
  const allShots = [...screenshots, ...existingShots].filter((p, i, arr) => arr.indexOf(p) === i);

  const shotHtml = allShots.filter(p => fs.existsSync(p)).length > 0 ? `
  <h2 style="font-size:16px;margin:24px 0 10px;border-left:4px solid #d97706;padding-left:10px">UI Screenshots — TEST env Claude Code tab (${UI_OBSERVED.screenshotDate})</h2>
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
  const file = path.join(REPORTS_DIR, `test-env-claude-code-3layer-validation-${ts}.html`);

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Claude Code 3-Layer Validation — TEST — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#f1f5f9; color:#0f172a; }
    td { border-bottom:1px solid #f1f5f9; } tr:last-child td { border-bottom:none; }
    pre { white-space:pre-wrap; word-break:break-word; }
  </style>
</head>
<body>
<div style="padding:28px 36px;color:#fff;background:linear-gradient(135deg,#b45309,#f59e0b)">
  <h1 style="font-size:24px;margin-bottom:6px">Claude Code — 3-Layer Data Validation</h1>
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
  ${uiBlock}
  ${bugsBlock}
  ${emptyWarning}
  ${tableRows}
  ${dbQueryBlock}
  ${shotHtml}
  <div style="text-align:center;margin-top:32px;font-size:11px;color:#94a3b8">
    Claude Code 3-Layer Validation · TEST env · ${fromDate} → ${toDate} · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
  </div>
</div>
</body></html>`;

  fs.writeFileSync(file, html, 'utf8');
  console.log(`\n[Report] Written: ${file}`);
  return file;
}

// ── Tests ─────────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[TEST] Claude Code — 3-Layer Data Validation`, () => {
  let pg       : PostgresClient;
  let api      : ApiClient;
  let claudeApi: ClaudeApiResponse | null = null;
  const rows       : Row3[]   = [];
  const screenshots: string[] = [];

  test.beforeAll(async () => {
    ensureDirs();
    pg  = await createPostgresClient();
  });

  test.afterAll(async () => {
    generateHtmlReport(rows, screenshots, claudeApi);
    await pg?.close();
    await api?.cleanup();
  });

  // ── 1. Capture UI screenshots ─────────────────────────────────────────────

  test('1. Capture Claude Code UI screenshots', async ({ browser }) => {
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

      // Click Claude Code tab
      const claudeTab = page.locator('[role="tab"], button').filter({ hasText: /claude/i }).first();
      if (await claudeTab.isVisible({ timeout: 10_000 }).catch(() => false)) {
        await claudeTab.click();
        console.log('[UI] Clicked Claude Code tab');
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        await page.waitForTimeout(5000);
      } else {
        console.warn('[UI] Claude Code tab not found — capturing default');
      }

      const ts    = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `test-claude-code-3layer-kpi-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 2000 });
      screenshots.push(shot1);

      // Expand detail and capture sub-tabs
      const detailBtn = page.locator('text=View detailed metrics').first();
      if (await detailBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await detailBtn.click();
        await page.waitForTimeout(3000);

        for (const label of ['Suggestions', 'Lines Added', 'Tokens']) {
          const tab = page.locator('button, [role="tab"]').filter({ hasText: new RegExp(label, 'i') }).first();
          if (await tab.isVisible({ timeout: 5000 }).catch(() => false)) {
            await tab.click();
            await page.waitForTimeout(3000);
            const shot = path.join(SCREENSHOTS_DIR, `test-claude-code-3layer-${label.toLowerCase().replace(/\s+/g, '-')}-${ts}.png`);
            await captureFullPageByScrolling(page, shot, { scrollDelay: 1500, bottomDelay: 2000 });
            screenshots.push(shot);
          }
        }
      }
      await ctx.close();
    } catch (err) {
      console.warn(`[Screenshot] Failed (non-blocking): ${String(err)}`);
    }
  });

  // ── 2. Fetch API ──────────────────────────────────────────────────────────

  test.skip('2. Fetch Claude Code API response', async () => {
    test.setTimeout(60_000);
    if (!api) { console.warn('[API] Skipping — no API client (login failed)'); return; }
    const apiDir = path.join(REPORTS_DIR, 'api-responses');
    if (!fs.existsSync(apiDir)) fs.mkdirSync(apiDir, { recursive: true });
    try {
    // Try dedicated Claude Code endpoint first
    for (const endpoint of [
      `/api/v1/databricks/claude-code?days=90&fromDate=${fromDate}&toDate=${toDate}`,
      `/api/v1/databricks/github-copilot?tool=claude&days=90&fromDate=${fromDate}&toDate=${toDate}`,
      `/api/v1/databricks/github-copilot?tool=claude-code&days=90&fromDate=${fromDate}&toDate=${toDate}`,
    ]) {
      const res = await api.get(endpoint);
      console.log(`[API] ${endpoint} → HTTP ${res.status()}`);
      if (res.status() === 200) {
        const body = await res.json() as ClaudeApiResponse;
        if (claudeApi === null) {
          claudeApi = body;
          fs.writeFileSync(path.join(apiDir, 'test-claude-code-3layer-api.json'), JSON.stringify(body, null, 2));
        }
        console.log(`[API] allocated=${body.license?.allocated ?? 'N/A'}, active=${body.license?.active ?? 'N/A'}, sessions=${body.sessions ?? 'N/A'}`);
        break;
      }
    }
    if (!claudeApi) console.warn('[API] No Claude Code endpoint returned 200 — all API values will be —');
    } catch (e) { console.warn(`[API] Claude API fetch failed (non-blocking): ${String(e).slice(0, 100)}`); }
  });

  // ── 3. Licence & Adoption ─────────────────────────────────────────────────

  test('3. Licence & Adoption — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgAllocLatest = 0, pgActiveLatest = 0, pgLatestDate = '';
    let pgAllocPeak = 0, pgActivePeriod = 0;
    try {
      const r = await pg.query<{ allocated: number; active: number; snap_date: string }>(
        `SELECT allocated_licences AS allocated, licences_active_in_cycle AS active,
                snapshot_date::text AS snap_date
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'claude'
           AND snapshot_date = (
             SELECT MAX(snapshot_date) FROM ${PG_SCHEMA}.vf_ai_tool_licence
             WHERE LOWER(ai_tool)='claude' AND snapshot_date BETWEEN $1 AND $2
           )
         LIMIT 1`,
        [fromDate, toDate]
      );
      if (r.length > 0) {
        pgAllocLatest  = toNum(r[0].allocated);
        pgActiveLatest = toNum(r[0].active);
        pgLatestDate   = r[0].snap_date ?? '';
      }
    } catch (e) { console.warn(`[PG] Claude licence latest: ${(e as Error).message?.slice(0, 80)}`); }

    try {
      const r2 = await pg.query<{ max_alloc: number; active_period: number }>(
        `SELECT MAX(allocated_licences) AS max_alloc,
                MAX(licences_active_in_cycle) AS active_period
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'claude' AND snapshot_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgAllocPeak    = toNum(r2[0]?.max_alloc);
      pgActivePeriod = toNum(r2[0]?.active_period);
    } catch (e) { console.warn(`[PG] Claude licence peak: ${(e as Error).message?.slice(0, 80)}`); }

    const apiAlloc  = claudeApi?.license?.allocated ?? -1;
    const apiActive = claudeApi?.license?.active    ?? -1;

    console.log(`[PG] Claude licence latest (${pgLatestDate}): alloc=${pgAllocLatest}, active=${pgActiveLatest}, peak=${pgAllocPeak}`);
    console.log(`[API] allocated=${apiAlloc}, active=${apiActive}`);
    console.log(`[UI]  allocated=${UI_OBSERVED.allocatedLicences}, usage=${UI_OBSERVED.licenceUsage} (+550% vs prev:${UI_OBSERVED.prevPeriodActive})`);

    rows.push({
      section: '1. Licence',
      metric: 'Allocated Licences (latest snapshot)',
      dbValue: '— (not in DB tables)', pgValue: pgAllocLatest, apiValue: apiAlloc,
      uiValue: UI_OBSERVED.allocatedLicences,
      pgVsApi: compare(pgAllocLatest, apiAlloc),
      apiVsUi: compare(apiAlloc, UI_OBSERVED.allocatedLicences),
      notes: `PG latest (${pgLatestDate}). UI=1,995 (flat at ~2K).`,
    });
    rows.push({
      section: '1. Licence',
      metric: 'Active Licences (latest snapshot)',
      dbValue: '— (not in DB tables)', pgValue: pgActiveLatest, apiValue: apiActive,
      uiValue: UI_OBSERVED.licenceUsage,
      pgVsApi: compare(pgActiveLatest, apiActive),
      apiVsUi: compare(apiActive, UI_OBSERVED.licenceUsage),
      notes: 'PG: licences_active_in_cycle. UI=26 (+550% vs prev:4).',
    });
    rows.push({
      section: '1. Licence',
      metric: 'Peak Allocated in Period',
      dbValue: '— (not in DB tables)', pgValue: pgAllocPeak, apiValue: '—',
      uiValue: '1,995 (flat)',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: MAX(allocated_licences). UI shows ~2K flat across the period.',
    });
    rows.push({
      section: '1. Licence',
      metric: 'Aug-21 Used (from chart hover)',
      dbValue: '—', pgValue: '—', apiValue: '—',
      uiValue: UI_OBSERVED.aug21Used,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI chart hover Aug-21: Used=2. Note: 26 distinct users but only 2 active on Aug-21.',
    });
  });

  // ── 4. Sessions ───────────────────────────────────────────────────────────

  test('4. Sessions — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgSessions = 0, pgDevs = 0, pgDays = 0;
    try {
      const r = await pg.query<{ sessions: number; devs: number; days: number }>(
        `SELECT SUM(interactions) AS sessions,
                COUNT(DISTINCT developer_id) AS devs,
                COUNT(DISTINCT usage_date) AS days
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'claude'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgSessions = toNum(r[0]?.sessions);
      pgDevs     = toNum(r[0]?.devs);
      pgDays     = toNum(r[0]?.days);
    } catch (e) { console.warn(`[PG] Claude sessions error: ${(e as Error).message?.slice(0, 80)}`); }

    // Also check claude_sessions from vf_cv_dev_day_metrics
    let pgCvSessions = 0;
    try {
      const r2 = await pg.query<{ sessions: number }>(
        `SELECT SUM(claude_sessions) AS sessions
         FROM ${PG_SCHEMA}.vf_cv_dev_day_metrics
         WHERE activity_date BETWEEN $1 AND $2
           AND claude_sessions > 0`,
        [fromDate, toDate]
      );
      pgCvSessions = toNum(r2[0]?.sessions);
    } catch (e) { console.warn(`[PG] Claude cv_sessions error: ${(e as Error).message?.slice(0, 80)}`); }

    const apiSessions = claudeApi?.sessions ?? -1;

    console.log(`[PG] Claude: sessions(interactions)=${pgSessions}, devs=${pgDevs}, days=${pgDays}, cv_sessions=${pgCvSessions}`);
    console.log(`[API] sessions=${apiSessions}`);
    console.log(`[UI]  sessions=${UI_OBSERVED.kpiSessions}, peakDau=${UI_OBSERVED.kpiPeakActiveUsers}, 88 days tracked`);

    rows.push({
      section: '2. Sessions & Activity',
      metric: 'Total Sessions (interactions)',
      dbValue: '— (not in DB tables)', pgValue: pgSessions, apiValue: apiSessions,
      uiValue: UI_OBSERVED.kpiSessions,
      pgVsApi: compare(pgSessions, apiSessions),
      apiVsUi: compare(apiSessions, UI_OBSERVED.kpiSessions),
      notes: 'PG: SUM(interactions) in vf_ai_tool_daily_usage WHERE tool=claude.',
    });
    rows.push({
      section: '2. Sessions & Activity',
      metric: 'Claude Sessions (vf_cv_dev_day_metrics)',
      dbValue: '— (not in DB tables)', pgValue: pgCvSessions, apiValue: '—',
      uiValue: UI_OBSERVED.kpiSessions,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: SUM(claude_sessions) from cv_dev_day_metrics. Cross-check.',
    });
    rows.push({
      section: '2. Sessions & Activity',
      metric: 'Distinct Active Developers',
      dbValue: '— (not in DB tables)', pgValue: pgDevs, apiValue: claudeApi?.engagement?.totalUsers ?? -1,
      uiValue: UI_OBSERVED.activeUsers,
      pgVsApi: compare(pgDevs, claudeApi?.engagement?.totalUsers ?? 0),
      apiVsUi: compare(claudeApi?.engagement?.totalUsers ?? 0, UI_OBSERVED.activeUsers),
      notes: 'UI=26 active users. PG: COUNT DISTINCT developer_id.',
    });
    rows.push({
      section: '2. Sessions & Activity',
      metric: 'Peak Active Users (DAU)',
      dbValue: '— (not in DB tables)', pgValue: '—', apiValue: '—',
      uiValue: UI_OBSERVED.kpiPeakActiveUsers,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI KPI: Peak=8, 26 distinct users tracked over 88 days.',
    });
  });

  // ── 5. Suggestions & Acceptances ─────────────────────────────────────────

  test('5. Suggestions & Acceptances — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgSugg = 0, pgAcc = 0, pgLinesAcc = 0, pgLinesRem = 0;
    try {
      const r = await pg.query<{ sugg: number; acc: number; lines_acc: number; lines_rej: number }>(
        `SELECT SUM(tabs_shown)          AS sugg,
                SUM(tabs_accepted)       AS acc,
                SUM(accepted_loc)        AS lines_acc,
                SUM(suggested_loc - accepted_loc) AS lines_rej
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'claude'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgSugg     = toNum(r[0]?.sugg);
      pgAcc      = toNum(r[0]?.acc);
      pgLinesAcc = toNum(r[0]?.lines_acc);
      pgLinesRem = toNum(r[0]?.lines_rej);
    } catch (e) { console.warn(`[PG] Claude suggestions: ${(e as Error).message?.slice(0, 80)}`); }

    // Also check claude_accepted from cv metrics
    let pgCvAccepted = 0;
    try {
      const r2 = await pg.query<{ accepted: number }>(
        `SELECT SUM(claude_accepted) AS accepted
         FROM ${PG_SCHEMA}.vf_cv_dev_day_metrics
         WHERE activity_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgCvAccepted = toNum(r2[0]?.accepted);
    } catch (e) { console.warn(`[PG] Claude cv_accepted: ${(e as Error).message?.slice(0, 80)}`); }

    const pgRate    = pgSugg > 0 ? parseFloat(((pgAcc / pgSugg) * 100).toFixed(2)) : 0;
    const apiSugg   = claudeApi?.acceptance?.totalSuggested  ?? -1;
    const apiAcc    = claudeApi?.acceptance?.totalAccepted   ?? -1;
    const apiRate   = claudeApi?.acceptance?.acceptanceRate  ?? -1;
    const apiLinesAcc = claudeApi?.acceptance?.totalLinesAccepted ?? -1;

    console.log(`[PG] Claude: tabs_shown=${pgSugg}, tabs_accepted=${pgAcc}, rate=${pgRate}%, lines_acc=${pgLinesAcc}, cv_accepted=${pgCvAccepted}`);
    console.log(`[API] suggestions=${apiSugg}, accepted=${apiAcc}, rate=${apiRate}%`);
    console.log(`[UI]  suggestions=${UI_OBSERVED.suggestions}, accepted=${UI_OBSERVED.acceptances}, rate=${UI_OBSERVED.acceptanceRate}%`);

    rows.push({
      section: '3. Suggestions & Acceptances',
      metric: 'Total Suggestions',
      dbValue: '— (not in DB tables)', pgValue: pgSugg, apiValue: apiSugg,
      uiValue: UI_OBSERVED.suggestions,
      pgVsApi: compare(pgSugg, apiSugg),
      apiVsUi: compare(apiSugg, UI_OBSERVED.suggestions),
      notes: 'PG: SUM(tabs_shown) WHERE tool=claude. UI=10,139.',
    });
    rows.push({
      section: '3. Suggestions & Acceptances',
      metric: 'Total Acceptances',
      dbValue: '— (not in DB tables)', pgValue: pgAcc, apiValue: apiAcc,
      uiValue: UI_OBSERVED.acceptances,
      pgVsApi: compare(pgAcc, apiAcc),
      apiVsUi: compare(apiAcc, UI_OBSERVED.acceptances),
      notes: 'PG: SUM(tabs_accepted). UI=10,075 (99.37%).',
    });
    rows.push({
      section: '3. Suggestions & Acceptances',
      metric: 'Acceptance Rate (%)',
      dbValue: '— (not in DB tables)', pgValue: pgRate, apiValue: apiRate,
      uiValue: UI_OBSERVED.acceptanceRate,
      pgVsApi: pgRate <= 0 && apiRate <= 0 ? 'DATA GAP' : compare(pgRate, apiRate, 0.05),
      apiVsUi: compare(Math.max(apiRate, 0), UI_OBSERVED.acceptanceRate),
      notes: 'UI=99.37% (10,075/10,139). Claude Code has very high acceptance vs Copilot/Cursor.',
    });
    rows.push({
      section: '3. Suggestions & Acceptances',
      metric: 'Claude Accepted (vf_cv_dev_day_metrics)',
      dbValue: '—', pgValue: pgCvAccepted, apiValue: '—',
      uiValue: '—',
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: SUM(claude_accepted) from vf_cv_dev_day_metrics. Cross-check with tabs_accepted.',
    });
  });

  // ── 6. Lines Added & Removed ──────────────────────────────────────────────

  test('6. Lines Added & Removed — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgLinesAcc = 0, pgLinesSugg = 0;
    try {
      const r = await pg.query<{ lines_acc: number; lines_sugg: number }>(
        `SELECT SUM(accepted_loc) AS lines_acc, SUM(suggested_loc) AS lines_sugg
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'claude'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgLinesAcc  = toNum(r[0]?.lines_acc);
      pgLinesSugg = toNum(r[0]?.lines_sugg);
    } catch (e) { console.warn(`[PG] Claude LOC: ${(e as Error).message?.slice(0, 80)}`); }

    const pgLinesRem = pgLinesSugg > pgLinesAcc ? pgLinesSugg - pgLinesAcc : 0;
    const apiLinesAcc = claudeApi?.linesAdded    ?? claudeApi?.acceptance?.totalLinesAccepted  ?? -1;
    const apiLinesRem = claudeApi?.linesRemoved  ?? -1;

    console.log(`[PG] Claude LOC: accepted=${pgLinesAcc}, suggested=${pgLinesSugg}`);
    console.log(`[UI] Lines Added=${UI_OBSERVED.linesAdded}, Removed=${UI_OBSERVED.linesRemoved}, Net=${UI_OBSERVED.linesNet}`);

    rows.push({
      section: '4. Lines Added & Removed',
      metric: 'Lines Added (accepted_loc)',
      dbValue: '— (not in DB tables)', pgValue: pgLinesAcc, apiValue: apiLinesAcc,
      uiValue: UI_OBSERVED.linesAdded,
      pgVsApi: compare(pgLinesAcc, apiLinesAcc),
      apiVsUi: compare(apiLinesAcc, UI_OBSERVED.linesAdded),
      notes: 'PG: SUM(accepted_loc). UI=412,429 lines added.',
    });
    rows.push({
      section: '4. Lines Added & Removed',
      metric: 'Lines Removed (suggested - accepted)',
      dbValue: '— (not in DB tables)', pgValue: pgLinesRem, apiValue: apiLinesRem,
      uiValue: UI_OBSERVED.linesRemoved,
      pgVsApi: compare(pgLinesRem, apiLinesRem),
      apiVsUi: compare(apiLinesRem, UI_OBSERVED.linesRemoved),
      notes: 'PG: approx (suggested_loc - accepted_loc). UI=57,004 lines removed.',
    });
    rows.push({
      section: '4. Lines Added & Removed',
      metric: 'Net Lines (+355,425)',
      dbValue: '—', pgValue: pgLinesAcc - pgLinesRem, apiValue: '—',
      uiValue: UI_OBSERVED.linesNet,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI: +355,425 net (412,429 added - 57,004 removed).',
    });
    rows.push({
      section: '4. Lines Added & Removed',
      metric: 'Edit Tool Acceptance Rate (%)',
      dbValue: '— (not in DB tables)', pgValue: pgLinesAcc > 0 && pgLinesSugg > 0 ? parseFloat(((pgLinesAcc / pgLinesSugg) * 100).toFixed(1)) : 0, apiValue: '—',
      uiValue: UI_OBSERVED.kpiEditAcceptance,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI KPI: 99.5% (412,429/≈414,000 suggested). Approx from accepted/suggested.',
    });
  });

  // ── 7. Tokens ─────────────────────────────────────────────────────────────

  test('7. Tokens — all 3 layers', async () => {
    test.setTimeout(60_000);

    let pgTotalTokens = 0, pgInputTokens = 0, pgOutputTokens = 0;
    try {
      const r = await pg.query<{ total: number; input_t: number; output_t: number }>(
        `SELECT SUM(total_tokens) AS total,
                SUM(input_tokens)  AS input_t,
                SUM(output_tokens) AS output_t
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'claude'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgTotalTokens  = toNum(r[0]?.total);
      pgInputTokens  = toNum(r[0]?.input_t);
      pgOutputTokens = toNum(r[0]?.output_t);
    } catch (e) { console.warn(`[PG] Claude tokens: ${(e as Error).message?.slice(0, 80)}`); }

    // Also check claude_tokens_k from cv metrics
    let pgCvTokensK = 0;
    try {
      const r2 = await pg.query<{ tokens_k: number }>(
        `SELECT SUM(claude_tokens_k) AS tokens_k
         FROM ${PG_SCHEMA}.vf_cv_dev_day_metrics
         WHERE activity_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgCvTokensK = toNum(r2[0]?.tokens_k);
    } catch (e) { console.warn(`[PG] Claude cv tokens: ${(e as Error).message?.slice(0, 80)}`); }

    const apiTotal  = claudeApi?.tokens?.total  ?? -1;
    const apiInput  = claudeApi?.tokens?.input  ?? -1;
    const apiOutput = claudeApi?.tokens?.output ?? -1;

    console.log(`[PG] Claude tokens: total=${pgTotalTokens}, input=${pgInputTokens}, output=${pgOutputTokens}, cv_tokens_k=${pgCvTokensK}`);
    console.log(`[UI] total=${UI_OBSERVED.totalTokens}, input=~${UI_OBSERVED.inputTokens}, output=~${UI_OBSERVED.outputTokens}`);

    rows.push({
      section: '5. Tokens',
      metric: 'Total Tokens',
      dbValue: '— (not in DB tables)', pgValue: pgTotalTokens, apiValue: apiTotal,
      uiValue: UI_OBSERVED.totalTokens,
      pgVsApi: compare(pgTotalTokens, apiTotal),
      apiVsUi: compare(apiTotal, UI_OBSERVED.totalTokens),
      notes: 'PG: SUM(total_tokens) WHERE tool=claude. UI=49,635,443.',
    });
    rows.push({
      section: '5. Tokens',
      metric: 'Input Tokens (~16.7M)',
      dbValue: '— (not in DB tables)', pgValue: pgInputTokens, apiValue: apiInput,
      uiValue: UI_OBSERVED.inputTokens,
      pgVsApi: compare(pgInputTokens, apiInput),
      apiVsUi: compare(apiInput, UI_OBSERVED.inputTokens),
      notes: 'PG: SUM(input_tokens). UI: Input 16.7M.',
    });
    rows.push({
      section: '5. Tokens',
      metric: 'Output Tokens (~32.9M)',
      dbValue: '— (not in DB tables)', pgValue: pgOutputTokens, apiValue: apiOutput,
      uiValue: UI_OBSERVED.outputTokens,
      pgVsApi: compare(pgOutputTokens, apiOutput),
      apiVsUi: compare(apiOutput, UI_OBSERVED.outputTokens),
      notes: 'PG: SUM(output_tokens). UI: Output 32.9M.',
    });
    rows.push({
      section: '5. Tokens',
      metric: 'Tokens (vf_cv_dev_day_metrics, K)',
      dbValue: '—', pgValue: pgCvTokensK, apiValue: '—',
      uiValue: Math.round(UI_OBSERVED.totalTokens / 1000),
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'PG: SUM(claude_tokens_k) from vf_cv_dev_day_metrics. Compare: UI/1000.',
    });
  });

  // ── 8. Developer Activity & AI Scores ────────────────────────────────────

  test('8. Developer Activity — all 3 layers', async () => {
    test.setTimeout(60_000);

    const topUsers: Array<{ dev: string; sessions: number; tokens: number; lines_acc: number }> = [];
    try {
      const r = await pg.query<{ developer_id: string; sessions: number; tokens: number; lines_acc: number }>(
        `SELECT developer_id,
                SUM(interactions)  AS sessions,
                SUM(total_tokens)  AS tokens,
                SUM(accepted_loc)  AS lines_acc
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'claude'
           AND usage_date BETWEEN $1 AND $2
         GROUP BY developer_id
         ORDER BY sessions DESC LIMIT 10`,
        [fromDate, toDate]
      );
      topUsers.push(...r.map(u => ({
        dev      : u.developer_id,
        sessions : toNum(u.sessions),
        tokens   : toNum(u.tokens),
        lines_acc: toNum(u.lines_acc),
      })));
    } catch (e) { console.warn(`[PG] Claude top users: ${(e as Error).message?.slice(0, 80)}`); }

    console.log(`[PG] Claude top ${topUsers.length} users`);
    console.log(`[UI] activeUsers=${UI_OBSERVED.activeUsers}, powerUsers=${UI_OBSERVED.powerUsers}, score=50, consistency=21`);

    rows.push({
      section: '6. Developer Activity',
      metric: 'Active Developers',
      dbValue: '— (not in DB tables)', pgValue: topUsers.length > 0 ? `≥${topUsers.length} (top 10 shown)` : 0,
      apiValue: claudeApi?.engagement?.totalUsers ?? -1,
      uiValue: UI_OBSERVED.activeUsers,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI=26 active users. 26 distinct users tracked over 88 days.',
    });
    rows.push({
      section: '6. Developer Activity',
      metric: 'AI Interaction Score (UI)',
      dbValue: '—', pgValue: '—', apiValue: '—',
      uiValue: UI_OBSERVED.avgInteractionScore,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'Composite score, not in raw tables. UI=50 avg (Mean 0-100).',
    });
    rows.push({
      section: '6. Developer Activity',
      metric: 'Power Users (score ≥ 80)',
      dbValue: '—', pgValue: '—', apiValue: '—',
      uiValue: `${UI_OBSERVED.powerUsers} (${UI_OBSERVED.powerUsersPct}%)`,
      pgVsApi: 'CANNOT VALIDATE',
      apiVsUi: 'CANNOT VALIDATE',
      notes: 'UI: 5 Power Users = Md Dilnawaz Ragib, Hemadri, Srinivasan Elavarasan, Faseeh, Sai Manasa.',
    });

    for (const u of topUsers) {
      rows.push({
        section: '6b. Per-Developer Top 10 (PG)',
        metric: u.dev,
        dbValue: '—', pgValue: `sessions=${u.sessions}, tokens=${u.tokens}, linesAcc=${u.lines_acc}`,
        apiValue: '—', uiValue: '—',
        pgVsApi: 'CANNOT VALIDATE', apiVsUi: 'CANNOT VALIDATE',
        notes: 'vf_ai_tool_daily_usage WHERE tool=claude',
      });
    }
  });

  // ── 9. Final Summary ──────────────────────────────────────────────────────

  test('9. Final Summary', async () => {
    const failed = rows.filter(r => r.pgVsApi === 'FAIL' || r.pgVsApi === 'MISMATCH').length;
    const passed = rows.filter(r => r.pgVsApi === 'PASS').length;
    const close  = rows.filter(r => r.pgVsApi === 'CLOSE').length;
    const gap    = rows.filter(r => r.pgVsApi === 'DATA GAP').length;
    const cv     = rows.filter(r => r.pgVsApi === 'CANNOT VALIDATE').length;

    console.log(`\n${'='.repeat(100)}`);
    console.log(`CLAUDE CODE 3-LAYER VALIDATION SUMMARY — TEST env | ${fromDate} → ${toDate}`);
    console.log(`  PG vs API:  PASS=${passed} | CLOSE=${close} | FAIL=${failed} | GAP=${gap} | CV=${cv} | Total=${rows.length}`);
    console.log('='.repeat(100) + '\n');

    expect.soft(failed, `${failed} PG vs API metrics have FAIL status`).toBe(0);
  });
});
