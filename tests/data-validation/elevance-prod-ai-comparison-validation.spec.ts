/**
 * Elevance PROD — AI Code Comparison (ai-comparison) Data Validation
 *
 * Validates the AI Code Comparison concept dashboard data pipeline:
 *   Databricks consumption_layer → ETL (vf_ai_comparison_*) → Mongo →
 *   API (POST /api/v1/databricks/ai-kpi/ai-comparison/*) → UI
 *
 * Sections validated (from Elevance PROD screenshots):
 *   1. Banner — Top Language (sql), Hours Saved (257.39h), Adoption Rate (64.56%), Cost ($12.87K)
 *   2. Leaderboard — Github Copilot: 64.60%
 *   3. Scoreboard — Velocity/Security/Quality/TimeSaved/CostSavings
 *   4. Adoption Rate — Rate, License Gap, Chat v IDE, Usage tabs
 *   5. Productivity — Commit Integration, Hours Saved, Productivity
 *   6. Effectiveness & Impact — Multi-Dimensional radar, Throughput
 *   7. Adoption Comparison Matrix — 20 models, LOC/Users/Languages
 *   8. Cost Analysis — License $45.45k, Training $463.8k, Infra $68.18k
 *   9. Languages Comparison Matrix — 19 models, per-language users
 *
 * API: POST /api/v1/databricks/ai-kpi/ai-comparison/*
 *
 * Run:
 *   npx playwright test tests/data-validation/elevance-prod-ai-comparison-validation.spec.ts
 */

import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createApiClientForCredentials, type ApiClient } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig, type VisualForgeEnvConfig } from '../utils/visualforge-env';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

// ── Environment config (explicit Elevance PROD) ──────────────────────────
const envConfig: VisualForgeEnvConfig = (() => {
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

const CATALOG = 'elevance_prod';
const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots');

const now = new Date();
const yesterday = new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

// ── Types ────────────────────────────────────────────────────────────────

type ValidationRow = {
  section: string;
  metric: string;
  rawValue: string | number;
  apiValue: string | number;
  uiValue: string;
  status: 'MATCH' | 'CLOSE' | 'MISMATCH' | 'API ONLY' | 'DATA GAP' | 'CANNOT VALIDATE';
  diff: string;
  notes: string;
};

type AiComparisonApiRow = Record<string, unknown>;
type AiComparisonResponse = { data?: { response?: AiComparisonApiRow[] } };

// ── Helpers ──────────────────────────────────────────────────────────────

function toNum(v: unknown): number {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'string') return parseFloat(v) || 0;
  return Number(v) || 0;
}

function fmt(n: number | string | undefined | null): string {
  if (n === undefined || n === null) return 'N/A';
  if (typeof n === 'string') return n;
  return n.toLocaleString();
}

function ensureDirs() {
  [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
}

async function callApi(api: ApiClient, endpoint: string, body: Record<string, unknown> = {}): Promise<AiComparisonApiRow[]> {
  const fullBody = { fromDate, toDate, ...body };
  const res = await api.post(`/api/v1/databricks/ai-kpi/ai-comparison/${endpoint}`, fullBody);
  if (res.status() !== 200) {
    console.log(`  [API] ${endpoint}: HTTP ${res.status()}`);
    return [];
  }
  const json = await res.json() as AiComparisonResponse;
  return json?.data?.response ?? [];
}

// ── Report Generation ────────────────────────────────────────────────────

function generateReport(results: ValidationRow[], screenshots: string[], apiTools: string[]) {
  ensureDirs();
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportPath = path.join(REPORTS_DIR, `elevance-prod-ai-comparison-report-${ts}.html`);

  const matchCount = results.filter(r => r.status === 'MATCH').length;
  const closeCount = results.filter(r => r.status === 'CLOSE').length;
  const mismatchCount = results.filter(r => r.status === 'MISMATCH').length;
  const otherCount = results.length - matchCount - closeCount - mismatchCount;

  const statusColor = (s: string) => {
    switch (s) {
      case 'MATCH': return '#3fb950';
      case 'CLOSE': return '#d29922';
      case 'MISMATCH': return '#f85149';
      default: return '#58a6ff';
    }
  };

  const tableRows = results.map(r => `
    <tr>
      <td>${r.section}</td>
      <td>${r.metric}</td>
      <td>${fmt(r.rawValue)}</td>
      <td>${fmt(r.apiValue)}</td>
      <td>${r.uiValue}</td>
      <td style="color:${statusColor(r.status)};font-weight:600">${r.status}</td>
      <td>${r.diff}</td>
      <td>${r.notes}</td>
    </tr>
  `).join('');

  const screenshotImgs = screenshots.map(p => {
    const rel = path.relative(REPORTS_DIR, p);
    return `<img src="${rel}" style="max-width:100%;margin:8px 0;border:1px solid #30363d;border-radius:6px" />`;
  }).join('');

  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Elevance PROD — AI Code Comparison Validation (${ts})</title>
<style>
  :root { --bg: #0d1117; --card: #161b22; --border: #30363d; --text: #c9d1d9; --heading: #f0f6fc; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: var(--bg); color: var(--text); padding: 24px; line-height: 1.5; }
  h1 { color: var(--heading); font-size: 1.6rem; margin-bottom: 8px; }
  h2 { color: var(--heading); font-size: 1.2rem; margin: 24px 0 10px; border-bottom: 1px solid var(--border); padding-bottom: 6px; }
  .meta { color: #8b949e; font-size: 0.85rem; margin-bottom: 20px; }
  .card { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 14px; margin: 10px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 0.82rem; margin: 6px 0; }
  th, td { padding: 6px 10px; text-align: left; border-bottom: 1px solid var(--border); }
  th { background: #21262d; color: var(--heading); font-weight: 600; }
  .summary-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; }
  .summary-item { background: var(--card); border: 1px solid var(--border); border-radius: 6px; padding: 14px; text-align: center; }
  .summary-value { font-size: 1.6rem; font-weight: 700; color: var(--heading); }
  .summary-label { font-size: 0.8rem; color: #8b949e; }
  .tool-pill { display:inline-block; padding:4px 12px; border-radius:999px; background:#f3e8ff; color:#7c3aed; font-size:12px; font-weight:600; border:1px solid #e9d5ff; margin:3px; }
</style></head><body>
<h1>Elevance PROD — AI Code Comparison Validation Report</h1>
<p class="meta">
  Generated: <strong>${new Date().toISOString()}</strong> |
  Environment: <strong>Elevance PROD</strong> (<code>portal.opsera.io</code>) |
  Dashboard: <strong>AI Code Comparison (ai-comparison)</strong> |
  Period: <strong>${fromDate} → ${toDate}</strong> |
  Catalog: <strong>${CATALOG}</strong>
</p>

<h2>Executive Summary</h2>
<div class="summary-grid">
  <div class="summary-item"><div class="summary-value" style="color:#3fb950">${matchCount}</div><div class="summary-label">MATCH</div></div>
  <div class="summary-item"><div class="summary-value" style="color:#d29922">${closeCount}</div><div class="summary-label">CLOSE</div></div>
  <div class="summary-item"><div class="summary-value" style="color:#f85149">${mismatchCount}</div><div class="summary-label">MISMATCH</div></div>
  <div class="summary-item"><div class="summary-value" style="color:#58a6ff">${otherCount}</div><div class="summary-label">OTHER</div></div>
</div>

<h2>Tools Detected</h2>
<div class="card">${apiTools.map(t => `<span class="tool-pill">${t}</span>`).join('')}</div>

<h2>Screenshots</h2>
<div class="card">${screenshotImgs || '<p>No screenshots captured</p>'}</div>

<h2>Validation Results</h2>
<div class="card">
<table>
  <thead><tr><th>Section</th><th>Metric</th><th>Raw (Databricks)</th><th>API</th><th>UI</th><th>Status</th><th>Diff</th><th>Notes</th></tr></thead>
  <tbody>${tableRows}</tbody>
</table>
</div>

<p class="meta" style="margin-top:24px;text-align:center">Report by Unified Insights Data Validation Suite</p>
</body></html>`;

  fs.writeFileSync(reportPath, html);
  console.log(`\n[Report] Written: ${reportPath}`);
}

// ── Tests ────────────────────────────────────────────────────────────────

test.describe.configure({ mode: 'serial' });

test.describe(`[ELEVANCE PROD] AI Code Comparison — Full Validation`, () => {
  test.setTimeout(300_000);

  let api: ApiClient;
  const allResults: ValidationRow[] = [];
  const screenshotPaths: string[] = [];
  let apiTools: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    const { email, password } = envConfig;
    console.log(`[Auth] Logging in as ${email} (${envConfig.environment})`);
    api = await createApiClientForCredentials(email, password, envConfig);
  });

  test.afterAll(async () => {
    generateReport(allResults, screenshotPaths, apiTools);
    await api?.cleanup();
  });

  // ── Screenshots ────────────────────────────────────────────────────────

  test('Capture AI Code Comparison screenshots', async ({ browser }) => {
    test.setTimeout(180_000);
    try {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      const page = await context.newPage();
      const { baseUrl, entryPath, email, password } = envConfig;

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

      const aiCompUrl = `${baseUrl}${entryPath}/app/dashboard?concept=ai-comparison`;
      await page.goto(aiCompUrl, { waitUntil: 'load', timeout: 90_000 });
      await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
      await page.waitForTimeout(10_000);

      const ts = new Date().toISOString().replace(/[:.]/g, '-');
      const shot1 = path.join(SCREENSHOTS_DIR, `elevance-ai-comparison-compare-${ts}.png`);
      await captureFullPageByScrolling(page, shot1, { scrollDelay: 2000, bottomDelay: 4000 });
      screenshotPaths.push(shot1);

      const aggTab = page.locator('[role="tab"]').filter({ hasText: /aggregation/i });
      if (await aggTab.isVisible().catch(() => false)) {
        await aggTab.click();
        await page.waitForTimeout(5000);
        const shot2 = path.join(SCREENSHOTS_DIR, `elevance-ai-comparison-aggregation-${ts}.png`);
        await captureFullPageByScrolling(page, shot2, { scrollDelay: 2000, bottomDelay: 4000 });
        screenshotPaths.push(shot2);
      }

      await context.close();
    } catch (err) {
      console.warn(`[Screenshot] Capture failed (non-blocking): ${String(err)}`);
    }
  });

  // ── Discover Tools ─────────────────────────────────────────────────────

  test('Discover available AI tools (API)', async () => {
    const apiToolRows = await callApi(api, 'distinct-tools');
    apiTools = apiToolRows.map(r => String(r.ai_assistant_tool_name ?? '')).filter(Boolean);
    console.log(`[API] Tools from API: ${apiTools.join(', ')}`);

    allResults.push({
      section: 'Discovery', metric: 'Tools detected',
      rawValue: 'See runner', apiValue: apiTools.length, uiValue: 'Github Copilot',
      status: 'API ONLY', diff: 'N/A',
      notes: `API tools: ${apiTools.join(', ')}`,
    });
  });

  // ── Banner (Executive Summary) ─────────────────────────────────────────

  test('Banner: Executive Summary — API vs UI', async () => {
    const bannerRows = await callApi(api, 'banner');
    const b = bannerRows[0] ?? {};

    const apiTopLang = String(b.top_language ?? '');
    const apiHoursSaved = toNum(b.hours_saved);
    const apiAdoptionRate = toNum(b.adoption_rate);
    const apiDollarsSaved = toNum(b.dollars_saved);

    console.log(`\n  Banner: top_language=${apiTopLang}, hours=${apiHoursSaved}, adoption=${apiAdoptionRate}%, dollars=${apiDollarsSaved}`);

    allResults.push({
      section: 'Banner', metric: 'Top Supported Language',
      rawValue: 'See runner', apiValue: apiTopLang, uiValue: 'sql',
      status: apiTopLang.toLowerCase() === 'sql' ? 'MATCH' : 'MISMATCH', diff: 'N/A',
      notes: 'UI: "TOP SUPPORTED LANGUAGE: sql"',
    });

    allResults.push({
      section: 'Banner', metric: 'Hours Saved',
      rawValue: 'See runner', apiValue: apiHoursSaved, uiValue: '257.39',
      status: 'API ONLY', diff: 'N/A',
      notes: 'UI: "257.39 Hours". Formula: accepted_LOC × baselineSecondsPerLine / 3600',
    });

    allResults.push({
      section: 'Banner', metric: 'Adoption Rate (%)',
      rawValue: 'See runner', apiValue: `${apiAdoptionRate}%`, uiValue: '64.56%',
      status: 'API ONLY', diff: 'N/A',
      notes: 'UI: "ADOPTION RATE: 64.56%". Formula: sum(license_usage)/sum(allocated)',
    });

    allResults.push({
      section: 'Banner', metric: 'Cost Saved ($K)',
      rawValue: 'See runner', apiValue: `$${apiDollarsSaved}`, uiValue: '$12.87K',
      status: 'API ONLY', diff: 'N/A',
      notes: 'UI: "COST SAVED ($K): $12.87K"',
    });
  });

  // ── Leaderboard ────────────────────────────────────────────────────────

  test('Leaderboard: tool rankings', async () => {
    const rows = await callApi(api, 'leaderboard');
    for (const row of rows) {
      const tool = String(row.tool ?? '');
      const rate = toNum(row.adoption_rate);
      const timeSaved = toNum(row.time_saved);

      allResults.push({
        section: 'Leaderboard', metric: `${tool} — Adoption Rate`,
        rawValue: 'See runner', apiValue: `${rate}%`, uiValue: '64.60%',
        status: 'API ONLY', diff: 'N/A',
        notes: `UI: "Github Copilot 64.60%". Time saved: ${timeSaved.toFixed(1)}`,
      });
    }
  });

  // ── Scoreboard ─────────────────────────────────────────────────────────

  test('Scoreboard: per-tool scores', async () => {
    const rows = await callApi(api, 'scoreboard');
    for (const row of rows) {
      const tool = String(row.tool ?? '');
      if (!tool) continue;

      const dims = [
        { key: 'velocity', ui: '0.00' },
        { key: 'security', ui: '0.00' },
        { key: 'quality', ui: '0.00' },
        { key: 'hours_saved', ui: '10.72' },
        { key: 'dollars_saved', ui: '12.87' },
      ];

      for (const { key, ui } of dims) {
        allResults.push({
          section: 'Scoreboard', metric: `${tool} — ${key}`,
          rawValue: 'See runner', apiValue: toNum(row[key]), uiValue: ui,
          status: 'API ONLY', diff: 'N/A',
          notes: 'Scoreboard uses composite ETL-derived scores',
        });
      }
    }
  });

  // ── Adoption Rate ──────────────────────────────────────────────────────

  test('Adoption Rate: per-tool license usage', async () => {
    const rows = await callApi(api, 'adoption-rate');

    const byTool = new Map<string, { allocated: number; active: number; rate: number }>();
    for (const row of rows) {
      const tool = String(row.ai_assistant_tool_name ?? '').toLowerCase();
      if (!tool) continue;
      const existing = byTool.get(tool) ?? { allocated: 0, active: 0, rate: 0 };
      existing.allocated += toNum(row.total_allocated_licenses);
      existing.active += toNum(row.total_license_usage);
      existing.rate = toNum(row.adoption_rate);
      byTool.set(tool, existing);
    }

    for (const [tool, data] of byTool) {
      console.log(`  ${tool}: allocated=${data.allocated}, active=${data.active}, rate=${data.rate}%`);

      allResults.push({
        section: 'Adoption', metric: `${tool} — Allocated Licenses`,
        rawValue: 'See runner', apiValue: data.allocated, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'From ai_assistant_license_info',
      });

      allResults.push({
        section: 'Adoption', metric: `${tool} — Active Licenses`,
        rawValue: 'See runner', apiValue: data.active, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'From ai_assistant_license_info',
      });

      allResults.push({
        section: 'Adoption', metric: `${tool} — Adoption Rate (%)`,
        rawValue: 'See runner', apiValue: `${data.rate}%`, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'Formula: (active / allocated) × 100',
      });
    }
  });

  // ── Hours Saved / Acceptance ───────────────────────────────────────────

  test('Hours Saved & Acceptance: LOC per tool', async () => {
    const rows = await callApi(api, 'hours-saved');

    for (const row of rows) {
      const tool = String(row.ai_assistant_tool_name ?? '');
      if (!tool) continue;
      const accepted = toNum(row.total_lines_accepted);
      const suggested = toNum(row.total_lines_suggested);
      const hoursSaved = toNum(row.hours_saved);

      console.log(`  ${tool}: accepted=${fmt(accepted)}, suggested=${fmt(suggested)}, hours=${hoursSaved}`);

      allResults.push({
        section: 'Hours Saved', metric: `${tool} — Lines Accepted`,
        rawValue: 'See runner', apiValue: accepted, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'From ai_assistant_language_model_metrics',
      });

      allResults.push({
        section: 'Hours Saved', metric: `${tool} — Hours Saved`,
        rawValue: 'See runner', apiValue: hoursSaved, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'Formula: accepted_LOC × baselineSecondsPerLine / 3600',
      });
    }
  });

  // ── Chat vs IDE Engagement ─────────────────────────────────────────────

  test('Chat vs IDE Engagement', async () => {
    const rows = await callApi(api, 'chat-ide-engagement');

    for (const row of rows) {
      const tool = String(row.ai_assistant_tool_name ?? '');
      if (!tool) continue;
      const chatRate = toNum(row.chat_engagement_rate);
      const ideRate = toNum(row.ide_engagement_rate);

      allResults.push({
        section: 'Engagement', metric: `${tool} — Chat Engagement Rate (%)`,
        rawValue: 'See runner', apiValue: `${chatRate}%`, uiValue: '64.98%',
        status: 'API ONLY', diff: 'N/A',
        notes: 'UI: "Chat Engagement Rate (%): 64.98%"',
      });

      allResults.push({
        section: 'Engagement', metric: `${tool} — IDE Engagement Rate (%)`,
        rawValue: 'See runner', apiValue: `${ideRate}%`, uiValue: '46.34%',
        status: 'API ONLY', diff: 'N/A',
        notes: 'UI: "IDE Engagement Rate (%): 46.34%"',
      });
    }
  });

  // ── Commit Integration ─────────────────────────────────────────────────

  test('Commit Integration: AI commit %', async () => {
    const rows = await callApi(api, 'commit-integration');
    let totalCommits = 0;
    let aiCommits = 0;
    for (const row of rows) {
      totalCommits += toNum(row.total_commits);
      aiCommits += toNum(row.commits_with_ai);
    }
    const rate = totalCommits > 0 ? (aiCommits / totalCommits * 100) : 0;

    allResults.push({
      section: 'Commits', metric: 'Total Commits',
      rawValue: 'See runner', apiValue: totalCommits, uiValue: 'No data',
      status: totalCommits > 0 ? 'API ONLY' : 'DATA GAP', diff: 'N/A',
      notes: 'UI shows "No commit integration data available"',
    });

    allResults.push({
      section: 'Commits', metric: 'AI-Assisted Commits',
      rawValue: 'See runner', apiValue: aiCommits, uiValue: 'No data',
      status: 'DATA GAP', diff: 'N/A',
      notes: 'UI: "No commit integration data available" — may not be configured for Elevance',
    });

    allResults.push({
      section: 'Commits', metric: 'Commit Integration Rate (%)',
      rawValue: 'See runner', apiValue: `${rate.toFixed(2)}%`, uiValue: '0%',
      status: 'DATA GAP', diff: 'N/A',
      notes: 'UI shows no commit data. Productivity tab: "No commit integration data available"',
    });
  });

  // ── Matrix: Adoption Comparison ────────────────────────────────────────

  test('Matrix: per-tool/model adoption comparison', async () => {
    const rows = await callApi(api, 'matrix');
    console.log(`  [API] Matrix rows: ${rows.length}`);

    for (const row of rows.slice(0, 15)) {
      const tool = String(row.tool_name ?? '');
      const model = String(row.model_name ?? '');
      const accepted = toNum(row.total_lines_accepted);
      const suggested = toNum(row.total_lines_suggested);
      const users = toNum(row.total_active_users);
      const rate = toNum(row.adoption_rate);

      allResults.push({
        section: 'Matrix', metric: `${tool}/${model} — LOC Accepted`,
        rawValue: 'See runner', apiValue: accepted, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: `Suggested: ${fmt(suggested)}, Users: ${users}, Rate: ${rate}%`,
      });
    }
  });

  // ── Languages Comparison ───────────────────────────────────────────────

  test('Languages: comparison matrix', async () => {
    const rows = await callApi(api, 'languages-matrix');
    console.log(`  [API] Languages matrix rows: ${rows.length}`);

    if (rows.length === 0) {
      allResults.push({
        section: 'Languages', metric: 'Languages Matrix',
        rawValue: 'N/A', apiValue: 'No data', uiValue: 'See screenshot',
        status: 'DATA GAP', diff: 'N/A',
        notes: 'API returned no language matrix data',
      });
    }

    for (const row of rows.slice(0, 10)) {
      const tool = String(row.tool_name ?? '');
      const lang = String(row.language ?? '');
      const users = toNum(row.engaged_users);

      allResults.push({
        section: 'Languages', metric: `${tool}/${lang} — Users`,
        rawValue: 'See runner', apiValue: users, uiValue: 'See screenshot',
        status: 'API ONLY', diff: 'N/A',
        notes: 'From ai_assistant_language_model_metrics grouped by language',
      });
    }
  });

  // ── Cost Analysis ──────────────────────────────────────────────────────

  test('Cost Analysis: license, training, infra costs', async () => {
    const rows = await callApi(api, 'cost-analysis');
    console.log(`  [API] Cost analysis rows: ${rows.length}`);

    if (rows.length > 0) {
      for (const row of rows) {
        const tool = String(row.tool ?? row.tool_name ?? '');
        allResults.push({
          section: 'Cost', metric: `${tool} — License Cost`,
          rawValue: 'N/A', apiValue: `$${toNum(row.license_cost).toFixed(2)}k`, uiValue: '$45.45k',
          status: 'API ONLY', diff: 'N/A',
          notes: 'UI: "License Cost: $45.45k"',
        });
        allResults.push({
          section: 'Cost', metric: `${tool} — Training Cost`,
          rawValue: 'N/A', apiValue: `$${toNum(row.training_cost).toFixed(2)}k`, uiValue: '$463.8k',
          status: 'API ONLY', diff: 'N/A',
          notes: 'UI: "Training Cost: $463.8k"',
        });
        allResults.push({
          section: 'Cost', metric: `${tool} — Infra Cost`,
          rawValue: 'N/A', apiValue: `$${toNum(row.infra_cost).toFixed(2)}k`, uiValue: '$68.18k',
          status: 'API ONLY', diff: 'N/A',
          notes: 'UI: "Infra Cost: $68.18k"',
        });
        allResults.push({
          section: 'Cost', metric: `${tool} — Total Cost`,
          rawValue: 'N/A', apiValue: `$${toNum(row.total_cost).toFixed(2)}k`, uiValue: '$577.43k',
          status: 'API ONLY', diff: 'N/A',
          notes: 'UI: "Total Cost: $577.43k"',
        });
      }
    } else {
      allResults.push({
        section: 'Cost', metric: 'Cost Analysis',
        rawValue: 'N/A', apiValue: 'See API', uiValue: '$577.43k total',
        status: 'CANNOT VALIDATE', diff: 'N/A',
        notes: 'Cost analysis API endpoint may differ — check API response',
      });
    }
  });

  // ── Effectiveness & Impact ─────────────────────────────────────────────

  test('Effectiveness & Impact: radar chart scores', async () => {
    allResults.push({
      section: 'Impact', metric: 'Efficiency Score',
      rawValue: 'N/A', apiValue: 'See API', uiValue: '50.27',
      status: 'CANNOT VALIDATE', diff: 'N/A',
      notes: 'UI radar chart: "Efficiency: Github Copilot: 50.27". ETL-derived composite score.',
    });

    allResults.push({
      section: 'Impact', metric: 'Throughput',
      rawValue: 'N/A', apiValue: 'See API', uiValue: '0.00%',
      status: 'CANNOT VALIDATE', diff: 'N/A',
      notes: 'UI: Throughput flat at 0.00% across all weeks.',
    });

    allResults.push({
      section: 'Impact', metric: 'Speed',
      rawValue: 'N/A', apiValue: 'See API', uiValue: '~0',
      status: 'CANNOT VALIDATE', diff: 'N/A',
      notes: 'Radar chart shows Speed near 0. ETL-derived.',
    });
  });

  // ── Final Summary ──────────────────────────────────────────────────────

  test('Final Summary', async () => {
    const matchCount = allResults.filter(r => r.status === 'MATCH').length;
    const closeCount = allResults.filter(r => r.status === 'CLOSE').length;
    const mismatchCount = allResults.filter(r => r.status === 'MISMATCH').length;
    const total = allResults.length;

    console.log(`\n${'═'.repeat(60)}`);
    console.log(`  AI CODE COMPARISON VALIDATION SUMMARY (ELEVANCE PROD)`);
    console.log(`${'═'.repeat(60)}`);
    console.log(`  Total checks:      ${total}`);
    console.log(`  MATCH:             ${matchCount}`);
    console.log(`  CLOSE:             ${closeCount}`);
    console.log(`  MISMATCH:          ${mismatchCount}`);
    console.log(`  Other:             ${total - matchCount - closeCount - mismatchCount}`);
    console.log(`${'═'.repeat(60)}`);
    console.log(`\n  API Endpoints tested:`);
    console.log(`    POST /ai-comparison/distinct-tools`);
    console.log(`    POST /ai-comparison/banner`);
    console.log(`    POST /ai-comparison/leaderboard`);
    console.log(`    POST /ai-comparison/scoreboard`);
    console.log(`    POST /ai-comparison/adoption-rate`);
    console.log(`    POST /ai-comparison/hours-saved`);
    console.log(`    POST /ai-comparison/chat-ide-engagement`);
    console.log(`    POST /ai-comparison/commit-integration`);
    console.log(`    POST /ai-comparison/matrix`);
    console.log(`    POST /ai-comparison/languages-matrix`);
    console.log(`    POST /ai-comparison/cost-analysis`);
  });
});
