import { type Page, type Request, type Response } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

export type VisualForgeApiCall = {
  context: string;
  method: string;
  url: string;
  status: number;
  duration: number;
  timestamp: string;
  error?: string;
};

export type VisualForgeNavigationReportEntry = {
  step: string;
  status: 'PASSED' | 'FAILED';
  startUrl: string;
  endUrl: string;
  timestamp: string;
  apiCalls: VisualForgeApiCall[];
  errors: string[];
  /** Wall-clock ms from action trigger to page/API fully settled. Captured via
   *  the return value of waitForVisualForgeApiSettle / waitForVisualForgePageLoad. */
  loadMs?: number;
};

type ApiMonitorContext = {
  value: string;
};

type VisualForgeReportOptions = {
  title: string;
  subtitle: string;
};

/** Any page or API settle that takes longer than this is marked as FAILED. */
export const LOAD_TIME_THRESHOLD_MS = 10_000;

const STATIC_ASSET_PATTERN = /\.(css|js|png|jpg|jpeg|gif|svg|ico|woff|woff2|ttf|eot|map)(\?|$)/i;

export function ensureDir(dirPath: string) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function resolveVisualForgeReportsDir() {
  return path.resolve(process.cwd(), 'reports');
}

export function buildVisualForgeReportPath(reportName: string) {
  const reportsDir = resolveVisualForgeReportsDir();
  ensureDir(reportsDir);
  // Always stamp in IST (UTC+5:30) so filenames are human-readable — never overwrite
  const nowIst = new Date(Date.now() + (5.5 * 60 * 60 * 1000));
  const stamp  = nowIst.toISOString().slice(0, 19).replace(/[T:]/g, (c) => c === 'T' ? 'T' : '-') + '-IST';

  return path.join(reportsDir, `${reportName}-${stamp}.html`);
}

export function setupVisualForgeApiMonitoring(
  page: Page,
  apiCalls: VisualForgeApiCall[],
  currentContext: ApiMonitorContext
) {
  const requestStartedAt = new WeakMap<Request, number>();

  page.on('request', (request: Request) => {
    requestStartedAt.set(request, Date.now());
  });

  page.on('response', (response: Response) => {
    const request = response.request();
    const url = response.url();
    const method = request.method();

    if (!isApiCall(url, method)) {
      return;
    }

    const startedAt = requestStartedAt.get(request) ?? Date.now();
    const duration = Math.max(0, Date.now() - startedAt);
    const status = response.status();

    apiCalls.push({
      context: currentContext.value,
      method,
      url,
      status,
      duration,
      timestamp: new Date().toISOString(),
      error: status >= 400 ? `HTTP ${status}` : undefined
    });
  });
}

/** Waits for the page to fully load and returns the elapsed time in ms.
 *  Callers that don't need the timing can safely ignore the return value. */
export async function waitForVisualForgePageLoad(page: Page): Promise<number> {
  const t0 = Date.now();
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(3_000);
  await waitForLoadingIndicators(page);
  await page.waitForTimeout(3_000);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2_000);
  return Date.now() - t0;
}

/** Waits for in-flight API calls and loading indicators to settle, then returns
 *  the elapsed time in ms. Callers that don't need the timing can ignore it. */
export async function waitForVisualForgeApiSettle(page: Page): Promise<number> {
  const t0 = Date.now();
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
  await page.waitForTimeout(3_000);
  await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(2_000);
  await waitForLoadingIndicators(page);
  await page.waitForTimeout(2_000);
  return Date.now() - t0;
}

export function generateVisualForgeNavigationReport(
  entries: VisualForgeNavigationReportEntry[],
  options: VisualForgeReportOptions = {
    title: 'VisualForge Side Navigation Report',
    subtitle: 'Left panel navigation response validation after login'
  }
) {
  const total = entries.length;
  const passed = entries.filter(entry => entry.status === 'PASSED').length;
  const failed = total - passed;
  const apiCalls = entries.flatMap(entry => entry.apiCalls);
  const failedApiCalls = apiCalls.filter(call => call.status >= 400);
  const overallStatus = failed === 0 ? 'PASSED' : 'FAILED';

  // Load-time summary across all entries that have loadMs
  const timedEntries = entries.filter(e => e.loadMs !== undefined);
  const avgLoadMs = timedEntries.length
    ? Math.round(timedEntries.reduce((s, e) => s + e.loadMs!, 0) / timedEntries.length)
    : 0;
  const slowestEntry = timedEntries.length
    ? timedEntries.reduce((a, b) => (a.loadMs! > b.loadMs! ? a : b))
    : null;

  function loadClass(ms: number) {
    if (ms < 5_000)  return 'load-fast';
    if (ms < 10_000) return 'load-ok';
    return 'load-slow';
  }
  function loadLabel(ms: number) {
    if (ms < 5_000)  return '✅ Fast';
    if (ms < 10_000) return '⚠️ Acceptable';
    return '🔴 Slow';
  }

  const rows = entries.map((entry, index) => {
    const failedCalls = entry.apiCalls.filter(call => call.status >= 400);
    const apiRows = entry.apiCalls.length
      ? entry.apiCalls.map(call => `
          <tr class="${call.status >= 400 ? 'api-failed' : 'api-passed'}">
            <td>${escapeHtml(call.method)}</td>
            <td>${call.status}</td>
            <td>${call.duration}ms</td>
            <td>${escapeHtml(call.url)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="4">No API calls captured for this step.</td></tr>';

    const errors = [
      ...entry.errors,
      ...failedCalls.map(call => `${call.method} ${call.status} ${call.url}`)
    ];

    const loadTimeHtml = entry.loadMs !== undefined
      ? `<div><strong>⏱ Load Time:</strong><span class="${loadClass(entry.loadMs)}">${entry.loadMs.toLocaleString()}ms &nbsp;${loadLabel(entry.loadMs)}</span></div>`
      : '';

    return `
      <section class="test-card ${entry.status.toLowerCase()}" id="step-${index + 1}">
        <div class="test-card-header">
          <span class="badge ${entry.status.toLowerCase()}">${entry.status}</span>
          <h2>TC${index + 1}: ${escapeHtml(entry.step)}</h2>
        </div>
        <div class="meta-grid">
          <div><strong>Start URL:</strong><span>${escapeHtml(entry.startUrl || 'N/A')}</span></div>
          <div><strong>End URL:</strong><span>${escapeHtml(entry.endUrl || 'N/A')}</span></div>
          <div><strong>Timestamp:</strong><span>${escapeHtml(entry.timestamp)}</span></div>
          <div><strong>API Calls:</strong><span>${entry.apiCalls.length} total, ${failedCalls.length} failed</span></div>
          ${loadTimeHtml}
        </div>
        ${errors.length ? `
          <div class="error-box">
            <h3>Failures</h3>
            <ul>${errors.map(error => `<li>${escapeHtml(error)}</li>`).join('')}</ul>
          </div>
        ` : `
          <div class="success-box">No 4xx or 5xx responses captured for this step.</div>
        `}
        <details>
          <summary>API Calls</summary>
          <table>
            <thead>
              <tr>
                <th>Method</th>
                <th>Status</th>
                <th>Duration</th>
                <th>URL</th>
              </tr>
            </thead>
            <tbody>${apiRows}</tbody>
          </table>
        </details>
      </section>
    `;
  }).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(options.title)}</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f4f2fb; color: #1f2937; }
    .header { padding: 36px 40px; color: #fff; background: linear-gradient(135deg, #4f46e5, #2f1f55); }
    .header h1 { margin: 0 0 8px; font-size: 34px; }
    .header p { margin: 0; opacity: 0.9; }
    .summary { display: grid; grid-template-columns: repeat(7, minmax(110px, 1fr)); gap: 16px; padding: 24px 40px; background: #fff; box-shadow: 0 4px 20px rgba(31, 41, 55, 0.08); }
    .load-fast  { color: #15803d; font-weight: 600; }
    .load-ok    { color: #b45309; font-weight: 600; }
    .load-slow  { color: #b91c1c; font-weight: 600; }
    .summary-card { padding: 18px; border-radius: 12px; background: #f8fafc; border: 1px solid #e5e7eb; }
    .summary-card strong { display: block; font-size: 28px; }
    .status-passed { color: #15803d; }
    .status-failed { color: #b91c1c; }
    main { max-width: 1280px; margin: 28px auto; padding: 0 24px 40px; }
    .test-card { margin-bottom: 20px; border-radius: 14px; background: #fff; border: 1px solid #e5e7eb; overflow: hidden; box-shadow: 0 8px 24px rgba(31, 41, 55, 0.06); }
    .test-card-header { display: flex; align-items: center; gap: 14px; padding: 18px 22px; border-bottom: 1px solid #e5e7eb; }
    .test-card-header h2 { margin: 0; font-size: 20px; }
    .badge { display: inline-flex; padding: 6px 10px; border-radius: 999px; color: #fff; font-size: 12px; font-weight: 700; letter-spacing: 0.04em; }
    .badge.passed { background: #16a34a; }
    .badge.failed { background: #dc2626; }
    .meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; padding: 18px 22px; }
    .meta-grid div { min-width: 0; padding: 12px; border-radius: 10px; background: #f8fafc; }
    .meta-grid strong { display: block; margin-bottom: 4px; }
    .meta-grid span { overflow-wrap: anywhere; color: #4b5563; }
    .error-box, .success-box { margin: 0 22px 18px; padding: 14px 16px; border-radius: 10px; }
    .error-box { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; }
    .success-box { background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; }
    details { margin: 0 22px 22px; }
    summary { cursor: pointer; font-weight: 700; margin-bottom: 12px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 10px; border-bottom: 1px solid #e5e7eb; text-align: left; vertical-align: top; }
    th { background: #f9fafb; }
    td:last-child { overflow-wrap: anywhere; }
    .api-failed td { background: #fff7f7; }
    .api-passed td { background: #fbfffb; }
    @media (max-width: 900px) {
      .summary, .meta-grid { grid-template-columns: 1fr; }
    }
  </style>
</head>
<body>
  <header class="header">
    <h1>${escapeHtml(options.title)}</h1>
    <p>${escapeHtml(options.subtitle)}</p>
  </header>
  <section class="summary">
    <div class="summary-card"><span>Overall</span><strong class="${overallStatus === 'PASSED' ? 'status-passed' : 'status-failed'}">${overallStatus}</strong></div>
    <div class="summary-card"><span>Total Test Cases</span><strong>${total}</strong></div>
    <div class="summary-card"><span>Passed</span><strong class="status-passed">${passed}</strong></div>
    <div class="summary-card"><span>Failed</span><strong class="status-failed">${failed}</strong></div>
    <div class="summary-card"><span>4xx/5xx APIs</span><strong class="${failedApiCalls.length ? 'status-failed' : 'status-passed'}">${failedApiCalls.length}</strong></div>
    <div class="summary-card"><span>⏱ Avg Load Time</span><strong class="${avgLoadMs > 0 ? loadClass(avgLoadMs) : ''}">${avgLoadMs > 0 ? avgLoadMs.toLocaleString() + 'ms' : 'N/A'}</strong></div>
    <div class="summary-card"><span>⏱ Slowest Step</span><strong class="${slowestEntry ? loadClass(slowestEntry.loadMs!) : ''}">${slowestEntry ? slowestEntry.loadMs!.toLocaleString() + 'ms' : 'N/A'}</strong></div>
  </section>
  <main>${rows}</main>
</body>
</html>`;
}

export function writeVisualForgeNavigationReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-side-navigation-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries), 'utf8');
  return reportPath;
}

export function writeVisualForgeLoginReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-login-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'VisualForge Login Report',
    subtitle: 'Open VisualForge, enter email and password, validate landing page, and logout'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgeRbacLoginReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-rbac-login-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'VisualForge RBAC Login Report',
    subtitle: 'Validate Unified Insights sign-in for each RBAC role'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgeConceptTabReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-concept-tab-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'Concept Views – Tab Validation Report',
    subtitle: 'Click every Inner Loop and Outer Loop concept tab + Tokenomics sub-tabs and capture 4xx/5xx API errors'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgeConceptDateFilterReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-concept-date-filter-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'Concept Views – Date Filter Report',
    subtitle: 'Validate default 90-day filter, n-1 end date in UI and API, and filter-change behaviour'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgePersonaTabReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-persona-tab-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'Persona Views – Tab Validation Report',
    subtitle: 'Click every Leadership and Staff persona tab and capture 4xx/5xx API errors + default date filter check'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgeMappingStudioReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-mapping-studio-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'Mapping Studio – Group Creation Report',
    subtitle: 'Navigate to Mapping Studio, create a manual hierarchy group, save and verify API responses'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgePersonaDateFilterReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-persona-date-filter-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'Persona Views – Date Filter Report',
    subtitle: 'Validate default 90-day filter, n-1 end date in UI and API, and filter-change behaviour'
  }), 'utf8');
  return reportPath;
}

export function writeVisualForgeEtlReport(entries: VisualForgeNavigationReportEntry[]) {
  const reportPath = buildVisualForgeReportPath('visualforge-etl-validation-report');
  fs.writeFileSync(reportPath, generateVisualForgeNavigationReport(entries, {
    title: 'ETL Control Center – Validation Report',
    subtitle: 'Login as Admin → ETL Control tab → validate metadata panel → trigger all ETL tools and verify SUCCESS/FAILED outcomes'
  }), 'utf8');
  return reportPath;
}

function isApiCall(url: string, method: string) {
  if (STATIC_ASSET_PATTERN.test(url)) {
    return false;
  }

  if (
    url.includes('/assets/') ||
    url.includes('/fonts/') ||
    url.includes('/images/') ||
    url.includes('/favicon') ||
    url.includes('/manifest')
  ) {
    return false;
  }

  return (
    url.includes('/api/') ||
    url.includes('/session/') ||
    url.includes('/authn') ||
    url.includes('/graphql') ||
    url.includes('/rest/') ||
    url.includes('/v1/') ||
    url.includes('/v2/') ||
    method !== 'GET'
  );
}

async function waitForLoadingIndicators(page: Page) {
  await page.waitForFunction(() => {
    const loadingElements = document.querySelectorAll(
      '[class*="spinner"], [class*="loading"], [class*="Loading"], [class*="skeleton"], [class*="Skeleton"], [class*="Loader"], [aria-label*="loading"], [data-loading="true"]'
    );

    const visible = Array.from(loadingElements).filter(element => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();

      return (
        rect.width > 0 &&
        rect.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden' &&
        style.opacity !== '0'
      );
    });

    return visible.length === 0;
  }, { timeout: 30_000 }).catch(() => {});
}

function escapeHtml(value: string) {
  return (value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
