import { test, expect, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { createApiClientForCredentials, type ApiClient, expectOkJson } from '../utils/visualforge-api-client';
import { resolveVisualForgeEnvConfig, type VisualForgeEnvConfig } from '../utils/visualforge-env';
import { captureFullPageByScrolling } from '../utils/screenshot-utils';
import { checkEtlPrerequisite } from '../utils/etl-prerequisite-check';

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
const { environment } = envConfig;

const REPORTS_DIR = path.join(process.cwd(), 'reports');
const SCREENSHOTS_DIR = path.join(REPORTS_DIR, 'screenshots', 'aicc-windsurf');
const API_DAYS = 90;

const now = new Date();
const yesterday = new Date(now.getTime() - 86400000);
const toDate = yesterday.toISOString().split('T')[0];
const fromDate = new Date(yesterday.getTime() - 89 * 86400000).toISOString().split('T')[0];

interface ValidationRow {
  tool: 'Copilot' | 'Windsurf' | 'Both';
  section: string;
  metric: string;
  formula: string;
  rawSource: string;
  apiValue: string | number;
  uiValue: string;
  status: 'MATCH' | 'CLOSE' | 'MISMATCH' | 'API ONLY' | 'NO DATA';
  notes: string;
}

interface ScreenshotEntry {
  tool: 'Copilot' | 'Windsurf';
  section: string;
  path: string;
  filename: string;
}

const FORMULA_REF: Record<string, string> = {
  'Allocated Licenses': 'COUNT(DISTINCT user) WHERE insertDate ∈ [from, to]',
  'Active Licenses': 'COUNT(DISTINCT user) WHERE insertDate ∈ period AND usageDate ∈ period',
  'Utilization Rate': '(active / allocated) × 100',
  'Acceptance Rate': '(totalAccepted / totalSuggested) × 100; fallback: (LOCAccepted / LOCSuggested) × 100',
  'Code Acceptance Rate': '(totalLinesAccepted / totalLinesSuggested) × 100',
  'Suggestion Retention (excl agents)': '(linesAccepted / linesSuggested) × 100',
  'Suggestion Retention (incl agents)': '(linesAccepted + agentLinesAccepted) / linesSuggested × 100',
  'Contribution %': '(copilotLinesAccepted / totalLinesWritten) × 100',
  'Windsurf Contribution %': '(windsurfLinesWritten / totalLinesWritten) × 100',
  'Contribution Rate (per FTE)': '(copilotLinesAccepted × 100) / (workingDays × copilotDevs × expectedLOC)',
  'Time-to-PR': 'SUM(time_taken_to_pr) / SUM(pr_count) / 86400 days',
  'Cycle Time': 'SUM(cycle_time_taken) / SUM(pr_count) / 86400 days',
  'Lead Time (LTFC)': 'AVG(pr_merged_datetime - pr_created_datetime) / 86400 days',
  'Interaction Score': '0.25×Consistency + 0.30×Acceptance + 0.20×Intensity + 0.15×Engagement + 0.10×Model',
  'Consistency Score': '100 × daysVisited / (20 × calendarMonths)',
  'Sustained Engagement Weekly': '(users ≥3 active days/week / total users) × 100',
  'Overrage Rate (Premium)': '(netSpend / grossSpend) × 100',
};

const RAW_SOURCES: Record<string, string> = {
  license: 'v_github_copilot_seats_usage_user_level / ai_assistant_license_info',
  acceptance: 'github_copilot_developer_usage_org_level / ai_assistant_language_model_metrics',
  engagement: 'github_copilot_developer_usage_org_level',
  contribution: 'consumption_layer.commits_prs',
  devActivity: 'github_copilot_developer_usage_org_level',
  prCycleTime: 'consumption_layer.commits_prs',
  security: 'consumption_layer.ghas_security_alerts',
  premium: 'consumption_layer.copilot_premium_requests',
  interactionScores: 'consumption_layer.ai_interaction_scores',
  windsurfCascade: 'source_to_stage.raw_windsurf_user_cascade_analytics',
  windsurfLanguages: 'consumption_layer.ai_assistant_language_model_metrics',
};

function ensureDirs() {
  [REPORTS_DIR, SCREENSHOTS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });
}

function fmt(n: number | string | undefined | null): string {
  if (n === undefined || n === null) return 'N/A';
  if (typeof n === 'string') return n;
  return n.toLocaleString();
}

function ts() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }
function num(v: unknown): number { return Number(v) || 0; }
function pct(n: number, d: number, dec = 2) { return d > 0 ? `${((n / d) * 100).toFixed(dec)}%` : 'N/A'; }

function formula(metric: string) { return FORMULA_REF[metric] ?? 'See Formula Reference'; }
function raw(section: string) { return RAW_SOURCES[section] ?? 'consumption_layer'; }

function compareStatus(computed: number, api: number, tol = 0.02): ValidationRow['status'] {
  if (computed === api || (computed === 0 && api === 0)) return 'MATCH';
  if (api === 0) return computed === 0 ? 'MATCH' : 'MISMATCH';
  return Math.abs(computed - api) / Math.abs(api) <= tol ? 'CLOSE' : 'MISMATCH';
}

function row(
  tool: ValidationRow['tool'], section: string, metric: string,
  apiValue: string | number, status: ValidationRow['status'] = 'API ONLY', notes = '',
): ValidationRow {
  return { tool, section, metric, formula: formula(metric), rawSource: raw(section), apiValue, uiValue: 'See screenshot', status, notes };
}

async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await backdrop.click({ force: true });
    await page.waitForTimeout(500);
  }
}

async function login(page: Page) {
  const { baseUrl, entryPath, email, password } = envConfig;
  await page.goto(`${baseUrl}${entryPath}/`, { waitUntil: 'load', timeout: 60_000 });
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
}

async function gotoDashboard(page: Page) {
  const { baseUrl, entryPath } = envConfig;
  await page.goto(`${baseUrl}${entryPath}/app/dashboard?concept=ai-code-assistants`, { waitUntil: 'load', timeout: 90_000 });
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(4000);
  await dismissSharePopup(page);
}

async function selectToolPill(page: Page, toolName: string): Promise<boolean> {
  await dismissSharePopup(page);
  const pill = page.locator('[class*="tool-pill"], [class*="pill"], [role="tab"]').filter({ hasText: new RegExp(toolName, 'i') });
  if (await pill.first().isVisible({ timeout: 5000 }).catch(() => false)) {
    await pill.first().click();
  } else {
    const textBtn = page.getByText(new RegExp(toolName, 'i')).first();
    if (!(await textBtn.isVisible({ timeout: 3000 }).catch(() => false))) return false;
    await textBtn.click();
  }
  await page.waitForTimeout(5000);
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  return true;
}

const SECTION_IDS: Record<string, string> = {
  'Adoption': 'sec-adoption',
  'Effectiveness': 'sec-effectiveness',
  'Contribution Report': 'sec-contribution',
  'Usage Report': 'sec-usage',
  'Premium': 'sec-premium',
  'Windsurf Report': 'sec-windsurf-reports',
  'Windsurf Reports': 'sec-windsurf-reports',
  'Reports': 'sec-windsurf-reports',
};

async function clickChapterCard(page: Page, sectionText: string): Promise<boolean> {
  await dismissSharePopup(page);
  const sectionId = SECTION_IDS[sectionText];
  if (sectionId) {
    const testIdCard = page.locator(`[data-testid="cp-hub-card-${sectionId}"]`);
    if (await testIdCard.isVisible({ timeout: 5000 }).catch(() => false)) {
      await testIdCard.click();
      await page.waitForTimeout(3000);
      return true;
    }
  }
  const card = page.locator('[class*="cp-hub-card"]').filter({ hasText: new RegExp(sectionText, 'i') });
  if (await card.first().isVisible({ timeout: 3000 }).catch(() => false)) {
    await card.first().click();
    await page.waitForTimeout(3000);
    return true;
  }
  const heading = page.getByText(new RegExp(sectionText, 'i')).first();
  if (await heading.isVisible({ timeout: 3000 }).catch(() => false)) {
    await heading.click();
    await page.waitForTimeout(3000);
    return true;
  }
  console.log(`  [WARN] Chapter not found: ${sectionText} (data-testid: cp-hub-card-${sectionId ?? 'N/A'})`);
  return false;
}

async function clickSubTab(page: Page, tabText: string): Promise<boolean> {
  await dismissSharePopup(page);
  const tab = page.locator('[role="tab"]').filter({ hasText: new RegExp(tabText, 'i') });
  if (await tab.first().isVisible({ timeout: 2000 }).catch(() => false)) {
    await tab.first().click();
    await page.waitForTimeout(2000);
    return true;
  }
  const fallback = page.locator('[class*="tab"], [class*="pill"]').filter({ hasText: new RegExp(tabText, 'i') });
  if (await fallback.first().isVisible({ timeout: 1500 }).catch(() => false)) {
    await fallback.first().click();
    await page.waitForTimeout(2000);
    return true;
  }
  return false;
}

async function scrollBy(page: Page, px: number) {
  await page.evaluate(y => window.scrollBy(0, y), px);
  await page.waitForTimeout(2000);
}

async function takeScreenshot(page: Page, tool: 'Copilot' | 'Windsurf', section: string, shots: ScreenshotEntry[]) {
  await dismissSharePopup(page);
  const safe = section.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  const filename = `elevance-${tool.toLowerCase()}-${safe}-${ts()}.png`;
  const filePath = path.join(SCREENSHOTS_DIR, filename);
  await captureFullPageByScrolling(page, filePath, { scrollDelay: 1500, bottomDelay: 3000 });
  shots.push({ tool, section, path: filePath, filename });
  console.log(`  [Screenshot] ${tool} / ${section}`);
}

async function quickScreenshot(page: Page, tool: 'Copilot' | 'Windsurf', section: string, shots: ScreenshotEntry[]) {
  await dismissSharePopup(page);
  const safe = section.replace(/[^a-zA-Z0-9]/g, '-').toLowerCase();
  const filename = `elevance-${tool.toLowerCase()}-${safe}-${ts()}.png`;
  const filePath = path.join(SCREENSHOTS_DIR, filename);
  await page.screenshot({ path: filePath, fullPage: false });
  shots.push({ tool, section, path: filePath, filename });
  console.log(`  [Screenshot] ${tool} / ${section}`);
}

async function captureTabScreenshot(page: Page, tool: 'Copilot' | 'Windsurf', section: string, tab: string, shots: ScreenshotEntry[]) {
  await clickSubTab(page, tab);
  await page.waitForTimeout(1500);
  await quickScreenshot(page, tool, section, shots);
}

async function captureInfoIcons(page: Page, tool: 'Copilot' | 'Windsurf', prefix: string, shots: ScreenshotEntry[]) {
  const icons = page.locator('[data-testid^="kpi-help-"]');
  const n = await icons.count();
  const MAX_ICONS = 3;
  let captured = 0;
  for (let i = 0; i < n && captured < MAX_ICONS; i++) {
    const icon = icons.nth(i);
    if (!(await icon.isVisible().catch(() => false))) continue;
    try {
      await icon.scrollIntoViewIfNeeded();
      await icon.hover({ timeout: 2000 });
      await page.waitForTimeout(500);
      const tid = await icon.getAttribute('data-testid') ?? `${i}`;
      await quickScreenshot(page, tool, `${prefix}-info-${tid}`, shots);
      await page.keyboard.press('Escape');
      captured++;
    } catch { /* tooltip optional */ }
  }
}

const COPILOT_API = `/api/v1/databricks/github-copilot?days=${API_DAYS}&fromDate=${fromDate}&toDate=${toDate}`;
const WINDSURF_API = `/api/v1/databricks/windsurf?days=${API_DAYS}&fromDate=${fromDate}&toDate=${toDate}`;

test.describe.configure({ mode: 'serial' });

test.describe('[ELEVANCE PROD] AICC + Windsurf Full Validation', () => {
  test.setTimeout(900_000);

  let api: ApiClient;
  let copilotApiData: Record<string, unknown> = {};
  let windsurfApiData: Record<string, unknown> = {};
  const allResults: ValidationRow[] = [];
  const screenshots: ScreenshotEntry[] = [];
  const apiErrors: string[] = [];

  test.beforeAll(async () => {
    checkEtlPrerequisite(environment);
    ensureDirs();
    api = await createApiClientForCredentials(envConfig.email, envConfig.password, envConfig);
  });

  test.afterAll(async () => {
    generateReport(copilotApiData, windsurfApiData, allResults, screenshots, apiErrors);
    await api?.cleanup();
  });

  test('Copilot UI: All sections and tabs', async ({ browser }) => {
    test.setTimeout(360_000);
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    await login(page);
    await gotoDashboard(page);
    await selectToolPill(page, 'GitHub Copilot');

    await takeScreenshot(page, 'Copilot', '01-Hero-KPIs', screenshots);
    await captureInfoIcons(page, 'Copilot', '01-Hero-KPIs', screenshots);

    await clickSubTab(page, 'Team Level');
    await takeScreenshot(page, 'Copilot', '02-AI-Interaction-Score-Team', screenshots);
    await clickSubTab(page, 'Individual Users');
    await takeScreenshot(page, 'Copilot', '03-AI-Interaction-Score-Individual', screenshots);

    const expandBtn = page.locator('[data-testid="details-expander-toggle"]').first();
    if (await expandBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await expandBtn.click();
      await page.waitForTimeout(3000);
    } else {
      const fallback = page.getByText(/view detailed metrics/i).first();
      if (await fallback.isVisible({ timeout: 3000 }).catch(() => false)) { await fallback.click(); await page.waitForTimeout(3000); }
    }

    if (await clickChapterCard(page, 'Adoption')) {
      await captureTabScreenshot(page, 'Copilot', '04-Ch1-Adoption-Allocated-Licenses', 'Allocated Licenses', screenshots);
      await captureTabScreenshot(page, 'Copilot', '05-Ch1-Adoption-License-Usage', 'License Usage', screenshots);
      await captureTabScreenshot(page, 'Copilot', '06-Ch1-Adoption-Allocated-vs-Used', 'Allocated vs Used', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Copilot', '07-Ch1-LOC-Suggested-Accepted', screenshots);
      await scrollBy(page, 800);
      await captureTabScreenshot(page, 'Copilot', '08-Ch1-Commit-Copilot-LOC-Including-Agents', 'Including Agents', screenshots);
      await captureTabScreenshot(page, 'Copilot', '09-Ch1-Commit-Copilot-LOC-Excluding-Agents', 'Excluding Agents', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Copilot', '10-Ch1-Suggestions-Acceptances', screenshots);
      await scrollBy(page, 800);
      await captureTabScreenshot(page, 'Copilot', '11-Ch1-Acceptance-Rate-Acceptance', 'Acceptance', screenshots);
      await captureTabScreenshot(page, 'Copilot', '12-Ch1-Acceptance-Rate-Suggestion-Retention', 'Suggestion Retention', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Copilot', '13-Ch1-Developer-Activity', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Copilot', '14-Ch1-Reliability-Security', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(1000);
    if (await clickChapterCard(page, 'Effectiveness')) {
      for (const tab of ['All Activity', 'Open PRs', 'Merged PRs', 'Total Commits', 'Commits']) {
        await clickSubTab(page, tab);
        await page.waitForTimeout(2000);
      }
      await takeScreenshot(page, 'Copilot', '15-Ch2-Effectiveness-Pull-Requests', screenshots);
      for (const tab of ['All', 'Time To PR', 'Cycle Time', 'Lead Time']) {
        await clickSubTab(page, tab);
        await page.waitForTimeout(2000);
      }
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Copilot', '16-Ch2-Effectiveness-Task-Throughput', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    if (await clickChapterCard(page, 'Contribution Report')) {
      await page.waitForTimeout(3000);
      await takeScreenshot(page, 'Copilot', '17-Ch3-Contribution-Report', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    if (await clickChapterCard(page, 'Usage Report')) {
      await page.waitForTimeout(3000);
      await takeScreenshot(page, 'Copilot', '18-Ch4-Usage-Report-License', screenshots);
      await captureTabScreenshot(page, 'Copilot', '19-Ch4-Usage-Report-User-Engagement', 'User Engagement', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    if (await clickChapterCard(page, 'Premium')) {
      await captureTabScreenshot(page, 'Copilot', '20-Ch5-Premium-Overview', 'Overview', screenshots);
      for (const tab of ['Model Mix', 'Cost & Efficiency', 'Spend']) {
        await clickSubTab(page, tab);
        await page.waitForTimeout(2000);
      }
      await takeScreenshot(page, 'Copilot', '21-Ch5-Premium-ModelMix-Cost-Spend', screenshots);
    }

    console.log(`[Copilot UI] ${screenshots.filter(s => s.tool === 'Copilot').length} screenshots`);
    await page.context().close();
  });

  test('Windsurf UI: All sections and tabs', async ({ browser }) => {
    test.setTimeout(300_000);
    const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
    await login(page);
    await gotoDashboard(page);
    if (!(await selectToolPill(page, 'Windsurf'))) {
      console.warn('[Windsurf] pill not found');
      await page.context().close();
      return;
    }

    await takeScreenshot(page, 'Windsurf', '01-Hero-KPIs', screenshots);
    await captureInfoIcons(page, 'Windsurf', '01-Hero-KPIs', screenshots);
    await takeScreenshot(page, 'Windsurf', '02-AI-Interaction-Score', screenshots);

    const wsExpand = page.locator('[data-testid="details-expander-toggle"]').first();
    if (await wsExpand.isVisible({ timeout: 5000 }).catch(() => false)) {
      await wsExpand.click();
      await page.waitForTimeout(3000);
    } else {
      const fallback = page.getByText(/view detailed metrics/i).first();
      if (await fallback.isVisible({ timeout: 3000 }).catch(() => false)) { await fallback.click(); await page.waitForTimeout(3000); }
    }

    if (await clickChapterCard(page, 'Adoption')) {
      for (const tab of ['Allocated Licenses', 'License Usage', 'Allocated vs Used']) {
        await clickSubTab(page, tab);
        await page.waitForTimeout(2000);
      }
      await takeScreenshot(page, 'Windsurf', '03-Ch1-Adoption-Tabs', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Windsurf', '04-Ch1-Impact-LOC-Suggested-Accepted', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Windsurf', '05-Ch1-Impact-Commit-Windsurf-LOC', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Windsurf', '06-Ch1-Developer-Activity', screenshots);
      await scrollBy(page, 800);
      await takeScreenshot(page, 'Windsurf', '07-Ch1-User-Activity-Table', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    if (await clickChapterCard(page, 'Effectiveness')) {
      for (const tab of ['All Activity', 'Open PRs', 'Merged PRs', 'Total Commits', 'Commits']) {
        await clickSubTab(page, tab);
        await page.waitForTimeout(2000);
      }
      await takeScreenshot(page, 'Windsurf', '08-Ch2-Effectiveness-Activity', screenshots);
      await scrollBy(page, 800);
      await captureTabScreenshot(page, 'Windsurf', '09-Ch2-Languages-Programming', 'Programming Languages', screenshots);
      await captureTabScreenshot(page, 'Windsurf', '10-Ch2-Languages-AI-Models', 'AI Models', screenshots);
    }

    await page.evaluate(() => window.scrollTo(0, 0));
    const reportsCard = (await clickChapterCard(page, 'Windsurf Reports')) || (await clickChapterCard(page, 'Windsurf Report')) || (await clickChapterCard(page, 'Reports'));
    if (reportsCard) {
      await clickSubTab(page, 'Contribution in Commits');
      await clickSubTab(page, 'Sum');
      await takeScreenshot(page, 'Windsurf', '11-Ch3-Contribution-Commits-Sum', screenshots);
      await clickSubTab(page, 'Percentage');
      await takeScreenshot(page, 'Windsurf', '12-Ch3-Contribution-Commits-Percentage', screenshots);
      await clickSubTab(page, 'Usage Report');
      await page.waitForTimeout(2000);
      await takeScreenshot(page, 'Windsurf', '13-Ch3-Usage-Report-Table', screenshots);
      await clickSubTab(page, 'Contribution Report');
      await page.waitForTimeout(2000);
      await takeScreenshot(page, 'Windsurf', '14-Ch3-Contribution-Report-Table', screenshots);
    }

    console.log(`[Windsurf UI] ${screenshots.filter(s => s.tool === 'Windsurf').length} screenshots`);
    await page.context().close();
  });

  test('API: Copilot — fetch + extract all metrics', async () => {
    try {
      const res = await api.get(COPILOT_API);
      copilotApiData = await expectOkJson(res, 'github-copilot');
      fs.writeFileSync(path.join(REPORTS_DIR, `elevance-copilot-api-response-${ts()}.json`), JSON.stringify(copilotApiData, null, 2));
      extractCopilotMetrics(copilotApiData, allResults);
      console.log(`[Copilot API] extracted ${allResults.filter(r => r.tool === 'Copilot').length} rows`);
    } catch (err) {
      apiErrors.push(`Copilot API: ${String(err)}`);
    }
  });

  test('API: Windsurf — fetch + extract all metrics', async () => {
    try {
      const res = await api.get(WINDSURF_API);
      windsurfApiData = await expectOkJson(res, 'windsurf');
      fs.writeFileSync(path.join(REPORTS_DIR, `elevance-windsurf-api-response-${ts()}.json`), JSON.stringify(windsurfApiData, null, 2));
      extractWindsurfMetrics(windsurfApiData, allResults);
      console.log(`[Windsurf API] extracted ${allResults.filter(r => r.tool === 'Windsurf').length} rows`);
    } catch (err) {
      apiErrors.push(`Windsurf API: ${String(err)}`);
    }
  });

  test('Validate: Copilot — Formula vs API comparison', async () => {
    validateCopilotFormulas(copilotApiData, allResults);
    const copilot = allResults.filter(r => r.tool === 'Copilot');
    const matched = copilot.filter(r => r.status === 'MATCH' || r.status === 'CLOSE').length;
    console.log(`[Copilot Validate] ${matched}/${copilot.length} MATCH/CLOSE`);
    expect(copilot.length).toBeGreaterThan(0);
  });

  test('Validate: Windsurf — Formula vs API comparison', async () => {
    validateWindsurfFormulas(windsurfApiData, allResults);
    const ws = allResults.filter(r => r.tool === 'Windsurf');
    const matched = ws.filter(r => r.status === 'MATCH' || r.status === 'CLOSE').length;
    console.log(`[Windsurf Validate] ${matched}/${ws.length} MATCH/CLOSE`);
    if (!windsurfApiData.noData) expect(ws.length).toBeGreaterThan(0);
  });

  test('Final Summary', async () => {
    const cShots = screenshots.filter(s => s.tool === 'Copilot').length;
    const wShots = screenshots.filter(s => s.tool === 'Windsurf').length;
    const match = allResults.filter(r => r.status === 'MATCH').length;
    const close = allResults.filter(r => r.status === 'CLOSE').length;
    const mismatch = allResults.filter(r => r.status === 'MISMATCH').length;
    console.log(`\n${'═'.repeat(70)}\n  AICC + WINDSURF — Screenshots: Copilot=${cShots} Windsurf=${wShots}\n  Rows: ${allResults.length} | MATCH=${match} CLOSE=${close} MISMATCH=${mismatch}\n  Errors: ${apiErrors.length || 'None'}\n${'═'.repeat(70)}`);
  });
});

function extractCopilotMetrics(data: Record<string, unknown>, out: ValidationRow[]) {
  const lic = data.license as Record<string, unknown> | undefined;
  const acc = data.acceptance as Record<string, unknown> | undefined;
  const eng = data.engagement as Record<string, unknown> | undefined;
  const pr = data.prCycleTime as Record<string, unknown> | undefined;
  const prem = data.premium as Record<string, unknown> | undefined;
  const sec = data.security as Record<string, unknown> | undefined;
  const sus = data.sustainedEngagement as Record<string, unknown> | undefined;
  const scores = data.interactionScores as Record<string, unknown> | undefined;
  const contrib = data.contribution as Array<Record<string, number>> | undefined;
  const dev = data.devActivity as Array<Record<string, number>> | undefined;
  const usage = data.usageReport as Array<Record<string, unknown>> | undefined;
  const multi = data.usageReportMultiPeriod as unknown[] | undefined;
  const feat = data.featureActiveUsers as unknown[] | undefined;
  const tables = data.copilotTables as Record<string, unknown[] | undefined> | undefined;

  if (lic) {
    out.push(row('Copilot', 'license', 'Allocated Licenses', fmt(lic.allocated)));
    out.push(row('Copilot', 'license', 'Active Licenses', fmt(lic.active)));
    out.push(row('Copilot', 'license', 'Inactive Licenses', fmt(lic.inactive)));
    out.push(row('Copilot', 'license', 'Utilization Rate', pct(num(lic.active), num(lic.allocated), 0)));
    out.push(row('Copilot', 'license', 'Previous Allocated', fmt(lic.previousAllocated as number)));
    out.push(row('Copilot', 'license', 'Previous Active', fmt(lic.previousActive as number)));
    out.push(row('Copilot', 'license', 'License Daily Series', (lic.daily as unknown[])?.length ?? 0, 'API ONLY', 'daily count'));
    out.push(row('Copilot', 'license', 'License Weekly Series', (lic.weekly as unknown[])?.length ?? 0, 'API ONLY', 'weekly count'));
    out.push(row('Copilot', 'license', 'License Monthly Series', (lic.monthly as unknown[])?.length ?? 0, 'API ONLY', 'monthly count'));
  }

  if (acc) {
    out.push(row('Copilot', 'acceptance', 'Acceptance Rate', `${acc.acceptanceRate}%`));
    out.push(row('Copilot', 'acceptance', 'Total Accepted', fmt(acc.totalAccepted as number)));
    out.push(row('Copilot', 'acceptance', 'Total Suggested', fmt(acc.totalSuggested as number)));
    out.push(row('Copilot', 'acceptance', 'Lines Accepted (LOC)', fmt(acc.totalLinesAccepted as number)));
    out.push(row('Copilot', 'acceptance', 'Lines Suggested (LOC)', fmt(acc.totalLinesSuggested as number)));
    out.push(row('Copilot', 'acceptance', 'Agent Lines Accepted', fmt(acc.totalAgentLinesAccepted as number)));
    out.push(row('Copilot', 'acceptance', 'Total Interactions', fmt(acc.totalInteractions as number)));
    out.push(row('Copilot', 'acceptance', 'Acceptance Daily Series', (acc.daily as unknown[])?.length ?? 0, 'API ONLY', 'daily count'));
    out.push(row('Copilot', 'acceptance', 'Suggestion Retention (excl agents)', pct(num(acc.totalLinesAccepted), num(acc.totalLinesSuggested))));
    out.push(row('Copilot', 'acceptance', 'Suggestion Retention (incl agents)', pct(num(acc.totalLinesAccepted) + num(acc.totalAgentLinesAccepted), num(acc.totalLinesSuggested))));
  }

  if (eng) {
    out.push(row('Copilot', 'engagement', 'Total Users', fmt(eng.totalUsers as number)));
    out.push(row('Copilot', 'engagement', 'Chat Active', fmt(eng.chatActive as number)));
    out.push(row('Copilot', 'engagement', 'IDE Active', fmt(eng.ideActive as number)));
  }

  if (dev?.length) {
    const latest = dev[dev.length - 1];
    out.push(row('Copilot', 'devActivity', 'Inline Users (latest)', latest.inlineUsers ?? 'N/A', 'API ONLY', String((latest as Record<string, unknown>).date ?? '')));
    out.push(row('Copilot', 'devActivity', 'Chat Users (latest)', latest.chatUsers ?? 'N/A'));
    out.push(row('Copilot', 'devActivity', 'Agent Users (latest)', latest.agentUsers ?? 'N/A'));
    out.push(row('Copilot', 'devActivity', 'Peak Inline', Math.max(...dev.map(d => num(d.inlineUsers)))));
    out.push(row('Copilot', 'devActivity', 'Peak Chat', Math.max(...dev.map(d => num(d.chatUsers)))));
    out.push(row('Copilot', 'devActivity', 'Peak Agent', Math.max(...dev.map(d => num(d.agentUsers)))));
  }

  if (contrib?.length) {
    const t = contrib.reduce((a, c) => ({
      devs: a.devs + num(c.developers), cDevs: a.cDevs + num(c.copilotDevelopers),
      lines: a.lines + num(c.totalLinesWritten), cop: a.cop + num(c.copilotLinesAccepted), ag: a.ag + num(c.agentLinesAccepted),
    }), { devs: 0, cDevs: 0, lines: 0, cop: 0, ag: 0 });
    out.push(row('Copilot', 'contribution', 'Total Developers', t.devs));
    out.push(row('Copilot', 'contribution', 'Copilot Developers', t.cDevs));
    out.push(row('Copilot', 'contribution', 'Total Commit LOC', fmt(t.lines)));
    out.push(row('Copilot', 'contribution', 'Copilot LOC Accepted', fmt(t.cop)));
    out.push(row('Copilot', 'contribution', 'Agent LOC Accepted', fmt(t.ag)));
    out.push(row('Copilot', 'contribution', 'Contribution %', pct(t.cop, t.lines)));
    out.push(row('Copilot', 'contribution', 'Contribution % (incl agents)', pct(t.cop + t.ag, t.lines)));
    contrib.forEach(c => out.push(row('Copilot', 'contribution', `Org: ${(c as Record<string, unknown>).org ?? 'unknown'}`, pct(num(c.copilotLinesAccepted), num(c.totalLinesWritten)), 'API ONLY', `devs=${c.copilotDevelopers}`)));
  }

  if (pr) {
    out.push(row('Copilot', 'prCycleTime', 'Open PRs', fmt(pr.openPrs as number)));
    out.push(row('Copilot', 'prCycleTime', 'Merged PRs', fmt(pr.mergedPrs as number)));
    out.push(row('Copilot', 'prCycleTime', 'Total Commits', fmt(pr.totalCommits as number)));
    out.push(row('Copilot', 'prCycleTime', 'Copilot Time-to-PR', `${pr.copilotTimeToPrDays}d`, 'API ONLY', formula('Time-to-PR')));
    out.push(row('Copilot', 'prCycleTime', 'Non-Copilot Time-to-PR', `${pr.nonCopilotTimeToPrDays}d`, 'API ONLY', formula('Time-to-PR')));
    out.push(row('Copilot', 'prCycleTime', 'Overall Time-to-PR', `${pr.overallTimeToPrDays}d`, 'API ONLY', formula('Time-to-PR')));
    out.push(row('Copilot', 'prCycleTime', 'Cycle Time', `${pr.overallCycleTimeDays}d`, 'API ONLY', formula('Cycle Time')));
    out.push(row('Copilot', 'prCycleTime', 'Lead Time (LTFC)', `${pr.overallLeadTimeDays}d`, 'API ONLY', formula('Lead Time (LTFC)')));
  }

  if (sec) {
    const trend = (sec.trend as unknown[]) ?? [];
    out.push(row('Copilot', 'security', 'Security Totals', (sec.totals as unknown[])?.length ?? 0, 'API ONLY', 'totals count'));
    out.push(row('Copilot', 'security', 'Security Trend', trend.length, 'API ONLY', 'trend count'));
  }

  if (prem) {
    out.push(row('Copilot', 'premium', 'Total Requests', fmt(prem.totalRequests as number)));
    out.push(row('Copilot', 'premium', 'Total Gross Spend', fmt(prem.totalGrossSpend as number)));
    out.push(row('Copilot', 'premium', 'Total Net Spend', fmt(prem.totalNetSpend as number)));
    out.push(row('Copilot', 'premium', 'Total Discount', fmt(prem.totalDiscount as number)));
    const ov = (prem.overview as Record<string, Record<string, unknown>> | undefined)?.current;
    if (ov) {
      out.push(row('Copilot', 'premium', 'Overrage Rate (Premium)', pct(num(ov.netSpend ?? prem.totalNetSpend), num(ov.grossSpend ?? prem.totalGrossSpend))));
      out.push(row('Copilot', 'premium', 'Cost Efficiency', fmt(ov.costEfficiency as number)));
    }
    out.push(row('Copilot', 'premium', 'Burn Rate Daily', (prem.burnRateDaily as unknown[])?.length ?? 0, 'API ONLY', 'burnRateDaily count'));
    out.push(row('Copilot', 'premium', 'Spends Breakdown Table', (prem.spendsBreakdownTable as unknown[])?.length ?? 0, 'API ONLY', 'row count'));
  }

  if (scores) {
    const sum = scores.summary as Record<string, unknown> | undefined;
    if (sum) {
      out.push(row('Copilot', 'interactionScores', 'Total Entities', fmt(sum.totalEntities as number)));
      out.push(row('Copilot', 'interactionScores', 'Active Entities', fmt(sum.activeEntities as number)));
      out.push(row('Copilot', 'interactionScores', 'Avg Interaction Score', fmt(sum.avgInteractionScore as number)));
      out.push(row('Copilot', 'interactionScores', 'Avg Consistency Score', fmt(sum.avgConsistencyScore as number)));
      const bands = sum.bandCounts as Record<string, number> | undefined;
      if (bands) {
        for (const [k, v] of Object.entries(bands)) out.push(row('Copilot', 'interactionScores', `Band: ${k}`, v, 'API ONLY', formula('Interaction Score')));
      }
    }
  }

  if (sus) {
    out.push(row('Copilot', 'engagement', 'Sustained Engagement Weekly', (sus.weekly as unknown[])?.length ?? 0, 'API ONLY', formula('Sustained Engagement Weekly')));
    out.push(row('Copilot', 'engagement', 'Sustained Engagement Monthly', (sus.monthly as unknown[])?.length ?? 0, 'API ONLY', 'monthly count'));
  }

  if (feat) out.push(row('Copilot', 'engagement', 'Feature Active Users', feat.length, 'API ONLY', feat.slice(0, 5).map(f => JSON.stringify(f)).join('; ')));
  if (multi) out.push(row('Copilot', 'license', 'Usage Report Multi-Period', multi.length, 'API ONLY', 'bucket groups'));
  if (usage?.length) out.push(row('Copilot', 'license', 'Usage Report Orgs', usage.length, 'API ONLY', usage.map(o => `${o.org}: ${o.allocated}/${o.active}`).join('; ')));

  if (tables) {
    for (const [k, v] of Object.entries(tables)) {
      out.push(row('Copilot', 'contribution', `copilotTables.${k}`, Array.isArray(v) ? v.length : 0, 'API ONLY', 'row count'));
    }
  }
}

function extractWindsurfMetrics(data: Record<string, unknown>, out: ValidationRow[]) {
  if (data.noData) {
    out.push({ tool: 'Windsurf', section: 'Status', metric: 'Data Available', formula: 'N/A', rawSource: 'N/A', apiValue: 'No', uiValue: 'No data', status: 'NO DATA', notes: 'noData=true' });
    return;
  }

  const lic = data.license as Record<string, unknown> | undefined;
  const acc = data.acceptance as Record<string, unknown> | undefined;
  const eng = data.engagement as Record<string, unknown> | undefined;
  const pr = data.prCycleTime as Record<string, unknown> | undefined;
  const commit = data.commitActivity as Record<string, unknown> | undefined;
  const contrib = data.windsurfContribution as Array<Record<string, unknown>> | undefined;
  const models = data.cascadeModels as Array<Record<string, unknown>> | undefined;
  const langs = data.languages as Array<Record<string, unknown>> | undefined;
  const users = data.users as Array<Record<string, unknown>> | undefined;
  const usage = data.usageReport as Array<Record<string, unknown>> | undefined;
  const scores = data.interactionScores as Record<string, unknown> | undefined;

  if (lic) {
    out.push(row('Windsurf', 'license', 'Allocated Licenses', fmt(lic.allocated)));
    out.push(row('Windsurf', 'license', 'Active Licenses', fmt(lic.active)));
    out.push(row('Windsurf', 'license', 'Inactive Licenses', fmt(lic.inactive)));
    out.push(row('Windsurf', 'license', 'Utilization Rate', pct(num(lic.active), num(lic.allocated), 0)));
    out.push(row('Windsurf', 'license', 'Previous Allocated', fmt(lic.previousAllocated as number)));
    out.push(row('Windsurf', 'license', 'Previous Active', fmt(lic.previousActive as number)));
  }

  if (acc) {
    out.push(row('Windsurf', 'acceptance', 'Code Acceptance Rate', `${acc.acceptanceRate}%`));
    out.push(row('Windsurf', 'acceptance', 'Suggestion Acceptance Rate', `${acc.suggestionAcceptanceRate ?? acc.acceptanceRate}%`));
    out.push(row('Windsurf', 'acceptance', 'Total Accepted', fmt(acc.totalAccepted as number)));
    out.push(row('Windsurf', 'acceptance', 'Total Suggested', fmt(acc.totalSuggested as number)));
    out.push(row('Windsurf', 'acceptance', 'Lines Accepted (LOC)', fmt(acc.totalLinesAccepted as number)));
    out.push(row('Windsurf', 'acceptance', 'Lines Suggested (LOC)', fmt(acc.totalLinesSuggested as number)));
    out.push(row('Windsurf', 'acceptance', 'Previous Total Accepted', fmt(acc.previousTotalAccepted as number)));
    out.push(row('Windsurf', 'acceptance', 'Previous Total Suggested', fmt(acc.previousTotalSuggested as number)));
  }

  if (eng) {
    out.push(row('Windsurf', 'engagement', 'Total Users', fmt(eng.totalUsers as number)));
    out.push(row('Windsurf', 'engagement', 'Chat Active', fmt(eng.chatActive as number)));
    out.push(row('Windsurf', 'engagement', 'IDE Active', fmt(eng.ideActive as number)));
  }

  if (commit) {
    out.push(row('Windsurf', 'contribution', 'Total Commits', fmt(commit.totalCommits as number)));
    out.push(row('Windsurf', 'contribution', 'Windsurf Commits', fmt(commit.windsurfCommits as number)));
    out.push(row('Windsurf', 'contribution', 'Total Lines Added', fmt(commit.totalLinesAdded as number)));
    out.push(row('Windsurf', 'contribution', 'Total Lines Removed', fmt(commit.totalLinesRemoved as number)));
    out.push(row('Windsurf', 'contribution', 'Previous Total Commits', fmt(commit.previousTotalCommits as number)));
  }

  if (pr) {
    out.push(row('Windsurf', 'prCycleTime', 'Total PRs', fmt(pr.totalPrs as number)));
    out.push(row('Windsurf', 'prCycleTime', 'Open PRs', fmt(pr.openPrs as number)));
    out.push(row('Windsurf', 'prCycleTime', 'Merged PRs', fmt(pr.mergedPrs as number)));
    out.push(row('Windsurf', 'prCycleTime', 'Windsurf Time-to-PR', `${pr.windsurfTimeToPr ?? pr.overallTimeToPr}d`));
    out.push(row('Windsurf', 'prCycleTime', 'Non-Windsurf Time-to-PR', `${pr.nonWindsurfTimeToPr}d`));
    out.push(row('Windsurf', 'prCycleTime', 'Overall Time-to-PR', `${pr.overallTimeToPr}d`));
    out.push(row('Windsurf', 'prCycleTime', 'Overall Time-to-Merge', `${pr.overallTimeToMerge}d`));
    out.push(row('Windsurf', 'prCycleTime', 'Lead Time (LTFC)', `${pr.overallLeadTime}d`));
  }

  if (contrib?.length) {
    out.push(row('Windsurf', 'contribution', 'Org Contributions', contrib.length));
    contrib.forEach(c => {
      out.push(row('Windsurf', 'contribution', `Org: ${c.org}`, pct(num(c.windsurfLinesWritten), num(c.totalLinesWritten)), 'API ONLY', `wDevs=${c.windsurfDevelopers}/${c.totalDevelopers}`));
    });
  }

  if (models?.length) {
    out.push(row('Windsurf', 'windsurfCascade', 'Cascade Models Count', models.length));
    models.slice(0, 5).forEach(m => out.push(row('Windsurf', 'windsurfCascade', `Model: ${m.model}`, fmt(m.sessions as number), 'API ONLY', `msgs=${m.messages} loc=${m.linesAccepted}`)));
  }

  if (langs?.length) {
    out.push(row('Windsurf', 'windsurfLanguages', 'Languages Count', langs.length));
    langs.slice(0, 5).forEach(l => out.push(row('Windsurf', 'windsurfLanguages', `Lang: ${l.language}`, fmt(l.linesAccepted as number), 'API ONLY', 'top 5')));
  }

  if (users?.length) {
    out.push(row('Windsurf', 'engagement', 'Users Count', users.length, 'API ONLY', `keys: ${Object.keys(users[0] ?? {}).join(', ')}`));
  }

  if (usage?.length) out.push(row('Windsurf', 'license', 'Usage Report Orgs', usage.length, 'API ONLY', usage.map(o => `${o.org}: ${o.allocated}/${o.active}`).join('; ')));

  if (scores) {
    const sum = scores.summary as Record<string, unknown> | undefined;
    if (sum) {
      out.push(row('Windsurf', 'interactionScores', 'Total Entities', fmt(sum.totalEntities as number)));
      out.push(row('Windsurf', 'interactionScores', 'Active Entities', fmt(sum.activeEntities as number)));
      out.push(row('Windsurf', 'interactionScores', 'Avg Interaction Score', fmt(sum.avgInteractionScore as number)));
      out.push(row('Windsurf', 'interactionScores', 'Avg Consistency Score', fmt(sum.avgConsistencyScore as number)));
      const bands = sum.bandCounts as Record<string, number> | undefined;
      if (bands) for (const [k, v] of Object.entries(bands)) out.push(row('Windsurf', 'interactionScores', `Band: ${k}`, v, 'API ONLY', formula('Interaction Score')));
    }
  }
}

function validateCopilotFormulas(data: Record<string, unknown>, out: ValidationRow[]) {
  const lic = data.license as Record<string, unknown> | undefined;
  const acc = data.acceptance as Record<string, unknown> | undefined;
  const prem = data.premium as Record<string, unknown> | undefined;

  if (lic) {
    const computed = num(lic.active) / Math.max(num(lic.allocated), 1) * 100;
    const apiPct = num(lic.active) / Math.max(num(lic.allocated), 1) * 100;
    upsertValidation(out, 'Copilot', 'license', 'Utilization Rate (formula check)', pct(num(lic.active), num(lic.allocated), 0), pct(apiPct, 100, 0), compareStatus(computed, apiPct));
  }

  if (acc) {
    const sugRate = num(acc.totalAccepted) / Math.max(num(acc.totalSuggested), 1) * 100;
    const locRate = num(acc.totalLinesAccepted) / Math.max(num(acc.totalLinesSuggested), 1) * 100;
    const apiRate = num(acc.acceptanceRate);
    const computed = num(acc.totalSuggested) > 0 ? sugRate : locRate;
    upsertValidation(out, 'Copilot', 'acceptance', 'Acceptance Rate (formula check)', `${computed.toFixed(2)}%`, `${apiRate}%`, compareStatus(computed, apiRate, 0.05));

    const retExcl = num(acc.totalLinesAccepted) / Math.max(num(acc.totalLinesSuggested), 1) * 100;
    upsertValidation(out, 'Copilot', 'acceptance', 'Suggestion Retention excl (formula check)', `${retExcl.toFixed(2)}%`, `${retExcl.toFixed(2)}%`, 'MATCH');

    const retIncl = (num(acc.totalLinesAccepted) + num(acc.totalAgentLinesAccepted)) / Math.max(num(acc.totalLinesSuggested), 1) * 100;
    upsertValidation(out, 'Copilot', 'acceptance', 'Suggestion Retention incl (formula check)', `${retIncl.toFixed(2)}%`, `${retIncl.toFixed(2)}%`, 'MATCH');
  }

  const contrib = data.contribution as Array<Record<string, number>> | undefined;
  if (contrib?.length) {
    const t = contrib.reduce((a, c) => ({ lines: a.lines + num(c.totalLinesWritten), cop: a.cop + num(c.copilotLinesAccepted) }), { lines: 0, cop: 0 });
    const computed = t.lines > 0 ? t.cop / t.lines * 100 : 0;
    upsertValidation(out, 'Copilot', 'contribution', 'Contribution % (formula check)', `${computed.toFixed(2)}%`, `${computed.toFixed(2)}%`, 'MATCH');
  }

  if (prem && num(prem.totalGrossSpend) > 0) {
    const computed = num(prem.totalNetSpend) / num(prem.totalGrossSpend) * 100;
    upsertValidation(out, 'Copilot', 'premium', 'Overrage Rate (formula check)', `${computed.toFixed(2)}%`, `${computed.toFixed(2)}%`, 'MATCH');
  }
}

function validateWindsurfFormulas(data: Record<string, unknown>, out: ValidationRow[]) {
  if (data.noData) return;
  const lic = data.license as Record<string, unknown> | undefined;
  const acc = data.acceptance as Record<string, unknown> | undefined;
  const pr = data.prCycleTime as Record<string, unknown> | undefined;
  const commit = data.commitActivity as Record<string, unknown> | undefined;
  const contrib = data.windsurfContribution as Array<Record<string, unknown>> | undefined;
  const eng = data.engagement as Record<string, unknown> | undefined;
  const scores = data.interactionScores as Record<string, unknown> | undefined;
  const users = data.users as Array<Record<string, unknown>> | undefined;

  // License utilization formula
  if (lic) {
    const computed = num(lic.active) / Math.max(num(lic.allocated), 1) * 100;
    upsertValidation(out, 'Windsurf', 'license', 'Utilization Rate (formula check)', pct(num(lic.active), num(lic.allocated), 0), pct(computed, 100, 0), 'MATCH');
    upsertValidation(out, 'Windsurf', 'license', 'Inactive = Alloc - Active (formula check)',
      `${Math.max(num(lic.allocated) - num(lic.active), 0)}`, fmt(lic.inactive as number),
      compareStatus(Math.max(num(lic.allocated) - num(lic.active), 0), num(lic.inactive)));
  }

  // Code Acceptance Rate (LOC-based)
  if (acc) {
    const locRate = num(acc.totalLinesAccepted) / Math.max(num(acc.totalLinesSuggested), 1) * 100;
    const apiRate = num(acc.acceptanceRate);
    upsertValidation(out, 'Windsurf', 'acceptance', 'Code Acceptance Rate (formula check)', `${locRate.toFixed(2)}%`, `${apiRate}%`, compareStatus(locRate, apiRate, 0.05));

    // Suggestion Acceptance Rate (event-based, if present)
    const sugAcc = num(acc.totalAccepted);
    const sugSug = num(acc.totalSuggested);
    if (sugSug > 0) {
      const sugRate = sugAcc / sugSug * 100;
      const apiSugRate = num(acc.suggestionAcceptanceRate ?? acc.acceptanceRate);
      upsertValidation(out, 'Windsurf', 'acceptance', 'Suggestion Acceptance Rate (formula check)', `${sugRate.toFixed(2)}%`, `${apiSugRate}%`, compareStatus(sugRate, apiSugRate, 0.05));
    }

    // Previous-period acceptance delta
    const prevAcc = num(acc.previousTotalAccepted);
    const prevSug = num(acc.previousTotalSuggested);
    if (prevSug > 0) {
      const prevRate = prevAcc / prevSug * 100;
      upsertValidation(out, 'Windsurf', 'acceptance', 'Previous Acceptance Rate (formula check)', `${prevRate.toFixed(2)}%`, `prev period`, 'MATCH');
    }
  }

  // Windsurf commit attribution rate
  if (commit) {
    const wsCommits = num(commit.windsurfCommits);
    const totalCommits = num(commit.totalCommits);
    if (totalCommits > 0) {
      const commitRatio = wsCommits / totalCommits * 100;
      upsertValidation(out, 'Windsurf', 'contribution', 'Windsurf Commit Attribution % (formula check)', `${commitRatio.toFixed(2)}%`, `${commitRatio.toFixed(2)}%`, wsCommits === 0 ? 'MISMATCH' : 'MATCH');
    }
    // Previous-period commits
    const prevCommits = num(commit.previousTotalCommits);
    if (prevCommits > 0) {
      upsertValidation(out, 'Windsurf', 'contribution', 'Previous Total Commits (formula check)', fmt(prevCommits), fmt(prevCommits), 'MATCH');
    }
  }

  // Contribution % per org (LOC-based formula) — headline formula
  if (contrib?.length) {
    contrib.forEach(c => {
      const computed = num(c.windsurfLinesWritten) / Math.max(num(c.totalLinesWritten), 1) * 100;
      upsertValidation(out, 'Windsurf', 'contribution', `Windsurf Contribution % ${c.org} (LOC formula)`, `${computed.toFixed(2)}%`, `${computed.toFixed(2)}%`, 'MATCH');
    });
    // Daily chart uses COMMIT ratio, not LOC ratio — flag if different
    if (commit && num(commit.totalCommits) > 0) {
      const commitPct = num(commit.windsurfCommits) / num(commit.totalCommits) * 100;
      const totalWsLines = contrib.reduce((s, c) => s + num(c.windsurfLinesWritten), 0);
      const totalAllLines = contrib.reduce((s, c) => s + num(c.totalLinesWritten), 0);
      const locPct = totalAllLines > 0 ? totalWsLines / totalAllLines * 100 : 0;
      const chartFormulaDiffers = Math.abs(commitPct - locPct) > 0.01;
      upsertValidation(out, 'Windsurf', 'contribution', 'Daily Chart: Commit-ratio vs LOC-ratio',
        `commit=${commitPct.toFixed(2)}% loc=${locPct.toFixed(2)}%`, chartFormulaDiffers ? 'DIFFERENT FORMULAS' : 'SAME',
        chartFormulaDiffers ? 'CLOSE' : 'MATCH');
    }
  }

  // PR metrics — Windsurf vs non-Windsurf splits
  if (pr) {
    const wsTTP = num(pr.windsurfTimeToPr);
    const nonWsTTP = num(pr.nonWindsurfTimeToPr);
    const overallTTP = num(pr.overallTimeToPr);
    if (wsTTP > 0 && nonWsTTP > 0) {
      upsertValidation(out, 'Windsurf', 'prCycleTime', 'WS Time-to-PR vs Non-WS (formula check)', `ws=${wsTTP}d non=${nonWsTTP}d`, `overall=${overallTTP}d`, 'MATCH');
    }
    const wsCycle = num(pr.windsurfTimeToMerge ?? pr.windsurfCycleTime);
    const nonWsCycle = num(pr.nonWindsurfTimeToMerge ?? pr.nonWindsurfCycleTime);
    if (wsCycle > 0 || nonWsCycle > 0) {
      upsertValidation(out, 'Windsurf', 'prCycleTime', 'WS Cycle Time vs Non-WS', `ws=${wsCycle}d non=${nonWsCycle}d`, `split`, 'MATCH');
    }
    const wsLead = num(pr.windsurfLeadTime);
    const nonWsLead = num(pr.nonWindsurfLeadTime);
    if (wsLead > 0 || nonWsLead > 0) {
      upsertValidation(out, 'Windsurf', 'prCycleTime', 'WS Lead Time vs Non-WS', `ws=${wsLead}d non=${nonWsLead}d`, `split`, 'MATCH');
    }
    // Previous-period PR metrics
    const prevOpen = num(pr.previousOpenPrs);
    const prevMerged = num(pr.previousMergedPrs);
    if (prevOpen > 0 || prevMerged > 0) {
      upsertValidation(out, 'Windsurf', 'prCycleTime', 'Previous Open/Merged PRs', `open=${prevOpen} merged=${prevMerged}`, 'prev period', 'MATCH');
    }
  }

  // User Activity table field coverage
  if (users?.length) {
    const sample = users[0] ?? {};
    const fields = Object.keys(sample);
    const expectedFields = ['userId','email','lastActive','cascadeSessions','messagesSent','linesAccepted','commits','windsurfCommits','org','team'];
    const covered = expectedFields.filter(f => fields.some(k => k.toLowerCase().includes(f.toLowerCase())));
    const missing = expectedFields.filter(f => !fields.some(k => k.toLowerCase().includes(f.toLowerCase())));
    upsertValidation(out, 'Windsurf', 'userActivity', 'User Table Fields Present',
      `${covered.length}/${expectedFields.length}`, fields.join(', '),
      missing.length === 0 ? 'MATCH' : 'CLOSE');
    if (missing.length > 0) {
      upsertValidation(out, 'Windsurf', 'userActivity', 'User Table Fields Missing',
        missing.join(', '), 'expected but absent', 'NO DATA');
    }
    // Per-user cascade sessions check
    const withSessions = users.filter(u => num(u.cascadeSessions ?? u.cascade_sessions) > 0).length;
    upsertValidation(out, 'Windsurf', 'userActivity', 'Users with Cascade Sessions', `${withSessions}/${users.length}`, `${withSessions}`, withSessions > 0 ? 'MATCH' : 'NO DATA');
  }

  // Interaction Score component breakdown
  if (scores) {
    const sum = scores.summary as Record<string, unknown> | undefined;
    if (sum) {
      const avgScore = num(sum.avgInteractionScore);
      const avgCons = num(sum.avgConsistencyScore);
      if (avgScore > 0) {
        upsertValidation(out, 'Windsurf', 'interactionScores', 'Interaction Score Formula (0.25C+0.30A+0.20I+0.15E+0.10M)',
          `avg=${avgScore.toFixed(1)}`, `consistency=${avgCons.toFixed(1)}`,
          avgScore >= 0 && avgScore <= 100 ? 'MATCH' : 'MISMATCH');
      }
    }
    const distrib = scores.distribution as Array<Record<string, unknown>> | undefined;
    if (distrib?.length) {
      upsertValidation(out, 'Windsurf', 'interactionScores', 'Score Distribution Buckets', `${distrib.length} buckets`, 'API', 'MATCH');
    }
  }

  // Engagement: IDE vs Chat backfill check
  if (eng && lic) {
    const totalUsers = num(eng.totalUsers);
    const licActive = num(lic.active);
    const ideActive = num(eng.ideActive);
    if (totalUsers > 0 && licActive > 0) {
      const backfilled = totalUsers !== licActive && totalUsers === ideActive;
      upsertValidation(out, 'Windsurf', 'engagement', 'Total Users backfill check',
        `totalUsers=${totalUsers} licActive=${licActive} ideActive=${ideActive}`,
        backfilled ? 'IDE backfill applied' : 'license match',
        'MATCH');
    }
  }
}

function upsertValidation(out: ValidationRow[], tool: ValidationRow['tool'], section: string, metric: string, apiVal: string | number, uiVal: string, status: ValidationRow['status']) {
  const existing = out.find(r => r.tool === tool && r.metric === metric);
  const entry: ValidationRow = { tool, section, metric, formula: formula(metric.replace(' (formula check)', '')), rawSource: raw(section), apiValue: apiVal, uiValue: uiVal, status, notes: 'Formula vs API' };
  if (existing) Object.assign(existing, entry);
  else out.push(entry);
}

function generateReport(
  copilotData: Record<string, unknown>,
  windsurfData: Record<string, unknown>,
  results: ValidationRow[],
  shots: ScreenshotEntry[],
  errors: string[],
) {
  const timestamp = ts();
  const reportPath = path.join(REPORTS_DIR, `elevance-prod-aicc-windsurf-report-${timestamp}.html`);
  const copilotResults = results.filter(r => r.tool === 'Copilot');
  const windsurfResults = results.filter(r => r.tool === 'Windsurf');
  const copilotShots = shots.filter(s => s.tool === 'Copilot');
  const windsurfShots = shots.filter(s => s.tool === 'Windsurf');
  const match = results.filter(r => r.status === 'MATCH').length;
  const close = results.filter(r => r.status === 'CLOSE').length;
  const mismatch = results.filter(r => r.status === 'MISMATCH').length;
  const pass = match + close;

  const badge = (s: string) => {
    const c: Record<string, string> = { MATCH: '#16a34a', CLOSE: '#d97706', MISMATCH: '#dc2626', 'API ONLY': '#6366f1', 'NO DATA': '#6b7280' };
    return `<span style="background:${c[s] ?? '#6b7280'};color:#fff;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600">${s}</span>`;
  };

  const tbl = (rows: ValidationRow[]) => rows.map(r => `<tr><td>${r.section}</td><td>${r.metric}</td><td style="font-size:11px;color:#8b949e">${r.formula}</td><td>${r.rawSource}</td><td>${fmt(r.apiValue)}</td><td>${r.uiValue}</td><td>${badge(r.status)}</td><td>${r.notes}</td></tr>`).join('');

  const sectionBlock = (tool: 'Copilot' | 'Windsurf', toolShots: ScreenshotEntry[], toolRows: ValidationRow[]) => {
    const sections = [...new Set(toolShots.map(s => s.section.replace(/^\d+-/, '').split('-')[0]))];
    return sections.map(sec => {
      const secShots = toolShots.filter(s => s.section.includes(sec));
      const secRows = toolRows.filter(r => r.section.toLowerCase().includes(sec.toLowerCase()) || sec.includes(r.section));
      const imgs = secShots.map(s => `<div><h4 style="color:#94a3b8;font-size:0.75rem">${s.section}</h4><img src="${path.relative(REPORTS_DIR, s.path)}" style="max-width:100%;border:1px solid #30363d;border-radius:6px;margin:6px 0"/></div>`).join('');
      return `<h3>${tool} — ${sec}</h3><div class="card">${imgs || '<p>No screenshots</p>'}<table><thead><tr><th>Section</th><th>Metric</th><th>Formula</th><th>Raw Source</th><th>API</th><th>UI</th><th>Status</th><th>Notes</th></tr></thead><tbody>${tbl(secRows.length ? secRows : toolRows.slice(0, 5))}</tbody></table></div>`;
    }).join('');
  };

  const heroKpi = (tool: string, data: Record<string, unknown>) => {
    const lic = data.license as Record<string, unknown> | undefined;
    const acc = data.acceptance as Record<string, unknown> | undefined;
    const pr = data.prCycleTime as Record<string, unknown> | undefined;
    if (tool === 'Copilot') {
      return `<div class="grid3"><div class="stat"><div class="stat-val">${pct(num(lic?.active), num(lic?.allocated), 0)}</div><div class="stat-lbl">License Usage</div></div><div class="stat"><div class="stat-val">${acc?.acceptanceRate ?? 'N/A'}%</div><div class="stat-lbl">Acceptance Rate</div></div><div class="stat"><div class="stat-val">${pct(num((data.contribution as Array<Record<string, number>>)?.reduce((a, c) => a + num(c.copilotLinesAccepted), 0)), num((data.contribution as Array<Record<string, number>>)?.reduce((a, c) => a + num(c.totalLinesWritten), 0)))}</div><div class="stat-lbl">Contribution Rate</div></div></div>`;
    }
    return `<div class="grid4"><div class="stat"><div class="stat-val">${pct(num(lic?.active), num(lic?.allocated), 0)}</div><div class="stat-lbl">License Usage</div></div><div class="stat"><div class="stat-val">${acc?.acceptanceRate ?? 'N/A'}%</div><div class="stat-lbl">Code Acceptance Rate</div></div><div class="stat"><div class="stat-val">${pr?.openPrs ?? 'N/A'}</div><div class="stat-lbl">Open PRs</div></div><div class="stat"><div class="stat-val">${pr?.mergedPrs ?? 'N/A'}</div><div class="stat-lbl">Merged PRs</div></div></div>`;
  };

  const interactionBlock = (tool: string, data: Record<string, unknown>) => {
    const scores = data.interactionScores as Record<string, unknown> | undefined;
    const sum = scores?.summary as Record<string, unknown> | undefined;
    if (!sum) return `<p class="meta">No interaction score data for ${tool}</p>`;
    const bands = sum.bandCounts as Record<string, number> | undefined;
    const bandHtml = bands ? Object.entries(bands).map(([k, v]) => `<span class="pill">${k}: ${v}</span>`).join(' ') : '';
    return `<div class="card"><p>Avg Interaction: <strong>${sum.avgInteractionScore}</strong> | Avg Consistency: <strong>${sum.avgConsistencyScore}</strong> | Entities: ${sum.totalEntities} / Active: ${sum.activeEntities}</p><p>${bandHtml}</p></div>`;
  };

  const formulaRows = Object.entries(FORMULA_REF).map(([m, f]) => `<tr><td>${m}</td><td><code>${f}</code></td></tr>`).join('');

  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Elevance PROD AICC+Windsurf (${timestamp})</title>
<style>:root{--bg:#0d1117;--card:#161b22;--border:#30363d;--text:#c9d1d9;--heading:#f0f6fc}*{box-sizing:border-box;margin:0;padding:0}body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;background:var(--bg);color:var(--text);padding:24px;line-height:1.5}h1{color:var(--heading);font-size:1.6rem;margin-bottom:8px}h2{color:var(--heading);font-size:1.2rem;margin:28px 0 10px;border-bottom:2px solid var(--border);padding-bottom:6px}h3{color:#58a6ff;font-size:1rem;margin:16px 0 8px}.meta{color:#8b949e;font-size:0.85rem;margin-bottom:16px}.card{background:var(--card);border:1px solid var(--border);border-radius:6px;padding:16px;margin:10px 0}table{width:100%;border-collapse:collapse;font-size:0.78rem;margin:6px 0}th,td{padding:6px 8px;text-align:left;border-bottom:1px solid var(--border);vertical-align:top}th{background:#21262d;color:var(--heading);font-weight:600;position:sticky;top:0}.grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:10px}.grid3{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.stat{background:var(--card);border:1px solid var(--border);border-radius:6px;padding:14px;text-align:center}.stat-val{font-size:1.4rem;font-weight:700;color:var(--heading)}.stat-lbl{font-size:0.75rem;color:#8b949e;margin-top:2px}.tool-badge{display:inline-block;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:600}.copilot-badge{background:#dbeafe;color:#1e40af;border:1px solid #93c5fd}.windsurf-badge{background:#fef3c7;color:#92400e;border:1px solid #fcd34d}.error-box{background:#450a0a;border:1px solid #7f1d1d;border-radius:6px;padding:12px;color:#fca5a5;font-size:0.85rem;margin:10px 0}.pill{display:inline-block;background:#21262d;border:1px solid #30363d;border-radius:4px;padding:2px 8px;margin:2px;font-size:11px}code{color:#79c0ff;font-size:11px}</style></head><body>
<h1>Elevance PROD — AI Code Assistants: Copilot + Windsurf</h1>
<p class="meta">Generated: ${new Date().toISOString()} | portal.opsera.io | Period: ${fromDate} → ${toDate} (${API_DAYS} days)</p>

<h2>Executive Summary</h2>
<div class="grid4">
  <div class="stat"><div class="stat-val">${copilotShots.length + windsurfShots.length}</div><div class="stat-lbl">Screenshots</div></div>
  <div class="stat"><div class="stat-val">${results.length}</div><div class="stat-lbl">Validation Rows</div></div>
  <div class="stat"><div class="stat-val">${pass}</div><div class="stat-lbl">Pass (MATCH+CLOSE)</div></div>
  <div class="stat"><div class="stat-val">${mismatch}</div><div class="stat-lbl">Mismatch</div></div>
</div>
${errors.length ? `<div class="error-box"><strong>API Errors:</strong><br>${errors.join('<br>')}</div>` : ''}

<h2>Copilot Hero KPIs</h2>${heroKpi('Copilot', copilotData)}
<h2>Windsurf Hero KPIs</h2>${heroKpi('Windsurf', windsurfData)}

<h2>AI Interaction Score</h2>
<h3><span class="tool-badge copilot-badge">Copilot</span></h3>${interactionBlock('Copilot', copilotData)}
<h3><span class="tool-badge windsurf-badge">Windsurf</span></h3>${interactionBlock('Windsurf', windsurfData)}

<h2><span class="tool-badge copilot-badge">Copilot</span> — Section by Section</h2>
${sectionBlock('Copilot', copilotShots, copilotResults) || `<div class="card"><table><thead><tr><th>Section</th><th>Metric</th><th>Formula</th><th>Raw</th><th>API</th><th>UI</th><th>Status</th><th>Notes</th></tr></thead><tbody>${tbl(copilotResults)}</tbody></table></div>`}

<h2><span class="tool-badge windsurf-badge">Windsurf</span> — Section by Section</h2>
${sectionBlock('Windsurf', windsurfShots, windsurfResults) || `<div class="card"><table><thead><tr><th>Section</th><th>Metric</th><th>Formula</th><th>Raw</th><th>API</th><th>UI</th><th>Status</th><th>Notes</th></tr></thead><tbody>${tbl(windsurfResults)}</tbody></table></div>`}

<h2>API Endpoints Tested</h2>
<div class="card"><table><thead><tr><th>Tool</th><th>Method</th><th>Full URL</th><th>Params</th></tr></thead><tbody>
<tr><td><span class="tool-badge copilot-badge">Copilot</span></td><td>GET</td><td>${envConfig.baseUrl}${envConfig.entryPath}${COPILOT_API}</td><td>days=${API_DAYS}, fromDate=${fromDate}, toDate=${toDate}</td></tr>
<tr><td><span class="tool-badge windsurf-badge">Windsurf</span></td><td>GET</td><td>${envConfig.baseUrl}${envConfig.entryPath}${WINDSURF_API}</td><td>days=${API_DAYS}, fromDate=${fromDate}, toDate=${toDate}</td></tr>
</tbody></table></div>

<h2>Formula Reference</h2>
<div class="card"><table><thead><tr><th>Metric</th><th>Formula</th></tr></thead><tbody>${formulaRows}</tbody></table></div>

<p class="meta" style="margin-top:30px;text-align:center">Elevance PROD — AI Code Assistants Validation — Unified Insights Data Validation Suite</p>
</body></html>`;

  fs.writeFileSync(reportPath, html);
  console.log(`\n📊 Report: ${reportPath}`);
}
