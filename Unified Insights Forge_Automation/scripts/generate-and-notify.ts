/**
 * Generates HTML test summary + defect summary reports for UAT and PROD
 * from the 2026-06-23 run, then posts them to Slack.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as https from 'https';

const REPORTS_DIR = path.join(__dirname, '..', 'reports');
const WEBHOOK = process.env.SLACK_WEBHOOK_URL ?? '';
const BOT_TOKEN = process.env.SLACK_BOT_TOKEN ?? '';
const CHANNEL_ID_RAW = process.env.SLACK_CHANNEL_ID ?? '';

// ─────────────────────────────────────────────────────────────────────────────
// DATA
// ─────────────────────────────────────────────────────────────────────────────

interface TestResult {
  name: string;
  status: 'PASS' | 'FAIL' | 'FLAKY';
  user: string;
  duration: string;
  error?: string;
}

interface DefectEntry {
  id: string;
  severity: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  category: 'PERFORMANCE' | 'BACKEND' | 'UI' | 'FLAKY';
  title: string;
  description: string;
  affected: string;
  status: 'OPEN' | 'NEW' | 'FIXED';
}

const UAT_RESULTS: TestResult[] = [
  { name: 'Login Page UI — loads sign-in screen', status: 'PASS', user: 'N/A', duration: '4.4s' },
  { name: 'Login Page UI — enables Next after email', status: 'PASS', user: 'N/A', duration: '5.3s' },
  { name: 'Login Page UI — form spacing alignment', status: 'PASS', user: 'N/A', duration: '4.8s' },
  { name: 'Login — signs in, validates landing, logs out', status: 'FAIL', user: 'ganga', duration: '~60s', error: 'Logout: POST 403 https://api.opsera-uat.opsera.io/users/logout' },
  { name: 'Side Navigation — no 4xx/5xx (ganga)', status: 'PASS', user: 'ganga', duration: '~3m' },
  { name: 'Side Navigation — no 4xx/5xx (manideep_m)', status: 'FAIL', user: 'manideep_m', duration: '~3m', error: 'Persona Views: ⏱ Load time 52,149ms exceeds 10s threshold' },
  { name: 'Persona Tab Validation — all tabs (ganga)', status: 'PASS', user: 'ganga', duration: '~5m' },
  { name: 'Persona Tab Validation — all tabs (manideep_m)', status: 'FAIL', user: 'manideep_m', duration: '~5m', error: 'TC-3: Leadership tier not default (aria-selected="false"); Multiple loads 35-52s > 10s threshold' },
  { name: 'Concept Tab Validation — inner/outer loop', status: 'PASS', user: 'ganga + manideep_m', duration: '~2m' },
  { name: 'Persona Date Filter — TC-1 (Last 90 days default)', status: 'PASS', user: 'ganga', duration: '~1m' },
  { name: 'Persona Date Filter — TC-2 (dropdown options)', status: 'PASS', user: 'ganga', duration: '~1m' },
  { name: 'Persona Date Filter — TC-3 (Last 30 days)', status: 'PASS', user: 'ganga', duration: '~1m' },
  { name: 'Persona Date Filter — TC-4 (Last 7 days)', status: 'PASS', user: 'ganga', duration: '~1m' },
  { name: 'Persona Date Filter — TC-5 (Last 60 days)', status: 'FAIL', user: 'ganga', duration: '~2m', error: 'Selected "Last 60 days": ⏱ Load time 52,064ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-6 (Last 180 days)', status: 'FAIL', user: 'ganga', duration: '~2m', error: 'Selected "Last 180 days": ⏱ Load time 29,396ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-7 (Last 270 days)', status: 'FAIL', user: 'ganga', duration: '~2m', error: 'Selected "Last 270 days": ⏱ Load time 52,093ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-8 (This Month)', status: 'PASS', user: 'ganga', duration: '~1.3m' },
  { name: 'Persona Date Filter — TC-9 (dynamic n-1 sweep)', status: 'FAIL', user: 'ganga', duration: '~5m', error: 'Multiple persona tabs: loads 19-52s exceed 10s threshold; TC-3 Leadership tier selection issue' },
  { name: 'Inner Loop Concept Date Filter — TC-1 to TC-9', status: 'PASS', user: 'ganga', duration: '~10m' },
  { name: 'Inner Loop Concept Date Filter — TC-2 (options)', status: 'FLAKY', user: 'ganga', duration: '~1m', error: 'Flaky — passed on retry' },
  { name: 'Outer Loop DVI Date Filter — TC-1 to TC-8', status: 'PASS', user: 'manideep_m', duration: '~10m' },
  { name: 'Outer Loop DVI Date Filter — TC-9 (n-1 sweep)', status: 'FLAKY', user: 'manideep_m', duration: '~2m', error: '"Last 90 days": ⏱ Load time 13,781ms exceeds 10s on first attempt; passed retry' },
  { name: 'Mapping Studio — group creation + data sources', status: 'PASS', user: 'ganga', duration: '~3m' },
];

const PROD_RESULTS: TestResult[] = [
  { name: 'Login Page UI — loads sign-in screen', status: 'PASS', user: 'N/A', duration: '4.4s' },
  { name: 'Login Page UI — enables Next after email', status: 'PASS', user: 'N/A', duration: '5.3s' },
  { name: 'Login Page UI — form spacing alignment', status: 'PASS', user: 'N/A', duration: '4.8s' },
  { name: 'Login — signs in, validates landing, logs out', status: 'FAIL', user: 'rganges', duration: '~57s', error: 'Logout: POST 403 https://app.opsera.io/users/logout' },
  { name: 'Side Navigation — no 4xx/5xx (rganges)', status: 'PASS', user: 'rganges', duration: '~2.5m' },
  { name: 'Side Navigation — no 4xx/5xx (manideepmm)', status: 'FAIL', user: 'manideepmm', duration: '~2.5m', error: 'Persona Views: ⏱ Load time 22,010ms exceeds 10s threshold; 19,581ms on retry' },
  { name: 'Persona Tab Validation — all tabs (rganges)', status: 'PASS', user: 'rganges', duration: '~5m' },
  { name: 'Persona Tab Validation — all tabs (manideepmm)', status: 'FAIL', user: 'manideepmm', duration: '~5m', error: 'Multiple tabs: loads 10-21s exceed 10s threshold (CTO 21s, CPO 12s, VP Eng 18s, CISO 18s, Leadership 10s, Persona tier switch 13s, Product Owner 20s)' },
  { name: 'Concept Tab Validation — inner/outer loop', status: 'PASS', user: 'manideepmm', duration: '~2.3m' },
  { name: 'Persona Date Filter — TC-1 (Last 90 days default)', status: 'PASS', user: 'rganges', duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-2 (dropdown options)', status: 'PASS', user: 'rganges', duration: '~1m' },
  { name: 'Persona Date Filter — TC-3 (Last 30 days)', status: 'FAIL', user: 'rganges', duration: '~1.2m', error: 'Selected "Last 30 days": ⏱ Load time 13,158ms on attempt (52,051ms retry) exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-4 (Last 7 days)', status: 'PASS', user: 'rganges', duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-5 (Last 60 days)', status: 'FAIL', user: 'rganges', duration: '~2.7m', error: 'Selected "Last 60 days": ⏱ Load time 52,148ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-6 (Last 180 days)', status: 'FAIL', user: 'rganges', duration: '~2.7m', error: 'Selected "Last 180 days": ⏱ Load time 52,212ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-7 (Last 270 days)', status: 'FAIL', user: 'rganges', duration: '~3.0m', error: 'Selected "Last 270 days": ⏱ Load time 20,196ms exceeds 10s threshold' },
  { name: 'Persona Date Filter — TC-8 (This Month)', status: 'FLAKY', user: 'rganges', duration: '~1.4m', error: '⏱ Load time 11,893ms on attempt; 9,177ms on retry (passed)' },
  { name: 'Persona Date Filter — TC-9 (dynamic n-1 sweep)', status: 'FAIL', user: 'rganges', duration: '~4.4m', error: 'Multiple tabs load > 10s: CTO 21s, CPO 12s, VP Eng 18s, CISO 18s, Leadership 10s, Persona tier 13s, Product Owner 20s, Product Managers 17s, Eng Manager 22s, Platform Admin 18s, Developer 28s' },
  { name: 'Inner Loop Concept Date Filter — TC-1 to TC-9', status: 'PASS', user: 'rganges', duration: '~12m' },
  { name: 'Outer Loop DVI Date Filter — TC-1 to TC-9', status: 'PASS', user: 'manideepmm', duration: '~12m' },
  { name: 'Mapping Studio — group creation + data sources', status: 'PASS', user: 'rganges', duration: '~2.4m' },
];

const UAT_DEFECTS: DefectEntry[] = [
  {
    id: 'DEF-UAT-001',
    severity: 'CRITICAL',
    category: 'PERFORMANCE',
    title: 'Persona Views pages consistently load in 19–52 seconds',
    description: 'When navigating to or clicking Persona View tabs (Leadership tier: CISO, Leadership; Persona tier switch; Persona tier pills: Product Owner, Product Managers, Service Owners, Eng Manager, Developer), the API settlement time ranges from 19s to 52s. The 10s threshold is consistently exceeded, causing test failures.',
    affected: 'visualforge-side-navigation, visualforge-persona-view-tab-validation, visualforge-persona-view-date-filter (TC-5, TC-6, TC-7, TC-9)',
    status: 'OPEN',
  },
  {
    id: 'DEF-UAT-002',
    severity: 'HIGH',
    category: 'BACKEND',
    title: 'POST /users/logout returns 403 Forbidden',
    description: 'The logout endpoint consistently returns HTTP 403 on UAT. This prevents clean session termination and is a persistent backend issue. Endpoint: POST https://api.opsera-uat.opsera.io/users/logout → 403 Forbidden',
    affected: 'visualforge-login.spec.ts',
    status: 'OPEN',
  },
  {
    id: 'DEF-UAT-003',
    severity: 'MEDIUM',
    category: 'UI',
    title: 'Persona Views — Leadership tier tab not selected by default on page load',
    description: 'On loading the Persona Views page, the "Leadership" tier tab has aria-selected="false" instead of the expected "true". The default selection is incorrect, causing TC-3 in the tab validation test to fail.',
    affected: 'visualforge-persona-view-tab-validation.spec.ts (TC-3)',
    status: 'NEW',
  },
  {
    id: 'DEF-UAT-004',
    severity: 'LOW',
    category: 'FLAKY',
    title: 'Outer Loop DVI — TC-9 borderline load time (13.7s on first attempt)',
    description: 'The Outer Loop DVI date filter TC-9 n-1 sweep occasionally exceeds 10s on the first attempt (13,781ms) but passes on retry. Likely caused by UAT environment cold start or cache miss.',
    affected: 'visualforge-concept-view-outerloop-dvi-date-filter.spec.ts (TC-9)',
    status: 'OPEN',
  },
];

const PROD_DEFECTS: DefectEntry[] = [
  {
    id: 'DEF-PROD-001',
    severity: 'HIGH',
    category: 'PERFORMANCE',
    title: 'Persona Views pages load in 10–52 seconds on PROD',
    description: 'Multiple Persona View tabs and pills take 10–52s to settle on PROD. While better than UAT, many tabs still exceed the 10s threshold: CTO 21s, CPO 12s, VP Engineering 18s, CISO 18s, Leadership 10s, Persona tier switch 13s, Product Owner 20s, Product Managers 17s, Engineering Manager 22s, Platform Admin 18s, Developer 28s.',
    affected: 'visualforge-side-navigation, visualforge-persona-view-tab-validation, visualforge-persona-view-date-filter (TC-3, TC-5, TC-6, TC-7, TC-9)',
    status: 'OPEN',
  },
  {
    id: 'DEF-PROD-002',
    severity: 'HIGH',
    category: 'BACKEND',
    title: 'POST /users/logout returns 403 Forbidden on PROD',
    description: 'Same as UAT: the logout endpoint returns HTTP 403. Persistent across environments. Endpoint: POST https://app.opsera.io/users/logout → 403 Forbidden',
    affected: 'visualforge-login.spec.ts',
    status: 'OPEN',
  },
  {
    id: 'DEF-PROD-003',
    severity: 'LOW',
    category: 'FLAKY',
    title: 'Persona Date Filter TC-8 "This Month" borderline load time',
    description: 'TC-8 "This Month" filter settled in 11,893ms on the first attempt (exceeds 10s) but only 9,177ms on retry (passes). Borderline PROD performance — likely due to network jitter or cold API.',
    affected: 'visualforge-persona-view-date-filter.spec.ts (TC-8)',
    status: 'OPEN',
  },
];

// ─────────────────────────────────────────────────────────────────────────────
// HTML BUILDERS
// ─────────────────────────────────────────────────────────────────────────────

function statusBadge(s: 'PASS' | 'FAIL' | 'FLAKY'): string {
  const map = { PASS: '#22c55e', FAIL: '#ef4444', FLAKY: '#f59e0b' };
  const labels = { PASS: '✅ PASS', FAIL: '❌ FAIL', FLAKY: '⚠️ FLAKY' };
  return `<span style="background:${map[s]};color:#fff;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:bold">${labels[s]}</span>`;
}

function sevBadge(s: DefectEntry['severity']): string {
  const map = { CRITICAL: '#7f1d1d', HIGH: '#ef4444', MEDIUM: '#f97316', LOW: '#3b82f6' };
  return `<span style="background:${map[s]};color:#fff;padding:2px 10px;border-radius:12px;font-size:12px;font-weight:bold">${s}</span>`;
}

function catBadge(c: DefectEntry['category']): string {
  const map = { PERFORMANCE: '#7c3aed', BACKEND: '#0f766e', UI: '#1d4ed8', FLAKY: '#78350f' };
  return `<span style="background:${map[c]};color:#fff;padding:2px 8px;border-radius:8px;font-size:11px">${c}</span>`;
}

function statusBadgeDef(s: DefectEntry['status']): string {
  const map = { OPEN: '#ef4444', NEW: '#f97316', FIXED: '#22c55e' };
  return `<span style="background:${map[s]};color:#fff;padding:2px 8px;border-radius:8px;font-size:11px">${s}</span>`;
}

function buildTestSummaryHtml(env: string, results: TestResult[], pass: number, fail: number, flaky: number, duration: string, runDate: string): string {
  const total = results.length;
  const passRate = Math.round((pass / total) * 100);
  const envColor = env === 'UAT' ? '#7c3aed' : '#0369a1';

  const rows = results.map(r => `
    <tr style="border-bottom:1px solid #f1f5f9">
      <td style="padding:10px 12px;font-size:13px;color:#1e293b">${r.name}</td>
      <td style="padding:10px 12px;text-align:center">${statusBadge(r.status)}</td>
      <td style="padding:10px 12px;font-size:12px;color:#64748b">${r.user}</td>
      <td style="padding:10px 12px;font-size:12px;color:#64748b">${r.duration}</td>
      <td style="padding:10px 12px;font-size:12px;color:#ef4444;max-width:380px">${r.error ? r.error : '<span style="color:#22c55e">—</span>'}</td>
    </tr>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Test Summary – ${env} – ${runDate}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;margin:0;padding:24px}
  .card{background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08);padding:24px;margin-bottom:20px}
  table{width:100%;border-collapse:collapse}
  th{background:#f1f5f9;padding:10px 12px;font-size:12px;font-weight:600;color:#475569;text-align:left}
  tr:hover{background:#f8fafc}
  .metric{text-align:center}
  .metric .val{font-size:36px;font-weight:700;display:block}
  .metric .lbl{font-size:12px;color:#94a3b8;display:block;margin-top:4px}
  .header-bar{background:${envColor};color:#fff;border-radius:10px;padding:18px 24px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center}
</style>
</head>
<body>
<div class="header-bar">
  <div>
    <div style="font-size:20px;font-weight:700">Unified Insights Forge — Test Summary</div>
    <div style="font-size:13px;opacity:.85;margin-top:4px">Environment: ${env} &nbsp;|&nbsp; Run Date: ${runDate} &nbsp;|&nbsp; Duration: ${duration}</div>
  </div>
  <div style="font-size:28px;font-weight:800">${passRate}% Pass Rate</div>
</div>

<div class="card">
  <div style="display:flex;gap:20px;justify-content:space-around">
    <div class="metric"><span class="val" style="color:#1e293b">${total}</span><span class="lbl">Total Tests</span></div>
    <div class="metric"><span class="val" style="color:#22c55e">${pass}</span><span class="lbl">Passed</span></div>
    <div class="metric"><span class="val" style="color:#ef4444">${fail}</span><span class="lbl">Failed</span></div>
    <div class="metric"><span class="val" style="color:#f59e0b">${flaky}</span><span class="lbl">Flaky</span></div>
    <div class="metric"><span class="val" style="color:${passRate >= 80 ? '#22c55e' : passRate >= 60 ? '#f97316' : '#ef4444'}">${passRate}%</span><span class="lbl">Pass Rate</span></div>
  </div>
</div>

<div class="card">
  <h2 style="margin:0 0 16px;font-size:16px;color:#0f172a">Test Results</h2>
  <table>
    <thead><tr>
      <th>Test Name</th><th style="text-align:center">Status</th><th>User</th><th>Duration</th><th>Error / Notes</th>
    </tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>

<div style="font-size:11px;color:#94a3b8;text-align:center;margin-top:12px">
  Generated by Unified Insights Forge Automation &nbsp;•&nbsp; ${new Date().toISOString()}
</div>
</body></html>`;
}

function buildDefectSummaryHtml(env: string, defects: DefectEntry[], runDate: string): string {
  const envColor = env === 'UAT' ? '#7c3aed' : '#0369a1';
  const open = defects.filter(d => d.status !== 'FIXED').length;
  const critical = defects.filter(d => d.severity === 'CRITICAL').length;
  const high = defects.filter(d => d.severity === 'HIGH').length;

  const cards = defects.map(d => `
    <div style="border:1px solid #e2e8f0;border-left:4px solid ${d.severity === 'CRITICAL' ? '#7f1d1d' : d.severity === 'HIGH' ? '#ef4444' : d.severity === 'MEDIUM' ? '#f97316' : '#3b82f6'};border-radius:8px;padding:16px;margin-bottom:14px;background:#fff">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap">
        <span style="font-weight:700;color:#0f172a;font-size:14px">${d.id}</span>
        ${sevBadge(d.severity)}
        ${catBadge(d.category)}
        ${statusBadgeDef(d.status)}
      </div>
      <div style="font-size:14px;font-weight:600;color:#1e293b;margin-bottom:6px">${d.title}</div>
      <div style="font-size:13px;color:#475569;margin-bottom:8px;line-height:1.5">${d.description}</div>
      <div style="font-size:11px;color:#94a3b8"><b>Affected:</b> ${d.affected}</div>
    </div>`).join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Defect Summary – ${env} – ${runDate}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;margin:0;padding:24px}
  .card{background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08);padding:24px;margin-bottom:20px}
  .metric{text-align:center}
  .metric .val{font-size:36px;font-weight:700;display:block}
  .metric .lbl{font-size:12px;color:#94a3b8;display:block;margin-top:4px}
  .header-bar{background:${envColor};color:#fff;border-radius:10px;padding:18px 24px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center}
</style>
</head>
<body>
<div class="header-bar">
  <div>
    <div style="font-size:20px;font-weight:700">Unified Insights Forge — Defect Summary</div>
    <div style="font-size:13px;opacity:.85;margin-top:4px">Environment: ${env} &nbsp;|&nbsp; Run Date: ${runDate}</div>
  </div>
  <div style="font-size:28px;font-weight:800">${open} Open Defects</div>
</div>

<div class="card">
  <div style="display:flex;gap:20px;justify-content:space-around">
    <div class="metric"><span class="val" style="color:#1e293b">${defects.length}</span><span class="lbl">Total Defects</span></div>
    <div class="metric"><span class="val" style="color:#7f1d1d">${critical}</span><span class="lbl">Critical</span></div>
    <div class="metric"><span class="val" style="color:#ef4444">${high}</span><span class="lbl">High</span></div>
    <div class="metric"><span class="val" style="color:#f97316">${defects.filter(d => d.severity === 'MEDIUM').length}</span><span class="lbl">Medium</span></div>
    <div class="metric"><span class="val" style="color:#3b82f6">${defects.filter(d => d.severity === 'LOW').length}</span><span class="lbl">Low</span></div>
  </div>
</div>

<div class="card">
  <h2 style="margin:0 0 16px;font-size:16px;color:#0f172a">Defect Details</h2>
  ${cards}
</div>

<div style="font-size:11px;color:#94a3b8;text-align:center;margin-top:12px">
  Generated by Unified Insights Forge Automation &nbsp;•&nbsp; ${new Date().toISOString()}
</div>
</body></html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SAVE REPORTS
// ─────────────────────────────────────────────────────────────────────────────
const today = new Date().toISOString().slice(0, 10);

const uatPassCount = UAT_RESULTS.filter(r => r.status === 'PASS').length;
const uatFailCount = UAT_RESULTS.filter(r => r.status === 'FAIL').length;
const uatFlakyCount = UAT_RESULTS.filter(r => r.status === 'FLAKY').length;

const prodPassCount = PROD_RESULTS.filter(r => r.status === 'PASS').length;
const prodFailCount = PROD_RESULTS.filter(r => r.status === 'FAIL').length;
const prodFlakyCount = PROD_RESULTS.filter(r => r.status === 'FLAKY').length;

const uatTestSummaryFile = path.join(REPORTS_DIR, `test-summary-uat-${today}.html`);
const uatDefectFile = path.join(REPORTS_DIR, `defect-summary-uat-${today}.html`);
const prodTestSummaryFile = path.join(REPORTS_DIR, `test-summary-prod-${today}.html`);
const prodDefectFile = path.join(REPORTS_DIR, `defect-summary-prod-${today}.html`);

fs.writeFileSync(uatTestSummaryFile, buildTestSummaryHtml('UAT', UAT_RESULTS, uatPassCount, uatFailCount, uatFlakyCount, '42.3 min', today));
fs.writeFileSync(uatDefectFile, buildDefectSummaryHtml('UAT', UAT_DEFECTS, today));
fs.writeFileSync(prodTestSummaryFile, buildTestSummaryHtml('PROD', PROD_RESULTS, prodPassCount, prodFailCount, prodFlakyCount, '28.6 min', today));
fs.writeFileSync(prodDefectFile, buildDefectSummaryHtml('PROD', PROD_DEFECTS, today));

console.log(`✅ UAT Test Summary:   ${uatTestSummaryFile}`);
console.log(`✅ UAT Defect Summary: ${uatDefectFile}`);
console.log(`✅ PROD Test Summary:  ${prodTestSummaryFile}`);
console.log(`✅ PROD Defect Summary:${prodDefectFile}`);

// ─────────────────────────────────────────────────────────────────────────────
// SLACK WEBHOOK (rich text summary)
// ─────────────────────────────────────────────────────────────────────────────

function uatPassRate(): number { return Math.round((uatPassCount / UAT_RESULTS.length) * 100); }
function prodPassRate(): number { return Math.round((prodPassCount / PROD_RESULTS.length) * 100); }

async function postWebhook(payload: object): Promise<void> {
  if (!WEBHOOK) { console.log('No SLACK_WEBHOOK_URL set — skipping webhook'); return; }
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const url = new URL(WEBHOOK);
    const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, res => {
      res.resume();
      res.on('end', () => resolve());
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function callSlackApi(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (!BOT_TOKEN) throw new Error('SLACK_BOT_TOKEN not set');
  const useForm = method === 'files.getUploadURLExternal';
  let body: string;
  let contentType: string;
  if (useForm) {
    body = Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
    contentType = 'application/x-www-form-urlencoded';
  } else {
    body = JSON.stringify(params);
    contentType = 'application/json; charset=utf-8';
  }
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: 'slack.com', path: `/api/${method}`, method: 'POST', headers: { 'Content-Type': contentType, 'Authorization': `Bearer ${BOT_TOKEN}`, 'Content-Length': Buffer.byteLength(body) } }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const parsed = JSON.parse(Buffer.concat(chunks).toString());
        if (!parsed.ok) reject(new Error(`Slack API ${method} failed: ${parsed.error}`));
        else resolve(parsed);
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function putFile(uploadUrl: string, content: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL(uploadUrl);
    const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, method: 'PUT', headers: { 'Content-Type': 'text/html', 'Content-Length': content.length } }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject);
    req.write(content);
    req.end();
  });
}

async function resolveChannelId(nameOrId: string): Promise<string> {
  if (/^C[A-Z0-9]{6,}/i.test(nameOrId)) return nameOrId;
  const target = nameOrId.replace(/^#/, '').toLowerCase();
  try {
    let cursor: string | undefined;
    do {
      const params: Record<string, unknown> = { types: 'public_channel,private_channel', limit: 200 };
      if (cursor) params.cursor = cursor;
      const resp = await callSlackApi('conversations.list', params) as { channels: Array<{ id: string; name: string }>; response_metadata?: { next_cursor?: string } };
      const match = resp.channels.find(c => c.name.toLowerCase() === target);
      if (match) return match.id;
      cursor = resp.response_metadata?.next_cursor ?? undefined;
    } while (cursor);
    return nameOrId;
  } catch {
    return nameOrId;
  }
}

async function uploadFile(filePath: string, channelId: string, comment: string): Promise<void> {
  if (!BOT_TOKEN) { console.log(`No bot token — cannot upload ${path.basename(filePath)}`); return; }
  const content = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  try {
    const urlResp = await callSlackApi('files.getUploadURLExternal', { filename, length: content.length }) as { upload_url: string; file_id: string };
    await putFile(urlResp.upload_url, content);
    await callSlackApi('files.completeUploadExternal', { files: [{ id: urlResp.file_id, title: filename }], channel_id: channelId, initial_comment: comment });
    console.log(`✅ Uploaded ${filename} to Slack`);
  } catch (e) {
    console.warn(`⚠️ Failed to upload ${filename} — ${(e as Error).message}`);
  }
}

(async () => {
  const uatEmoji = uatPassRate() >= 80 ? '🟢' : uatPassRate() >= 60 ? '🟡' : '🔴';
  const prodEmoji = prodPassRate() >= 80 ? '🟢' : prodPassRate() >= 60 ? '🟡' : '🔴';

  const uatFailed = UAT_RESULTS.filter(r => r.status === 'FAIL');
  const prodFailed = PROD_RESULTS.filter(r => r.status === 'FAIL');

  const uatDefectLines = UAT_DEFECTS.map(d => {
    const sev = d.severity === 'CRITICAL' ? '🔴' : d.severity === 'HIGH' ? '🟠' : d.severity === 'MEDIUM' ? '🟡' : '🔵';
    return `${sev} *${d.id}* [${d.severity}] ${d.title}`;
  }).join('\n');

  const prodDefectLines = PROD_DEFECTS.map(d => {
    const sev = d.severity === 'CRITICAL' ? '🔴' : d.severity === 'HIGH' ? '🟠' : d.severity === 'MEDIUM' ? '🟡' : '🔵';
    return `${sev} *${d.id}* [${d.severity}] ${d.title}`;
  }).join('\n');

  // ── Single combined message ──
  await postWebhook({
    text: `Unified Insights Forge — Test Run Complete (${today})`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `🚀 Unified Insights Forge — Test Execution Report (${today})` } },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*UAT* ${uatEmoji}\n✅ ${uatPassCount} passed  ❌ ${uatFailCount} failed  ⚠️ ${uatFlakyCount} flaky\nPass Rate: *${uatPassRate()}%* | Duration: 42.3 min` },
        { type: 'mrkdwn', text: `*PROD* ${prodEmoji}\n✅ ${prodPassCount} passed  ❌ ${prodFailCount} failed  ⚠️ ${prodFlakyCount} flaky\nPass Rate: *${prodPassRate()}%* | Duration: 28.6 min` },
      ]},
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: `*❌ UAT Failures (${uatFailed.length}):*\n${uatFailed.map(r => `• ${r.name}`).join('\n')}` } },
      { type: 'section', text: { type: 'mrkdwn', text: `*❌ PROD Failures (${prodFailed.length}):*\n${prodFailed.map(r => `• ${r.name}`).join('\n')}` } },
      { type: 'divider' },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*🐛 UAT Defects (${UAT_DEFECTS.length}):*\n${uatDefectLines}` },
        { type: 'mrkdwn', text: `*🐛 PROD Defects (${PROD_DEFECTS.length}):*\n${prodDefectLines}` },
      ]},
      { type: 'context', elements: [{ type: 'mrkdwn', text: `📎 Full HTML reports attached below` }] },
    ]
  });
  console.log('✅ Combined summary posted to Slack');

  // ── Upload HTML reports as file attachments ──
  if (BOT_TOKEN && CHANNEL_ID_RAW) {
    const channelId = CHANNEL_ID_RAW.replace(/['"]/g, '');
    await uploadFile(uatTestSummaryFile, channelId, `📊 UAT Test Summary — ${today}`);
    await uploadFile(uatDefectFile, channelId, `🐛 UAT Defect Summary — ${today}`);
    await uploadFile(prodTestSummaryFile, channelId, `📊 PROD Test Summary — ${today}`);
    await uploadFile(prodDefectFile, channelId, `🐛 PROD Defect Summary — ${today}`);
  }
})();
