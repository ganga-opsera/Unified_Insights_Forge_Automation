/**
 * ETL Control Center – Validation
 *
 * TC-01  Login as site-admin and navigate to Admin Space → ETL Control tab
 * TC-02  Validate metadata panel
 *        - Flag if "Environment" label does not match the active test env (known bug)
 *        - Capture: Auto sync, UTC schedule, Next run(s), Last full run, Last full run status
 * TC-03  Capture Mapping Sync & Migration stats (read-only snapshot)
 * TC-04+ Dynamically discover every ETL tool row and for each:
 *        - Record tool name, description, pre-run status, last synced time
 *        - Skip the row if status is already RUNNING (flag in report)
 *        - Click the primary action button ("Run ETL" or tool-specific label)
 *        - Monitor API calls — flag any 4xx / 5xx as failures
 *        - Poll the status badge until it leaves RUNNING state (max 5 min per tool)
 *        - Mark PASSED if final status is SUCCESS; FAILED otherwise
 *        - On failure capture any visible error message and "Last run details" text
 *
 * Credentials: site-admin RBAC account (read from RBAC_DEFAULTS / env overrides)
 * Admin page:  /app/admin/etl
 */

import * as fs from 'fs';
import * as path from 'path';
import { expect, test, type Page } from '@playwright/test';
import {
  buildPortalLoginUrl,
  buildVisualForgeAppUrl,
  resolveVisualForgeEnvConfig,
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeEtlReport,
  ensureDir,
  resolveVisualForgeReportsDir,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry,
} from './utils/visualforge-test-utils';
import { resolveRbacCredentials } from './utils/visualforge-rbac-credentials';
import { writeEtlMarker } from './utils/etl-prerequisite-check';

// ── Config ──────────────────────────────────────────────────────────────────

const envConfig = resolveVisualForgeEnvConfig();
const { environment } = envConfig;

// Environments without dedicated RBAC env vars use their own admin account.
const ENVS_WITH_OWN_ADMIN: ReadonlySet<string> = new Set(['playground', 'elevance', 'honeywell', 'adobe']);

const adminCreds = ENVS_WITH_OWN_ADMIN.has(environment)
  ? { role: 'site-admin' as const, label: `${environment} Admin`, email: envConfig.email, password: envConfig.password }
  : resolveRbacCredentials(environment).find(c => c.role === 'site-admin')!;

// How long to wait for a single ETL run to leave RUNNING state (ms)
// RUNNING ETLs that were already in progress at test start get a longer
// window (15 min) since they are further into their run.
const ETL_RUN_TIMEOUT_MS          = 5  * 60 * 1_000;  // 5 min — freshly triggered run
const ETL_ALREADY_RUNNING_TIMEOUT = 15 * 60 * 1_000;  // 15 min — in-progress run at test start
const ETL_POLL_INTERVAL_MS        = 6_000;             // poll every 6 s

// ── Screenshot helper ────────────────────────────────────────────────────────

const TS = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function screenshotDir() {
  const dir = path.join(resolveVisualForgeReportsDir(), 'screenshots');
  ensureDir(dir);
  return dir;
}

async function snap(page: Page, label: string) {
  const file = path.join(screenshotDir(), `ETL-${label}-${TS}.png`);
  await page.screenshot({ path: file, fullPage: false });
  console.log(`  📸 ${label} → ${path.basename(file)}`);
  return file;
}

// ── Report helpers ───────────────────────────────────────────────────────────

function getStepCalls(all: VisualForgeApiCall[], ctx: string) {
  return all.filter(c => c.context === ctx);
}

function buildEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  extraErrors: string[] = []
): VisualForgeNavigationReportEntry {
  const failedCalls = apiCalls.filter(c => c.status >= 400);
  return {
    step,
    status: extraErrors.length + failedCalls.length > 0 ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors: extraErrors,
  };
}

function logStep(label: string, errors: string[], calls: VisualForgeApiCall[]) {
  const apiErrors = calls.filter(c => c.status >= 400);
  if (errors.length > 0) {
    console.log(`  ✘ ${label}: ${errors[0]}`);
  } else if (apiErrors.length > 0) {
    console.log(`  ✘ ${label}: ${apiErrors.map(c => `${c.method} ${c.status}`).join(', ')}`);
  } else {
    console.log(`  ✓ ${label}: OK`);
  }
}

// ── ETL helpers ──────────────────────────────────────────────────────────────

/**
 * Read the text content of the first visible element matching the locator,
 * returning a trimmed string or the fallback.
 */
async function readText(
  page: Page,
  selector: string,
  fallback = '—'
): Promise<string> {
  return (await page.locator(selector).first().textContent().catch(() => fallback))?.trim() || fallback;
}


/**
 * Click "Last run details" for a given tool row and return the visible error/log text.
 * Looks for the button inside the row container, clicks it, captures the panel, then closes.
 */
async function captureLastRunDetails(page: Page, rowContainer: ReturnType<Page['locator']>): Promise<string> {
  try {
    const detailsBtn = rowContainer
      .getByRole('button', { name: /Last run details/i })
      .or(rowContainer.locator('button').filter({ hasText: /details/i }))
      .first();

    if (!(await detailsBtn.isVisible({ timeout: 2_000 }).catch(() => false))) return '';

    await detailsBtn.click();
    await page.waitForTimeout(1_500);

    // Grab text from the expanded panel — covers accordion content, dialogs, log panels
    const selectors = [
      '[role="dialog"]',
      '[class*="drawer"]',
      '[class*="detail"]',
      '[class*="error"]',
      '[class*="log"]',
      '[class*="panel"]',
    ];
    let detailText = '';
    for (const sel of selectors) {
      const el = page.locator(sel).last();
      if (await el.isVisible({ timeout: 1_000 }).catch(() => false)) {
        detailText = (await el.textContent().catch(() => ''))?.trim() || '';
        if (detailText.length > 10) break;
      }
    }

    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(500);
    return detailText.slice(0, 600);
  } catch {
    return '';
  }
}

/**
 * Poll the status badge for a given tool name until it leaves RUNNING (or timeout).
 * Used both for freshly triggered runs and for ETLs that were already in progress.
 */
async function pollUntilSettled(
  page: Page,
  toolName: string,
  timeoutMs: number,
  label: string,
): Promise<{ finalStatus: string; totalPolls: number }> {
  const deadline   = Date.now() + timeoutMs;
  let finalStatus  = 'RUNNING';
  let totalPolls   = 0;
  const pollStart  = Date.now();

  while (Date.now() < deadline) {
    await page.waitForTimeout(ETL_POLL_INTERVAL_MS);
    totalPolls++;

    const statusText = await page.evaluate((name: string) => {
      const allEls = Array.from(document.querySelectorAll('*'));
      const nameEl = allEls.find(
        el => el.children.length === 0 &&
              el.textContent?.trim().toLowerCase().startsWith(name.toLowerCase().slice(0, 15))
      );
      if (!nameEl) return null;
      let current: Element | null = nameEl;
      for (let i = 0; i < 8; i++) {
        current = current?.parentElement ?? null;
        if (!current) break;
        const badge = Array.from(current.querySelectorAll('*')).find(
          e => /^(SUCCESS|RUNNING|FAILED|SKIPPED|PENDING)$/i.test(e.textContent?.trim() || '')
        );
        if (badge) return badge.textContent?.trim().toUpperCase() || null;
      }
      return null;
    }, toolName).catch(() => null);

    finalStatus = statusText || 'UNKNOWN';
    console.log(`  ⓘ ${label}: poll ${totalPolls} — status = "${finalStatus}" (+${Math.round((Date.now() - pollStart) / 1000)}s)`);

    if (finalStatus !== 'RUNNING' && finalStatus !== 'UNKNOWN') break;
  }

  return { finalStatus: finalStatus || 'UNKNOWN', totalPolls };
}

// ── Test ─────────────────────────────────────────────────────────────────────

test.describe(`ETL Control Center – Validation › [${environment.toUpperCase()}]`, () => {
  test(
    `[${environment.toUpperCase()}] Admin (${adminCreds?.email ?? 'no admin creds'}) — ETL run and validation`,
    async ({ page }) => {
      test.setTimeout(30 * 60 * 1_000); // 30 min — multiple ETLs can each take several minutes

      test.skip(!adminCreds?.email || !adminCreds?.password, 'Admin credentials not configured');

      const allApiCalls: VisualForgeApiCall[] = [];
      const reportEntries: VisualForgeNavigationReportEntry[] = [];
      const ctx = { value: 'Login' };

      setupVisualForgeApiMonitoring(page, allApiCalls, ctx);

      // ── TC-01  Login + navigate to ETL Control ───────────────────────────
      {
        ctx.value = 'TC-01 Login ETL';
        const startUrl = buildPortalLoginUrl();
        const errors: string[] = [];

        console.log(`\nETL Validation — env: ${environment.toUpperCase()} — user: ${adminCreds.email}`);

        try {
          await page.goto(startUrl);
          await waitForVisualForgePageLoad(page);

          await page.getByRole('textbox', { name: 'Email Address' }).fill(adminCreds.email);
          await page.getByRole('button', { name: 'Next' }).click();

          const pwInput = page.getByRole('textbox', { name: 'Password' });
          await expect(pwInput).toBeVisible({ timeout: 30_000 });
          await pwInput.fill(adminCreds.password);
          await page.getByRole('button', { name: 'Sign In' }).click();

          await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
          await navigateToUnifiedInsights(page);

          // Navigate directly to the ETL Control page
          const etlUrl = buildVisualForgeAppUrl('app/admin/etl');
          await page.goto(etlUrl);
          await waitForVisualForgePageLoad(page);

          // Ensure the ETL Control tab is active
          const etlTab = page.getByRole('tab', { name: /ETL Control/i })
            .or(page.getByRole('button', { name: /ETL Control/i }))
            .first();
          if (await etlTab.isVisible({ timeout: 5_000 }).catch(() => false)) {
            const isSelected = await etlTab.getAttribute('aria-selected').catch(() => 'false');
            if (isSelected !== 'true') {
              await etlTab.click();
              await waitForVisualForgeApiSettle(page);
            }
          }

          await expect(page).toHaveURL(/admin\/etl/, { timeout: 15_000 });
          await snap(page, 'TC-01-etl-control-loaded');
          console.log('  ✓ TC-01: ETL Control page loaded');
        } catch (e) {
          errors.push((e as Error).message);
        }

        const stepCalls = getStepCalls(allApiCalls, ctx.value);
        reportEntries.push(buildEntry('TC-01 · Login and navigate to ETL Control', startUrl, page.url(), stepCalls, errors));
        logStep('TC-01 Login ETL', errors, stepCalls);
      }

      // ── TC-02  Validate metadata panel ───────────────────────────────────
      // The metadata panel renders as a CSS grid — each cell is a separate leaf
      // DOM node with text like "Environment: production".  Reading the full
      // textContent() of the panel merges all cells into one string with no
      // natural delimiters.  We therefore use page.evaluate() to walk leaf nodes
      // and extract each field individually.
      {
        ctx.value = 'TC-02 Metadata panel';
        const startUrl = page.url();
        const errors: string[] = [];

        try {
          /**
           * Extract a single metadata field value from the ETL page.
           *
           * The ETL panel is a React CSS-grid component that renders all fields
           * into one flattened text block in the DOM.  Using createTreeWalker
           * returns the entire concatenated section string (e.g.
           * "productionAuto sync: EnabledUTC schedule: 7...").
           *
           * Strategy: use innerText (which respects CSS line-breaks), split by
           * newlines, then find the line containing "Label:" and return only the
           * value portion — truncated at the first subsequent known label so we
           * never capture spill-over from adjacent fields.
           */
          async function readMetaField(label: string): Promise<string> {
            return page.evaluate(([lbl, knownLabels]: [string, string[]]) => {
              const bodyText = (document.body as HTMLElement).innerText || '';
              // Build a regex that matches "label: VALUE" and stops at the next label
              const escapedLbl = lbl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const stopPattern = knownLabels
                .filter(l => l !== lbl)
                .map(l => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':')
                .join('|');
              const re = new RegExp(escapedLbl + ':\\s*([\\s\\S]+?)(?=' + stopPattern + '|$)', 'i');
              const match = bodyText.match(re);
              if (match) {
                // Collapse newlines/extra whitespace and return first meaningful token
                return match[1].replace(/[\r\n]+/g, ' ').trim();
              }
              return '';
            }, [label, [
              'Environment', 'Auto sync', 'UTC schedule', 'Next run(s)', 'Next run',
              'Last full run status', 'Last full run', 'LDAP cache', 'Unity errors',
              'LDAP directory users', 'Unity last run', 'Contributor mappings',
              'Mapping Sync', 'Tool', 'Status', 'Action',
            ]] as [string, string[]]);
          }

          const reportedEnv   = await readMetaField('Environment')        || '—';
          const autoSync      = await readMetaField('Auto sync')          || '—';
          const utcSchedule   = await readMetaField('UTC schedule')       || '—';
          const nextRun       = await readMetaField('Next run(s)')        || '—';
          const lastRun       = await readMetaField('Last full run')      || '—';
          const lastRunStatus = await readMetaField('Last full run status') || '—';

          // Trim values to first meaningful word/phrase to clean up any regex spill-over
          const envVal    = reportedEnv.split(/\s+/)[0];
          const statusVal = lastRunStatus.split(/\s+/)[0];
          const autoVal   = autoSync.split(/\s+/)[0];

          console.log(`  ⓘ TC-02: Environment  = "${envVal}" (actual env = "${environment}")`);
          console.log(`  ⓘ TC-02: Auto sync    = "${autoVal}" | UTC schedule = "${utcSchedule}"`);
          console.log(`  ⓘ TC-02: Last full run = "${lastRun}" | Status = "${statusVal}"`);
          console.log(`  ⓘ TC-02: Next run(s)  = "${nextRun}"`);

          // ── Environment mismatch check ────────────────────────────────────
          // The ETL page should reflect the deployed env.  Showing "production"
          // on UAT is a known UI bug — flag it so the dev team can track it.
          // Trim to first word before comparing to avoid spill-over artefacts.
          const reportedEnvClean = reportedEnv.split(/\s+/)[0].toLowerCase();
          const expectedEnv = environment === 'uat'        ? 'uat'
            : environment === 'prod'       ? 'production'
            : environment === 'playground' ? 'playground'
            : 'test';

          if (reportedEnv !== '—' && !reportedEnvClean.includes(expectedEnv.toLowerCase())) {
            errors.push(
              `[ENV MISMATCH BUG] ETL page shows "Environment: ${reportedEnvClean}" ` +
              `but actual env is "${environment.toUpperCase()}". ` +
              `Expected label to contain "${expectedEnv}".`
            );
          }

          // ── Last full run FAILED check ────────────────────────────────────
          // Trim to first word in case the regex still captures spill-over
          const lastRunStatusClean = lastRunStatus.split(/\s+/)[0].toUpperCase();
          if (lastRunStatusClean === 'FAILED') {
            errors.push(`Last full run status is FAILED (last run: ${lastRun})`);
          }

          await snap(page, 'TC-02-metadata-panel');
        } catch (e) {
          errors.push((e as Error).message);
        }

        const stepCalls = getStepCalls(allApiCalls, ctx.value);
        reportEntries.push(buildEntry('TC-02 · Validate ETL metadata panel (Environment, Auto sync, Last run status)', startUrl, page.url(), stepCalls, errors));
        logStep('TC-02 Metadata panel', errors, stepCalls);
      }

      // ── TC-03  Capture Mapping Sync & Migration stats ─────────────────────
      {
        ctx.value = 'TC-03 Sync stats';
        const startUrl = page.url();
        const errors: string[] = [];

        try {
          const syncSection = page.locator('section, div, article')
            .filter({ hasText: /Mapping Sync.*Migration|Unity last run/i })
            .first();

          const sectionVisible = await syncSection.isVisible({ timeout: 5_000 }).catch(() => false);

          if (sectionVisible) {
            // Same innerText-based extraction as TC-02 readMetaField
            async function readSyncField(label: string): Promise<string> {
              return page.evaluate(([lbl, stops]: [string, string[]]) => {
                const bodyText = (document.body as HTMLElement).innerText || '';
                const escapedLbl = lbl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const stopPattern = stops
                  .filter(s => s !== lbl)
                  .map(s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':')
                  .join('|');
                const re = new RegExp(escapedLbl + ':\\s*([\\s\\S]+?)(?=' + stopPattern + '|$)', 'i');
                const match = bodyText.match(re);
                return match ? match[1].replace(/[\r\n]+/g, ' ').trim() : '';
              }, [label, [
                'LDAP cache', 'LDAP directory users', 'LDAP last synced',
                'Unity errors', 'Unity created', 'Unity updated', 'Unity last run',
                'Contributor mappings \\(', 'Contributor mapping groups',
                'Contributor mappings last synced',
                'Last run:', 'Last watermark', 'Tool', 'Status',
              ]] as [string, string[]]);
            }

            const ldapCache   = await readSyncField('LDAP cache')    || '—';
            const unityErr    = await readSyncField('Unity errors')   || '0';
            const ldapUsers   = await readSyncField('LDAP directory users') || '—';
            const unityLast   = await readSyncField('Unity last run') || '—';

            console.log(`  ⓘ TC-03: LDAP cache = "${ldapCache}" | Unity errors = "${unityErr}" | LDAP users = "${ldapUsers}"`);
            console.log(`  ⓘ TC-03: Unity last run = "${unityLast}"`);

            // Flag stale LDAP cache — trim to first word before comparing
            const ldapCacheClean = ldapCache.split(/\s+/)[0].toLowerCase();
            if (ldapCache !== '—' && ldapCacheClean !== 'fresh') {
              errors.push(`LDAP cache is "${ldapCache}" — expected "Fresh"`);
            }

            // Flag non-zero Unity errors
            const unityErrNum = parseInt(unityErr, 10);
            if (!isNaN(unityErrNum) && unityErrNum > 0) {
              errors.push(`Unity errors = ${unityErrNum} (expected 0)`);
            }
          } else {
            console.log('  ⓘ TC-03: Mapping Sync & Migration section not found — may use a different heading');
          }
        } catch (e) {
          errors.push((e as Error).message);
        }

        const stepCalls = getStepCalls(allApiCalls, ctx.value);
        reportEntries.push(buildEntry('TC-03 · Mapping Sync & Migration stats snapshot', startUrl, page.url(), stepCalls, errors));
        logStep('TC-03 Sync stats', errors, stepCalls);
      }

      // ── TC-04+  Dynamically discover and run each ETL tool ────────────────
      //
      // Discovery strategy:
      //   1. Find every visible "Run ETL" button on the page.
      //   2. Also find any other primary action buttons (e.g. "Sync Unity mappings",
      //      "Sync Unity mapp…") that are NOT "Last run details" / "Drilldown" links.
      //   3. For each button, locate the nearest row/card ancestor to extract:
      //      tool name (heading), description, current status badge.
      //   4. Iterate: skip RUNNING, click, poll until done, verify SUCCESS.
      {
        console.log('\n  Discovering ETL tool rows…');

        // Collect all primary action buttons — "Run ETL" is the standard name;
        // tool-specific buttons (e.g. "Sync Unity mappings") are detected by
        // excluding known non-primary labels.
        // Patterns to EXCLUDE — utility/navigation buttons that are not ETL actions
        const NON_PRIMARY = /Last run details|Drilldown|expanded view|Replace all|Force overwrite|Documentation|Collapse sidebar|Expand sidebar|Auto Discover|New Mapping|Sign In|Next|Save Changes|Delete Group|Close picker|Open AI Chat/i;

        // Patterns to INCLUDE — any button that triggers an ETL run
        // Covers: "Run ETL", "Sync Unity mappings", "Sync LDAP directory",
        //         "Sync contributor mappings", "Migrate from old repo", etc.
        const PRIMARY_PATTERN = /^Run ETL$|^Sync\b|^Migrate\b|^Run Sync|^Trigger ETL/i;

        const allButtons = await page.locator('button').all();
        const actionButtons: ReturnType<Page['locator']>[] = [];

        for (const btn of allButtons) {
          const txt = await btn.textContent().catch(() => '');
          if (!txt) continue;
          const trimmed = txt.trim();
          if (!trimmed) continue;
          if (NON_PRIMARY.test(trimmed)) continue;
          if (PRIMARY_PATTERN.test(trimmed)) {
            actionButtons.push(btn);
          }
        }

        console.log(`  ⓘ Found ${actionButtons.length} ETL action button(s)`);

        if (actionButtons.length === 0) {
          const startUrl = page.url();
          reportEntries.push(buildEntry(
            'TC-04 · ETL tool discovery — no action buttons found',
            startUrl, page.url(), [], ['No "Run ETL" or action buttons found on ETL Control page']
          ));
        }

        /**
         * Read the "Last synced" timestamp from the tool row identified by toolName.
         * The ETL table layout is: Status · Last synced · Duration · … · Action
         * The first date pattern (M/D/YYYY, H:MM:SS AM/PM) found inside the tool's
         * row container is the Last synced value.
         */
        async function readLastSynced(toolName: string): Promise<string> {
          return page.evaluate((name: string) => {
            const allEls = Array.from(document.querySelectorAll('*'));
            const nameEl = allEls.find(el =>
              el.children.length === 0 &&
              el.textContent?.trim().toLowerCase().startsWith(name.toLowerCase().slice(0, 15))
            );
            if (!nameEl) return '';
            let current: Element | null = nameEl;
            for (let i = 0; i < 8; i++) {
              current = current?.parentElement ?? null;
              if (!current) break;
              const text = (current as HTMLElement).innerText || '';
              // Match "M/D/YYYY, H:MM:SS AM/PM" — first occurrence is Last synced
              const m = text.match(/\d{1,2}\/\d{1,2}\/\d{4},\s*\d{1,2}:\d{2}(?::\d{2})?\s*[AP]M/);
              if (m) return m[0];
            }
            return '';
          }, toolName).catch(() => '');
        }

        for (let idx = 0; idx < actionButtons.length; idx++) {
          const tcNum = `TC-${String(idx + 4).padStart(2, '0')}`;
          ctx.value = `${tcNum} ETL run`;
          const startUrl = page.url();
          const errors: string[] = [];
          const callsBefore = allApiCalls.length;

          // Re-locate the button fresh (previous interactions may have re-rendered the page)
          // We find it by its label text since indices may shift after re-render
          const btnText = await actionButtons[idx].textContent().catch(() => '');
          const btnLabel = btnText?.trim() || `ETL button ${idx + 1}`;

          // ── Identify tool name from the row container ─────────────────────
          // Walk up the DOM to find a container that also has a tool heading.
          // We check up to 5 ancestor levels.
          let toolName = `Tool ${idx + 1}`;
          let toolDescription = '';
          let rowContainer = page.locator('body'); // fallback

          try {
            // Evaluate in browser context to traverse ancestors
            const info = await actionButtons[idx].evaluate((el: Element) => {
              let current: Element | null = el;
              for (let i = 0; i < 8; i++) {
                current = current.parentElement;
                if (!current) break;
                // Look for a heading or strong element with tool name
                const heading = current.querySelector('h1, h2, h3, h4, strong, [class*="title"], [class*="name"]');
                if (heading?.textContent?.trim()) {
                  const desc = current.querySelector('p, [class*="desc"], [class*="subtitle"]');
                  return {
                    name: heading.textContent.trim(),
                    description: desc?.textContent?.trim() || '',
                    containerClass: current.className || ''
                  };
                }
              }
              return null;
            });

            if (info) {
              const candidate = info.name.replace(/\s+/g, ' ').slice(0, 60);
              // Reject names that look like UI banners / system messages rather than ETL tool names
              const isBanner = /warning|error|notice|alert|banner|info:/i.test(candidate);
              if (isBanner) {
                // Fall back to using the button label as the tool name
                toolName = btnLabel;
                console.log(`\n  ${tcNum}: Tool = "${toolName}" (DOM resolved "${candidate}" — looks like a banner, using button label instead)`);
              } else {
                toolName = candidate;
                toolDescription = info.description.slice(0, 120);
                console.log(`\n  ${tcNum}: Tool = "${toolName}"`);
              }
            } else {
              console.log(`\n  ${tcNum}: Tool name not resolved — button label: "${btnLabel}"`);
            }
          } catch (e) {
            console.log(`  ⓘ ${tcNum}: DOM traversal failed — using button label as tool name`);
          }

          // ── Read current status ──────────────────────────────────────────
          let preRunStatus = 'UNKNOWN';
          let statusLocator = page.locator('body'); // fallback

          try {
            // Find the status badge near the button by evaluating nearby elements
            const statusInfo = await actionButtons[idx].evaluate((el: Element) => {
              let current: Element | null = el;
              for (let i = 0; i < 8; i++) {
                current = current.parentElement;
                if (!current) break;
                // Look for a status badge (text SUCCESS/RUNNING/FAILED)
                const badge = Array.from(current.querySelectorAll('*')).find(
                  el => /^(SUCCESS|RUNNING|FAILED|SKIPPED|PENDING)$/i.test(el.textContent?.trim() || '')
                );
                if (badge) {
                  return {
                    status: badge.textContent?.trim().toUpperCase() || 'UNKNOWN',
                    badgeClass: badge.className
                  };
                }
              }
              return null;
            });

            preRunStatus = statusInfo?.status || 'UNKNOWN';

            // Build a locator for the status badge to poll after clicking
            if (statusInfo?.badgeClass) {
              // Use the first visible element with that class pattern near the button
              const classToken = statusInfo.badgeClass.split(' ')[0];
              if (classToken) {
                statusLocator = page.locator(`.${classToken}`).first();
              }
            }

            console.log(`  ⓘ ${tcNum}: pre-run status = "${preRunStatus}"`);
          } catch {
            console.log(`  ⓘ ${tcNum}: could not read pre-run status`);
          }

          // ── Read pre-run "Last synced" timestamp ─────────────────────────
          const preRunLastSynced = await readLastSynced(toolName);
          console.log(`  ⓘ ${tcNum}: pre-run last synced = "${preRunLastSynced || '—'}"`);

          // ── RUNNING at test start → wait for it to settle (don't click) ──
          // We never skip a RUNNING ETL — we monitor it to its final state.
          // This catches stale-running failures like
          // "ETL marked failed: stale running status exceeded 7200s".
          let wasAlreadyRunning = false;
          let finalStatus = 'UNKNOWN';
          let totalPolls = 0;

          if (preRunStatus === 'RUNNING') {
            wasAlreadyRunning = true;
            console.log(`  ⓘ ${tcNum}: "${toolName}" already RUNNING — monitoring until settled (max ${ETL_ALREADY_RUNNING_TIMEOUT / 60_000} min)`);
            const result = await pollUntilSettled(page, toolName, ETL_ALREADY_RUNNING_TIMEOUT, tcNum);
            finalStatus = result.finalStatus;
            totalPolls  = result.totalPolls;

            if (finalStatus === 'RUNNING') {
              errors.push(`${toolName}: still RUNNING after ${ETL_ALREADY_RUNNING_TIMEOUT / 60_000} min monitoring — possible stale/hung run`);
            }
          } else {
            // ── Pre-run screenshot ─────────────────────────────────────────
            try {
              await snap(page, `${tcNum}-${toolName.replace(/\s+/g, '-').slice(0, 30)}-before`);
            } catch { /* best-effort */ }

            // ── Click the action button ──────────────────────────────────
            try {
              const freshBtn = page.getByRole('button', { name: btnLabel }).first();
              if (await freshBtn.isVisible({ timeout: 3_000 }).catch(() => false)) {
                await freshBtn.click({ force: true });
              } else {
                await actionButtons[idx].click({ force: true });
              }
              console.log(`  ⓘ ${tcNum}: "${btnLabel}" clicked`);
              await waitForVisualForgeApiSettle(page);
            } catch (e) {
              errors.push(`Click failed: ${(e as Error).message.slice(0, 150)}`);
            }

            // ── Check for immediate API errors ─────────────────────────
            const newCalls = allApiCalls.slice(callsBefore);
            const apiErrors = newCalls.filter(c => c.status >= 400);
            apiErrors.forEach(c => {
              errors.push(`API ${c.method} ${c.status} → ${c.url.replace(/.*\/api\/v1/, '/api/v1').slice(0, 80)}`);
            });

            // ── Poll until status settles ───────────────────────────────
            try {
              const result = await pollUntilSettled(page, toolName, ETL_RUN_TIMEOUT_MS, tcNum);
              finalStatus = result.finalStatus;
              totalPolls  = result.totalPolls;

              if (finalStatus === 'RUNNING') {
                errors.push(`${toolName}: still RUNNING after ${ETL_RUN_TIMEOUT_MS / 60_000} min — timeout`);
              } else if (finalStatus === 'UNKNOWN') {
                // Fallback: try a generic badge locator
                const badgeText = await page.locator('[class*="badge"], [class*="status"]').first().textContent().catch(() => '');
                if (badgeText) {
                  finalStatus = badgeText.trim().toUpperCase();
                  console.log(`  ⓘ ${tcNum}: fallback status = "${finalStatus}"`);
                }
              }
            } catch (e) {
              errors.push(`Status poll error: ${(e as Error).message.slice(0, 100)}`);
            }
          }

          // ── Verify final status ──────────────────────────────────────────
          // For both freshly-triggered and already-running ETLs, SUCCESS is the
          // only acceptable outcome.  FAILED → capture the "Last run details"
          // error text so Slack shows the real reason (e.g. "stale running status
          // exceeded 7200s without completion") instead of a generic message.
          if (finalStatus === 'FAILED') {
            const trigger = wasAlreadyRunning ? 'was already RUNNING when test started' : 'triggered by test';
            errors.push(`${toolName}: ETL completed with status FAILED (${trigger})`);
            try {
              const toolSection = page.locator('section, div, article, tr, [class*="row"], [class*="card"]')
                .filter({ hasText: toolName.slice(0, 15) })
                .first();
              const details = await captureLastRunDetails(page, toolSection);
              if (details) {
                // Extract the first meaningful error line from the details panel
                const firstLine = details.split(/\n+/).map(l => l.trim()).find(l => l.length > 5) || details;
                errors.push(`Last run details: ${firstLine.slice(0, 350)}`);
              }
            } catch { /* best-effort */ }
          } else if (finalStatus !== 'SUCCESS') {
            if (!wasAlreadyRunning || finalStatus !== 'RUNNING') {
              errors.push(`${toolName}: unexpected final status "${finalStatus}" (expected SUCCESS)`);
            }
          }

          // ── Verify "Last synced" timestamp updated ───────────────────────
          // After a completed run (SUCCESS or FAILED) the Last synced column
          // must show a newer timestamp than before the button was clicked.
          //
          // NOTE: Some Databricks ETL jobs return SUCCESS at poll 1 (~6 s) without
          // re-running because the backend detects no new data (idempotency / skip).
          // In that case lastSynced legitimately stays unchanged.  We still fail the
          // step so the team can evaluate which tools have this skip behaviour and
          // decide if it is intentional — the log clearly shows "instant SUCCESS"
          // vs "actual Databricks run" (>1 poll to reach SUCCESS).
          if (finalStatus === 'SUCCESS' || finalStatus === 'FAILED') {
            try {
              const postRunLastSynced = await readLastSynced(toolName);
              const instantSuccess = totalPolls <= 1 && finalStatus === 'SUCCESS';
              console.log(`  ⓘ ${tcNum}: post-run last synced = "${postRunLastSynced || '—'}" (polls to settle: ${totalPolls}${instantSuccess ? ' — instant SUCCESS' : ''})`);

              if (!postRunLastSynced) {
                errors.push(
                  `${toolName}: "Last synced" is empty after run completed — timestamp was not written`
                );
              } else if (preRunLastSynced && postRunLastSynced === preRunLastSynced) {
                const reason = instantSuccess
                  ? 'backend returned instant SUCCESS (no new Databricks data / idempotency skip) — job did not re-run'
                  : 'backend may not have persisted the result';
                errors.push(
                  `${toolName}: "Last synced" did not update after run ` +
                  `(still "${preRunLastSynced}") — ${reason}`
                );
              } else {
                console.log(
                  `  ✓ ${tcNum}: "Last synced" updated` +
                  (preRunLastSynced ? ` from "${preRunLastSynced}" →` : ' to') +
                  ` "${postRunLastSynced}"`
                );
              }
            } catch (e) {
              errors.push(
                `${toolName}: failed to verify "Last synced" post-run — ${(e as Error).message.slice(0, 100)}`
              );
            }
          }

          // ── Post-run screenshot ──────────────────────────────────────────
          try {
            await snap(page, `${tcNum}-${toolName.replace(/\s+/g, '-').slice(0, 30)}-after`);
          } catch { /* best-effort */ }

          const stepCalls = getStepCalls(allApiCalls, ctx.value);
          const description = toolDescription ? ` — ${toolDescription.slice(0, 80)}` : '';
          reportEntries.push(buildEntry(
            `${tcNum} · ${toolName}${description} → final status: ${finalStatus}`,
            startUrl,
            page.url(),
            stepCalls,
            errors
          ));
          logStep(`${tcNum} ${toolName}`, errors, stepCalls);

          // Brief pause between ETL triggers to avoid overwhelming the backend
          await page.waitForTimeout(2_000);
        }
      }

      // ── Write HTML report ─────────────────────────────────────────────────
      const reportPath = writeVisualForgeEtlReport(reportEntries);
      console.log(`\nETL Validation report: ${reportPath}`);

      // ── Write ETL marker for data-validation dependency ─────────────────
      const etlEntries = reportEntries.filter(e => e.step.startsWith('TC-') && !e.step.includes('Login') && !e.step.includes('Metadata') && !e.step.includes('Sync stats'));
      writeEtlMarker({
        environment: environment.toUpperCase(),
        completedAt: new Date().toISOString(),
        toolsRun: etlEntries.length,
        toolsSucceeded: etlEntries.filter(e => e.status === 'PASSED').length,
        toolsFailed: etlEntries.filter(e => e.status === 'FAILED').length,
      });

      // ── Final assertion ───────────────────────────────────────────────────
      const failures = reportEntries
        .filter(e => e.status === 'FAILED')
        .flatMap(e => {
          const apiErrors = e.apiCalls
            .filter(c => c.status >= 400)
            .map(c => `  ${e.step}: ${c.method} ${c.status} ${c.url}`);
          const stepErrors = e.errors.map(err => `  ${e.step}: ${err}`);
          return [...apiErrors, ...stepErrors];
        });

      expect(
        failures,
        `[${environment.toUpperCase()}] ETL Validation failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    }
  );
});
