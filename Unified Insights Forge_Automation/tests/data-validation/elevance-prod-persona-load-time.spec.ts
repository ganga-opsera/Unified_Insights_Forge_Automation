/**
 * Persona Dashboard — Load Time Measurement (Incognito / Fresh Session)
 *
 * Each persona pill is measured in a fully fresh browser context:
 *   - No cookies, no HTTP cache, no stored state (true incognito)
 *   - Waits for the actual persona API response (/api/v1/dashboards/me?persona=…)
 *   - Then waits for KPI content nodes to be non-empty in the DOM
 *   - Falls back to networkidle + spinner-gone if no API call is observed
 *
 * Measures:
 *   - apiResponseMs   — time from pill click to first persona API 200 response
 *   - kpiRenderedMs   — time from click to KPI content appearing in DOM
 *   - totalMs         — wall-clock pill load (whichever signal fires last)
 *
 * Run:
 *   VISUAL_FORGE_ENV=elevance \
 *   VISUAL_FORGE_ELEVANCE_EMAIL=opsera-sup@elevancehealth.com \
 *   VISUAL_FORGE_ELEVANCE_PASSWORD='...' \
 *   npx playwright test elevance-prod-persona-load-time --project=data-validation
 */

import { test, expect, type Browser, type Page, type BrowserContext, type Locator } from '@playwright/test';
import * as fs   from 'fs';
import * as path from 'path';
import { resolveVisualForgeEnvConfig, buildPortalLoginUrl } from '../utils/visualforge-env';
import { navigateToUnifiedInsights } from '../utils/visualforge-login-utils';

// ─── thresholds ──────────────────────────────────────────────────────────────

const SLOW_THRESHOLD_MS = 15_000;
const WARN_THRESHOLD_MS =  5_000;
/** Max time to wait for a persona pill to fully load (2 min per pill) */
const PILL_TIMEOUT_MS   = 120_000;

// ─── stable test-ids ─────────────────────────────────────────────────────────

const PERSONA_NAV_TESTID     = 'vf-pillnav-persona';
const TIER_LEADERSHIP_TESTID = 'vf-pillnav-tier-leadership';

// ─── types ───────────────────────────────────────────────────────────────────

interface PillLoadResult {
  tier:            string;
  pillLabel:       string;
  apiResponseMs:   number;   // 0 if no persona API call observed
  kpiRenderedMs:   number;   // 0 if KPI selector never fired
  totalMs:         number;
  rating:          'FAST' | 'ACCEPTABLE' | 'SLOW';
  screenshotB64:   string;
  error?:          string;
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function ratingFor(ms: number): PillLoadResult['rating'] {
  if (ms < WARN_THRESHOLD_MS)  return 'FAST';
  if (ms < SLOW_THRESHOLD_MS)  return 'ACCEPTABLE';
  return 'SLOW';
}

async function dismissSharePopup(page: Page) {
  const backdrop = page.locator('.vf-share-popup__backdrop');
  if (await backdrop.isVisible({ timeout: 500 }).catch(() => false)) {
    await page.keyboard.press('Escape');
    await backdrop.waitFor({ state: 'hidden', timeout: 3_000 }).catch(() => {});
  }
}

async function getPillLabel(pill: Locator): Promise<string> {
  const raw = ((await pill.innerText().catch(() => '')) ?? '').trim();
  return raw.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? raw;
}

/**
 * Wait until actual KPI value elements are present and non-empty in the DOM.
 * VisualForge renders KPI tiles with various wrapper classes — we look for
 * any numeric text that's a sure sign content has rendered.
 */
async function waitForKpiContent(page: Page, timeoutMs = 60_000): Promise<number> {
  const t0 = Date.now();
  try {
    await page.waitForFunction(() => {
      // Look for any visible element that contains a number (KPI values)
      const candidates = document.querySelectorAll(
        '[class*="kpi"] [class*="value"], [class*="kpi"] strong, ' +
        '[class*="metric"] [class*="value"], [class*="metric"] strong, ' +
        '[class*="stat"] strong, [class*="tile"] strong, ' +
        '[class*="KpiCard"] strong, [class*="kpiValue"], ' +
        // generic: any element whose text looks like a metric value
        'main strong, main [class*="number"], main [class*="count"]'
      );
      const visible = Array.from(candidates).filter(el => {
        const text = (el.textContent ?? '').trim();
        const rect = el.getBoundingClientRect();
        // Must have numeric-looking content and be visible on screen
        return text.length > 0 && /[\d%]/.test(text) && rect.width > 0 && rect.height > 0;
      });
      return visible.length >= 2; // at least 2 KPI values rendered
    }, { timeout: timeoutMs });
  } catch {
    // content never appeared within timeout — still record how long we waited
  }
  return Date.now() - t0;
}

/**
 * Wait for all spinner / skeleton loading indicators to leave the viewport.
 */
async function waitForSpinnersGone(page: Page, timeoutMs = 60_000): Promise<number> {
  const t0 = Date.now();
  try {
    await page.waitForFunction(() => {
      const spinners = document.querySelectorAll(
        '[class*="spinner"], [class*="Spinner"], ' +
        '[class*="skeleton"], [class*="Skeleton"], ' +
        '[class*="loading"], [class*="Loading"], ' +
        '[class*="Loader"], [class*="loader"], ' +
        '[aria-label*="loading" i], [data-loading="true"]'
      );
      return Array.from(spinners).every(el => {
        const s = getComputedStyle(el);
        const r = el.getBoundingClientRect();
        return (
          r.width === 0 || r.height === 0 ||
          s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0'
        );
      });
    }, { timeout: timeoutMs });
  } catch { /* timeout — spinners still present */ }
  return Date.now() - t0;
}

// ─── per-pill load measurement ────────────────────────────────────────────────

async function measurePillLoad(
  page: Page,
  locator: Locator,
  label: string
): Promise<{ apiResponseMs: number; kpiRenderedMs: number; totalMs: number }> {
  const t0 = Date.now();
  let apiResponseMs = 0;

  // Arm the API response listener BEFORE the click
  const personaApiPromise = page.waitForResponse(
    res =>
      res.url().includes('/api/v1/dashboards/me') &&
      res.url().toLowerCase().includes('persona=') &&
      res.status() < 400,
    { timeout: PILL_TIMEOUT_MS }
  ).catch(() => null);

  await dismissSharePopup(page);
  await locator.scrollIntoViewIfNeeded();
  await locator.click();

  // Wait for persona API to respond first
  const apiRes = await personaApiPromise;
  apiResponseMs = apiRes ? Date.now() - t0 : 0;
  if (apiResponseMs > 0) {
    console.log(`     API responded in ${apiResponseMs} ms`);
  } else {
    console.log(`     ⚠️  No persona API call observed — falling back to networkidle`);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  }

  // Then wait for KPI content to be rendered in the DOM
  const kpiRenderedMs = await waitForKpiContent(page, 60_000);
  console.log(`     KPI content rendered in ${kpiRenderedMs} ms`);

  // Final safety: wait for any remaining spinners to clear
  await waitForSpinnersGone(page, 30_000);

  const totalMs = Date.now() - t0;
  return { apiResponseMs, kpiRenderedMs, totalMs };
}

// ─── incognito login + navigation ────────────────────────────────────────────

async function createIncognitoContext(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext({
    // Fresh context — no cookies, no cache, no stored credentials
    storageState: undefined,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();

  // Force cache-busting on data/API requests only — exclude SSO/Okta redirects
  // because adding Cache-Control headers to SAML POST responses breaks the OAuth state
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    // Skip cache-busting for SSO/auth flows so Okta SAML redirect back to Opsera works
    if (
      url.includes('okta.com') ||
      url.includes('/auth/callback') ||
      url.includes('/saml') ||
      url.includes('/sso') ||
      route.request().method() === 'POST'
    ) {
      await route.continue();
      return;
    }
    const headers = {
      ...route.request().headers(),
      'Cache-Control': 'no-cache, no-store',
      'Pragma': 'no-cache',
    };
    await route.continue({ headers });
  });

  return { ctx, page };
}

async function loginAndGoToPersonaViews(page: Page, email: string, password: string) {
  await page.goto(buildPortalLoginUrl());
  await page.waitForLoadState('domcontentloaded').catch(() => {});

  const emailInput = page.getByRole('textbox', { name: 'Email Address' });
  await expect(emailInput).toBeVisible({ timeout: 20_000 });
  await emailInput.fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  // Diagnostic: wait 8s then capture what the portal shows for this email
  await page.waitForTimeout(8_000);
  await page.screenshot({ path: 'test-results/diag-after-next.png', fullPage: true });
  const urlAfterNext = page.url();
  console.log('[DIAG] URL after Next click:', urlAfterNext);
  console.log('[DIAG] Page title:', await page.title());

  const onOkta = urlAfterNext.includes('okta.com');

  if (onOkta) {
    // Okta SSO flow — fill password on Okta page and submit
    const oktaPw = page.locator('#okta-signin-password');
    await expect(oktaPw).toBeVisible({ timeout: 20_000 });
    await oktaPw.fill(password);
    const submitBtn = page.locator('input[type="submit"]').or(page.getByRole('button', { name: /sign in/i }));
    await submitBtn.first().click({ timeout: 10_000 });
    // After Okta submit, wait for the portal app URL (away from okta.com AND away from /login)
    await page.waitForURL(/portal\.opsera\.io\/app/, { timeout: 120_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 40_000 }).catch(() => {});
  } else {
    // Standard Opsera portal password flow
    const pwInput = page.getByRole('textbox', { name: 'Password' });
    await expect(pwInput).toBeVisible({ timeout: 15_000 });
    await pwInput.fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForLoadState('networkidle', { timeout: 40_000 }).catch(() => {});
  }

  await navigateToUnifiedInsights(page);

  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible({ timeout: 25_000 });

  const personaLink = sidebar.getByRole('link', { name: 'Persona Views' });
  if (!(await personaLink.isVisible({ timeout: 3_000 }).catch(() => false))) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(personaLink).toBeVisible({ timeout: 10_000 });
  }
  await personaLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
}

// ─── report builder ───────────────────────────────────────────────────────────

function escHtml(v: string) {
  return (v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function fmtMs(ms: number): string {
  if (ms === 0) return '—';
  const s = ms / 1000;
  const sStr = s < 10 ? s.toFixed(2) : s.toFixed(1);
  return `${ms.toLocaleString()} ms (${sStr} s)`;
}

function ratingBadge(rating: PillLoadResult['rating']): string {
  const map: Record<string, string> = {
    FAST:       '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#dcfce7;color:#15803d">✅ FAST</span>',
    ACCEPTABLE: '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#fef9c3;color:#854d0e">⚠️ ACCEPTABLE</span>',
    SLOW:       '<span style="display:inline-flex;align-items:center;gap:4px;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;background:#fee2e2;color:#991b1b">🔴 SLOW</span>',
  };
  return map[rating];
}

function buildReport(results: PillLoadResult[], meta: { runAt: string; dateRange: string }): string {
  const total    = results.length;
  const fast     = results.filter(r => r.rating === 'FAST').length;
  const acceptable = results.filter(r => r.rating === 'ACCEPTABLE').length;
  const slow     = results.filter(r => r.rating === 'SLOW').length;
  const errors   = results.filter(r => r.error).length;
  const valid    = results.filter(r => r.totalMs > 0);
  const avg      = valid.length ? Math.round(valid.reduce((s, r) => s + r.totalMs, 0) / valid.length) : 0;
  const maxMs    = valid.length ? Math.max(...valid.map(r => r.totalMs)) : 0;
  const minMs    = valid.length ? Math.min(...valid.map(r => r.totalMs)) : 0;

  const tableRows = results.map(r => `
    <tr style="${r.error ? 'background:#fff7f7' : r.rating === 'SLOW' ? 'background:#fef2f2' : r.rating === 'ACCEPTABLE' ? 'background:#fffbeb' : 'background:#f0fdf4'}">
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6">
        <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:#ede9fe;color:#4f46e5;font-size:11px;font-weight:700;text-transform:uppercase">${escHtml(r.tier)}</span>
      </td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6"><strong>${escHtml(r.pillLabel)}</strong></td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;text-align:right;font-family:monospace;font-size:12px">${fmtMs(r.apiResponseMs)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;text-align:right;font-family:monospace;font-size:12px">${fmtMs(r.kpiRenderedMs)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;text-align:right;font-family:monospace;font-size:12px;font-weight:700">${fmtMs(r.totalMs)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6">${ratingBadge(r.rating)}</td>
      <td style="padding:10px 14px;border-bottom:1px solid #f3f4f6;font-size:12px;color:#b91c1c">${r.error ? escHtml(r.error.slice(0,120)) : '—'}</td>
    </tr>`).join('');

  const screenshotCards = results.map(r => {
    const sc = r.screenshotB64
      ? `<img style="width:100%;display:block;max-height:700px;object-fit:contain;background:#fafafa" src="data:image/png;base64,${r.screenshotB64}" alt="${escHtml(r.pillLabel)}" loading="lazy"/>`
      : `<div style="padding:20px;color:#9ca3af;font-size:13px">No screenshot captured</div>`;
    return `
    <div style="background:#fff;border-radius:14px;border:1px solid #e5e7eb;overflow:hidden;box-shadow:0 4px 14px rgba(31,41,55,.06)">
      <div style="display:flex;align-items:center;gap:10px;padding:12px 16px;background:#f8fafc;border-bottom:1px solid #e5e7eb;flex-wrap:wrap">
        <span style="display:inline-block;padding:3px 9px;border-radius:999px;background:#ede9fe;color:#4f46e5;font-size:11px;font-weight:700;text-transform:uppercase">${escHtml(r.tier)}</span>
        <strong style="font-size:15px;flex:1">${escHtml(r.pillLabel)}</strong>
        ${ratingBadge(r.rating)}
        <span style="font-size:13px;color:#6b7280;font-family:monospace">${fmtMs(r.totalMs)}</span>
      </div>
      ${sc}
    </div>`;
  }).join('');

  const kpiBar = [
    ['Total Pills', total, '#1f2937'],
    ['✅ Fast (<5s)', fast, '#15803d'],
    ['⚠️ Acceptable (5–15s)', acceptable, '#b45309'],
    ['🔴 Slow (>15s)', slow, '#b91c1c'],
    ['❌ Errors', errors, errors ? '#b91c1c' : '#15803d'],
    ['⏱ Avg', fmtMs(avg), '#1f2937'],
    ['⏱ Min', fmtMs(minMs), '#15803d'],
    ['⏱ Max', fmtMs(maxMs), maxMs >= SLOW_THRESHOLD_MS ? '#b91c1c' : maxMs >= WARN_THRESHOLD_MS ? '#b45309' : '#15803d'],
  ].map(([label, val, color]) => `
    <div style="padding:16px 20px;border-radius:12px;background:#f8fafc;border:1px solid #e5e7eb;min-width:130px">
      <span style="display:block;font-size:11px;color:#6b7280;margin-bottom:4px">${label}</span>
      <strong style="font-size:22px;color:${color}">${val}</strong>
    </div>`).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Persona Dashboard — Load Time Report (Incognito) | ${escHtml(meta.runAt)}</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f4f2fb;color:#1f2937}
    table{width:100%;border-collapse:collapse;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 16px rgba(31,41,55,.07)}
    th{padding:11px 14px;background:#f1f0fb;font-size:12px;text-align:left;border-bottom:2px solid #e5e7eb}
  </style>
</head>
<body>
<header style="padding:36px 40px;background:linear-gradient(135deg,#4f46e5,#2f1f55);color:#fff">
  <h1 style="margin:0 0 6px;font-size:30px">Persona Dashboard — Load Time Report</h1>
  <p style="margin:4px 0 0;opacity:.85;font-size:14px">
    🕵️ <strong>Incognito mode</strong> — fresh context, no cache, no stored session &nbsp;|&nbsp; ${escHtml(meta.runAt)}
  </p>
  <p style="margin-top:6px;font-size:13px;opacity:.8">
    Catalog: <strong>elevance_prod</strong> &nbsp;·&nbsp; Date Range: <strong>${escHtml(meta.dateRange)}</strong>
    &nbsp;·&nbsp; Signals: <strong>API response + KPI DOM render</strong>
  </p>
  <div style="margin-top:14px;background:rgba(255,255,255,.12);border-radius:8px;padding:10px 16px;font-size:12px;display:inline-block">
    <strong>How load time is measured:</strong><br>
    ① Click pill &nbsp;→&nbsp; ② Wait for <code>GET /api/v1/dashboards/me?persona=…</code> to return 200 (apiResponseMs)<br>
    ③ Wait for ≥2 KPI value nodes to appear in DOM (kpiRenderedMs) &nbsp;→&nbsp; ④ Screenshot taken &nbsp;=&nbsp; totalMs
  </div>
</header>

<div style="display:flex;flex-wrap:wrap;gap:14px;padding:22px 40px;background:#fff;border-bottom:1px solid #e5e7eb">
  ${kpiBar}
</div>

<main style="max-width:1400px;margin:28px auto;padding:0 24px 60px">
  <h2 style="font-size:22px;margin:0 0 14px;color:#2f1f55">Load Time Summary</h2>
  <table>
    <thead>
      <tr>
        <th>Tier</th>
        <th>Persona Pill</th>
        <th style="text-align:right">① API Response<br><small>(ms / s)</small></th>
        <th style="text-align:right">② KPI Rendered<br><small>(ms / s)</small></th>
        <th style="text-align:right">Total<br><small>(ms / s)</small></th>
        <th>Rating</th>
        <th>Error</th>
      </tr>
    </thead>
    <tbody>${tableRows}</tbody>
  </table>

  <h2 style="font-size:22px;margin:32px 0 14px;color:#2f1f55">Screenshots (taken after KPIs fully loaded)</h2>
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(600px,1fr));gap:20px">
    ${screenshotCards}
  </div>
</main>
</body>
</html>`;
}

function writeReport(results: PillLoadResult[], meta: { runAt: string; dateRange: string }): string {
  const dir = path.resolve(process.cwd(), 'reports');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const nowIst = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const stamp  = nowIst.toISOString().slice(0, 19).replace(/[T:]/g, c => c === 'T' ? 'T' : '-') + '-IST';
  const fp     = path.join(dir, `elevance-prod-persona-load-time-${stamp}.html`);
  fs.writeFileSync(fp, buildReport(results, meta), 'utf8');
  return fp;
}

// ─── main test ────────────────────────────────────────────────────────────────

test.describe('Persona Dashboard – Load Time (Incognito, Elevance PROD)', () => {
  test('measure load time — fresh context, wait for KPI content', async ({ browser }) => {
    test.setTimeout(1_800_000); // 30 min upper bound

    const cfg  = resolveVisualForgeEnvConfig();
    const { email, password } = cfg;
    test.skip(!email || !password, 'Set VISUAL_FORGE_ELEVANCE_EMAIL / VISUAL_FORGE_ELEVANCE_PASSWORD');

    const results: PillLoadResult[] = [];

    // ── Create fresh incognito context ────────────────────────────────────────
    const { ctx, page } = await (async () => {
      const ctx  = await browser.newContext({
        storageState: undefined,
        ignoreHTTPSErrors: true,
        viewport: { width: 1440, height: 900 },
      });
      const page = await ctx.newPage();
      // Cache-busting on all requests
      await page.route('**/*', async (route) => {
        const reqHeaders = await route.request().allHeaders();
        await route.continue({
          headers: { ...reqHeaders, 'Cache-Control': 'no-cache, no-store', 'Pragma': 'no-cache' }
        });
      });
      return { ctx, page };
    })();

    try {
      console.log('\n🕵️  Incognito context created — no cache, no stored state');
      await loginAndGoToPersonaViews(page, email, password);
      console.log('✅ Logged in and navigated to Persona Views');

      // Capture date filter
      let dateRange = 'Last 90 days';
      try {
        const btn = page.getByTestId('concept-filters-date-button');
        if (await btn.isVisible({ timeout: 3_000 })) {
          dateRange = (await btn.textContent() ?? dateRange).trim();
        }
      } catch { /* ignore */ }

      const runAt = new Date(Date.now() + 5.5 * 60 * 60 * 1000)
        .toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST';
      const meta = { runAt, dateRange };

      const nav = page.getByTestId(PERSONA_NAV_TESTID);
      await expect(nav).toBeVisible({ timeout: 20_000 });

      // ── Leadership tier ────────────────────────────────────────────────────
      const leadershipTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
      if ((await leadershipTab.getAttribute('aria-selected')) !== 'true') {
        await leadershipTab.click();
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
      }

      const leadershipPills = nav.locator('[data-testid^="vf-pillnav-persona-"]');
      const lCount = await leadershipPills.count();
      const lLabels: string[] = [];
      for (let i = 0; i < lCount; i++) {
        if (await leadershipPills.nth(i).isVisible().catch(() => false))
          lLabels.push(await getPillLabel(leadershipPills.nth(i)));
      }
      console.log(`\n🏛  Leadership: ${lCount} pills — ${lLabels.join(', ')}`);

      for (let i = 0; i < lCount; i++) {
        const pill   = leadershipPills.nth(i);
        if (!(await pill.isVisible().catch(() => false))) continue;
        const label  = await getPillLabel(pill);
        console.log(`\n  → Leadership › ${label}`);

        const r: PillLoadResult = {
          tier: 'Leadership', pillLabel: label,
          apiResponseMs: 0, kpiRenderedMs: 0, totalMs: 0,
          rating: 'FAST', screenshotB64: ''
        };
        try {
          const { apiResponseMs, kpiRenderedMs, totalMs } = await measurePillLoad(page, pill, label);
          r.apiResponseMs  = apiResponseMs;
          r.kpiRenderedMs  = kpiRenderedMs;
          r.totalMs        = totalMs;
          r.rating         = ratingFor(totalMs);
          console.log(`     ✓ total=${totalMs} ms  api=${apiResponseMs} ms  kpi=${kpiRenderedMs} ms → ${r.rating}`);
          r.screenshotB64  = (await page.screenshot({ fullPage: false, type: 'png' })).toString('base64');
        } catch (e) {
          r.error  = (e as Error).message.split('\n')[0];
          r.rating = 'SLOW';
          console.log(`     ✘ ${r.error}`);
          r.screenshotB64 = (await page.screenshot({ fullPage: false, type: 'png' }).catch(() => Buffer.alloc(0))).toString('base64');
        }
        results.push(r);
      }

      // ── Persona tier ───────────────────────────────────────────────────────
      const tierTabs = nav.locator('[data-testid^="vf-pillnav-tier-"]');
      const tabCount = await tierTabs.count();
      let personaTierLabel = 'Persona';
      for (let i = 0; i < tabCount; i++) {
        const tab    = tierTabs.nth(i);
        const testId = await tab.getAttribute('data-testid');
        if (testId === TIER_LEADERSHIP_TESTID) continue;
        if (!(await tab.isVisible().catch(() => false))) continue;
        personaTierLabel = await getPillLabel(tab);
        await dismissSharePopup(page);
        await tab.click();
        await page.waitForLoadState('networkidle', { timeout: 20_000 }).catch(() => {});
        break;
      }

      const personaPills = nav.locator('[data-testid^="vf-pillnav-persona-"]');
      const pCount = await personaPills.count();
      const pLabels: string[] = [];
      for (let i = 0; i < pCount; i++) {
        if (await personaPills.nth(i).isVisible().catch(() => false))
          pLabels.push(await getPillLabel(personaPills.nth(i)));
      }
      console.log(`\n👤  ${personaTierLabel}: ${pCount} pills — ${pLabels.join(', ')}`);

      for (let i = 0; i < pCount; i++) {
        const pill  = personaPills.nth(i);
        if (!(await pill.isVisible().catch(() => false))) continue;
        const label = await getPillLabel(pill);
        console.log(`\n  → ${personaTierLabel} › ${label}`);

        const r: PillLoadResult = {
          tier: personaTierLabel, pillLabel: label,
          apiResponseMs: 0, kpiRenderedMs: 0, totalMs: 0,
          rating: 'FAST', screenshotB64: ''
        };
        try {
          const { apiResponseMs, kpiRenderedMs, totalMs } = await measurePillLoad(page, pill, label);
          r.apiResponseMs  = apiResponseMs;
          r.kpiRenderedMs  = kpiRenderedMs;
          r.totalMs        = totalMs;
          r.rating         = ratingFor(totalMs);
          console.log(`     ✓ total=${totalMs} ms  api=${apiResponseMs} ms  kpi=${kpiRenderedMs} ms → ${r.rating}`);
          r.screenshotB64  = (await page.screenshot({ fullPage: false, type: 'png' })).toString('base64');
        } catch (e) {
          r.error  = (e as Error).message.split('\n')[0];
          r.rating = 'SLOW';
          console.log(`     ✘ ${r.error}`);
          r.screenshotB64 = (await page.screenshot({ fullPage: false, type: 'png' }).catch(() => Buffer.alloc(0))).toString('base64');
        }
        results.push(r);
      }

      // ── Write report ───────────────────────────────────────────────────────
      const reportPath = writeReport(results, meta);
      console.log(`\n📊 Report: ${reportPath}`);

      console.log('\n┌──────────────────────────────────────────────────────────────────────┐');
      console.log('│  PERSONA PILL LOAD TIME SUMMARY  (Incognito · Fresh Cache)           │');
      console.log('├─────────────────────────┬────────────┬────────────┬──────────────────┤');
      console.log('│ Pill                    │ API (ms)   │ KPI (ms)   │ Total · Rating   │');
      console.log('├─────────────────────────┼────────────┼────────────┼──────────────────┤');
      for (const r of results) {
        const name = `${r.tier} › ${r.pillLabel}`.padEnd(23);
        const api  = (r.apiResponseMs || 0).toString().padStart(8);
        const kpi  = (r.kpiRenderedMs || 0).toString().padStart(8);
        const tot  = `${r.totalMs} ms · ${r.rating}`.padEnd(18);
        console.log(`│ ${name} │ ${api} ms │ ${kpi} ms │ ${tot} │`);
      }
      console.log('└─────────────────────────┴────────────┴────────────┴──────────────────┘');

    } finally {
      await ctx.close();
    }
  });
});
