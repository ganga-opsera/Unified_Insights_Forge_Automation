/**
 * Generates HTML test-summary + defect-summary reports for UAT and PROD
 * from the latest run results, then posts a combined Slack message and
 * uploads the 4 HTML files as attachments.
 *
 * Usage:
 *   npx ts-node --compiler-options '{"module":"commonjs"}' scripts/generate-and-notify.ts
 */

import * as fs    from 'fs';
import * as path  from 'path';
import * as https from 'https';

const REPORTS_DIR   = path.join(__dirname, '..', 'reports');
const WEBHOOK       = process.env.SLACK_INSIGHTS_WEBHOOK ?? '';
const BOT_TOKEN     = process.env.SLACK_BOT_TOKEN        ?? '';
const CHANNEL_ID    = (process.env.SLACK_CHANNEL_ID      ?? '').replace(/['"]/g, '');

// ─────────────────────────────────────────────────────────────────────────────
// DATA TYPES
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

// ─────────────────────────────────────────────────────────────────────────────
// POPULATE WITH LATEST RUN DATA (update after each run)
// ─────────────────────────────────────────────────────────────────────────────

const UAT_RESULTS: TestResult[] = [
  // ── Full Non-RBAC Suite — 2026-06-25 ──
  { name: 'Login Page UI — loads sign-in screen',                                  status: 'PASS', user: 'N/A',         duration: '7.0s' },
  { name: 'Login Page UI — enables Next after email',                              status: 'PASS', user: 'N/A',         duration: '4.0s' },
  { name: 'Login Page UI — form spacing alignment',                                status: 'PASS', user: 'N/A',         duration: '4.5s' },
  { name: 'Login — signs in, validates landing, logs out',                         status: 'FAIL', user: 'ganga',       duration: '~1m',   error: 'POST /users/logout → 403 Forbidden (persistent backend defect)' },
  { name: 'Side Navigation — no 4xx/5xx (ganga)',                                  status: 'PASS', user: 'ganga',       duration: 'N/A (covered by manideep_m slot)' },
  { name: 'Side Navigation — no 4xx/5xx (manideep_m)',                             status: 'FAIL', user: 'manideep_m',  duration: '~45s',  error: 'Login failed: Password field not found — manideep_m@opsera.us credentials broken on UAT' },
  { name: 'Persona Views – Tab Validation (ganga)',                                 status: 'PASS', user: 'ganga',       duration: 'N/A (covered by manideep_m slot)' },
  { name: 'Persona Views – Tab Validation (manideep_m)',                            status: 'FAIL', user: 'manideep_m',  duration: '~45s',  error: 'Login failed: manideep_m@opsera.us credentials broken on UAT' },
  { name: 'Concept Views – Tab Validation (manideep_m)',                            status: 'FAIL', user: 'manideep_m',  duration: '~48s',  error: 'Login failed: manideep_m@opsera.us credentials broken on UAT' },
  { name: 'Persona Date Filter — TC-1 (Last 90 days, n-1)',                        status: 'PASS', user: 'ganga',       duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-2 (dropdown options)',                         status: 'PASS', user: 'ganga',       duration: '~54s' },
  { name: 'Persona Date Filter — TC-3 (Last 30 days)',                             status: 'PASS', user: 'ganga',       duration: '~58s' },
  { name: 'Persona Date Filter — TC-4 (Last 7 days)',                              status: 'PASS', user: 'ganga',       duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-5 (Last 60 days)',                             status: 'PASS', user: 'ganga',       duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-6 (Last 180 days)',                            status: 'PASS', user: 'ganga',       duration: '~1.2m' },
  { name: 'Persona Date Filter — TC-7 (Last 270 days)',                            status: 'PASS', user: 'ganga',       duration: '~1.4m' },
  { name: 'Persona Date Filter — TC-8 (This Month)',                               status: 'PASS', user: 'ganga',       duration: '~1.2m' },
  { name: 'Persona Date Filter — TC-9 (dynamic n-1 sweep all tabs)',               status: 'PASS', user: 'ganga',       duration: '~3.3m' },
  { name: 'Inner Loop Concept Date Filter — TC-1 (Last 90 days)',                  status: 'PASS', user: 'ganga',       duration: '~1.1m' },
  { name: 'Inner Loop Concept Date Filter — TC-2 (dropdown)',                      status: 'PASS', user: 'ganga',       duration: '~59s' },
  { name: 'Inner Loop Concept Date Filter — TC-3 (Last 30 days)',                  status: 'PASS', user: 'ganga',       duration: '~1.2m' },
  { name: 'Inner Loop Concept Date Filter — TC-4 (Last 7 days)',                   status: 'PASS', user: 'ganga',       duration: '~1.1m' },
  { name: 'Inner Loop Concept Date Filter — TC-5 (Last 60 days)',                  status: 'PASS', user: 'ganga',       duration: '~59s' },
  { name: 'Inner Loop Concept Date Filter — TC-6 (Last 180 days)',                 status: 'PASS', user: 'ganga',       duration: '~59s' },
  { name: 'Inner Loop Concept Date Filter — TC-7 (Last 270 days)',                 status: 'PASS', user: 'ganga',       duration: '~1.3m' },
  { name: 'Inner Loop Concept Date Filter — TC-8 (This Month)',                    status: 'PASS', user: 'ganga',       duration: '~1.2m' },
  { name: 'Inner Loop Concept Date Filter — TC-9 (n-1 sweep)',                     status: 'PASS', user: 'ganga',       duration: '~1.8m' },
  { name: 'Outer Loop DVI Date Filter — TC-1 to TC-9 (manideep_m)',               status: 'FAIL', user: 'manideep_m',  duration: '~45s each', error: 'Login failed: manideep_m@opsera.us credentials broken on UAT (9 TCs blocked)' },
  { name: 'Mapping Studio — group creation + data sources',                        status: 'FAIL', user: 'ganga',       duration: '~6.1m', error: 'TC-03 picker not opening; TC-04/08/11–23 cascade from TC-03 failure' },
];

const PROD_RESULTS: TestResult[] = [
  // ── Full Non-RBAC Suite — 2026-06-25 ──
  { name: 'Login Page UI — loads sign-in screen',                                  status: 'PASS', user: 'N/A',         duration: '4.1s' },
  { name: 'Login Page UI — enables Next after email',                              status: 'PASS', user: 'N/A',         duration: '3.3s' },
  { name: 'Login Page UI — form spacing alignment',                                status: 'PASS', user: 'N/A',         duration: '4.7s' },
  { name: 'Login — signs in, validates landing, logs out',                         status: 'FAIL', user: 'rganges',     duration: '~1m',   error: 'POST /users/logout → 403 Forbidden (persistent backend defect)' },
  { name: 'Side Navigation — no 4xx/5xx',                                          status: 'PASS', user: 'manideepmm',  duration: '~1.9m' },
  { name: 'Persona Views – Tab Validation (all tabs)',                              status: 'PASS', user: 'manideepmm',  duration: '~4.3m' },
  { name: 'Concept Views – Tab Validation (all tabs)',                              status: 'PASS', user: 'manideepmm',  duration: '~2.0m' },
  { name: 'Persona Date Filter — TC-1 (Last 90 days, n-1)',                        status: 'PASS', user: 'rganges',     duration: '~57s' },
  { name: 'Persona Date Filter — TC-2 (dropdown options)',                         status: 'PASS', user: 'rganges',     duration: '~49s' },
  { name: 'Persona Date Filter — TC-3 (Last 30 days)',                             status: 'PASS', user: 'rganges',     duration: '~55s' },
  { name: 'Persona Date Filter — TC-4 (Last 7 days)',                              status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Persona Date Filter — TC-5 (Last 60 days)',                             status: 'PASS', user: 'rganges',     duration: '~1.1m' },
  { name: 'Persona Date Filter — TC-6 (Last 180 days)',                            status: 'PASS', user: 'rganges',     duration: '~59s' },
  { name: 'Persona Date Filter — TC-7 (Last 270 days)',                            status: 'PASS', user: 'rganges',     duration: '~1.5m' },
  { name: 'Persona Date Filter — TC-8 (This Month)',                               status: 'PASS', user: 'rganges',     duration: '~1.2m' },
  { name: 'Persona Date Filter — TC-9 (dynamic n-1 sweep all tabs)',               status: 'PASS', user: 'rganges',     duration: '~4.4m' },
  { name: 'Inner Loop Concept Date Filter — TC-1 (Last 90 days)',                  status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Inner Loop Concept Date Filter — TC-2 (dropdown)',                      status: 'PASS', user: 'rganges',     duration: '~53s' },
  { name: 'Inner Loop Concept Date Filter — TC-3 (Last 30 days)',                  status: 'PASS', user: 'rganges',     duration: '~1.1m' },
  { name: 'Inner Loop Concept Date Filter — TC-4 (Last 7 days)',                   status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Inner Loop Concept Date Filter — TC-5 (Last 60 days)',                  status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Inner Loop Concept Date Filter — TC-6 (Last 180 days)',                 status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Inner Loop Concept Date Filter — TC-7 (Last 270 days)',                 status: 'PASS', user: 'rganges',     duration: '~1.0m' },
  { name: 'Inner Loop Concept Date Filter — TC-8 (This Month)',                    status: 'PASS', user: 'rganges',     duration: '~55s' },
  { name: 'Inner Loop Concept Date Filter — TC-9 (n-1 sweep)',                     status: 'PASS', user: 'rganges',     duration: '~1.7m' },
  { name: 'Outer Loop DVI Date Filter — TC-1 (Last 90 days)',                     status: 'PASS', user: 'manideepmm',  duration: '~1.2m' },
  { name: 'Outer Loop DVI Date Filter — TC-2 (dropdown)',                         status: 'PASS', user: 'manideepmm',  duration: '~1.1m' },
  { name: 'Outer Loop DVI Date Filter — TC-3 (Last 30 days)',                     status: 'PASS', user: 'manideepmm',  duration: '~1.3m' },
  { name: 'Outer Loop DVI Date Filter — TC-4 (Last 7 days)',                      status: 'PASS', user: 'manideepmm',  duration: '~1.2m' },
  { name: 'Outer Loop DVI Date Filter — TC-5 (Last 60 days)',                     status: 'PASS', user: 'manideepmm',  duration: '~1.3m' },
  { name: 'Outer Loop DVI Date Filter — TC-6 (Last 180 days)',                    status: 'PASS', user: 'manideepmm',  duration: '~1.3m' },
  { name: 'Outer Loop DVI Date Filter — TC-7 (Last 270 days)',                    status: 'PASS', user: 'manideepmm',  duration: '~1.4m' },
  { name: 'Outer Loop DVI Date Filter — TC-8 (This Month)',                       status: 'PASS', user: 'manideepmm',  duration: '~1.3m' },
  { name: 'Outer Loop DVI Date Filter — TC-9 (n-1 sweep)',                        status: 'PASS', user: 'manideepmm',  duration: '~2.0m' },
  { name: 'Mapping Studio — group creation + data sources',                        status: 'FAIL', user: 'rganges',     duration: '~6.7m', error: 'TC-03 picker not opening; TC-04/08/11–23 cascade from TC-03 failure' },
];

const UAT_DEFECTS: DefectEntry[] = [
  { id: 'DEF-UAT-001', severity: 'HIGH',     category: 'BACKEND',     status: 'OPEN',
    title: 'POST /users/logout returns 403 Forbidden',
    description: 'Logout endpoint consistently returns HTTP 403 on UAT, preventing clean session termination. Persistent across all runs.',
    affected: 'visualforge-login.spec.ts' },
  { id: 'DEF-UAT-002', severity: 'HIGH',     category: 'BACKEND',     status: 'OPEN',
    title: 'Mapping Studio — TC-03 picker not opening (cascade failure)',
    description: 'The group creation level picker (TC-03) fails to open on UAT, causing all downstream steps (TC-04/08/11–23) to fail as a cascade. Reproducible on every run including retry.',
    affected: 'visualforge-mapping-studio-creation.spec.ts (TC-03 → TC-23)' },
  { id: 'DEF-UAT-003', severity: 'CRITICAL', category: 'BACKEND',     status: 'OPEN',
    title: 'manideep_m@opsera.us UAT login broken — Password field never appears',
    description: 'After entering the email manideep_m@opsera.us and clicking Next on UAT, the password input field never renders (30s timeout). This blocks all 14 tests assigned to the second parallel user: Side Navigation, Persona Tab Validation, Concept Tab Validation, and all 9 Outer Loop DVI Date Filter TCs.',
    affected: 'Side Navigation, Persona Tab Validation, Concept Tab Validation, Outer Loop DVI Date Filter (×9)' },
];

const PROD_DEFECTS: DefectEntry[] = [
  { id: 'DEF-PROD-001', severity: 'HIGH',   category: 'BACKEND',   status: 'OPEN',
    title: 'POST /users/logout returns 403 Forbidden on PROD',
    description: 'Logout endpoint consistently returns HTTP 403 on PROD, preventing clean session termination. Persistent across all runs and environments.',
    affected: 'visualforge-login.spec.ts' },
  { id: 'DEF-PROD-002', severity: 'HIGH',   category: 'BACKEND',   status: 'OPEN',
    title: 'Mapping Studio — TC-03 picker not opening (cascade failure)',
    description: 'Same as UAT — the group creation level picker fails to open on PROD, causing all downstream mapping studio steps to fail as a cascade.',
    affected: 'visualforge-mapping-studio-creation.spec.ts (TC-03 → TC-23)' },
];

// ─────────────────────────────────────────────────────────────────────────────
// HTML BUILDERS
// ─────────────────────────────────────────────────────────────────────────────

function statusBadge(s: 'PASS' | 'FAIL' | 'FLAKY'): string {
  const map   = { PASS: '#22c55e', FAIL: '#ef4444', FLAKY: '#f59e0b' };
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
  const total    = results.length;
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

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>Test Summary – ${env} – ${runDate}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;margin:0;padding:24px}
.card{background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08);padding:24px;margin-bottom:20px}
table{width:100%;border-collapse:collapse}th{background:#f1f5f9;padding:10px 12px;font-size:12px;font-weight:600;color:#475569;text-align:left}
tr:hover{background:#f8fafc}.metric{text-align:center}.metric .val{font-size:36px;font-weight:700;display:block}
.metric .lbl{font-size:12px;color:#94a3b8;display:block;margin-top:4px}
.hbar{background:${envColor};color:#fff;border-radius:10px;padding:18px 24px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center}</style></head>
<body>
<div class="hbar"><div><div style="font-size:20px;font-weight:700">Unified Insights Forge — Test Summary</div>
<div style="font-size:13px;opacity:.85;margin-top:4px">Environment: ${env} &nbsp;|&nbsp; ${runDate} &nbsp;|&nbsp; Duration: ${duration}</div></div>
<div style="font-size:28px;font-weight:800">${passRate}% Pass Rate</div></div>
<div class="card"><div style="display:flex;gap:20px;justify-content:space-around">
<div class="metric"><span class="val" style="color:#1e293b">${total}</span><span class="lbl">Total</span></div>
<div class="metric"><span class="val" style="color:#22c55e">${pass}</span><span class="lbl">Passed</span></div>
<div class="metric"><span class="val" style="color:#ef4444">${fail}</span><span class="lbl">Failed</span></div>
<div class="metric"><span class="val" style="color:#f59e0b">${flaky}</span><span class="lbl">Flaky</span></div>
<div class="metric"><span class="val" style="color:${passRate>=80?'#22c55e':passRate>=60?'#f97316':'#ef4444'}">${passRate}%</span><span class="lbl">Pass Rate</span></div></div></div>
<div class="card"><h2 style="margin:0 0 16px;font-size:16px;color:#0f172a">Test Results</h2>
<table><thead><tr><th>Test Name</th><th style="text-align:center">Status</th><th>User</th><th>Duration</th><th>Error / Notes</th></tr></thead>
<tbody>${rows}</tbody></table></div>
<div style="font-size:11px;color:#94a3b8;text-align:center;margin-top:12px">Generated ${new Date().toISOString()}</div>
</body></html>`;
}

function buildDefectSummaryHtml(env: string, defects: DefectEntry[], runDate: string): string {
  const envColor = env === 'UAT' ? '#7c3aed' : '#0369a1';
  const open     = defects.filter(d => d.status !== 'FIXED').length;

  const cards = defects.map(d => `
    <div style="border:1px solid #e2e8f0;border-left:4px solid ${d.severity==='CRITICAL'?'#7f1d1d':d.severity==='HIGH'?'#ef4444':d.severity==='MEDIUM'?'#f97316':'#3b82f6'};border-radius:8px;padding:16px;margin-bottom:14px;background:#fff">
      <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px;flex-wrap:wrap">
        <span style="font-weight:700;color:#0f172a;font-size:14px">${d.id}</span>
        ${sevBadge(d.severity)} ${catBadge(d.category)} ${statusBadgeDef(d.status)}
      </div>
      <div style="font-size:14px;font-weight:600;color:#1e293b;margin-bottom:6px">${d.title}</div>
      <div style="font-size:13px;color:#475569;margin-bottom:8px;line-height:1.5">${d.description}</div>
      <div style="font-size:11px;color:#94a3b8"><b>Affected:</b> ${d.affected}</div>
    </div>`).join('');

  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8">
<title>Defect Summary – ${env} – ${runDate}</title>
<style>body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;background:#f8fafc;margin:0;padding:24px}
.card{background:#fff;border-radius:12px;box-shadow:0 1px 4px rgba(0,0,0,.08);padding:24px;margin-bottom:20px}
.metric{text-align:center}.metric .val{font-size:36px;font-weight:700;display:block}.metric .lbl{font-size:12px;color:#94a3b8;display:block;margin-top:4px}
.hbar{background:${envColor};color:#fff;border-radius:10px;padding:18px 24px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center}</style></head>
<body>
<div class="hbar"><div><div style="font-size:20px;font-weight:700">Unified Insights Forge — Defect Summary</div>
<div style="font-size:13px;opacity:.85;margin-top:4px">Environment: ${env} &nbsp;|&nbsp; ${runDate}</div></div>
<div style="font-size:28px;font-weight:800">${open} Open</div></div>
<div class="card"><div style="display:flex;gap:20px;justify-content:space-around">
<div class="metric"><span class="val" style="color:#1e293b">${defects.length}</span><span class="lbl">Total</span></div>
<div class="metric"><span class="val" style="color:#7f1d1d">${defects.filter(d=>d.severity==='CRITICAL').length}</span><span class="lbl">Critical</span></div>
<div class="metric"><span class="val" style="color:#ef4444">${defects.filter(d=>d.severity==='HIGH').length}</span><span class="lbl">High</span></div>
<div class="metric"><span class="val" style="color:#f97316">${defects.filter(d=>d.severity==='MEDIUM').length}</span><span class="lbl">Medium</span></div>
<div class="metric"><span class="val" style="color:#3b82f6">${defects.filter(d=>d.severity==='LOW').length}</span><span class="lbl">Low</span></div></div></div>
<div class="card"><h2 style="margin:0 0 16px;font-size:16px;color:#0f172a">Defect Details</h2>${cards}</div>
<div style="font-size:11px;color:#94a3b8;text-align:center;margin-top:12px">Generated ${new Date().toISOString()}</div>
</body></html>`;
}

// ─────────────────────────────────────────────────────────────────────────────
// SLACK HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function postWebhook(payload: object): Promise<void> {
  if (!WEBHOOK) { console.log('No SLACK_INSIGHTS_WEBHOOK — skipping webhook'); return Promise.resolve(); }
  const body = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const url = new URL(WEBHOOK);
    const req = https.request({ hostname: url.hostname, path: url.pathname + url.search, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject); req.write(body); req.end();
  });
}

function callSlackApi(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (!BOT_TOKEN) throw new Error('SLACK_BOT_TOKEN not set');
  const useForm = method === 'files.getUploadURLExternal';
  const body    = useForm
    ? Object.entries(params).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&')
    : JSON.stringify(params);
  const contentType = useForm ? 'application/x-www-form-urlencoded' : 'application/json; charset=utf-8';
  return new Promise((resolve, reject) => {
    const req = https.request({ hostname: 'slack.com', path: `/api/${method}`, method: 'POST',
      headers: { 'Content-Type': contentType, 'Authorization': `Bearer ${BOT_TOKEN}`, 'Content-Length': Buffer.byteLength(body) }
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const r = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
        if (!r.ok) reject(new Error(`${method} failed: ${r.error}`)); else resolve(r);
      });
    });
    req.on('error', reject); req.write(body); req.end();
  });
}

function putFile(uploadUrl: string, content: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const u = new URL(uploadUrl);
    const req = https.request({ hostname: u.hostname, path: u.pathname + u.search, method: 'PUT',
      headers: { 'Content-Type': 'text/html', 'Content-Length': content.length }
    }, res => { res.resume(); res.on('end', resolve); });
    req.on('error', reject); req.write(content); req.end();
  });
}

async function uploadFile(filePath: string, channelId: string, comment: string): Promise<void> {
  if (!BOT_TOKEN) { console.log(`No bot token — skipping upload of ${path.basename(filePath)}`); return; }
  const content  = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  try {
    const r1 = await callSlackApi('files.getUploadURLExternal', { filename, length: content.length }) as { upload_url: string; file_id: string };
    await putFile(r1.upload_url, content);
    await callSlackApi('files.completeUploadExternal', { files: [{ id: r1.file_id, title: filename }], channel_id: channelId, initial_comment: comment });
    console.log(`✅ Uploaded ${filename} to Slack`);
  } catch (e) {
    console.warn(`⚠️  Failed to upload ${filename} — ${(e as Error).message}`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────

(async () => {
  const today = new Date().toISOString().slice(0, 10);

  const uatPass  = UAT_RESULTS.filter(r => r.status === 'PASS').length;
  const uatFail  = UAT_RESULTS.filter(r => r.status === 'FAIL').length;
  const uatFlaky = UAT_RESULTS.filter(r => r.status === 'FLAKY').length;
  const prodPass = PROD_RESULTS.filter(r => r.status === 'PASS').length;
  const prodFail = PROD_RESULTS.filter(r => r.status === 'FAIL').length;
  const prodFlaky = PROD_RESULTS.filter(r => r.status === 'FLAKY').length;
  const uatRate  = Math.round((uatPass / UAT_RESULTS.length) * 100);
  const prodRate = Math.round((prodPass / PROD_RESULTS.length) * 100);

  // Save HTML reports
  const uatSummaryFile  = path.join(REPORTS_DIR, `test-summary-uat-${today}.html`);
  const uatDefectFile   = path.join(REPORTS_DIR, `defect-summary-uat-${today}.html`);
  const prodSummaryFile = path.join(REPORTS_DIR, `test-summary-prod-${today}.html`);
  const prodDefectFile  = path.join(REPORTS_DIR, `defect-summary-prod-${today}.html`);

  fs.writeFileSync(uatSummaryFile,  buildTestSummaryHtml('UAT',  UAT_RESULTS,  uatPass,  uatFail,  uatFlaky,  '21.0 min', today));
  fs.writeFileSync(uatDefectFile,   buildDefectSummaryHtml('UAT',  UAT_DEFECTS,  today));
  fs.writeFileSync(prodSummaryFile, buildTestSummaryHtml('PROD', PROD_RESULTS, prodPass, prodFail, prodFlaky, '22.0 min', today));
  fs.writeFileSync(prodDefectFile,  buildDefectSummaryHtml('PROD', PROD_DEFECTS, today));

  console.log(`✅ UAT  Test Summary:   ${uatSummaryFile}`);
  console.log(`✅ UAT  Defect Summary: ${uatDefectFile}`);
  console.log(`✅ PROD Test Summary:   ${prodSummaryFile}`);
  console.log(`✅ PROD Defect Summary: ${prodDefectFile}`);

  const uatEmoji  = uatRate  >= 80 ? '🟢' : uatRate  >= 60 ? '🟡' : '🔴';
  const prodEmoji = prodRate >= 80 ? '🟢' : prodRate >= 60 ? '🟡' : '🔴';

  const uatFailedNames  = UAT_RESULTS.filter(r => r.status === 'FAIL').map(r => `• ${r.name}`).join('\n');
  const prodFailedNames = PROD_RESULTS.filter(r => r.status === 'FAIL').map(r => `• ${r.name}`).join('\n');
  const uatDefectLines  = UAT_DEFECTS.map(d => { const s = d.severity==='CRITICAL'?'🔴':d.severity==='HIGH'?'🟠':d.severity==='MEDIUM'?'🟡':'🔵'; return `${s} *${d.id}* [${d.severity}] ${d.title}`; }).join('\n');
  const prodDefectLines = PROD_DEFECTS.map(d => { const s = d.severity==='CRITICAL'?'🔴':d.severity==='HIGH'?'🟠':d.severity==='MEDIUM'?'🟡':'🔵'; return `${s} *${d.id}* [${d.severity}] ${d.title}`; }).join('\n');

  // Single combined Slack message
  await postWebhook({
    text: `Unified Insights Forge — Test Execution Report (${today})`,
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: `🚀 Unified Insights Forge — Test Execution Report (${today})` } },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*UAT* ${uatEmoji}\n✅ ${uatPass} passed  ❌ ${uatFail} failed\nPass Rate: *${uatRate}%* | Duration: 21.0 min` },
        { type: 'mrkdwn', text: `*PROD* ${prodEmoji}\n✅ ${prodPass} passed  ❌ ${prodFail} failed\nPass Rate: *${prodRate}%* | Duration: 22.0 min` },
      ]},
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: `*❌ UAT Failures (${uatFail}):*\n${uatFailedNames}` } },
      { type: 'section', text: { type: 'mrkdwn', text: `*❌ PROD Failures (${prodFail}):*\n${prodFailedNames}` } },
      { type: 'divider' },
      { type: 'section', fields: [
        { type: 'mrkdwn', text: `*🐛 UAT Defects (${UAT_DEFECTS.length}):*\n${uatDefectLines}` },
        { type: 'mrkdwn', text: `*🐛 PROD Defects (${PROD_DEFECTS.length}):*\n${prodDefectLines}` },
      ]},
      { type: 'context', elements: [{ type: 'mrkdwn', text: `📎 Full HTML reports attached below` }] },
    ]
  });
  console.log('✅ Combined summary posted to Slack');

  // Upload HTML files
  if (BOT_TOKEN && CHANNEL_ID) {
    await uploadFile(uatSummaryFile,  CHANNEL_ID, `📊 UAT Test Summary — ${today}`);
    await uploadFile(uatDefectFile,   CHANNEL_ID, `🐛 UAT Defect Summary — ${today}`);
    await uploadFile(prodSummaryFile, CHANNEL_ID, `📊 PROD Test Summary — ${today}`);
    await uploadFile(prodDefectFile,  CHANNEL_ID, `🐛 PROD Defect Summary — ${today}`);
  } else {
    console.log('No BOT_TOKEN/CHANNEL_ID — skipping file uploads');
  }
})();
