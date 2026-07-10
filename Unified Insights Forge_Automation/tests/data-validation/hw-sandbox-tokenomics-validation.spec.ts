/**
 * Honeywell Sandbox — Tokenomics Data Validation (Pre-Captured)
 *
 * Validates the Compute Velocity (Tokenomics) data pipeline for Honeywell Sandbox
 * by comparing pre-captured Databricks raw data against UI values from screenshots.
 *
 * ⚠️  The HW sandbox portal is only accessible via a restricted Windows VDI.
 *     No automated login/screenshots/API calls. Data is captured offline:
 *       - Databricks queries → run in notebook → paste results into hw-sandbox-raw-data.json
 *       - UI screenshots → captured manually on VDI → placed in reports/screenshots/
 *
 * Honeywell toolchain: GitHub + Jira + Copilot (no Bitbucket, no Cursor)
 * Catalog: honeywell_prod
 * Identity Resolution: raw_github_teams_members (login → email mapping)
 *
 * Metrics validated:
 *   1. COMMITS     — Raw GitHub commits vs UI 354.7K
 *   2. PRs MERGED  — Raw GitHub PRs vs UI 55.7K
 *   3. CYCLE TIME  — Raw PR timestamps vs UI 47.4h
 *   4. AI REQUESTS — Copilot code_generation_activity_count vs UI 57M
 *   5. AI TAB COMPLETIONS — Copilot loc_added_sum vs UI 695.9M
 *   6. AI ACTIVITY — Copilot AI activity metrics vs UI 5.6M
 *   7. AI-ASSISTED COMMITS — consumption_layer commit flags vs UI 136.1K
 *   8. ISSUES RESOLVED — Jira hist+current vs UI 107.5K
 *   9. FEATURES SHIPPED — Jira Epic+Story vs UI 13.2K
 *  10. DEVELOPER COUNT — Multi-source union vs UI 9,643
 *  11. COPILOT IDENTITY MAPPING — user_login → teams_members match rate
 *  12. CURSOR BILLING — v_cursor_billing availability
 *
 * Run:
 *   npx playwright test tests/data-validation/hw-sandbox-tokenomics-validation.spec.ts --project=chromium --trace=off
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

// ═══════════════════════════════════════════════════════════════════════════════
// Constants & Types
// ═══════════════════════════════════════════════════════════════════════════════

const CATALOG = 'honeywell_prod';
const DATE_RANGE = { fromDate: '2026-04-11', toDate: '2026-07-09' };

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');
const RAW_DATA_PATH = path.join(__dirname, 'hw-sandbox-raw-data.json');

/**
 * UI values captured from HW sandbox screenshots (Jul 10, 2026).
 * Two views: "All Teams" (normal) and "Hierarchy" (filtered by Offering/Project).
 * We validate against the "All Teams" view which is the primary dashboard.
 */
const UI_VALUES = {
  // KPI Strip — All Teams view
  commits: '354.7K',
  prsMerged: '55.7K',
  avgPrCycleTime: '47.4h',
  aiRequests: '57M',
  aiTabCompletions: '695.9M',
  aiActivity: '5.6M',
  aiAssistedCommits: '136.1K',
  featuresShipped: '13.2K',
  issuesResolved: '107.5K',

  // Developer Breakdown
  totalEngineers: '9,643',
  etlDevelopers: '9,475',

  // By Team row — Software Engineers
  teamCommits: '354.7K',
  teamPrsMerged: '55.7K',
  teamScopeCreep: '84.0%',
  teamIssues: '107.5K',
  teamAvgCycle: '47.4h',
  teamTokens: '57M',
  teamLoc: '695.9M',
  teamAiActivity: '5.6M',
  teamFeatShipped: '13.2K',

  // AI Tool ROI
  aiToolUsers: '6,431',
  nonAiToolUsers: '3,208',
  aiUserPrs: '43.2K',
  nonAiUserPrs: '12.5K',
  aiPrLift: '72%',
  highAiCycleTime: '9.2h',
  lowAiCycleTime: '56.5h',
  highAiLoc: '6.8M',

  // Billing
  netCost: '$0.00',
  grossCost: '$549,510.16',
  discount: '$543,266.39',
  appliedCost: '$549,510.15',

  // ETL Status (from Utilities)
  computeVelocityStatus: 'SUCCESS',
  computeVelocityRecords: '9,475',
  computeVelocityDevelopers: '9,475',
  copilotEtlStatus: 'SUCCESS',

  // Individual Developer Snapshots
  developers: {
    radhikaVaidya: {
      commits: 259, prsMerged: 98, issues: 61, cycleTime: '7.8h',
      aiTokens: '24K', aiAcceptedLoc: '319K', aiActivity: '4.2K',
      totalLoc: '666.1K', featShipped: 0, aiAssisted: '47.85%',
    },
    seanScoggins: {
      commits: 0, prsMerged: 104, issues: 130, cycleTime: '5.1h',
      aiTokens: '76K', aiAcceptedLoc: '6.5M', aiActivity: '4K',
      totalLoc: '7M', featShipped: 54, aiAssisted: '91.81%',
    },
    adityaDas: {
      commits: 283, prsMerged: 75, issues: 0, cycleTime: '56.5h',
      aiTokens: '1K', aiAcceptedLoc: '0', aiActivity: '1.9K',
      totalLoc: '38.7K', featShipped: 0, aiAssisted: '0.00%',
    },
    diegoOrduna: {
      commits: 9, prsMerged: 4, issues: '1.1K', cycleTime: '169.7h',
      aiTokens: '0', aiAcceptedLoc: '586', aiActivity: '125',
      totalLoc: '583', featShipped: 3, aiAssisted: '100.00%',
    },
  },
};

type ValidationResult = {
  metric: string;
  rawValue: string;
  uiValue: string;
  status: 'PASS' | 'FAIL' | 'DATA GAP' | 'CANNOT VALIDATE' | 'INFO';
  notes: string;
};

type HwRawData = {
  metadata: {
    catalog: string;
    captured_at: string;
    date_range: { fromDate: string; toDate: string };
  };
  table_row_counts: Record<string, number>;
  commits: { total_rows: number; distinct_commits: number; non_merge_commits: number };
  prs_merged: { total_prs: number; distinct_prs: number };
  cycle_time: { merged_prs: number; avg_cycle_time_hours: number; median_cycle_time_hours: number };
  copilot_aggregate: {
    total_records: number; distinct_users: number;
    total_code_gen: number; total_code_accept: number;
    total_loc_added: number; total_loc_deleted: number;
    total_loc_suggested_add: number; total_loc_suggested_del: number;
  };
  ai_assisted_commits: {
    total_commits: number; copilot_commits: number; cursor_commits: number;
    windsurf_commits: number; any_ai_commits: number;
  };
  jira_issues: { issues_resolved: number; features_shipped: number; total_story_points: number };
  developer_count: { total_developers: number };
  developer_count_per_source: Array<{ source: string; devs: number }>;
  copilot_identity_mapping: { total_copilot_users: number; mapped_to_team: number; unmapped: number };
  consumption_layer: { distinct_commits: number; distinct_merged_prs: number; copilot_commits: number };
  cursor_billing: { total_rows: number; distinct_users: number; total_cost: number } | { error: string };
  copilot_json_fields: string[];
  top_devs_by_commits: Array<{ author_email: string; author_name: string; commits: number }>;
  top_devs_by_prs: Array<{ author_login: string; prs_merged: number }>;
  copilot_top_users: Array<{ user_login: string; loc_added: number; code_gen: number }>;
};

const allResults: ValidationResult[] = [];

function push(result: ValidationResult) {
  allResults.push(result);
  const icon = result.status === 'PASS' ? '✅' : result.status === 'FAIL' ? '❌' : '⚠️';
  console.log(`  ${icon} ${result.metric}: Raw=${result.rawValue} | UI=${result.uiValue} | ${result.status} — ${result.notes}`);
}

function parseHumanNumber(s: string): number {
  const clean = s.replace(/[$,%h]/g, '').trim();
  if (clean.endsWith('K')) return parseFloat(clean) * 1_000;
  if (clean.endsWith('M')) return parseFloat(clean) * 1_000_000;
  if (clean.endsWith('B')) return parseFloat(clean) * 1_000_000_000;
  return parseFloat(clean.replace(/,/g, ''));
}

function pctDiff(raw: number, ui: number): number {
  if (ui === 0) return raw === 0 ? 0 : 100;
  return Math.abs(raw - ui) / ui * 100;
}

function formatNum(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toFixed(0);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Screenshot embedding — manually-captured VDI screenshots
// ═══════════════════════════════════════════════════════════════════════════════

function findScreenshots(): string[] {
  if (!fs.existsSync(SCREENSHOTS_DIR)) return [];
  return fs.readdirSync(SCREENSHOTS_DIR)
    .filter(f => f.startsWith('hw-') && f.endsWith('.png'))
    .sort()
    .map(f => path.join(SCREENSHOTS_DIR, f));
}

// ═══════════════════════════════════════════════════════════════════════════════
// HTML Report Generator
// ═══════════════════════════════════════════════════════════════════════════════

function generateReport(raw: HwRawData | null) {
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  const reportPath = path.join(REPORTS_DIR, `hw-sandbox-tokenomics-validation-report-${ts}.html`);

  const passed = allResults.filter(r => r.status === 'PASS').length;
  const failed = allResults.filter(r => r.status === 'FAIL').length;
  const dataGap = allResults.filter(r => r.status === 'DATA GAP').length;
  const cannotValidate = allResults.filter(r => r.status === 'CANNOT VALIDATE').length;
  const info = allResults.filter(r => r.status === 'INFO').length;

  const screenshots = findScreenshots();
  const screenshotHtml = screenshots.map((p, i) => {
    const name = path.basename(p);
    const data = fs.readFileSync(p).toString('base64');
    return `<div style="margin:12px 0"><h4>Screenshot ${i + 1}: ${name}</h4><img src="data:image/png;base64,${data}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px" /></div>`;
  }).join('\n');

  const resultsHtml = allResults.map(r => {
    const bg = r.status === 'PASS' ? '#f0fdf4' : r.status === 'FAIL' ? '#fef2f2' : r.status === 'DATA GAP' ? '#fffbeb' : '#f8fafc';
    const badge = r.status === 'PASS' ? '<span style="background:#dcfce7;color:#166534;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">PASS</span>'
      : r.status === 'FAIL' ? '<span style="background:#fee2e2;color:#991b1b;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">FAIL</span>'
      : r.status === 'DATA GAP' ? '<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">DATA GAP</span>'
      : r.status === 'CANNOT VALIDATE' ? '<span style="background:#e0e7ff;color:#3730a3;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">CANNOT VALIDATE</span>'
      : '<span style="background:#f1f5f9;color:#475569;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700">INFO</span>';
    return `<tr style="background:${bg}"><td>${r.metric}</td><td style="font-variant-numeric:tabular-nums">${r.rawValue}</td><td style="font-variant-numeric:tabular-nums">${r.uiValue}</td><td>${badge}</td><td>${r.notes}</td></tr>`;
  }).join('\n');

  const topDevsHtml = raw?.top_devs_by_commits?.slice(0, 10).map(d =>
    `<tr><td>${d.author_name || d.author_email}</td><td style="text-align:right">${d.commits}</td></tr>`
  ).join('\n') ?? '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Honeywell Sandbox — Tokenomics Data Validation Report</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;background:#f8f9fa;color:#212529}
    .header{padding:32px 40px;color:#fff;background:linear-gradient(135deg,#b91c1c,#991b1b,#7f1d1d)}
    .header h1{margin:0 0 8px;font-size:26px}
    .header p{margin:0;opacity:.9;font-size:13px}
    main{max-width:1400px;margin:0 auto;padding:24px 24px 60px}
    h2{font-size:18px;margin:28px 0 12px;border-left:4px solid #991b1b;padding-left:12px;color:#991b1b}
    table{width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb;margin-bottom:16px}
    th{background:#fafafa;padding:10px 12px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#6b7280;border-bottom:2px solid #e5e7eb}
    td{padding:9px 12px;font-size:12px;border-bottom:1px solid #f3f4f6;vertical-align:top}
    tr:last-child td{border-bottom:none}
    .stats{display:flex;gap:16px;margin:16px 0;flex-wrap:wrap}
    .stat{text-align:center;padding:14px 20px;background:#fff;border-radius:10px;border:1px solid #e5e7eb;min-width:100px}
    .stat .num{font-size:28px;font-weight:800}
    .stat .lbl{font-size:11px;color:#6b7280;margin-top:4px}
    .callout{padding:12px 16px;border-radius:8px;margin:12px 0;font-size:12px;line-height:1.7}
    .callout.info{background:#e3f2fd;border:1px solid #bbdefb;color:#1565c0}
    .callout.warn{background:#fff3e0;border:1px solid #ffe0b2;color:#e65100}
    .kpi-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px;margin:14px 0}
    .kpi{padding:12px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;text-align:center}
    .kpi .val{font-size:22px;font-weight:800;color:#991b1b}
    .kpi .lbl{font-size:10px;color:#6b7280;margin-top:2px;text-transform:uppercase}
    .footer{text-align:center;margin-top:40px;font-size:11px;color:#9ca3af;border-top:1px solid #e5e7eb;padding-top:14px}
    @media print{main{max-width:100%}}
  </style>
</head>
<body>
<header class="header">
  <h1>Honeywell Sandbox &mdash; Tokenomics Data Validation Report</h1>
  <p>
    Customer: Honeywell &nbsp;&middot;&nbsp;
    Environment: <code style="background:rgba(255,255,255,.15);padding:2px 6px;border-radius:4px">honeywell-sandbox (VDI only)</code> &nbsp;&middot;&nbsp;
    Catalog: <code style="background:rgba(255,255,255,.15);padding:2px 6px;border-radius:4px">${CATALOG}</code> &nbsp;&middot;&nbsp;
    Period: ${DATE_RANGE.fromDate} &rarr; ${DATE_RANGE.toDate} (90 days) &nbsp;&middot;&nbsp;
    Toolchain: GitHub + Jira + Copilot &nbsp;&middot;&nbsp;
    Generated: ${new Date().toISOString().split('T')[0]}
  </p>
</header>
<main>

<div class="callout warn">
  <strong>⚠️ VDI-Only Environment:</strong> The Honeywell sandbox portal is accessible only via a restricted Windows VDI. Screenshots and query results are captured manually. No automated login, API, or screenshot capture is possible.
</div>

<h2>UI KPI Strip (from Screenshots)</h2>
<div class="kpi-grid">
  <div class="kpi"><div class="val">${UI_VALUES.commits}</div><div class="lbl">Commits</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.prsMerged}</div><div class="lbl">PRs Merged</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.avgPrCycleTime}</div><div class="lbl">Avg PR Cycle Time</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.aiRequests}</div><div class="lbl">AI Requests</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.aiTabCompletions}</div><div class="lbl">AI Tab Completions</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.aiActivity}</div><div class="lbl">AI Activity</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.aiAssistedCommits}</div><div class="lbl">AI-Assisted Commits</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.featuresShipped}</div><div class="lbl">Features Shipped</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.issuesResolved}</div><div class="lbl">Issues Resolved</div></div>
  <div class="kpi"><div class="val">${UI_VALUES.totalEngineers}</div><div class="lbl">Engineers</div></div>
</div>

<h2>Executive Summary</h2>
<div class="stats">
  <div class="stat"><div class="num" style="color:#1d4ed8">${allResults.length}</div><div class="lbl">Metrics Checked</div></div>
  <div class="stat"><div class="num" style="color:#166534">${passed}</div><div class="lbl">PASS</div></div>
  <div class="stat"><div class="num" style="color:#991b1b">${failed}</div><div class="lbl">FAIL</div></div>
  <div class="stat"><div class="num" style="color:#92400e">${dataGap}</div><div class="lbl">DATA GAP</div></div>
  <div class="stat"><div class="num" style="color:#3730a3">${cannotValidate}</div><div class="lbl">CANNOT VALIDATE</div></div>
  <div class="stat"><div class="num" style="color:#6b7280">${info}</div><div class="lbl">INFO</div></div>
</div>

<div class="callout info">
  <strong>Data Flow:</strong> Databricks <code>honeywell_prod.source_to_stage</code> &rarr; <code>syncComputeVelocity.js</code> ETL &rarr; MongoDB &rarr; UI<br>
  <strong>Tables:</strong> 4 source_to_stage + 3 base_datasets + 1 consumption_layer = 8 tables<br>
  <strong>Identity:</strong> <code>raw_github_teams_members</code> (GitHub login &rarr; corporate email)
</div>

<h2>Validation Results &mdash; Raw Databricks vs UI</h2>
<table>
  <thead><tr><th>Metric</th><th>Raw (Databricks)</th><th>UI Value</th><th>Status</th><th>Notes</th></tr></thead>
  <tbody>
    ${resultsHtml}
  </tbody>
</table>

${topDevsHtml ? `
<h2>Top Developers by Commits (Raw)</h2>
<table>
  <thead><tr><th>Developer</th><th style="text-align:right">Commits</th></tr></thead>
  <tbody>${topDevsHtml}</tbody>
</table>
` : ''}

<h2>Dashboard Screenshots (Manually Captured)</h2>
${screenshotHtml || '<p style="color:#6b7280">No screenshots found. Place HW sandbox screenshots named <code>hw-*.png</code> in <code>reports/screenshots/</code>.</p>'}

<div class="footer">
  <strong>HONEYWELL SANDBOX &mdash; TOKENOMICS DATA VALIDATION</strong><br>
  Generated: ${new Date().toISOString()} &nbsp;|&nbsp; Prepared by: QA Automation
</div>
</main>
</body>
</html>`;

  fs.mkdirSync(REPORTS_DIR, { recursive: true });
  fs.writeFileSync(reportPath, html, 'utf-8');
  console.log(`\n📊 Report: ${reportPath}`);
}

// ═══════════════════════════════════════════════════════════════════════════════
// Tests
// ═══════════════════════════════════════════════════════════════════════════════

test.describe('[HW-SANDBOX] Tokenomics Pre-Captured Data Validation', () => {
  test.setTimeout(60_000);

  let raw: HwRawData | null = null;

  test.beforeAll(async () => {
    fs.mkdirSync(REPORTS_DIR, { recursive: true });
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

    if (!fs.existsSync(RAW_DATA_PATH)) {
      console.warn(`⚠️  Raw data file not found: ${RAW_DATA_PATH}`);
      console.warn('   Run hw-sandbox-tokenomics-validation-queries.py in Databricks,');
      console.warn('   then save results to hw-sandbox-raw-data.json');
      return;
    }
    raw = JSON.parse(fs.readFileSync(RAW_DATA_PATH, 'utf-8'));
    console.log(`✅ Loaded raw data: ${RAW_DATA_PATH} (captured ${raw!.metadata.captured_at})`);
  });

  test.afterAll(async () => {
    generateReport(raw);
  });

  test('Raw data file exists', async () => {
    if (!raw) {
      push({
        metric: 'Raw Data File',
        rawValue: 'MISSING',
        uiValue: '-',
        status: 'CANNOT VALIDATE',
        notes: `File not found: hw-sandbox-raw-data.json. Run the Python queries in Databricks first.`,
      });
      test.skip();
      return;
    }
    push({
      metric: 'Raw Data File',
      rawValue: `Captured ${raw.metadata.captured_at}`,
      uiValue: '-',
      status: 'PASS',
      notes: `Catalog: ${raw.metadata.catalog}, Period: ${raw.metadata.date_range.fromDate} → ${raw.metadata.date_range.toDate}`,
    });
  });

  test('Table row counts', async () => {
    if (!raw) { test.skip(); return; }
    for (const [tbl, rows] of Object.entries(raw.table_row_counts)) {
      push({
        metric: `Rows: ${tbl}`,
        rawValue: formatNum(rows),
        uiValue: '-',
        status: rows > 0 ? 'PASS' : 'FAIL',
        notes: rows > 0 ? 'Table has data' : 'EMPTY — investigate',
      });
    }
  });

  test('Commits (UI: 354.7K)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.commits);
    const diff = pctDiff(raw.commits.distinct_commits, uiNum);
    push({
      metric: 'Commits',
      rawValue: `${formatNum(raw.commits.distinct_commits)} distinct (${formatNum(raw.commits.total_rows)} total, ${formatNum(raw.commits.non_merge_commits)} excl. merges)`,
      uiValue: UI_VALUES.commits,
      status: diff < 25 ? 'PASS' : diff < 50 ? 'DATA GAP' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. ETL applies merge exclusion + identity resolution + org filtering.`,
    });
  });

  test('PRs Merged (UI: 55.7K)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.prsMerged);
    const diff = pctDiff(raw.prs_merged.distinct_prs, uiNum);
    push({
      metric: 'PRs Merged',
      rawValue: `${formatNum(raw.prs_merged.distinct_prs)} distinct (${formatNum(raw.prs_merged.total_prs)} total)`,
      uiValue: UI_VALUES.prsMerged,
      status: diff < 25 ? 'PASS' : diff < 50 ? 'DATA GAP' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. ETL applies identity resolution and PR dedup.`,
    });
  });

  test('Avg PR Cycle Time (UI: 47.4h)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.avgPrCycleTime);
    const diff = pctDiff(raw.cycle_time.avg_cycle_time_hours, uiNum);
    push({
      metric: 'Avg PR Cycle Time',
      rawValue: `avg=${raw.cycle_time.avg_cycle_time_hours}h, median=${raw.cycle_time.median_cycle_time_hours}h (${raw.cycle_time.merged_prs} PRs)`,
      uiValue: UI_VALUES.avgPrCycleTime,
      status: diff < 25 ? 'PASS' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. UI may use weighted average or different outlier filtering.`,
    });
  });

  test('Copilot AI Requests (UI: 57M)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.aiRequests);
    const diff = pctDiff(raw.copilot_aggregate.total_code_gen, uiNum);
    push({
      metric: 'AI Requests (code_generation_activity_count)',
      rawValue: formatNum(raw.copilot_aggregate.total_code_gen),
      uiValue: UI_VALUES.aiRequests,
      status: diff < 25 ? 'PASS' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. ${formatNum(raw.copilot_aggregate.distinct_users)} distinct users across ${formatNum(raw.copilot_aggregate.total_records)} records.`,
    });
  });

  test('AI Tab Completions (UI: 695.9M)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.aiTabCompletions);
    const diff = pctDiff(raw.copilot_aggregate.total_loc_added, uiNum);
    push({
      metric: 'AI Tab Completions Accepted (loc_added_sum)',
      rawValue: formatNum(raw.copilot_aggregate.total_loc_added),
      uiValue: UI_VALUES.aiTabCompletions,
      status: diff < 25 ? 'PASS' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. LOC suggested: ${formatNum(raw.copilot_aggregate.total_loc_suggested_add)}.`,
    });
  });

  test('AI Activity (UI: 5.6M)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.aiActivity);
    const diff = pctDiff(raw.copilot_aggregate.total_code_accept, uiNum);
    push({
      metric: 'AI Activity (code_acceptance_activity_count)',
      rawValue: formatNum(raw.copilot_aggregate.total_code_accept),
      uiValue: UI_VALUES.aiActivity,
      status: diff < 25 ? 'PASS' : diff < 50 ? 'DATA GAP' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. UI "AI Activity" may aggregate differently than code_acceptance_activity_count.`,
    });
  });

  test('AI-Assisted Commits (UI: 136.1K)', async () => {
    if (!raw) { test.skip(); return; }
    const allZero = raw.ai_assisted_commits.any_ai_commits === 0;
    push({
      metric: 'AI-Assisted Commits',
      rawValue: `total=${formatNum(raw.ai_assisted_commits.total_commits)}, any_ai=${formatNum(raw.ai_assisted_commits.any_ai_commits)}`,
      uiValue: UI_VALUES.aiAssistedCommits,
      status: allZero ? 'DATA GAP' : 'INFO',
      notes: allZero
        ? 'All AI commit flags are N — upstream tagging pipeline broken (known P0)'
        : `copilot=${raw.ai_assisted_commits.copilot_commits}, cursor=${raw.ai_assisted_commits.cursor_commits}`,
    });
  });

  test('Issues Resolved (UI: 107.5K)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.issuesResolved);
    const diff = pctDiff(raw.jira_issues.issues_resolved, uiNum);
    push({
      metric: 'Issues Resolved',
      rawValue: formatNum(raw.jira_issues.issues_resolved),
      uiValue: UI_VALUES.issuesResolved,
      status: diff < 25 ? 'PASS' : diff < 50 ? 'DATA GAP' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. ETL filters to developer-attributed issues. Story points: ${formatNum(raw.jira_issues.total_story_points)}.`,
    });
  });

  test('Features Shipped (UI: 13.2K)', async () => {
    if (!raw) { test.skip(); return; }
    const uiNum = parseHumanNumber(UI_VALUES.featuresShipped);
    const diff = pctDiff(raw.jira_issues.features_shipped, uiNum);
    push({
      metric: 'Features Shipped',
      rawValue: formatNum(raw.jira_issues.features_shipped),
      uiValue: UI_VALUES.featuresShipped,
      status: diff < 25 ? 'PASS' : diff < 50 ? 'DATA GAP' : 'FAIL',
      notes: `${diff.toFixed(1)}% gap. Epic+Story subset of resolved issues.`,
    });
  });

  test('Developer Count (UI: 9,643 / ETL: 9,475)', async () => {
    if (!raw) { test.skip(); return; }
    push({
      metric: 'Developer Count (multi-source)',
      rawValue: formatNum(raw.developer_count.total_developers),
      uiValue: `${UI_VALUES.totalEngineers} (UI) / ${UI_VALUES.etlDevelopers} (ETL)`,
      status: 'INFO',
      notes: 'ETL computes developer count in-memory with activity filtering. Raw SQL union gives upper bound.',
    });
    for (const src of raw.developer_count_per_source) {
      push({
        metric: `Devs: ${src.source}`,
        rawValue: formatNum(src.devs),
        uiValue: '-',
        status: 'INFO',
        notes: 'Per-source count before dedup',
      });
    }
  });

  test('Copilot Identity Mapping', async () => {
    if (!raw) { test.skip(); return; }
    const r = raw.copilot_identity_mapping;
    const mappedPct = ((r.mapped_to_team / r.total_copilot_users) * 100).toFixed(1);
    push({
      metric: 'Copilot Identity Mapping',
      rawValue: `${r.mapped_to_team} of ${r.total_copilot_users} mapped (${mappedPct}%)`,
      uiValue: '-',
      status: Number(mappedPct) > 50 ? 'PASS' : Number(mappedPct) > 10 ? 'DATA GAP' : 'FAIL',
      notes: `${r.unmapped} unmapped. HW uses GitHub teams_members for direct login match.`,
    });
  });

  test('Cursor Billing', async () => {
    if (!raw) { test.skip(); return; }
    const billing = raw.cursor_billing;
    if ('error' in billing) {
      push({
        metric: 'Cursor Billing',
        rawValue: 'ERROR',
        uiValue: UI_VALUES.grossCost,
        status: 'CANNOT VALIDATE',
        notes: `v_cursor_billing query failed: ${billing.error}`,
      });
    } else {
      push({
        metric: 'Cursor Billing',
        rawValue: `${billing.total_rows} rows, ${billing.distinct_users} users, $${billing.total_cost}`,
        uiValue: UI_VALUES.grossCost,
        status: billing.total_rows > 0 ? 'PASS' : 'DATA GAP',
        notes: billing.total_rows > 0 ? 'Billing data available' : 'No billing data in range',
      });
    }
  });

  test('Consumption Layer Summary', async () => {
    if (!raw) { test.skip(); return; }
    const cl = raw.consumption_layer;
    push({
      metric: 'Consumption Layer Commits',
      rawValue: formatNum(cl.distinct_commits),
      uiValue: '-',
      status: 'INFO',
      notes: 'consumption_layer.commits_prs distinct commits in date range',
    });
    push({
      metric: 'Consumption Layer Merged PRs',
      rawValue: formatNum(cl.distinct_merged_prs),
      uiValue: '-',
      status: 'INFO',
      notes: 'consumption_layer.commits_prs distinct merged PRs',
    });
  });

  test('Copilot JSON Fields', async () => {
    if (!raw) { test.skip(); return; }
    push({
      metric: 'Copilot JSON Schema',
      rawValue: `${raw.copilot_json_fields.length} fields`,
      uiValue: '-',
      status: 'INFO',
      notes: `Fields: ${raw.copilot_json_fields.slice(0, 10).join(', ')}${raw.copilot_json_fields.length > 10 ? '...' : ''}`,
    });
  });
});
