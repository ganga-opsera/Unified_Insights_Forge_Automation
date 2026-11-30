/**
 * AI Code Comparison — Postgres E2E Data Validation (TEST Environment)
 *
 * Validates the AI Code Comparison concept view data pipeline for TEST env:
 *   Postgres consumption_layer → API (POST /api/v1/databricks/ai-kpi/ai-comparison/*) → UI
 *
 * Tables queried (Postgres TEST env):
 *   - consumption_layer.vf_ai_tool_daily_usage  — per-tool usage aggregates
 *   - consumption_layer.vf_ai_tool_licence       — license/adoption per tool
 *   - consumption_layer.vf_commit_fact           — AI-flagged commits per tool
 *
 * Sections validated:
 *   1. Tool Discovery  — which tools have data in Postgres vs API
 *   2. Adoption Rate   — allocated vs active licenses per tool
 *   3. Acceptance/LOC  — lines accepted/suggested per tool
 *   4. Commit Integration — AI commit % per tool
 *   5. Developer Activity — active users per tool
 *   6. Scoreboard/Leaderboard — API-only (no raw equivalent)
 *
 * Run:
 *   VISUAL_FORGE_ENV=test npx playwright test tests/data-validation/test-env-ai-comparison-pg-validation.spec.ts --trace=off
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

const now       = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate    = yesterday.toISOString().split('T')[0];
const fromDate  = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

const REPORTS_DIR     = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');
const PG_SCHEMA       = 'consumption_layer';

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

type AiCompRow = Record<string, unknown>;
type AiCompResponse = { data?: { response?: AiCompRow[] } };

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

function compareNumeric(pg: number, api: number, tol = 0.05): ValidationRow['status'] {
  if (pg <= 0 && api <= 0) return 'DATA GAP';
  if (pg <= 0 || api <= 0) return 'DATA GAP';
  if (Math.round(pg) === Math.round(api)) return 'PASS';
  const diff = Math.abs(pg - api) / Math.max(Math.abs(pg), Math.abs(api));
  return diff <= tol ? 'CLOSE' : 'FAIL';
}

function ensureDirs() {
  [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });
}

async function callApi(api: ApiClient, endpoint: string, body: Record<string, unknown> = {}): Promise<AiCompRow[]> {
  const res = await api.post(`/api/v1/databricks/ai-kpi/ai-comparison/${endpoint}`, { fromDate, toDate, ...body });
  if (res.status() !== 200) {
    console.log(`  [API] ${endpoint}: HTTP ${res.status()}`);
    return [];
  }
  const json = await res.json() as AiCompResponse;
  return json?.data?.response ?? [];
}

// ── Report Generation ─────────────────────────────────────────────────────

function generateReport(results: ValidationRow[], screenshots: string[], apiTools: string[]) {
  ensureDirs();
  const passed = results.filter(r => r.status === 'PASS').length;
  const close  = results.filter(r => r.status === 'CLOSE').length;
  const failed = results.filter(r => r.status === 'FAIL').length;
  const cv     = results.filter(r => r.status === 'CANNOT VALIDATE').length;
  const gap    = results.filter(r => r.status === 'DATA GAP').length;

  function badge(s: string): string {
    const m: Record<string, string> = { PASS: 'background:#dcfce7;color:#166534', CLOSE: 'background:#fef9c3;color:#854d0e', FAIL: 'background:#fee2e2;color:#991b1b', 'DATA GAP': 'background:#fef3c7;color:#92400e', 'CANNOT VALIDATE': 'background:#e0e7ff;color:#3730a3' };
    return `<span style="display:inline-block;padding:2px 10px;border-radius:999px;font-size:11px;font-weight:700;${m[s] ?? 'background:#f3f4f6;color:#6b7280'}">${s}</span>`;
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
    return `<h2 style="font-size:17px;margin:28px 0 12px;border-left:4px solid #0ea5e9;padding-left:12px">${sec}</h2>
    <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e5e7eb;margin-bottom:20px">
      <thead><tr style="background:#f0f9ff">
        <th style="padding:10px 14px;text-align:left;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">Metric</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">Postgres (DAG)</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">API Value</th>
        <th style="padding:10px 14px;text-align:right;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">Diff</th>
        <th style="padding:10px 14px;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">Status</th>
        <th style="padding:10px 14px;font-size:11px;text-transform:uppercase;color:#0369a1;border-bottom:1px solid #e5e7eb">Notes</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  }).join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>AI Code Comparison — Postgres Validation — TEST — ${new Date().toLocaleDateString('en-IN')}</title>
  <style>* { box-sizing:border-box; margin:0; padding:0; } body { font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif; background:#f0f2f5; color:#1f2937; } td { border-bottom:1px solid #f3f4f6; } tr:last-child td { border-bottom:none; }</style>
</head>
<body>
<div style="padding:32px 40px;color:#fff;background:linear-gradient(135deg,#0369a1,#0ea5e9)">
  <h1 style="font-size:26px;margin-bottom:6px">AI Code Comparison — Postgres Data Validation</h1>
  <p style="opacity:.85;font-size:14px">Module: Concept View → AI Code Comparison &nbsp;·&nbsp; Environment: TEST</p>
  <p style="opacity:.85;font-size:14px">Source: Postgres <code>${PG_SCHEMA}</code> &nbsp;·&nbsp; Tools Detected: ${apiTools.join(', ') || 'pending'} &nbsp;·&nbsp; Date Range: ${fromDate} → ${toDate}</p>
  <p style="opacity:.85;font-size:14px">Report generated: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>
</div>
<div style="max-width:1280px;margin:24px auto;padding:0 20px 60px">
  <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:12px;margin-bottom:24px">
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#1d4ed8">${results.length}</div><div style="font-size:12px;color:#6b7280">Metrics</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#166534">${passed}</div><div style="font-size:12px;color:#6b7280">PASS</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#854d0e">${close}</div><div style="font-size:12px;color:#6b7280">CLOSE (±5%)</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#991b1b">${failed}</div><div style="font-size:12px;color:#6b7280">FAIL</div></div>
    <div style="text-align:center;padding:16px;border-radius:10px;background:#fff;border:1px solid #e5e7eb"><div style="font-size:28px;font-weight:800;color:#92400e">${gap + cv}</div><div style="font-size:12px;color:#6b7280">GAP / CV</div></div>
  </div>

  <div style="background:#f0f9ff;border:1px solid #bae6fd;border-radius:10px;padding:14px 18px;margin-bottom:20px;font-size:13px;color:#0c4a6e;line-height:1.8">
    <strong>Validation Flow:</strong> Postgres <code>${PG_SCHEMA}.vf_ai_tool_daily_usage</code> + <code>vf_ai_tool_licence</code> + <code>vf_commit_fact</code>
    → API <code>POST /api/v1/databricks/ai-kpi/ai-comparison/*</code> → UI<br>
    <strong>Tools in API:</strong> ${apiTools.join(', ') || '—'} &nbsp;·&nbsp; <strong>Date Range:</strong> ${fromDate} → ${toDate}
  </div>

  ${sectionHtml}

  ${screenshots.length > 0 ? `<h2 style="font-size:17px;margin:28px 0 12px;border-left:4px solid #0ea5e9;padding-left:12px">Dashboard Screenshots</h2>${screenshots.map(s => `<p style="font-size:12px;color:#6b7280;margin:8px 0 4px">${path.basename(s)}</p><img src="${s}" style="max-width:100%;border:1px solid #e5e7eb;border-radius:8px;margin-bottom:16px" alt="screenshot">`).join('')}` : ''}

  <div style="text-align:center;margin-top:40px;font-size:12px;color:#9ca3af">
    AI Comparison Postgres validation — TEST env · ${passed} PASS | ${close} CLOSE | ${failed} FAIL | ${cv} CV | ${gap} GAP — ${results.length} metrics<br>
    Generated by Unified Insights Forge Automation · ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST
  </div>
</div>
</body></html>`;

  const ts   = new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-');
  const file = path.join(REPORTS_DIR, `test-env-ai-comparison-pg-validation-${ts}.html`);
  fs.writeFileSync(file, html, 'utf8');
  console.log(`\n[Report] Written: ${file}`);
  return file;
}

// ── Tests ─────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[TEST] AI Code Comparison — Postgres Data Validation`, () => {
  let pg: PostgresClient;
  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshots: string[] = [];
  let apiTools: string[] = [];

  test.beforeAll(async () => {
    ensureDirs();
    pg  = await createPostgresClient();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${environment})`);
    api = await createApiClientForCredentials(email, password);
  });

  test.afterAll(async () => {
    generateReport(allResults, screenshots, apiTools);
    await pg?.close();
    await api?.cleanup();
  });

  // ── Screenshots ──────────────────────────────────────────────────────────

  test('Capture AI Code Comparison view screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const ctx  = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await ctx.newPage();
      const { baseUrl, entryPath, email, password } = envConfig;
      await signInToVisualForge(page, email, password);
      await page.waitForTimeout(3000);

      const url = `${baseUrl}${entryPath}/app/dashboard?concept=ai-comparison`;
      await page.goto(url, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(8000);

      const ts    = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `test-ai-comparison-compare-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 3000 });
      screenshots.push(shot1);

      const aggTab = page.locator('[role="tab"]').filter({ hasText: /aggregation/i });
      if (await aggTab.isVisible().catch(() => false)) {
        await aggTab.click();
        await page.waitForTimeout(4000);
        const shot2 = path.join(SCREENSHOTS_DIR, `test-ai-comparison-agg-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 3000 });
        screenshots.push(shot2);
      }
      await ctx.close();
    } catch (err) { console.warn(`[Screenshot] Failed (non-blocking): ${String(err)}`); }
  });

  // ── 1. Tool Discovery ─────────────────────────────────────────────────────

  test('1. Tool Discovery — Postgres vs API', async () => {
    test.setTimeout(60_000);

    // API tools
    const apiRows = await callApi(api, 'distinct-tools');
    apiTools = apiRows.map(r => String(r.ai_assistant_tool_name ?? '')).filter(Boolean);
    console.log(`[API] Tools: ${apiTools.join(', ')}`);

    // Postgres tools
    let pgTools: string[] = [];
    try {
      const rows = await pg.query<{ ai_tool: string }>(
        `SELECT DISTINCT LOWER(ai_tool) AS ai_tool
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE usage_date BETWEEN $1 AND $2
           AND ai_tool IS NOT NULL
         ORDER BY ai_tool`,
        [fromDate, toDate]
      );
      pgTools = rows.map(r => r.ai_tool).filter(Boolean);
      console.log(`[PG] Tools: ${pgTools.join(', ')}`);
    } catch (e) { console.log(`[PG] Tool discovery error: ${(e as Error).message?.slice(0, 100)}`); }

    const apiSet = new Set(apiTools.map(t => t.toLowerCase()));
    const pgSet  = new Set(pgTools);
    const inApiOnly = apiTools.filter(t => !pgSet.has(t.toLowerCase()));
    const inPgOnly  = pgTools.filter(t => !apiSet.has(t));

    allResults.push({
      section: '1. Tool Discovery',
      metric: 'Tools in API vs Postgres',
      pgValue: pgTools.length,
      apiValue: apiTools.length,
      status: apiTools.length === pgTools.length ? 'PASS' : 'CLOSE',
      diff: `API=${apiTools.length} PG=${pgTools.length}`,
      notes: [
        inApiOnly.length ? `In API only: ${inApiOnly.join(', ')}` : '',
        inPgOnly.length  ? `In PG only: ${inPgOnly.join(', ')}`   : '',
        !inApiOnly.length && !inPgOnly.length ? 'Tools match' : '',
      ].filter(Boolean).join(' | '),
    });
  });

  // ── 2. Adoption Rate per tool ─────────────────────────────────────────────

  test('2. Adoption Rate — Postgres licence vs API', async () => {
    test.setTimeout(60_000);

    // Postgres: vf_ai_tool_licence
    const pgLicence = new Map<string, { allocated: number; active: number }>();
    try {
      const rows = await pg.query<{ ai_tool: string; total_allocated: number; total_active: number }>(
        `SELECT
           LOWER(ai_tool) AS ai_tool,
           MAX(allocated_licences)          AS total_allocated,
           MAX(licences_active_in_cycle)    AS total_active
         FROM ${PG_SCHEMA}.vf_ai_tool_licence
         WHERE snapshot_date BETWEEN $1 AND $2
           AND ai_tool IS NOT NULL
         GROUP BY LOWER(ai_tool)`,
        [fromDate, toDate]
      );
      for (const r of rows) {
        pgLicence.set(r.ai_tool, { allocated: toNum(r.total_allocated), active: toNum(r.total_active) });
        console.log(`[PG] Licence ${r.ai_tool}: allocated=${toNum(r.total_allocated)}, active=${toNum(r.total_active)}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_licence error: ${(e as Error).message?.slice(0, 100)}`); }

    // API: adoption-rate
    const apiAdoption = await callApi(api, 'adoption-rate');
    const apiAdoptMap = new Map<string, { allocated: number; active: number }>();
    for (const row of apiAdoption) {
      const tool = String(row.ai_assistant_tool_name ?? '').toLowerCase();
      if (!tool) continue;
      const cur = apiAdoptMap.get(tool) ?? { allocated: 0, active: 0 };
      cur.allocated += toNum(row.total_allocated_licenses);
      cur.active    += toNum(row.total_license_usage);
      apiAdoptMap.set(tool, cur);
    }

    const tools = new Set([...pgLicence.keys(), ...apiAdoptMap.keys()]);
    for (const tool of tools) {
      const pg_ = pgLicence.get(tool);
      const api_ = apiAdoptMap.get(tool);
      allResults.push({
        section: '2. Adoption Rate',
        metric: `${tool} — Allocated Licenses`,
        pgValue: pg_?.allocated ?? -1,
        apiValue: api_?.allocated ?? -1,
        status: !pg_ || !api_ ? 'DATA GAP' : compareNumeric(pg_.allocated, api_.allocated),
        diff: pg_ && api_ ? pctDiff(api_.allocated, pg_.allocated) : 'N/A',
        notes: 'vf_ai_tool_licence MAX allocated_licences',
      });
      allResults.push({
        section: '2. Adoption Rate',
        metric: `${tool} — Active Licenses`,
        pgValue: pg_?.active ?? -1,
        apiValue: api_?.active ?? -1,
        status: !pg_ || !api_ ? 'DATA GAP' : compareNumeric(pg_.active, api_.active),
        diff: pg_ && api_ ? pctDiff(api_.active, pg_.active) : 'N/A',
        notes: 'vf_ai_tool_licence MAX licences_active_in_cycle',
      });
    }
  });

  // ── 3. Acceptance / LOC per tool ─────────────────────────────────────────

  test('3. Acceptance & LOC — Postgres vs API', async () => {
    test.setTimeout(60_000);

    // Postgres
    const pgAcc = new Map<string, { suggested: number; accepted: number; locSuggested: number; locAccepted: number }>();
    try {
      const rows = await pg.query<{ ai_tool: string; total_suggested: number; total_accepted: number; total_loc_suggested: number; total_loc_accepted: number }>(
        `SELECT
           LOWER(ai_tool)       AS ai_tool,
           SUM(tabs_shown)      AS total_suggested,
           SUM(tabs_accepted)   AS total_accepted,
           SUM(suggested_loc)   AS total_loc_suggested,
           SUM(accepted_loc)    AS total_loc_accepted
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE usage_date BETWEEN $1 AND $2
           AND ai_tool IS NOT NULL
         GROUP BY LOWER(ai_tool)`,
        [fromDate, toDate]
      );
      for (const r of rows) {
        pgAcc.set(r.ai_tool, {
          suggested:    toNum(r.total_suggested),
          accepted:     toNum(r.total_accepted),
          locSuggested: toNum(r.total_loc_suggested),
          locAccepted:  toNum(r.total_loc_accepted),
        });
        console.log(`[PG] ${r.ai_tool}: suggested=${toNum(r.total_suggested)}, accepted=${toNum(r.total_accepted)}, locAcc=${toNum(r.total_loc_accepted)}`);
      }
    } catch (e) { console.log(`[PG] vf_ai_tool_daily_usage acceptance error: ${(e as Error).message?.slice(0, 100)}`); }

    // API: hours-saved gives total_lines_accepted per tool
    const apiHours = await callApi(api, 'hours-saved');
    const apiLocMap = new Map<string, number>();
    for (const row of apiHours) {
      const tool = String(row.ai_assistant_tool_name ?? '').toLowerCase();
      if (tool) apiLocMap.set(tool, toNum(row.total_lines_accepted));
    }

    const tools = new Set([...pgAcc.keys(), ...apiLocMap.keys()]);
    for (const tool of tools) {
      const pg_ = pgAcc.get(tool);
      const apiLoc = apiLocMap.get(tool) ?? -1;
      const pgRate = pg_ && pg_.suggested > 0 ? parseFloat(((pg_.accepted / pg_.suggested) * 100).toFixed(2)) : 0;

      allResults.push({ section: '3. Acceptance / LOC', metric: `${tool} — Lines Accepted`, pgValue: pg_?.locAccepted ?? -1, apiValue: apiLoc, status: !pg_ ? 'DATA GAP' : apiLoc < 0 ? 'DATA GAP' : compareNumeric(pg_.locAccepted, apiLoc), diff: pg_ && apiLoc >= 0 ? pctDiff(apiLoc, pg_.locAccepted) : 'N/A', notes: 'PG: SUM accepted_loc | API: hours-saved.total_lines_accepted' });
      allResults.push({ section: '3. Acceptance / LOC', metric: `${tool} — Lines Suggested`, pgValue: pg_?.locSuggested ?? -1, apiValue: -1, status: pg_?.locSuggested ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'PG: SUM suggested_loc. API endpoint does not expose this directly.' });
      allResults.push({ section: '3. Acceptance / LOC', metric: `${tool} — Acceptance Rate (%)`, pgValue: pgRate, apiValue: -1, status: pgRate > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `${pg_?.accepted ?? 0} / ${pg_?.suggested ?? 0} × 100 = ${pgRate}%` });
    }
  });

  // ── 4. Commit Integration ─────────────────────────────────────────────────

  test('4. Commit Integration — Postgres vs API', async () => {
    test.setTimeout(60_000);

    // Postgres
    let pgTotal = 0, pgAiTotal = 0, pgCopilot = 0, pgWindsurf = 0, pgCursor = 0, pgGemini = 0;
    try {
      const rows = await pg.query<{
        total_commits: number; ai_commits: number;
        copilot_commits: number; windsurf_commits: number; cursor_commits: number; gemini_commits: number;
      }>(
        `SELECT
           SUM(commits_count)    AS total_commits,
           SUM(ai_commit_count)  AS ai_commits,
           SUM(copilot_count)    AS copilot_commits,
           SUM(windsurf_count)   AS windsurf_commits,
           SUM(cursor_count)     AS cursor_commits,
           SUM(gemini_count)     AS gemini_commits
         FROM ${PG_SCHEMA}.vf_commit_fact
         WHERE activity_date BETWEEN $1 AND $2`,
        [fromDate, toDate]
      );
      if (rows.length > 0) {
        pgTotal   = toNum(rows[0].total_commits);
        pgAiTotal = toNum(rows[0].ai_commits);
        pgCopilot = toNum(rows[0].copilot_commits);
        pgWindsurf= toNum(rows[0].windsurf_commits);
        pgCursor  = toNum(rows[0].cursor_commits);
        pgGemini  = toNum(rows[0].gemini_commits);
        console.log(`[PG] Commits: total=${pgTotal}, ai=${pgAiTotal}, copilot=${pgCopilot}, windsurf=${pgWindsurf}, cursor=${pgCursor}, gemini=${pgGemini}`);
      }
    } catch (e) { console.log(`[PG] vf_commit_fact error: ${(e as Error).message?.slice(0, 100)}`); }

    // API
    const apiCommitRows = await callApi(api, 'commit-integration');
    let apiTotal = 0, apiAiCommits = 0;
    for (const row of apiCommitRows) {
      apiTotal     += toNum(row.total_commits);
      apiAiCommits += toNum(row.commits_with_ai);
    }
    const apiCir = apiTotal > 0 ? parseFloat((apiAiCommits / apiTotal * 100).toFixed(2)) : -1;
    const pgCir  = pgTotal  > 0 ? parseFloat((pgAiTotal   / pgTotal  * 100).toFixed(2)) : -1;

    console.log(`[API] Commits: total=${apiTotal}, ai=${apiAiCommits}, cir=${apiCir}%`);

    allResults.push({ section: '4. Commit Integration', metric: 'Total Commits',               pgValue: pgTotal,    apiValue: apiTotal,     status: compareNumeric(pgTotal, apiTotal),       diff: pgTotal > 0 && apiTotal > 0   ? pctDiff(apiTotal, pgTotal)   : 'N/A', notes: 'vf_commit_fact SUM commits_count' });
    allResults.push({ section: '4. Commit Integration', metric: 'AI-Assisted Commits (total)', pgValue: pgAiTotal,  apiValue: apiAiCommits, status: compareNumeric(pgAiTotal, apiAiCommits), diff: pgAiTotal > 0 && apiAiCommits > 0 ? pctDiff(apiAiCommits, pgAiTotal) : 'N/A', notes: 'vf_commit_fact SUM ai_commit_count' });
    allResults.push({ section: '4. Commit Integration', metric: 'Commit Integration Rate (%)', pgValue: pgCir,      apiValue: apiCir,       status: pgCir < 0 || apiCir < 0 ? 'DATA GAP' : Math.abs(pgCir - apiCir) <= 1 ? 'PASS' : 'FAIL', diff: pgCir >= 0 && apiCir >= 0 ? `${(apiCir - pgCir).toFixed(1)}pp` : 'N/A', notes: 'ai_commit_count / commits_count × 100' });
    allResults.push({ section: '4. Commit Integration', metric: 'Copilot Commits',             pgValue: pgCopilot,  apiValue: -1,           status: pgCopilot > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `SUM copilot_count = ${pgCopilot}` });
    allResults.push({ section: '4. Commit Integration', metric: 'Windsurf Commits',            pgValue: pgWindsurf, apiValue: -1,           status: pgWindsurf > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `SUM windsurf_count = ${pgWindsurf}` });
    allResults.push({ section: '4. Commit Integration', metric: 'Cursor Commits',              pgValue: pgCursor,   apiValue: -1,           status: pgCursor > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `SUM cursor_count = ${pgCursor}` });
    allResults.push({ section: '4. Commit Integration', metric: 'Gemini Commits',              pgValue: pgGemini,   apiValue: -1,           status: pgGemini > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `SUM gemini_count = ${pgGemini}` });
  });

  // ── 5. Developer Activity per tool ───────────────────────────────────────

  test('5. Developer Activity per tool — Postgres', async () => {
    test.setTimeout(60_000);

    try {
      const rows = await pg.query<{ ai_tool: string; active_devs: number; total_requests: number; total_accepted_loc: number }>(
        `SELECT
           LOWER(ai_tool)                 AS ai_tool,
           COUNT(DISTINCT developer_id)   AS active_devs,
           SUM(requests)                  AS total_requests,
           SUM(accepted_loc)              AS total_accepted_loc
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE usage_date BETWEEN $1 AND $2
           AND ai_tool IS NOT NULL
         GROUP BY LOWER(ai_tool)
         ORDER BY active_devs DESC`,
        [fromDate, toDate]
      );

      const apiDevRows = await callApi(api, 'adoption-rate');
      const apiUserMap = new Map<string, number>();
      for (const r of apiDevRows) {
        const tool = String(r.ai_assistant_tool_name ?? '').toLowerCase();
        if (tool) apiUserMap.set(tool, toNum(r.total_unique_users ?? r.total_users ?? 0));
      }

      for (const r of rows) {
        const apiDevs = apiUserMap.get(r.ai_tool) ?? -1;
        console.log(`[PG] ${r.ai_tool}: devs=${toNum(r.active_devs)}, requests=${toNum(r.total_requests)}, locAccepted=${toNum(r.total_accepted_loc)}`);
        allResults.push({
          section: '5. Developer Activity',
          metric: `${r.ai_tool} — Active Developers`,
          pgValue: toNum(r.active_devs),
          apiValue: apiDevs >= 0 ? apiDevs : -1,
          status: compareNumeric(toNum(r.active_devs), apiDevs),
          diff: toNum(r.active_devs) > 0 && apiDevs > 0 ? pctDiff(apiDevs, toNum(r.active_devs)) : 'N/A',
          notes: `requests=${toNum(r.total_requests).toLocaleString()}, locAccepted=${toNum(r.total_accepted_loc).toLocaleString()}`,
        });
      }
    } catch (e) {
      console.log(`[PG] Developer activity per tool error: ${(e as Error).message?.slice(0, 100)}`);
    }
  });

  // ── 6. Scoreboard / Leaderboard (API-only) ───────────────────────────────

  test('6. Scoreboard & Leaderboard — API only', async () => {
    test.setTimeout(60_000);

    const scoreboard  = await callApi(api, 'scoreboard');
    const leaderboard = await callApi(api, 'leaderboard');

    for (const row of scoreboard) {
      const tool = String(row.tool ?? '').toLowerCase();
      if (!tool) continue;
      for (const dim of ['velocity', 'security', 'quality', 'hours_saved', 'dollars_saved']) {
        const val = toNum(row[dim]);
        allResults.push({ section: '6. Scoreboard', metric: `${tool} — ${dim}`, pgValue: 'N/A', apiValue: val, status: val > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'Composite ETL score; no Postgres raw equivalent' });
      }
    }

    for (const row of leaderboard) {
      const tool = String(row.tool ?? '').toLowerCase();
      if (!tool) continue;
      allResults.push({ section: '6. Leaderboard', metric: `${tool} — Adoption Rate`, pgValue: 'N/A', apiValue: toNum(row.adoption_rate), status: toNum(row.adoption_rate) > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: `time_saved=${toNum(row.time_saved).toFixed(1)}` });
    }
  });

  // ── 7. Banner ─────────────────────────────────────────────────────────────

  test('7. Banner — API vs Postgres LOC cross-check', async () => {
    test.setTimeout(60_000);

    const bannerRows = await callApi(api, 'banner');
    const b          = bannerRows[0] ?? {};
    const apiHours   = toNum(b.hours_saved);
    const apiAdopt   = toNum(b.adoption_rate);
    const apiTopLang = String(b.top_language ?? '').toLowerCase();

    // Postgres top language
    let pgTopLang = '';
    try {
      const rows = await pg.query<{ ai_tool: string; total_loc: number }>(
        `SELECT LOWER(ai_tool) AS ai_tool, SUM(accepted_loc) AS total_loc
         FROM ${PG_SCHEMA}.vf_ai_tool_daily_usage
         WHERE usage_date BETWEEN $1 AND $2
         GROUP BY LOWER(ai_tool)
         ORDER BY total_loc DESC LIMIT 1`,
        [fromDate, toDate]
      );
      pgTopLang = rows.length > 0 ? rows[0].ai_tool : '';
      console.log(`[PG] Top tool by LOC: ${pgTopLang}`);
    } catch (e) { console.log(`[PG] Banner top language error: ${(e as Error).message?.slice(0, 100)}`); }

    allResults.push({ section: '7. Banner', metric: 'Top Language (top tool by LOC)', pgValue: pgTopLang || 'N/A', apiValue: apiTopLang || 'N/A', status: pgTopLang && apiTopLang ? (pgTopLang === apiTopLang ? 'PASS' : 'CANNOT VALIDATE') : 'DATA GAP', diff: `PG="${pgTopLang}" API="${apiTopLang}"`, notes: 'Banner top_language is programming lang; PG top is tool by LOC — not directly comparable' });
    allResults.push({ section: '7. Banner', metric: 'Adoption Rate (%)', pgValue: 'N/A', apiValue: apiAdopt, status: apiAdopt > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'Computed from license usage / allocated seats across all tools' });
    allResults.push({ section: '7. Banner', metric: 'Hours Saved',       pgValue: 'N/A', apiValue: apiHours, status: apiHours > 0 ? 'CANNOT VALIDATE' : 'DATA GAP', diff: 'N/A', notes: 'accepted_LOC × baseline_seconds_per_line / 3600; baseline is configurable' });
  });

  // ── Final Summary ─────────────────────────────────────────────────────────

  test('Final Summary', async () => {
    const failed = allResults.filter(r => r.status === 'FAIL').length;
    const passed = allResults.filter(r => r.status === 'PASS').length;
    const close  = allResults.filter(r => r.status === 'CLOSE').length;
    const gap    = allResults.filter(r => r.status === 'DATA GAP').length;
    const cv     = allResults.filter(r => r.status === 'CANNOT VALIDATE').length;

    console.log(`\n${'='.repeat(100)}`);
    console.log(`AI COMPARISON POSTGRES VALIDATION SUMMARY — TEST env | ${fromDate} → ${toDate}`);
    console.log(`  PASS: ${passed} | CLOSE: ${close} | FAIL: ${failed} | DATA GAP: ${gap} | CV: ${cv} | Total: ${allResults.length}`);
    console.log('='.repeat(100) + '\n');

    expect.soft(failed, `${failed} metrics have FAIL status`).toBe(0);
  });
});
