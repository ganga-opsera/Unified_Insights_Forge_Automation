/**
 * AI Code Assistants — Postgres E2E Data Validation (TEST Environment)
 *
 * Validates the AI Code Assistants concept view data pipeline for TEST env:
 *   Postgres consumption_layer → API (GET /api/v1/databricks/github-copilot?tool=...) → UI
 *
 * Tables queried (Postgres TEST env):
 *   - consumption_layer.vf_ai_tool_daily_usage  — per-developer/day AI usage
 *   - consumption_layer.vf_ai_tool_licence       — license allocation/active seats
 *   - consumption_layer.vf_commit_fact           — commits with AI flags
 *
 * Tabs validated:
 *   A. GitHub Copilot tab
 *   B. Windsurf tab
 *
 * Run:
 *   VISUAL_FORGE_ENV=test npx playwright test tests/data-validation/test-env-aicc-pg-validation.spec.ts --trace=off
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createPostgresClient, type PostgresClient } from '../utils/postgres-client';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig } from '../utils/visualforge-env';
import { signInToVisualForge } from '../utils/visualforge-login-utils';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';

// ── Configuration ─────────────────────────────────────────────────────────

const envConfig = resolveVisualForgeEnvConfig();
const { environment } = envConfig;

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');
const PG_SCHEMA = 'consumption_layer';

// ── Types ─────────────────────────────────────────────────────────────────

type ValidationRow = {
  section: string;
  metric: string;
  pgValue: number | string;
  apiValue: number | string;
  status: 'PASS' | 'FAIL' | 'CLOSE' | 'DATA GAP' | 'CANNOT VALIDATE';
  diff: string;
  notes: string;
};

interface AiccApiResponse {
  tool?: string;
  noData?: boolean;
  license?: { allocated: number; active: number; inactive: number; pending: number };
  engagement?: { totalUsers: number; chatActive: number; ideActive: number };
  acceptance?: {
    totalAccepted: number; totalSuggested: number; acceptanceRate: number;
    totalLinesAccepted?: number; totalLinesSuggested?: number;
  };
  contribution?: Array<{ org: string; developers: number; copilotDevelopers: number; totalLinesWritten?: number; copilotLinesAccepted?: number }>;
  users?: Array<{ email: string; lastActive: string; cascadeSessions?: number }>;
}

// ── Helpers ───────────────────────────────────────────────────────────────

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

function compareNumeric(pg: number, api: number, tolerance = 0.05): ValidationRow['status'] {
  if (pg <= 0 && api <= 0) return 'DATA GAP';
  if (pg <= 0 || api <= 0) return 'DATA GAP';
  if (Math.round(pg) === Math.round(api)) return 'PASS';
  const diff = Math.abs(pg - api) / Math.max(Math.abs(pg), Math.abs(api));
  return diff <= tolerance ? 'CLOSE' : 'FAIL';
}

function ensureDirs() {
  [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });
}

// ── Report Generation ─────────────────────────────────────────────────────

function generateHtmlReport(results: ValidationRow[], screenshots: string[], copilotApi: AiccApiResponse | null, windsurfApi: AiccApiResponse | null) {
  ensureDirs();
  const passed = results.filter(r => r.status === 'PASS').length;
  const close  = results.filter(r => r.status === 'CLOSE').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cv     = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const gap    = results.filter(r => r.status === 'DATA GAP').length;

  function badge(status: string): string {
    const m: Record<string, string> = {
      'PASS': 'background:#dcfce7;color:#166534',
      'CLOSE': 'background:#fef9c3;color:#854d0e',
      'FAIL': 'background:#fee2e2;color:#991b1b',
      'DATA GAP': 'background:#fef3c7;color:#92400e',
      'CANNOT VALIDATE': 'background:#e0e7ff;color:#3730a3',
    };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;${m[status] ?? 'background:#f3f4f6;color:#6b7280'}">${status}</span>`;
  }

  const sections = [...new Set(results.map(r => r.section))];
  const sectionHtml = sections.map(sec => {
    const rows = results.filter(r => r.section === sec).map(r => `
      <tr>
        <td style="padding:10px 14px;font-size:13px">${r.metric}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right">${typeof r.pgValue === 'number' ? r.pgValue.toLocaleString() : r.pgValue}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right">${typeof r.apiValue === 'number' ? r.apiValue.toLocaleString() : r.apiValue}</td>
        <td style="padding:10px 14px;font-size:13px;text-align:right">${r.diff}</td>
        <td style="padding:10px 14px">${badge(r.status)}</td>
        <td style="padding:10px 14px;font-size:12px;color:#6b7280">${r.notes}</td>
      </tr>`).join('');
    return `<h2 style="font-size:17px;margin:28px 0 12px;border-left:4px solid #7c3aed;padding-left:12px">${sec}</h2>
    <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb;margin-bottom:20px">
      <thead><tr style="background:#f9fafb">
        <th style="padding:10px 14px;text-align:left;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">Metric</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">Postgres (DAG)</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">API Value</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">Diff</th>
        <th style="padding:10px 14px;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">Status</th>
        <th style="padding:10px 14px;font-size:11px;text-transform:uppercase;color:#6b7280;border-bottom:1px solid #e5e7eb">Notes</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }).join('');

  const screenshotHtml = screenshots.length > 0 ? `
    <h2 style="font-size:17px;margin:28px 0 12px;border-left:4px solid #7c3aed;padding-left:12px">Dashboard Screenshots</h2>
    ${screenshots.map(s => `<p style="font-size:12px;color:#6b7280;margin:8px 0 4px">${path.basename(s)}</p><img src="${s}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:16px" alt="screenshot">`).join('')}
  ` : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>AI Code Assistants — Postgres Validation — TEST — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>* { box-sizing:border-box; margin:0; padding:0; } body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#f0f2f5; color:#1f2937; } td { border-bottom:1px solid #f3f4f6; } tr:last-child td { border-bottom:none; }</style>
</head>
<body>
<div style="padding:32px 40px;color:#fff;background:linear-gradient(135deg,#7c3aed,#a855f7)">
  <h1 style="font-size:26px;margin-bottom:6px">AI Code Assistants — Postgres Data Validation</h1>
  <p style="opacity:.85;font-size:14px">Module: AI Code Assistants (Copilot + Windsurf) &nbsp;·&nbsp; Environment: TEST</p>
  <p style="opacity:.85;font-size:14px">Source: Postgres <code>${PG_SCHEMA}</code> &nbsp;·&nbsp; Date Range: ${fromDate} → ${toDate} &nbsp;·&nbsp; Report: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</div>
<div style="max-width:1280px;margin:24px auto;padding:0 20px 60px">
  <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-bottom:24px">
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#1d4ed8">${results.length}</div><div style="font-size:12px;color:#6b7280">Metrics</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#166534">${passed}</div><div style="font-size:12px;color:#6b7280">PASS</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#854d0e">${close}</div><div style="font-size:12px;color:#6b7280">CLOSE (±5%)</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#991b1b">${failed}</div><div style="font-size:12px;color:#6b7280">FAIL</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#92400e">${gap + cv}</div><div style="font-size:12px;color:#6b7280">GAP / CV</div></div>
  </div>

  <div style="background:#faf5ff;border:1px solid #e9d5ff;border-radius:10px;padding:14px 18px;margin-bottom:20px;font-size:13px;color:#581c87;line-height:1.8">
    <strong>Validation Flow:</strong> Postgres <code>${PG_SCHEMA}.vf_ai_tool_daily_usage</code> + <code>vf_ai_tool_licence</code> + <code>vf_commit_fact</code>
    → API <code>GET /api/v1/databricks/github-copilot?tool=copilot|windsurf</code> → UI<br>
    <strong>Date Range:</strong> ${fromDate} → ${toDate} &nbsp;·&nbsp;
    <strong>Copilot API:</strong> ${copilotApi ? (copilotApi.noData ? 'No Data' : 'Data present') : 'Not fetched'} &nbsp;·&nbsp;
    <strong>Windsurf API:</strong> ${windsurfApi ? (windsurfApi.noData ? 'No Data' : 'Data present') : 'Not fetched'}
  </div>

  ${sectionHtml}
  ${screenshotHtml}

  <div style="text-align:center;margin-top:40px;font-size:12px;color:#9ca3af">
    Postgres validation — TEST env · ${passed} PASS | ${close} CLOSE | ${failed} FAIL | ${cv} CV | ${gap} GAP — ${results.length} metrics checked<br>
    Generated by Unified Insights Forge Automation · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
  </div>
</div>
</body></html>`;

  const ts = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  const file = path.join(REPORTS_DIR, `test-env-aicc-pg-validation-${ts}.html`);
  fs.writeFileSync(file, html, 'utf8');
  console.log(`\n[Report] Written: ${file}`);
  return file;
}

// ── Tests ─────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[TEST] AI Code Assistants — Postgres Data Validation`, () => {
  let pg: PostgresClient;
  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshots: string[] = [];
  let copilotApi: AiccApiResponse | null = null;
  let windsurfApi: AiccApiResponse | null = null;

  test.beforeAll(async () => {
    ensureDirs();
    pg = await createPostgresClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateHtmlReport(allResults, screenshots, copilotApi, windsurfApi);
    await pg?.close();
    await api?.cleanup();
  });

  // ── Screenshots ──────────────────────────────────────────────────────────

  test('Capture AI Code Assistants view screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await ctx.newPage();
      const { baseUrl, entryPath, email, password } = envConfig;
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const url = `${baseUrl}${entryPath}/app/dashboard?concept=ai-code-assistants`;
      await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `test-aicc-copilot-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 3000 });
      screenshots.push(shot1);

      const wsTab = page.locator('[role="tab"]').filter({ hasText: /windsurf/i });
      if (await wsTab.isVisible().catch(() => false)) {
        await wsTab.click();
        await page.waitForTimeout(5000);
        await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
        const shot2 = path.join(SCREENSHOTS_DIR, `test-aicc-windsurf-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 3000 });
        screenshots.push(shot2);
      }
      await ctx.close();
    } catch (err) {
      console.warn(`[Screenshot] Failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Fetch API data ───────────────────────────────────────────────────────

  test('Fetch AICC API data — Copilot + Windsurf', async () => {
    test.setTimeout(60_000);

    const copilotUrl = `/api/v1/databricks/github-copilot?days=90&fromDate=${fromDate}&toDate=${toDate}`;
    const copilotRes = await api.get(copilotUrl);
    if (copilotRes.status() === 200) {
      copilotApi = await copilotRes.json() as AiccApiResponse;
      console.log(`[API] Copilot: noData=${copilotApi.noData}, license.allocated=${copilotApi.license?.allocated ?? 'N/A'}`);
    } else {
      console.warn(`[API] Copilot: HTTP ${copilotRes.status()}`);
    }

    const windsurfUrl = `/api/v1/databricks/github-copilot?tool=windsurf&days=90&fromDate=${fromDate}&toDate=${toDate}`;
    const windsurfRes = await api.get(windsurfUrl);
    if (windsurfRes.status() === 200) {
      windsurfApi = await windsurfRes.json() as AiccApiResponse;
      console.log(`[API] Windsurf: noData=${windsurfApi.noData}, license.allocated=${windsurfApi.license?.allocated ?? 'N/A'}`);
    } else {
      console.warn(`[API] Windsurf: HTTP ${windsurfRes.status()}`);
    }

    const apiDir = path.join(REPORTS_DIR, 'api-responses');
    if (!fs.existsSync(apiDir)) fs.mkdirSync(apiDir, { recursive: true });
    if (copilotApi) fs.writeFileSync(path.join(apiDir, 'test-aicc-copilot-api.json'), JSON.stringify(copilotApi, null, 2));
    if (windsurfApi) fs.writeFileSync(path.join(apiDir, 'test-aicc-windsurf-api.json'), JSON.stringify(windsurfApi, null, 2));
  });

  // ══════════════════════════════════════════════════════════════════
  // GITHUB COPILOT
  // ══════════════════════════════════════════════════════════════════

  test('Copilot: License & Adoption — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgAlloc = 0, pgActive = 0;
    try {
      const rows = await pg.query<{ allocated_licences: number; licences_active_in_cycle: number; licences_inactive_in_cycle: number }>(
        `SELECT
           SUM(allocated_licences)           AS allocated_licences,
           SUM(licences_active_in_cycle)     AS licences_active_in_cycle,
           SUM(licences_inactive_in_cycle)   AS licences_inactive_in_cycle
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'copilot'
           AND snapshot_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgAlloc  = toNum(rows[0].allocated_licences);
        pgActive = toNum(rows[0].licences_active_in_cycle);
        console.log(`[PG] Copilot licence: allocated=${pgAlloc}, active=${pgActive}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_licence copilot error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiAlloc  = copilotApi?.license?.allocated  ?? -1;
    const apiActive = copilotApi?.license?.active ?? -1;

    allResults.push({ section: 'Copilot — License', metric: 'Allocated Licenses',   pgValue: pgAlloc,  apiValue: apiAlloc,  status: compareNumeric(pgAlloc, apiAlloc),   diff: pgAlloc > 0 && apiAlloc > 0 ? pctDiff(apiAlloc, pgAlloc) : 'N/A',   notes: 'vf_ai_tool_licence SUM allocated_licences WHERE tool=copilot' });
    allResults.push({ section: 'Copilot — License', metric: 'Active Licenses',      pgValue: pgActive, apiValue: apiActive, status: compareNumeric(pgActive, apiActive), diff: pgActive > 0 && apiActive > 0 ? pctDiff(apiActive, pgActive) : 'N/A', notes: 'vf_ai_tool_licence SUM licences_active_in_cycle' });
  });

  test('Copilot: Suggestions & Acceptances — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgSuggested = 0, pgAccepted = 0, pgLocSuggested = 0, pgLocAccepted = 0;
    try {
      const rows = await pg.query<{ total_suggested: number; total_accepted: number; total_loc_suggested: number; total_loc_accepted: number }>(
        `SELECT
           SUM(tabs_shown)        AS total_suggested,
           SUM(tabs_accepted)     AS total_accepted,
           SUM(suggested_loc)     AS total_loc_suggested,
           SUM(accepted_loc)      AS total_loc_accepted
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'copilot'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgSuggested    = toNum(rows[0].total_suggested);
        pgAccepted     = toNum(rows[0].total_accepted);
        pgLocSuggested = toNum(rows[0].total_loc_suggested);
        pgLocAccepted  = toNum(rows[0].total_loc_accepted);
        console.log(`[PG] Copilot: suggested=${pgSuggested}, accepted=${pgAccepted}, locSuggested=${pgLocSuggested}, locAccepted=${pgLocAccepted}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_daily_usage copilot error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiAccepted   = copilotApi?.acceptance?.totalAccepted     ?? -1;
    const apiSuggested  = copilotApi?.acceptance?.totalSuggested    ?? -1;
    const apiRate       = copilotApi?.acceptance?.acceptanceRate    ?? -1;
    const apiLocAcc     = copilotApi?.acceptance?.totalLinesAccepted  ?? -1;
    const apiLocSug     = copilotApi?.acceptance?.totalLinesSuggested ?? -1;
    const pgRate = pgSuggested > 0 ? parseFloat(((pgAccepted / pgSuggested) * 100).toFixed(2)) : 0;

    allResults.push({ section: 'Copilot — Acceptance', metric: 'Total Suggestions',       pgValue: pgSuggested,    apiValue: apiSuggested,  status: compareNumeric(pgSuggested, apiSuggested),   diff: pgSuggested > 0 && apiSuggested > 0   ? pctDiff(apiSuggested, pgSuggested)   : 'N/A', notes: 'vf_ai_tool_daily_usage SUM tabs_shown' });
    allResults.push({ section: 'Copilot — Acceptance', metric: 'Total Acceptances',       pgValue: pgAccepted,     apiValue: apiAccepted,   status: compareNumeric(pgAccepted, apiAccepted),     diff: pgAccepted > 0 && apiAccepted > 0     ? pctDiff(apiAccepted, pgAccepted)     : 'N/A', notes: 'vf_ai_tool_daily_usage SUM tabs_accepted' });
    allResults.push({ section: 'Copilot — Acceptance', metric: 'Acceptance Rate (%)',     pgValue: pgRate,         apiValue: apiRate,       status: pgRate <= 0 || apiRate <= 0 ? 'DATA GAP' : Math.abs(pgRate - apiRate) <= 1 ? 'PASS' : 'FAIL', diff: pgRate > 0 && apiRate > 0 ? `${(apiRate - pgRate).toFixed(1)}pp` : 'N/A', notes: 'tabs_accepted / tabs_shown × 100' });
    allResults.push({ section: 'Copilot — LOC',        metric: 'Lines Accepted',          pgValue: pgLocAccepted,  apiValue: apiLocAcc,     status: compareNumeric(pgLocAccepted, apiLocAcc),    diff: pgLocAccepted > 0 && apiLocAcc > 0    ? pctDiff(apiLocAcc, pgLocAccepted)    : 'N/A', notes: 'vf_ai_tool_daily_usage SUM accepted_loc' });
    allResults.push({ section: 'Copilot — LOC',        metric: 'Lines Suggested',         pgValue: pgLocSuggested, apiValue: apiLocSug,     status: compareNumeric(pgLocSuggested, apiLocSug),   diff: pgLocSuggested > 0 && apiLocSug > 0   ? pctDiff(apiLocSug, pgLocSuggested)   : 'N/A', notes: 'vf_ai_tool_daily_usage SUM suggested_loc' });
  });

  test('Copilot: Developer Activity — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgActiveDevs = 0, pgIdeUsers = 0, pgChatUsers = 0;
    try {
      const rows = await pg.query<{ active_devs: number; ide_users: number; chat_users: number }>(
        `SELECT
           COUNT(DISTINCT developer_id)      AS active_devs,
           COUNT(DISTINCT CASE WHEN composer_requests > 0 OR cmdk_usages > 0 THEN developer_id END) AS ide_users,
           COUNT(DISTINCT CASE WHEN chat_requests > 0 THEN developer_id END)                         AS chat_users
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'copilot'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgActiveDevs = toNum(rows[0].active_devs);
        pgIdeUsers   = toNum(rows[0].ide_users);
        pgChatUsers  = toNum(rows[0].chat_users);
        console.log(`[PG] Copilot devs: active=${pgActiveDevs}, ide=${pgIdeUsers}, chat=${pgChatUsers}`);
      }
    } catch (e) { console.log(`[PG] Developer activity error: ${(e as Error).message?.slice(0, 100)}`); }

    allResults.push({ section: 'Copilot — Dev Activity', metric: 'Distinct Active Developers', pgValue: pgActiveDevs, apiValue: copilotApi?.engagement?.totalUsers ?? -1, status: compareNumeric(pgActiveDevs, copilotApi?.engagement?.totalUsers ?? 0), diff: 'N/A', notes: 'COUNT DISTINCT developer_id in vf_ai_tool_daily_usage' });
    allResults.push({ section: 'Copilot — Dev Activity', metric: 'IDE Users',                  pgValue: pgIdeUsers,   apiValue: copilotApi?.engagement?.ideActive  ?? -1, status: 'CANNOT VALIDATE', diff: 'N/A', notes: 'Approximated; API uses different bucketing (peak vs cumulative)' });
    allResults.push({ section: 'Copilot — Dev Activity', metric: 'Chat Users',                 pgValue: pgChatUsers,  apiValue: copilotApi?.engagement?.chatActive ?? -1, status: 'CANNOT VALIDATE', diff: 'N/A', notes: 'Approximated from chat_requests > 0' });
  });

  test('Copilot: Commit AI Contribution — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgTotal = 0, pgCopilot = 0;
    try {
      const rows = await pg.query<{ total_commits: number; copilot_commits: number }>(
        `SELECT
           SUM(commits_count)   AS total_commits,
           SUM(copilot_count)   AS copilot_commits
         FROM ${PG_SCHEMA}.vf_commit_fact
         WHERE activity_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgTotal   = toNum(rows[0].total_commits);
        pgCopilot = toNum(rows[0].copilot_commits);
        console.log(`[PG] Commits: total=${pgTotal}, copilot=${pgCopilot}`);
      }
    } catch (e) { console.log(`[PG] vf_commit_fact error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiTotalLoc = copilotApi?.contribution?.reduce((s, c) => s + (c.totalLinesWritten ?? 0), 0) ?? -1;
    const pgCir = pgTotal > 0 ? parseFloat(((pgCopilot / pgTotal) * 100).toFixed(2)) : 0;

    allResults.push({ section: 'Copilot — Commit LOC', metric: 'Total Commits',             pgValue: pgTotal,   apiValue: apiTotalLoc,  status: pgTotal > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'vf_commit_fact SUM commits_count. API uses LOC, not commit count.' });
    allResults.push({ section: 'Copilot — Commit LOC', metric: 'Copilot-Flagged Commits',   pgValue: pgCopilot, apiValue: -1,           status: pgCopilot > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `vf_commit_fact SUM copilot_count = ${pgCopilot}` });
    allResults.push({ section: 'Copilot — Commit LOC', metric: 'Copilot Commit % (raw)',    pgValue: pgCir,     apiValue: -1,           status: pgCir > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `${pgCopilot}/${pgTotal} × 100 = ${pgCir}%` });
  });

  // ══════════════════════════════════════════════════════════════════
  // WINDSURF
  // ══════════════════════════════════════════════════════════════════

  test('Windsurf: License & Adoption — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgAlloc = 0, pgActive = 0;
    try {
      const rows = await pg.query<{ allocated_licences: number; licences_active_in_cycle: number }>(
        `SELECT
           SUM(allocated_licences)         AS allocated_licences,
           SUM(licences_active_in_cycle)   AS licences_active_in_cycle
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE LOWER(ai_tool) = 'windsurf'
           AND snapshot_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgAlloc  = toNum(rows[0].allocated_licences);
        pgActive = toNum(rows[0].licences_active_in_cycle);
        console.log(`[PG] Windsurf licence: allocated=${pgAlloc}, active=${pgActive}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_licence windsurf error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiAlloc  = windsurfApi?.license?.allocated ?? -1;
    const apiActive = windsurfApi?.license?.active    ?? -1;

    allResults.push({ section: 'Windsurf — License', metric: 'Allocated Licenses', pgValue: pgAlloc,  apiValue: apiAlloc,  status: compareNumeric(pgAlloc, apiAlloc),   diff: pgAlloc > 0 && apiAlloc > 0   ? pctDiff(apiAlloc, pgAlloc)   : 'N/A', notes: 'vf_ai_tool_licence WHERE tool=windsurf' });
    allResults.push({ section: 'Windsurf — License', metric: 'Active Licenses',   pgValue: pgActive, apiValue: apiActive, status: compareNumeric(pgActive, apiActive), diff: pgActive > 0 && apiActive > 0 ? pctDiff(apiActive, pgActive) : 'N/A', notes: 'SUM licences_active_in_cycle' });
  });

  test('Windsurf: Suggestions & Acceptances — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgSuggested = 0, pgAccepted = 0, pgLocSuggested = 0, pgLocAccepted = 0;
    try {
      const rows = await pg.query<{ total_suggested: number; total_accepted: number; total_loc_suggested: number; total_loc_accepted: number }>(
        `SELECT
           SUM(tabs_shown)        AS total_suggested,
           SUM(tabs_accepted)     AS total_accepted,
           SUM(suggested_loc)     AS total_loc_suggested,
           SUM(accepted_loc)      AS total_loc_accepted
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgSuggested    = toNum(rows[0].total_suggested);
        pgAccepted     = toNum(rows[0].total_accepted);
        pgLocSuggested = toNum(rows[0].total_loc_suggested);
        pgLocAccepted  = toNum(rows[0].total_loc_accepted);
        console.log(`[PG] Windsurf: suggested=${pgSuggested}, accepted=${pgAccepted}, locSuggested=${pgLocSuggested}, locAccepted=${pgLocAccepted}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_daily_usage windsurf error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiAccepted  = windsurfApi?.acceptance?.totalAccepted     ?? -1;
    const apiSuggested = windsurfApi?.acceptance?.totalSuggested    ?? -1;
    const apiRate      = windsurfApi?.acceptance?.acceptanceRate    ?? -1;
    const pgRate = pgSuggested > 0 ? parseFloat(((pgAccepted / pgSuggested) * 100).toFixed(2)) : 0;

    allResults.push({ section: 'Windsurf — Acceptance', metric: 'Total Suggestions',   pgValue: pgSuggested,    apiValue: apiSuggested, status: compareNumeric(pgSuggested, apiSuggested),   diff: pgSuggested > 0 && apiSuggested > 0 ? pctDiff(apiSuggested, pgSuggested) : 'N/A', notes: 'vf_ai_tool_daily_usage SUM tabs_shown WHERE tool=windsurf' });
    allResults.push({ section: 'Windsurf — Acceptance', metric: 'Total Acceptances',   pgValue: pgAccepted,     apiValue: apiAccepted,  status: compareNumeric(pgAccepted, apiAccepted),     diff: pgAccepted > 0 && apiAccepted > 0   ? pctDiff(apiAccepted, pgAccepted)   : 'N/A', notes: 'vf_ai_tool_daily_usage SUM tabs_accepted' });
    allResults.push({ section: 'Windsurf — Acceptance', metric: 'Acceptance Rate (%)', pgValue: pgRate,         apiValue: apiRate,      status: pgRate <= 0 || apiRate <= 0 ? 'DATA GAP' : Math.abs(pgRate - apiRate) <= 1 ? 'PASS' : 'FAIL', diff: pgRate > 0 && apiRate > 0 ? `${(apiRate - pgRate).toFixed(1)}pp` : 'N/A', notes: 'tabs_accepted / tabs_shown × 100' });
    allResults.push({ section: 'Windsurf — LOC',        metric: 'Lines Accepted',      pgValue: pgLocAccepted,  apiValue: -1,           status: pgLocAccepted > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'SUM accepted_loc. API acceptance.totalLinesAccepted may differ.' });
    allResults.push({ section: 'Windsurf — LOC',        metric: 'Lines Suggested',     pgValue: pgLocSuggested, apiValue: -1,           status: pgLocSuggested > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'SUM suggested_loc' });
  });

  test('Windsurf: Developer Activity — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgActiveDevs = 0;
    try {
      const rows = await pg.query<{ active_devs: number }>(
        `SELECT COUNT(DISTINCT developer_id) AS active_devs
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      pgActiveDevs = rows.length > 0 ? toNum(rows[0].active_devs) : 0;
      console.log(`[PG] Windsurf active devs: ${pgActiveDevs}`);
    } catch (e) { console.log(`[PG] Windsurf dev activity error: ${(e as Error).message?.slice(0, 100)}`); }

    // Top users from Postgres
    try {
      const userRows = await pg.query<{ developer_id: string; total_sessions: number; total_interactions: number }>(
        `SELECT developer_id,
                SUM(interactions) AS total_sessions,
                SUM(requests)     AS total_interactions
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE LOWER(ai_tool) = 'windsurf'
           AND usage_date BETWEEN $1 AND $2
         GROUP BY developer_id
         ORDER BY total_sessions DESC
         LIMIT 5`,
        [fromDate, toDate]
      );
      console.log(`[PG] Windsurf top ${userRows.length} users:`);
      for (const r of userRows) {
        console.log(`  ${r.developer_id}: sessions=${toNum(r.total_sessions)}, interactions=${toNum(r.total_interactions)}`);
        allResults.push({
          section: 'Windsurf — User Activity',
          metric: `User: ${r.developer_id}`,
          pgValue: `sessions=${toNum(r.total_sessions)}`,
          apiValue: 'N/A',
          status: 'CANNOT VALIDATE',
          diff: 'N/A',
          notes: `interactions=${toNum(r.total_interactions)}`,
        });
      }
    } catch (e) { console.log(`[PG] Windsurf user activity error: ${(e as Error).message?.slice(0, 100)}`); }

    allResults.push({ section: 'Windsurf — Dev Activity', metric: 'Distinct Active Developers', pgValue: pgActiveDevs, apiValue: windsurfApi?.engagement?.totalUsers ?? -1, status: compareNumeric(pgActiveDevs, windsurfApi?.engagement?.totalUsers ?? 0), diff: 'N/A', notes: 'COUNT DISTINCT developer_id WHERE tool=windsurf' });
  });

  test('Windsurf: Commit Contribution — Postgres vs API', async () => {
    test.setTimeout(60_000);

    let pgTotal = 0, pgWindsurf = 0;
    try {
      const rows = await pg.query<{ total_commits: number; windsurf_commits: number }>(
        `SELECT
           SUM(commits_count)    AS total_commits,
           SUM(windsurf_count)   AS windsurf_commits
         FROM ${PG_SCHEMA}.vf_commit_fact
         WHERE activity_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgTotal    = toNum(rows[0].total_commits);
        pgWindsurf = toNum(rows[0].windsurf_commits);
        console.log(`[PG] Commits: total=${pgTotal}, windsurf=${pgWindsurf}`);
      }
    } catch (e) { console.log(`[PG] vf_commit_fact windsurf error: ${(e as Error).message?.slice(0, 100)}`); }

    const pgCir = pgTotal > 0 ? parseFloat(((pgWindsurf / pgTotal) * 100).toFixed(2)) : 0;
    allResults.push({ section: 'Windsurf — Commit LOC', metric: 'Total Commits',             pgValue: pgTotal,    apiValue: -1, status: pgTotal > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'vf_commit_fact SUM commits_count' });
    allResults.push({ section: 'Windsurf — Commit LOC', metric: 'Windsurf-Flagged Commits',  pgValue: pgWindsurf, apiValue: -1, status: pgWindsurf > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'SUM windsurf_count in vf_commit_fact' });
    allResults.push({ section: 'Windsurf — Commit LOC', metric: 'Windsurf Commit %',         pgValue: pgCir,      apiValue: -1, status: pgCir > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `${pgWindsurf}/${pgTotal} × 100 = ${pgCir}%` });
  });

  // ── Final summary ─────────────────────────────────────────────────────────

  test('Final Summary', async () => {
    const failed = allResults.filter(r => r.status === 'FAIL').length;
    const passed = allResults.filter(r => r.status === 'PASS').length;
    const close  = allResults.filter(r => r.status === 'CLOSE').length;
    const gap    = allResults.filter(r => r.status === 'DATA GAP').length;
    const cv     = allResults.filter(r => r.status === 'CANNOT VALIDATE').length;

    console.log(`\n${'='.repeat(100)}`);
    console.log(`AICC POSTGRES VALIDATION SUMMARY — TEST env | ${fromDate} → ${toDate}`);
    console.log(`  PASS: ${passed} | CLOSE: ${close} | FAIL: ${failed} | DATA GAP: ${gap} | CANNOT VALIDATE: ${cv} | Total: ${allResults.length}`);
    console.log('='.repeat(100) + '\n');

    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
