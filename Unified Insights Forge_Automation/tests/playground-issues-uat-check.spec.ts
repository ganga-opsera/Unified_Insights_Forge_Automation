/**
 * Check if Playground-reported issues (July 21) exist in UAT
 *
 * Issue 1 — Mapping Studio info icon not clickable / missing help text
 * Issue 2 — Security Compliance: yellow in Hero KPI but green in Key Metrics (CTO)
 * Issue 3 — CTO formula changes before vs after data load
 * Issue 4 — CTO "No data" flash for 5-8 seconds before data loads
 * Issue 5 — AQP Dashboard: X / Y axis labels not visible on any chart tab
 */
import * as fs from 'fs';
import * as path from 'path';
import { test, type Page } from '@playwright/test';
import {
  buildVisualForgeAppUrl,
  resolveVisualForgeEnvConfig,
} from './utils/visualforge-env';
import { signInToVisualForge } from './utils/visualforge-login-utils';

const envConfig = resolveVisualForgeEnvConfig();
const ENV = envConfig.environment.toUpperCase();

const REPORTS_DIR = path.join(__dirname, '..', 'reports', 'screenshots');
if (!fs.existsSync(REPORTS_DIR)) fs.mkdirSync(REPORTS_DIR, { recursive: true });

const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

async function snap(page: Page, label: string) {
  const file = path.join(REPORTS_DIR, `${ENV}-${label}-${TS}.png`);
  await page.screenshot({ path: file, fullPage: true });
  console.log(`  📸 ${label} → ${path.basename(file)}`);
  return file;
}

test.describe(`Playground Issues — UAT Check [${ENV}]`, () => {
  test.setTimeout(5 * 60_000);

  let page: Page;

  test.beforeAll(async ({ browser }) => {
    const ctx = await browser.newContext();
    page = await ctx.newPage();
    await signInToVisualForge(page, envConfig.email, envConfig.password);
  });

  test.afterAll(async () => {
    await page?.context().close();
  });

  /* ──────────────────────────────────────────────────────── */
  /* Issue 4 + 3 + 2 — CTO Persona                          */
  /* ──────────────────────────────────────────────────────── */
  test('Issue 4/3/2 — CTO Persona: No-data flash, formula change, Security color', async () => {
    const ctoUrl = buildVisualForgeAppUrl('app/dashboard?tier=leadership&persona=CTO');
    await page.goto(ctoUrl);

    // Issue 4: capture initial state to check for "No data" flash
    await page.waitForTimeout(500);
    await snap(page, 'CTO-00-immediate');

    await page.waitForTimeout(2_000);
    await snap(page, 'CTO-01-after-2s');

    const noDataEarly = await page.locator('text=/no data/i').count();
    console.log(`  Issue 4 — "No data" elements at 2s: ${noDataEarly}`);

    await page.waitForTimeout(4_000);
    await snap(page, 'CTO-02-after-6s');

    await page.waitForTimeout(5_000);
    await snap(page, 'CTO-03-after-11s-settled');

    const noDataLate = await page.locator('text=/no data/i').count();
    console.log(`  Issue 4 — "No data" elements at 11s: ${noDataLate}`);
    if (noDataEarly > 0 && noDataLate === 0) {
      console.log('  ✘ Issue 4 CONFIRMED in UAT — "No data" visible during load then disappears');
    } else if (noDataEarly === 0) {
      console.log('  ✓ Issue 4 NOT seen in UAT — no "No data" flash detected');
    }

    // Issue 3: look for formula/tooltip text on KPI cards
    const kpiTexts = await page.evaluate(() => {
      const cards = document.querySelectorAll('[class*="kpi"], [class*="hero"], [class*="metric"], [class*="card"]');
      const items: { text: string; title: string }[] = [];
      cards.forEach(el => {
        const text = el.textContent?.trim().slice(0, 200) || '';
        const title = el.getAttribute('title') || '';
        if (text.includes('%') || text.includes('Score') || text.includes('Reliability') || text.includes('Velocity')) {
          items.push({ text, title });
        }
      });
      return items.slice(0, 15);
    });
    console.log(`  Issue 3 — KPI card texts after load: ${JSON.stringify(kpiTexts).slice(0, 600)}`);

    // Issue 2: Security Compliance color check
    const securityColors = await page.evaluate(() => {
      const results: { context: string; bg: string; color: string; text: string }[] = [];
      const all = document.querySelectorAll('*');
      all.forEach(el => {
        const txt = el.textContent?.trim() || '';
        if (txt.includes('Security') && txt.includes('Compliance') && txt.length < 150) {
          const style = window.getComputedStyle(el);
          results.push({
            context: el.className?.toString().slice(0, 80) || el.tagName,
            bg: style.backgroundColor,
            color: style.color,
            text: txt.slice(0, 80)
          });
        }
      });
      return results.slice(0, 10);
    });
    console.log(`  Issue 2 — Security Compliance color info:`);
    securityColors.forEach((s, i) => {
      console.log(`    [${i}] ctx="${s.context}" bg=${s.bg} color=${s.color} → "${s.text}"`);
    });

    // scroll down to Key Metrics and screenshot
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight / 2));
    await page.waitForTimeout(1_000);
    await snap(page, 'CTO-04-key-metrics-area');

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1_000);
    await snap(page, 'CTO-05-bottom');
  });

  /* ──────────────────────────────────────────────────────── */
  /* Issue 5 — AQP Dashboard axis visibility                 */
  /* ──────────────────────────────────────────────────────── */
  test('Issue 5 — AQP Dashboard: X/Y axis labels not visible', async () => {
    const aqpUrl = buildVisualForgeAppUrl('app/dashboard?concept=aqp');
    await page.goto(aqpUrl);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(5_000);
    await snap(page, 'AQP-01-default-tab');

    const axisCheck = await page.evaluate(() => {
      const svgTexts = document.querySelectorAll('svg text, .recharts-text, [class*="tick"] text');
      let visible = 0;
      let invisible = 0;
      const samples: string[] = [];
      svgTexts.forEach(t => {
        const style = window.getComputedStyle(t);
        const fill = t.getAttribute('fill') || style.fill || style.color;
        const opacity = parseFloat(style.opacity);
        if (
          fill === 'transparent' || fill === 'white' || fill === '#fff' ||
          fill === '#ffffff' || fill === 'rgba(0, 0, 0, 0)' ||
          opacity === 0 || style.display === 'none' || style.visibility === 'hidden'
        ) {
          invisible++;
        } else {
          visible++;
          if (samples.length < 5) samples.push(`fill=${fill} text="${t.textContent?.trim().slice(0, 30)}"`);
        }
      });
      return {
        totalTexts: svgTexts.length,
        visible,
        invisible,
        charts: document.querySelectorAll('.recharts-wrapper, [class*="chart"], canvas').length,
        samples
      };
    });

    console.log(`  Issue 5 — AQP Axis Check:`);
    console.log(`    Charts: ${axisCheck.charts}`);
    console.log(`    SVG texts: ${axisCheck.totalTexts} (visible=${axisCheck.visible}, invisible=${axisCheck.invisible})`);
    if (axisCheck.samples.length) console.log(`    Samples: ${axisCheck.samples.join(' | ')}`);

    if (axisCheck.invisible > 0) {
      console.log('  ✘ Issue 5 CONFIRMED in UAT — some axis labels invisible');
    } else if (axisCheck.totalTexts === 0 && axisCheck.charts > 0) {
      console.log('  ✘ Issue 5 LIKELY in UAT — charts present but zero text labels');
    } else {
      console.log('  ✓ Issue 5 NOT seen in UAT — axis labels appear visible');
    }

    // Click through AQP tabs
    const tabs = page.locator('[role="tab"]');
    const tabCount = await tabs.count();
    console.log(`  AQP tabs found: ${tabCount}`);

    for (let i = 0; i < tabCount; i++) {
      try {
        const tabName = (await tabs.nth(i).textContent() || `tab-${i}`).trim();
        await tabs.nth(i).click();
        await page.waitForTimeout(3_000);
        const safeName = tabName.replace(/[^a-zA-Z0-9]/g, '-').slice(0, 25);
        await snap(page, `AQP-tab-${safeName}`);
        console.log(`    Tab "${tabName}" captured`);
      } catch {
        /* skip */
      }
    }
  });

  /* ──────────────────────────────────────────────────────── */
  /* Issue 1 — Mapping Studio info icon                      */
  /* ──────────────────────────────────────────────────────── */
  test('Issue 1 — Mapping Studio: info icon clickability', async () => {
    const msUrl = buildVisualForgeAppUrl('app/mapping-studio');
    await page.goto(msUrl);
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(3_000);
    await snap(page, 'MappingStudio-01-loaded');

    // Locate info / help icons
    const iconAudit = await page.evaluate(() => {
      const candidates = document.querySelectorAll(
        '[aria-label*="info" i], [title*="info" i], [class*="InfoIcon"], [class*="info-icon"], ' +
        'button svg, [role="button"] svg, [class*="help" i]'
      );
      const results: { tag: string; cursor: string; ariaLabel: string; title: string; text: string; pointer: boolean }[] = [];
      candidates.forEach(el => {
        const cs = window.getComputedStyle(el);
        results.push({
          tag: `${el.tagName}.${(el.className?.toString() || '').slice(0, 60)}`,
          cursor: cs.cursor,
          ariaLabel: el.getAttribute('aria-label') || '',
          title: el.getAttribute('title') || '',
          text: el.textContent?.trim().slice(0, 40) || '',
          pointer: cs.cursor === 'pointer' || cs.pointerEvents !== 'none'
        });
      });
      return results.slice(0, 20);
    });

    console.log(`  Issue 1 — Info/help icon audit (${iconAudit.length} candidates):`);
    iconAudit.forEach((ic, i) => {
      console.log(`    [${i}] ${ic.tag} cursor=${ic.cursor} pointer=${ic.pointer} aria="${ic.ariaLabel}" title="${ic.title}" text="${ic.text}"`);
    });

    // Try clicking info icon
    const infoLocator = page.locator('[aria-label*="info" i], [title*="info" i]').first();
    const infoVisible = await infoLocator.isVisible({ timeout: 3_000 }).catch(() => false);
    if (infoVisible) {
      await infoLocator.click({ force: true });
      await page.waitForTimeout(2_000);
      await snap(page, 'MappingStudio-02-after-info-click');

      const dialogOpen = await page.locator('[role="dialog"], [class*="drawer"], [class*="modal"], [class*="popover"]').count();
      if (dialogOpen > 0) {
        console.log('  ✓ Issue 1 NOT seen in UAT — info icon click opened a dialog/drawer');
      } else {
        console.log('  ✘ Issue 1 CONFIRMED in UAT — info icon click did NOT open any dialog');
      }
    } else {
      console.log('  ⚠ No info icon found in Mapping Studio to test');
      await snap(page, 'MappingStudio-02-no-info-icon');
    }
  });
});
