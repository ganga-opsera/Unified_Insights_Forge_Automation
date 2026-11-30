/**
 * All Tiers API Capture — v2
 *
 * Captures API responses for ALL persona pills across BOTH tiers:
 *   - Persona tier: Scrum Master, Product Owner, Service Owners, Engineering Manager, Developer
 *   - Leadership tier: CTO, VP Engineering, and any other Leadership pills present
 *
 * For each pill this spec:
 *   1. Clicks the tier tab (Leadership / Persona) then the pill
 *   2. Intercepts every /api/ response that fires during the load
 *   3. Captures: URL, method, HTTP status, latency, full response body (JSON or text)
 *   4. Saves a single JSON file:  reports/elevance-prod-all-tiers-api-capture-<ts>.json
 *   5. Writes a standalone HTML report showing per-tier, per-persona API call tables
 *
 * Run with:
 *   VISUAL_FORGE_ENV=elevance \
 *   VISUAL_FORGE_ELEVANCE_EMAIL=opsera-sup@elevancehealth.com \
 *   VISUAL_FORGE_ELEVANCE_PASSWORD='...' \
 *   npx playwright test elevance-prod-all-tiers-api-capture --project=data-validation
 */

import { expect, test, type Browser, type BrowserContext, type Page, type Locator, type Response } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { buildPortalLoginUrl, resolveVisualForgeEnvConfig } from '../utils/visualforge-env';
import { navigateToUnifiedInsights } from '../utils/visualforge-login-utils';

// ─── constants ───────────────────────────────────────────────────────────────

const PERSONA_NAV_TESTID     = 'vf-pillnav-persona';
const TIER_LEADERSHIP_TESTID = 'vf-pillnav-tier-leadership';

/** Saved session state from scripts/save-elevance-auth.ts */
const AUTH_FILE = path.resolve(process.cwd(), 'playwright', '.auth', 'elevance-session.json');

/** v2: capture ALL pills — both Persona tier and Leadership tier */
const TARGET_PERSONAS: string[] = []; // empty = capture everything found


// ─── types ───────────────────────────────────────────────────────────────────

export interface CapturedApiCall {
  url:        string;
  method:     string;
  status:     number;
  latencyMs:  number;
  bodyJson:   unknown;       // parsed JSON or null
  bodyText:   string;        // raw text (first 4 000 chars)
  capturedAt: string;
}

export interface PersonaApiCapture {
  persona:   string;
  tier:      'Persona' | 'Leadership';
  capturedAt: string;
  calls:     CapturedApiCall[];
}

export interface ApiCaptureReport {
  env:       string;
  runAt:     string;
  catalog:   string;
  dateRange: string;
  personas:  PersonaApiCapture[];
}

// ─── helpers ─────────────────────────────────────────────────────────────────

function isApiUrl(url: string): boolean {
  return (
    url.includes('/api/') ||
    url.includes('/graphql') ||
    url.includes('/v1/') ||
    url.includes('/v2/')
  ) && !url.includes('.js') && !url.includes('.css') && !url.includes('.png');
}

async function safeJson(res: Response): Promise<unknown> {
  try {
    const text = await res.text();
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function safeText(res: Response): Promise<string> {
  try {
    const t = await res.text();
    return t.slice(0, 4_000);
  } catch {
    return '';
  }
}

async function waitForSpinnersGone(page: Page, timeoutMs = 30_000): Promise<void> {
  await page.waitForFunction(() => {
    const els = document.querySelectorAll(
      '[class*="spinner"], [class*="loading"], [class*="Loading"], ' +
      '[class*="skeleton"], [class*="Skeleton"], [class*="Loader"], ' +
      '[aria-label*="loading"], [data-loading="true"]'
    );
    return Array.from(els).every(el => {
      const s = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return r.width === 0 || r.height === 0 || s.display === 'none' ||
             s.visibility === 'hidden' || s.opacity === '0';
    });
  }, { timeout: timeoutMs }).catch(() => {});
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

// ─── API interception for one pill click ─────────────────────────────────────

async function captureApiCallsForPill(
  page: Page,
  locator: Locator,
  label: string
): Promise<CapturedApiCall[]> {
  const calls: CapturedApiCall[] = [];

  const handler = async (response: Response) => {
    const url = response.url();
    if (!isApiUrl(url)) return;

    const t0      = Date.now();
    const bodyJson = await safeJson(response);
    const bodyText = bodyJson !== null
      ? JSON.stringify(bodyJson).slice(0, 4_000)
      : await safeText(response);

    calls.push({
      url,
      method:    response.request().method(),
      status:    response.status(),
      latencyMs: Date.now() - t0,
      bodyJson,
      bodyText,
      capturedAt: new Date().toISOString(),
    });
  };

  page.on('response', handler);

  try {
    await dismissSharePopup(page);
    await locator.scrollIntoViewIfNeeded();
    await locator.click();
    // Wait for network quiet + spinners
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await waitForSpinnersGone(page, 20_000);
    // Extra buffer to catch late-firing async calls
    await page.waitForTimeout(2_000);
  } finally {
    page.off('response', handler);
  }

  console.log(`  API calls captured for "${label}": ${calls.length} (${calls.filter(c => c.status >= 400).length} errors)`);
  return calls;
}

// ─── report writer ────────────────────────────────────────────────────────────

function escHtml(v: string) {
  return (v ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function statusBadge(status: number): string {
  const cls = status >= 500 ? 'badge-5xx' : status >= 400 ? 'badge-4xx' : 'badge-ok';
  return `<span class="badge ${cls}">${status}</span>`;
}

function buildApiReport(report: ApiCaptureReport): string {
  const totalCalls = report.personas.reduce((n, p) => n + p.calls.length, 0);
  const totalErrors = report.personas.reduce((n, p) => n + p.calls.filter(c => c.status >= 400).length, 0);

  const personaSections = report.personas.map(p => {
    const errCount = p.calls.filter(c => c.status >= 400).length;
    const tierBadge = p.tier === 'Leadership'
      ? `<span class="tier-label tier-leadership">Leadership</span>`
      : `<span class="tier-label tier-persona">Persona</span>`;
    const rows = p.calls.map(c => {
      const shortUrl = c.url.replace(/^https?:\/\/[^/]+/, '');
      const preview = c.bodyText.slice(0, 200).replace(/\n/g, ' ');
      return `
        <tr class="${c.status >= 400 ? 'err-row' : ''}">
          <td><span class="method">${escHtml(c.method)}</span></td>
          <td class="url-cell" title="${escHtml(c.url)}">${escHtml(shortUrl)}</td>
          <td>${statusBadge(c.status)}</td>
          <td class="num">${c.latencyMs}</td>
          <td class="preview">${escHtml(preview)}${c.bodyText.length > 200 ? '…' : ''}</td>
        </tr>`;
    }).join('');

    const jsonBlocks = p.calls
      .filter(c => c.bodyJson !== null && c.status < 400)
      .map(c => {
        const shortUrl = c.url.replace(/^https?:\/\/[^/]+/, '');
        return `<details class="json-block">
          <summary>${escHtml(shortUrl)} <span class="badge badge-ok">${c.status}</span></summary>
          <pre>${escHtml(JSON.stringify(c.bodyJson, null, 2).slice(0, 8_000))}</pre>
        </details>`;
      }).join('');

    return `
      <section class="persona-section" id="${p.persona.toLowerCase().replace(/\s+/g, '-')}">
        <h2>${tierBadge} ${escHtml(p.persona)} <span class="counts">${p.calls.length} calls · ${errCount > 0 ? `<span class="err-count">${errCount} errors</span>` : '0 errors'}</span></h2>
        <p class="captured-at">Tier: ${escHtml(p.tier)} &nbsp;|&nbsp; Captured at: ${escHtml(p.capturedAt)}</p>
        <table>
          <thead><tr><th>Method</th><th>Endpoint</th><th>Status</th><th>Latency (ms)</th><th>Response Preview</th></tr></thead>
          <tbody>${rows || '<tr><td colspan="5">No API calls captured</td></tr>'}</tbody>
        </table>
        ${jsonBlocks ? `<div class="json-section"><h3>Full Response Payloads</h3>${jsonBlocks}</div>` : ''}
      </section>`;
  }).join('');

  const leadershipItems = report.personas.filter(p => p.tier === 'Leadership').map(p =>
    `<li><a href="#${p.persona.toLowerCase().replace(/\s+/g,'-')}">&#127775; ${escHtml(p.persona)}</a> <span class="toc-count">${p.calls.length} calls</span></li>`
  ).join('');
  const personaItems = report.personas.filter(p => p.tier === 'Persona').map(p =>
    `<li><a href="#${p.persona.toLowerCase().replace(/\s+/g,'-')}">${escHtml(p.persona)}</a> <span class="toc-count">${p.calls.length} calls</span></li>`
  ).join('');
  const toc = (leadershipItems ? `<li style="font-size:11px;font-weight:800;color:#92400e;padding:3px 0">LEADERSHIP:</li>${leadershipItems}<li style="width:100%;height:0"></li>` : '') +
              (personaItems   ? `<li style="font-size:11px;font-weight:800;color:#4f46e5;padding:3px 0">PERSONA:</li>${personaItems}` : '');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>All Tiers — L2 API Capture v2 (Incognito)</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;background:#f4f2fb;color:#1f2937}
    header{padding:36px 40px;background:linear-gradient(135deg,#1e3a5f,#0d2240);color:#fff}
    header h1{margin:0 0 6px;font-size:28px}
    header p{margin:4px 0 0;opacity:.85;font-size:13px}
    .kpi-bar{display:flex;flex-wrap:wrap;gap:14px;padding:20px 40px;background:#fff;border-bottom:1px solid #e5e7eb}
    .kpi{padding:14px 18px;border-radius:10px;background:#f8fafc;border:1px solid #e5e7eb;min-width:120px}
    .kpi span{display:block;font-size:11px;color:#6b7280;margin-bottom:4px}
    .kpi strong{font-size:24px}
    .kv-ok{color:#15803d} .kv-err{color:#b91c1c} .kv-neutral{color:#1f2937}
    nav.toc{background:#fff;padding:18px 40px;border-bottom:1px solid #e5e7eb}
    nav.toc ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:8px}
    nav.toc li a{text-decoration:none;color:#4f46e5;font-weight:600;font-size:13px}
    nav.toc li a:hover{text-decoration:underline}
    .toc-count{font-size:11px;color:#6b7280;font-weight:400}
    .tier-label{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.6px;padding:3px 8px;border-radius:4px;margin-right:4px}
    .tier-leadership{background:#fef3c7;color:#92400e}
    .tier-persona{background:#ede9fe;color:#4f46e5}
    main{max-width:1400px;margin:0 auto;padding:24px 32px 60px}
    .persona-section{background:#fff;border-radius:14px;border:1px solid #e5e7eb;padding:24px;margin-bottom:28px;box-shadow:0 4px 14px rgba(31,41,55,.06)}
    .persona-section h2{margin:0 0 6px;font-size:20px;color:#0d2240;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    .counts{font-size:13px;font-weight:400;color:#6b7280}
    .err-count{color:#b91c1c;font-weight:700}
    .captured-at{font-size:12px;color:#9ca3af;margin:0 0 14px}
    table{width:100%;border-collapse:collapse;font-size:12px}
    th{padding:9px 12px;background:#f1f0fb;text-align:left;border-bottom:2px solid #e5e7eb;font-size:11px;text-transform:uppercase}
    td{padding:8px 12px;border-bottom:1px solid #f3f4f6;vertical-align:top}
    .url-cell{max-width:340px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:monospace;font-size:11px;color:#374151}
    .preview{max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:monospace;font-size:11px;color:#6b7280}
    .num{text-align:right;font-variant-numeric:tabular-nums}
    tr.err-row td{background:#fff7f7}
    .method{display:inline-block;padding:2px 6px;border-radius:4px;background:#ede9fe;color:#4f46e5;font-size:10px;font-weight:700;text-transform:uppercase;font-family:monospace}
    .badge{display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:700}
    .badge-ok{background:#dcfce7;color:#15803d}
    .badge-4xx{background:#fef3c7;color:#92400e}
    .badge-5xx{background:#fee2e2;color:#991b1b}
    .json-section{margin-top:18px}
    .json-section h3{font-size:13px;margin:0 0 10px;color:#374151}
    details.json-block{margin-bottom:8px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden}
    details.json-block summary{padding:10px 14px;background:#f8fafc;cursor:pointer;font-size:12px;font-family:monospace;display:flex;align-items:center;gap:8px}
    details.json-block pre{margin:0;padding:14px;background:#1e1e2e;color:#cdd6f4;font-size:11px;overflow-x:auto;max-height:500px;white-space:pre-wrap;word-break:break-all}
    .tier-separator{padding:8px 0 4px;font-size:13px;font-weight:800;color:#374151;border-bottom:2px solid #e5e7eb;margin-bottom:20px;margin-top:8px}
  </style>
</head>
<body>
<header>
  <h1>All Tiers — L2 API Capture <span style="font-size:16px;opacity:.8">🕵️ Incognito · Fresh Cache · v2</span></h1>
  <p>Leadership + Persona tiers — all pill API responses intercepted &nbsp;|&nbsp; ${escHtml(report.runAt)}</p>
  <p style="margin-top:6px;font-size:12px">Env: <strong>${escHtml(report.env)}</strong> &nbsp;·&nbsp; Catalog: <strong>${escHtml(report.catalog)}</strong> &nbsp;·&nbsp; Date Range: <strong>${escHtml(report.dateRange)}</strong></p>
</header>
<div class="kpi-bar">
  <div class="kpi"><span>Total Pills Captured</span><strong class="kv-neutral">${report.personas.length}</strong></div>
  <div class="kpi"><span>Leadership Pills</span><strong class="kv-neutral">${report.personas.filter(p => p.tier === 'Leadership').length}</strong></div>
  <div class="kpi"><span>Persona Pills</span><strong class="kv-neutral">${report.personas.filter(p => p.tier === 'Persona').length}</strong></div>
  <div class="kpi"><span>Total API Calls</span><strong class="kv-neutral">${totalCalls}</strong></div>
  <div class="kpi"><span>Errors (4xx/5xx)</span><strong class="${totalErrors ? 'kv-err' : 'kv-ok'}">${totalErrors}</strong></div>
</div>
<nav class="toc"><ul>${toc}</ul></nav>
<main>${personaSections}</main>
</body></html>`;
}

function writeReports(report: ApiCaptureReport) {
  const dir = path.resolve(process.cwd(), 'reports');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const nowIst  = new Date(Date.now() + (5.5 * 60 * 60 * 1000));
  const stamp   = nowIst.toISOString().slice(0, 19).replace(/[T:]/g, (c) => c === 'T' ? 'T' : '-') + '-IST';

  const jsonPath = path.join(dir, `elevance-prod-all-tiers-api-capture-${stamp}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify(report, null, 2), 'utf8');

  const htmlPath = path.join(dir, `elevance-prod-all-tiers-api-capture-${stamp}.html`);
  fs.writeFileSync(htmlPath, buildApiReport(report), 'utf8');

  return { jsonPath, htmlPath };
}

// ─── incognito context factory ────────────────────────────────────────────────

async function createIncognitoContext(browser: Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  // Use saved session state if available (generated by scripts/save-elevance-auth.ts).
  // storageState holds cookies + localStorage (auth tokens) but NOT the HTTP cache —
  // so every API request is still fresh even when reusing the session.
  const hasSavedSession = fs.existsSync(AUTH_FILE);
  if (hasSavedSession) {
    console.log(`\n🔑  Using saved Elevance session: ${AUTH_FILE}`);
  } else {
    console.log('\n🕵️  No saved session found — will attempt interactive SSO login');
    console.log('   Run: npx ts-node scripts/save-elevance-auth.ts  to pre-save a session');
  }

  const ctx = await browser.newContext({
    storageState: hasSavedSession ? AUTH_FILE : undefined,
    ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 900 },
  });
  const page = await ctx.newPage();
  return { ctx, page };
}

// ─── login ────────────────────────────────────────────────────────────────────

async function loginAndGoToPersonaViews(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set VISUAL_FORGE_ELEVANCE_EMAIL / VISUAL_FORGE_ELEVANCE_PASSWORD to run');

  await page.goto(buildPortalLoginUrl());
  await page.waitForLoadState('domcontentloaded').catch(() => {});

  const emailInput = page.getByRole('textbox', { name: 'Email Address' });
  await expect(emailInput).toBeVisible({ timeout: 20_000 });
  await emailInput.fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  // Wait for portal to respond to the email (SSO detection)
  await page.waitForTimeout(5_000);
  const urlAfterNext = page.url();
  console.log('[LOGIN] URL after Next:', urlAfterNext);
  console.log('[LOGIN] Page title:', await page.title());

  // --- Step 1: Check for "Click here to sign in!" SSO button
  // Elevance accounts show an intermediate SSO redirect page on portal.opsera.io
  // before being sent to Okta. Click that button first.
  const ssoButton = page.getByRole('link', { name: /click here to sign in/i })
    .or(page.getByRole('button', { name: /click here to sign in/i }))
    .or(page.locator('a[href*="sso"], a[href*="okta"], button[class*="sso"]').first());

  const hasSsoButton = await ssoButton.first().isVisible({ timeout: 4_000 }).catch(() => false);
  if (hasSsoButton) {
    console.log('[LOGIN] SSO button detected — clicking "Click here to sign in!"');
    await ssoButton.first().click();
    await page.waitForTimeout(4_000);
    console.log('[LOGIN] URL after SSO button click:', page.url());
  }

  // --- Step 2: Handle Okta (may be on okta.com or embedded as Okta widget on portal)
  const urlNow = page.url();
  const onOkta = urlNow.includes('okta.com') || urlNow.includes('okta.') ||
                 await page.locator('#okta-signin-username, #okta-signin-password').first()
                   .isVisible({ timeout: 8_000 }).catch(() => false);

  if (onOkta) {
    console.log('[LOGIN] Okta detected at:', urlNow);

    // If Okta shows username field first, fill it and click next/submit
    const oktaUser = page.locator('#okta-signin-username');
    const userVisible = await oktaUser.isVisible({ timeout: 3_000 }).catch(() => false);
    if (userVisible) {
      const currentVal = await oktaUser.inputValue().catch(() => '');
      if (!currentVal) {
        console.log('[LOGIN] Filling Okta username field');
        await oktaUser.fill(email);
      } else {
        console.log('[LOGIN] Okta username already pre-filled:', currentVal);
      }
    }

    // Check if password field is already visible, or click next to reveal it
    const oktaPw = page.locator('#okta-signin-password');
    let pwVisible = await oktaPw.isVisible({ timeout: 3_000 }).catch(() => false);
    if (!pwVisible && userVisible) {
      // Some Okta flows show password on the same screen, others require a separate step
      const nextBtn = page.locator('input[type="submit"]')
        .or(page.getByRole('button', { name: /next|continue/i })).first();
      if (await nextBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
        console.log('[LOGIN] Clicking Okta next to reveal password');
        await nextBtn.click();
        await page.waitForTimeout(2_000);
      }
      pwVisible = await oktaPw.isVisible({ timeout: 8_000 }).catch(() => false);
    }

    if (pwVisible) {
      console.log('[LOGIN] Filling Okta password');
      await oktaPw.fill(password);
    } else {
      console.log('[LOGIN] Okta password field not visible — proceeding anyway');
    }

    const submitBtn = page.locator('input[type="submit"]')
      .or(page.getByRole('button', { name: /sign in/i })).first();
    await expect(submitBtn).toBeVisible({ timeout: 10_000 });
    await submitBtn.click();
    console.log('[LOGIN] Okta submit clicked — waiting for portal app redirect...');
    await page.waitForURL(/portal\.opsera\.io\/app/, { timeout: 120_000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 40_000 }).catch(() => {});
  } else {
    // Standard Opsera portal password flow
    console.log('[LOGIN] Standard password flow');
    const pwInput = page.getByRole('textbox', { name: 'Password' });
    await expect(pwInput).toBeVisible({ timeout: 15_000 });
    await pwInput.fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.waitForLoadState('networkidle', { timeout: 40_000 }).catch(() => {});
  }

  console.log('[LOGIN] Post-login URL:', page.url());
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
  await page.waitForLoadState('networkidle', { timeout: 25_000 }).catch(() => {});
  await waitForSpinnersGone(page, 20_000);
}

// ─── main test ────────────────────────────────────────────────────────────────

test.describe('All Tiers — L2 API Capture v2 (Elevance PROD)', () => {
  test('intercept API responses for all Leadership + Persona pills', async ({ browser }) => {
    test.setTimeout(900_000);

    const cfg = resolveVisualForgeEnvConfig();
    const { email, password } = cfg;
    test.skip(!email || !password, 'Set VISUAL_FORGE_ELEVANCE_EMAIL / VISUAL_FORGE_ELEVANCE_PASSWORD to run');

    const captures: PersonaApiCapture[] = [];

    // Fresh incognito context — no cache, no stored session
    const { ctx, page } = await createIncognitoContext(browser);
    console.log('\n🕵️  Incognito context — no cache, no stored state');

    try {
      await loginAndGoToPersonaViews(page, email, password);

      // Capture active date range
      let dateRange = 'Last 90 days';
      try {
        const btn = page.getByTestId('concept-filters-date-button');
        if (await btn.isVisible({ timeout: 3_000 })) {
          dateRange = (await btn.textContent() ?? dateRange).trim();
        }
      } catch { /* ignore */ }

      const nav = page.getByTestId(PERSONA_NAV_TESTID);
      await expect(nav).toBeVisible({ timeout: 15_000 });

      // ── Capture both tiers ─────────────────────────────────────────────────
      const TIERS: Array<{ testId: string; label: 'Leadership' | 'Persona' }> = [
        { testId: TIER_LEADERSHIP_TESTID, label: 'Leadership' },
        { testId: 'vf-pillnav-tier-persona',  label: 'Persona'    },
      ];

      for (const tier of TIERS) {
        const tierTabs = nav.locator('[data-testid^="vf-pillnav-tier-"]');
        const tabCount = await tierTabs.count();

        // Find and click this tier tab
        let tierClicked = false;
        for (let i = 0; i < tabCount; i++) {
          const tab = tierTabs.nth(i);
          const testId = await tab.getAttribute('data-testid');
          if (testId !== tier.testId) continue;
          if (!(await tab.isVisible().catch(() => false))) continue;
          await dismissSharePopup(page);
          await tab.click();
          await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
          await waitForSpinnersGone(page, 15_000);
          tierClicked = true;
          console.log(`\n📌 Switched to tier: ${tier.label}`);
          break;
        }

        if (!tierClicked) {
          console.log(`  ⚠️  Tier tab "${tier.label}" not found or not visible — skipping`);
          continue;
        }

        // Discover pills in this tier
        const pillLocators = nav.locator('[data-testid^="vf-pillnav-persona-"]');
        const pillCount = await pillLocators.count();
        const pills: Array<{ label: string; locator: Locator }> = [];
        for (let i = 0; i < pillCount; i++) {
          const p = pillLocators.nth(i);
          if (!(await p.isVisible().catch(() => false))) continue;
          const label = await getPillLabel(p);
          if (label) pills.push({ label, locator: p });
        }

        console.log(`  Discovered ${pills.length} ${tier.label} pills: ${pills.map(p => p.label).join(', ')}`);

        for (const { label, locator } of pills) {
          // v1 filter was TARGET_PERSONAS; v2 captures everything
          if (TARGET_PERSONAS.length > 0) {
            const matched = TARGET_PERSONAS.find(t => label.toLowerCase().includes(t.toLowerCase()));
            if (!matched) { console.log(`  Skipping "${label}"`); continue; }
          }

          console.log(`\n→ Capturing API for "${label}" [${tier.label}] …`);
          const calls = await captureApiCallsForPill(page, locator, label);

          captures.push({
            persona:    label,
            tier:       tier.label,
            capturedAt: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST',
            calls,
          });
        }
      }

      const report: ApiCaptureReport = {
        env:      (process.env.VISUAL_FORGE_ENV ?? 'elevance').toUpperCase(),
        runAt:    new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST',
        catalog:  'elevance_prod',
        dateRange,
        personas: captures,
      };

      const { jsonPath, htmlPath } = writeReports(report);
      console.log(`\n✅ JSON saved: ${jsonPath}`);
      console.log(`✅ HTML report: ${htmlPath}`);

      // Summary
      console.log('\n── All Tiers API Capture Summary (Incognito · Fresh Cache) ──');
      const byTier = { Leadership: captures.filter(c => c.tier === 'Leadership'), Persona: captures.filter(c => c.tier === 'Persona') };
      for (const [t, arr] of Object.entries(byTier)) {
        if (arr.length === 0) continue;
        console.log(`  [${t}]`);
        for (const p of arr) {
          const errors = p.calls.filter(c => c.status >= 400).length;
          console.log(`    ${p.persona}: ${p.calls.length} calls, ${errors} errors`);
        }
      }

    } finally {
      await ctx.close();
    }
  });
});
