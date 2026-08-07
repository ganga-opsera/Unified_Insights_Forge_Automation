/**
 * Concept Views – Outer Loop / Developer Velocity Index (DVI) – Date Filter Validation
 *
 * Navigates to Concept Views → switches to Outer Loop 1 tab → clicks Developer Velocity Index.
 *
 * TC-1  Default filter = "Last 90 days", chip end date = n-1, API toDate = n-1
 * TC-2  Dropdown shows all 8 preset options; "Last 90 days" is aria-selected
 * TC-3  Select "Last 30 days" → label, chip range, and API toDate all update
 * TC-4  Select "Last 7 days"  → label, chip range, and API toDate all update
 * TC-5  Select "Last 60 days" → label, chip range, and API toDate all update
 * TC-6  Select "Last 180 days" → label, chip range, and API toDate all update
 * TC-7  Select "Last 270 days" → label, chip range, and API toDate all update
 * TC-8  Select "This Month"   → label, chip range (start=1st), and API toDate all update
 *
 * Expected: both UI end date and API toDate must equal n-1 (yesterday).
 */

import { expect, test, type Page, type Response } from '@playwright/test';
import {
  buildPortalLoginUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  LOAD_TIME_THRESHOLD_MS,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeConceptDateFilterReport,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

function startOfDay(d: Date): Date {
  const c = new Date(d);
  c.setHours(0, 0, 0, 0);
  return c;
}

function expectedEndDate(): Date {
  const d = startOfDay(new Date());
  d.setDate(d.getDate() - 1);
  return d;
}

function expectedStartDate(nDays: number): Date {
  const d = startOfDay(new Date());
  d.setDate(d.getDate() - nDays);
  return d;
}

/** First calendar day of the current month */
function firstDayOfCurrentMonth(): Date {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
}

function parseChipDate(text: string): Date {
  return startOfDay(new Date(text.trim()));
}

function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// ---------------------------------------------------------------------------
// API date-param interceptor
// ---------------------------------------------------------------------------

type DateApiCapture = {
  url: string;
  fromDate: string | null;
  toDate: string | null;
  startDate: string | null;
  endDate: string | null;
};

function attachDateApiInterceptor(page: Page): { get: () => DateApiCapture[]; reset: () => void } {
  let captured: DateApiCapture[] = [];
  page.on('response', (res: Response) => {
    const url = res.url();
    if (!url.includes('/unifiedinsights/')) return;
    if (
      !url.includes('fromDate') &&
      !url.includes('toDate') &&
      !url.includes('startDate') &&
      !url.includes('endDate')
    ) return;
    try {
      const parsed = new URL(url);
      captured.push({
        url,
        fromDate:  parsed.searchParams.get('fromDate'),
        toDate:    parsed.searchParams.get('toDate'),
        startDate: parsed.searchParams.get('startDate'),
        endDate:   parsed.searchParams.get('endDate')
      });
    } catch { /* skip */ }
  });
  return {
    get: () => [...captured],
    // Call reset() after navigation to drop login-phase background calls
    reset: () => { captured = []; }
  };
}

// ---------------------------------------------------------------------------
// Credentials & locators
// ---------------------------------------------------------------------------

// Suite index 1 → picks the secondary user (manideep)
const user = resolveTestUser(1);

// Outer Loop nav testids (from visualforge-concept-view-tab-validation.spec.ts)
const LOOP_OUTER_TESTID   = 'vf-pillnav-loop-outer';
const DVI_CONCEPT_TESTID  = 'vf-pillnav-concept-dvi';
const CONCEPT_NAV_TESTID  = 'vf-pillnav-concept';

const DATE_BUTTON_TESTID  = 'concept-filters-date-button';
const DATE_CHIP_TESTID    = 'concept-active-filter-datePreset';
const CHIP_LABEL_SELECTOR = '.concept-filters__chip-label';

// ---------------------------------------------------------------------------
// Login helper — navigates to Concept Views → Outer Loop → DVI
// ---------------------------------------------------------------------------

async function loginAndGoToDVIConceptView(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set VISUAL_FORGE credentials to run DVI Concept Views tests');

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  const pwInput = page.getByRole('textbox', { name: 'Password' });
  await expect(pwInput).toBeVisible();
  await pwInput.fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();

  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await navigateToUnifiedInsights(page);

  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible({ timeout: 15_000 });

  const conceptLink = sidebar.getByRole('link', { name: 'Concept Views' });
  if (!(await conceptLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(conceptLink).toBeVisible({ timeout: 15_000 });
  }

  await conceptLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*concept/, { timeout: 60_000 });
  await waitForVisualForgePageLoad(page);

  // Switch to Outer Loop 1 tab
  const nav = page.getByTestId(CONCEPT_NAV_TESTID);
  const outerTab = nav.getByTestId(LOOP_OUTER_TESTID);
  await expect(outerTab).toBeVisible({ timeout: 15_000 });
  await outerTab.click();
  await waitForVisualForgeApiSettle(page);

  // Click Developer Velocity Index concept pill
  const dviPill = nav.getByTestId(DVI_CONCEPT_TESTID);
  await expect(dviPill).toBeVisible({ timeout: 15_000 });
  await dviPill.click();
  await waitForVisualForgeApiSettle(page);
}

// ---------------------------------------------------------------------------
// Report entry helpers
// ---------------------------------------------------------------------------

function passed(step: string, endUrl: string, notes: string[] = [], loadMs?: number): VisualForgeNavigationReportEntry {
  const thresholdErr = loadMs !== undefined && loadMs > LOAD_TIME_THRESHOLD_MS
    ? `⏱ Load time ${loadMs.toLocaleString()}ms exceeds 10s threshold` : undefined;
  return { step, status: thresholdErr ? 'FAILED' : 'PASSED', startUrl: '', endUrl, timestamp: new Date().toISOString(), apiCalls: [], errors: thresholdErr ? [...notes, thresholdErr] : notes, ...(loadMs !== undefined ? { loadMs } : {}) };
}

function failed(step: string, endUrl: string, errors: string[], loadMs?: number): VisualForgeNavigationReportEntry {
  const thresholdErr = loadMs !== undefined && loadMs > LOAD_TIME_THRESHOLD_MS
    ? `⏱ Load time ${loadMs.toLocaleString()}ms exceeds 10s threshold` : undefined;
  return { step, status: 'FAILED', startUrl: '', endUrl, timestamp: new Date().toISOString(), apiCalls: [], errors: thresholdErr ? [...errors, thresholdErr] : errors, ...(loadMs !== undefined ? { loadMs } : {}) };
}

// ---------------------------------------------------------------------------
// Shared chip validation helper
// ---------------------------------------------------------------------------

function validateChip(
  chipText: string,
  n1Iso: string,
  expectedStartIso: string
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [`Chip text: "${chipText}"`];

  const parts = chipText.split(/\s*[–—-]\s*/);
  const startPart = parts[0]?.trim() ?? '';
  const endPart   = parts[parts.length - 1]?.trim() ?? '';

  notes.push(`End date extracted: "${endPart}" | Expected n-1: ${n1Iso}`);
  notes.push(`Start date extracted: "${startPart}" | Expected: ${expectedStartIso}`);

  if (!endPart) {
    errors.push(`Could not extract end date from chip: "${chipText}"`);
  } else {
    const parsedEnd = parseChipDate(endPart);
    if (!isSameDay(parsedEnd, parseChipDate(n1Iso))) {
      errors.push(`UI end date "${endPart}" (${toIsoDate(parsedEnd)}) ≠ n-1 (${n1Iso})`);
    } else {
      notes.push(`✓ UI end date = n-1 (${n1Iso})`);
    }
  }

  if (!startPart) {
    errors.push(`Could not extract start date from chip: "${chipText}"`);
  } else {
    const parsedStart = parseChipDate(startPart);
    if (!isSameDay(parsedStart, parseChipDate(expectedStartIso))) {
      errors.push(`Start date "${startPart}" (${toIsoDate(parsedStart)}) ≠ expected (${expectedStartIso})`);
    } else {
      notes.push(`✓ Start date = ${expectedStartIso}`);
    }
  }

  return { errors, notes };
}

// ---------------------------------------------------------------------------
// Shared API date validation helper
// ---------------------------------------------------------------------------

function validateApiDates(
  dateCalls: DateApiCapture[],
  n1Iso: string,
  expectedStartIso: string
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[] = [`API calls with date params captured: ${dateCalls.length}`];

  if (dateCalls.length === 0) {
    notes.push('No API calls with date params captured.');
    return { errors, notes };
  }

  for (const call of dateCalls) {
    const endParam   = call.toDate ?? call.endDate;
    const startParam = call.fromDate ?? call.startDate;
    const shortUrl   = call.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 120);
    notes.push(`→ ${shortUrl}`);

    // ── End date: must equal n-1 ──────────────────────────────────────────
    if (endParam) {
      notes.push(`   end   = ${endParam} (expected n-1: ${n1Iso})`);
      if (endParam === n1Iso) {
        notes.push(`   ✓ API end = n-1`);
      } else {
        errors.push(`API end date "${endParam}" ≠ n-1 (${n1Iso}) — URL: ${shortUrl}`);
      }
    }

    // ── Start date: must equal expected start ─────────────────────────────
    if (startParam) {
      notes.push(`   start = ${startParam} (expected: ${expectedStartIso})`);
      if (startParam === expectedStartIso) {
        notes.push(`   ✓ API start = ${expectedStartIso}`);
      } else {
        errors.push(`API start date "${startParam}" ≠ expected (${expectedStartIso}) — URL: ${shortUrl}`);
      }
    }
  }

  return { errors, notes };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe(`Concept Views – Outer Loop / DVI – date filter › ${user.label}`, () => {

  // ─────────────────────────────────────────────────────────────────────────
  // TC-1  Default = Last 90 days, end date = n-1 in UI and API
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-1: default filter is Last 90 days with end date n-1 in UI and API', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    // Reset: discard any background calls made during login/navigation phase
    dateInterceptor.reset();
    await waitForVisualForgeApiSettle(page);
    const getDateCalls = dateInterceptor.get;
    const pageUrl = page.url();

    // Step 1 – URL
    {
      const errors: string[] = [];
      try {
        await expect(page).toHaveURL(/\/app\/dashboard.*concept/, { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Navigated to Concept Views', pageUrl, errors) : passed('Navigated to Concept Views', pageUrl, [`URL: ${pageUrl}`]));
    }

    // Step 2 – dropdown label
    {
      const errors: string[] = [];
      const dateBtn = page.getByTestId(DATE_BUTTON_TESTID);
      let btnText = '';
      try {
        await expect(dateBtn).toBeVisible({ timeout: 10_000 });
        btnText = (await dateBtn.textContent()) ?? '';
        await expect(dateBtn).toContainText('Last 90 days');
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Default date filter = "Last 90 days"', pageUrl, errors) : passed('Default date filter = "Last 90 days"', pageUrl, [`Button text: "${btnText.trim()}"`]));
    }

    // Step 3 – chip visible
    {
      const errors: string[] = [];
      try {
        await expect(page.getByTestId(DATE_CHIP_TESTID)).toBeVisible({ timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Active date chip is visible', pageUrl, errors) : passed('Active date chip is visible', pageUrl));
    }

    // Step 4 – chip end date = n-1
    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start90  = toIsoDate(expectedStartDate(90));
      const { errors, notes } = validateChip(chipText, n1Iso, start90);
      reportEntries.push(errors.length ? failed('Chip end date = n-1 (yesterday)', pageUrl, [...errors, ...notes]) : passed('Chip end date = n-1 (yesterday)', pageUrl, notes));
    }

    // Step 5 – API toDate = n-1
    {
      const dateCalls  = getDateCalls();
      const n1Iso      = toIsoDate(expectedEndDate());
      const start90    = toIsoDate(expectedStartDate(90));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start90);
      reportEntries.push(errors.length ? failed('API end-date param = n-1', pageUrl, [...errors, ...notes]) : passed('API end-date param = n-1', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-1 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-1 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-2  Dropdown shows all expected options
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-2: date filter dropdown shows all expected options', async ({ page }) => {
    test.setTimeout(120_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    await loginAndGoToDVIConceptView(page, user.email, user.password);
    const pageUrl = page.url();

    const EXPECTED_OPTIONS = [
      'This Month', 'Last 7 days', 'Last 30 days', 'Last 60 days',
      'Last 90 days', 'Last 180 days', 'Last 270 days', 'Custom range'
    ];

    const errors: string[] = [];
    const notes: string[] = [];

    try {
      await page.getByTestId(DATE_BUTTON_TESTID).click();
      await expect(page.getByRole('listbox', { name: 'Date range' })).toBeVisible({ timeout: 10_000 });
    } catch (e) {
      errors.push((e as Error).message);
    }

    const listbox = page.getByRole('listbox', { name: 'Date range' });

    for (const option of EXPECTED_OPTIONS) {
      try {
        await expect(listbox.getByRole('option', { name: option })).toBeVisible({ timeout: 5_000 });
        notes.push(`✓ Option visible: "${option}"`);
      } catch {
        errors.push(`✗ Option not found: "${option}"`);
      }
    }

    try {
      const ariaSelected = await listbox.getByRole('option', { name: 'Last 90 days' }).getAttribute('aria-selected');
      notes.push(`"Last 90 days" aria-selected = "${ariaSelected}"`);
      if (ariaSelected !== 'true') errors.push('"Last 90 days" not marked as selected (aria-selected ≠ "true")');
    } catch (e) {
      errors.push((e as Error).message);
    }

    await page.keyboard.press('Escape');

    reportEntries.push(errors.length ? failed('All dropdown options visible and Last 90 days selected', pageUrl, [...errors, ...notes]) : passed('All dropdown options visible and Last 90 days selected', pageUrl, notes));

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-2 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => e.step);
    expect(failures, `TC-2 failures: ${failures.join(', ')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-3  Select "Last 30 days" → label, chip, and API all update correctly
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-3: selecting Last 30 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    // Select Last 30 days — reset interceptor right before clicking so we only
    // capture API calls triggered by THIS filter selection
    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();  // clear pre-existing page-load calls
        await listbox.getByRole('option', { name: 'Last 30 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs30 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 30 days" settled in ${loadMs30}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "Last 30 days"', pageUrl, errors, loadMs30) : passed('Selected "Last 30 days"', pageUrl, [], loadMs30));
    }
    const getDateCalls = dateInterceptor.get;

    // Dropdown label
    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 30 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "Last 30 days"', pageUrl, errors) : passed('Dropdown label = "Last 30 days"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    // Chip range
    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start30  = toIsoDate(expectedStartDate(30));
      const { errors, notes } = validateChip(chipText, n1Iso, start30);
      reportEntries.push(errors.length ? failed('Chip shows correct Last 30 days range (end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct Last 30 days range (end=n-1)', pageUrl, notes));
    }

    // API params
    {
      const dateCalls = getDateCalls();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start30   = toIsoDate(expectedStartDate(30));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start30);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after Last 30 days change', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after Last 30 days change', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-3 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-3 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-4  Select "Last 7 days" → label, chip, and API all update correctly
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-4: selecting Last 7 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    // Select Last 7 days — reset interceptor right before clicking so we only
    // capture API calls triggered by THIS filter selection
    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();  // clear pre-existing page-load calls
        await listbox.getByRole('option', { name: 'Last 7 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs7 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 7 days" settled in ${loadMs7}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "Last 7 days"', pageUrl, errors, loadMs7) : passed('Selected "Last 7 days"', pageUrl, [], loadMs7));
    }
    const getDateCalls = dateInterceptor.get;

    // Dropdown label
    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 7 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "Last 7 days"', pageUrl, errors) : passed('Dropdown label = "Last 7 days"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    // Chip range
    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso   = toIsoDate(expectedEndDate());
      const start7  = toIsoDate(expectedStartDate(7));
      const { errors, notes } = validateChip(chipText, n1Iso, start7);
      reportEntries.push(errors.length ? failed('Chip shows correct Last 7 days range (end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct Last 7 days range (end=n-1)', pageUrl, notes));
    }

    // API params
    {
      const dateCalls = getDateCalls();
      const n1Iso    = toIsoDate(expectedEndDate());
      const start7   = toIsoDate(expectedStartDate(7));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start7);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after Last 7 days change', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after Last 7 days change', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-4 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => e.step);
    expect(failures, `TC-4 failures: ${failures.join(', ')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-5  Select "Last 60 days" → label, chip, and API all update correctly
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-5: selecting Last 60 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();
        await listbox.getByRole('option', { name: 'Last 60 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs60 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 60 days" settled in ${loadMs60}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "Last 60 days"', pageUrl, errors, loadMs60) : passed('Selected "Last 60 days"', pageUrl, [], loadMs60));
    }

    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 60 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "Last 60 days"', pageUrl, errors) : passed('Dropdown label = "Last 60 days"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start60  = toIsoDate(expectedStartDate(60));
      const { errors, notes } = validateChip(chipText, n1Iso, start60);
      reportEntries.push(errors.length ? failed('Chip shows correct Last 60 days range (end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct Last 60 days range (end=n-1)', pageUrl, notes));
    }

    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start60   = toIsoDate(expectedStartDate(60));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start60);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after Last 60 days change', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after Last 60 days change', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-5 report: ${reportPath}`);
    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-5 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-6  Select "Last 180 days" → label, chip, and API all update correctly
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-6: selecting Last 180 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();
        await listbox.getByRole('option', { name: 'Last 180 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs180 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 180 days" settled in ${loadMs180}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "Last 180 days"', pageUrl, errors, loadMs180) : passed('Selected "Last 180 days"', pageUrl, [], loadMs180));
    }

    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 180 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "Last 180 days"', pageUrl, errors) : passed('Dropdown label = "Last 180 days"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start180 = toIsoDate(expectedStartDate(180));
      const { errors, notes } = validateChip(chipText, n1Iso, start180);
      reportEntries.push(errors.length ? failed('Chip shows correct Last 180 days range (end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct Last 180 days range (end=n-1)', pageUrl, notes));
    }

    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start180  = toIsoDate(expectedStartDate(180));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start180);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after Last 180 days change', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after Last 180 days change', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-6 report: ${reportPath}`);
    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-6 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-7  Select "Last 270 days" → label, chip, and API all update correctly
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-7: selecting Last 270 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();
        await listbox.getByRole('option', { name: 'Last 270 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs270 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 270 days" settled in ${loadMs270}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "Last 270 days"', pageUrl, errors, loadMs270) : passed('Selected "Last 270 days"', pageUrl, [], loadMs270));
    }

    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 270 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "Last 270 days"', pageUrl, errors) : passed('Dropdown label = "Last 270 days"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start270 = toIsoDate(expectedStartDate(270));
      const { errors, notes } = validateChip(chipText, n1Iso, start270);
      reportEntries.push(errors.length ? failed('Chip shows correct Last 270 days range (end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct Last 270 days range (end=n-1)', pageUrl, notes));
    }

    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start270  = toIsoDate(expectedStartDate(270));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start270);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after Last 270 days change', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after Last 270 days change', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-7 report: ${reportPath}`);
    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-7 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-8  Select "This Month" → label, chip (start=1st of month, end=n-1), API
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-8: selecting This Month updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset();
        await listbox.getByRole('option', { name: 'This Month' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMsMonth = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "This Month" settled in ${loadMsMonth}ms`);
      pageUrl = page.url();
      reportEntries.push(errors.length ? failed('Selected "This Month"', pageUrl, errors, loadMsMonth) : passed('Selected "This Month"', pageUrl, [], loadMsMonth));
    }

    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('This Month', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(errors.length ? failed('Dropdown label = "This Month"', pageUrl, errors) : passed('Dropdown label = "This Month"', pageUrl, [`Button text: "${btnText?.trim()}"`]));
    }

    {
      const chipText    = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso       = toIsoDate(expectedEndDate());
      const startMonIso = toIsoDate(firstDayOfCurrentMonth());
      const { errors, notes } = validateChip(chipText, n1Iso, startMonIso);
      reportEntries.push(errors.length ? failed('Chip shows correct This Month range (start=1st, end=n-1)', pageUrl, [...errors, ...notes]) : passed('Chip shows correct This Month range (start=1st, end=n-1)', pageUrl, notes));
    }

    {
      const dateCalls   = dateInterceptor.get();
      const n1Iso       = toIsoDate(expectedEndDate());
      const startMonIso = toIsoDate(firstDayOfCurrentMonth());
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, startMonIso);
      reportEntries.push(errors.length ? failed('API end-date = n-1 after This Month selection', pageUrl, [...errors, ...notes]) : passed('API end-date = n-1 after This Month selection', pageUrl, notes));
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-8 report: ${reportPath}`);
    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-8 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-9  Comprehensive n-1 end-date sweep — all presets in one run
  //       Cycles through every preset and asserts API endDate = n-1 for each.
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-9: all date filter presets send end date = n-1 (comprehensive n-1 sweep)', async ({ page }) => {
    test.setTimeout(300_000);

    const n1Iso = toIsoDate(expectedEndDate());
    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToDVIConceptView(page, user.email, user.password);
    await waitForVisualForgeApiSettle(page);

    const PRESETS: Array<{ label: string; startIso: string }> = [
      { label: 'Last 7 days',   startIso: toIsoDate(expectedStartDate(7))   },
      { label: 'Last 30 days',  startIso: toIsoDate(expectedStartDate(30))  },
      { label: 'Last 60 days',  startIso: toIsoDate(expectedStartDate(60))  },
      { label: 'Last 90 days',  startIso: toIsoDate(expectedStartDate(90))  },
      { label: 'Last 180 days', startIso: toIsoDate(expectedStartDate(180)) },
      { label: 'Last 270 days', startIso: toIsoDate(expectedStartDate(270)) },
      { label: 'This Month',    startIso: toIsoDate(firstDayOfCurrentMonth()) },
    ];

    for (const preset of PRESETS) {
      const pageUrl = page.url();

      // Select the preset
      {
        const errors: string[] = [];
        try {
          await page.getByTestId(DATE_BUTTON_TESTID).click();
          const listbox = page.getByRole('listbox', { name: 'Date range' });
          await expect(listbox).toBeVisible({ timeout: 10_000 });
          dateInterceptor.reset();
          await listbox.getByRole('option', { name: preset.label }).click();
        } catch (e) {
          errors.push((e as Error).message);
        }
        const sweepLoadMs = await waitForVisualForgeApiSettle(page);
        console.log(`  ⏱ [n-1 sweep] "${preset.label}" settled in ${sweepLoadMs}ms`);
        reportEntries.push(errors.length
          ? failed(`[n-1 sweep] Selected "${preset.label}"`, pageUrl, errors, sweepLoadMs)
          : passed(`[n-1 sweep] Selected "${preset.label}"`, pageUrl, [], sweepLoadMs));
      }

      // Chip end date = n-1
      {
        const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
        const { errors, notes } = validateChip(chipText, n1Iso, preset.startIso);
        reportEntries.push(errors.length
          ? failed(`[n-1 sweep] "${preset.label}" — UI end date = n-1`, pageUrl, [...errors, ...notes])
          : passed(`[n-1 sweep] "${preset.label}" — UI end date = n-1`, pageUrl, notes));
      }

      // API end date = n-1
      {
        const dateCalls = dateInterceptor.get();
        const { errors, notes } = validateApiDates(dateCalls, n1Iso, preset.startIso);
        reportEntries.push(errors.length
          ? failed(`[n-1 sweep] "${preset.label}" — API end date = n-1`, pageUrl, [...errors, ...notes])
          : passed(`[n-1 sweep] "${preset.label}" — API end date = n-1`, pageUrl, notes));

        const status = errors.length ? '✘ FAIL' : '✓ PASS';
        console.log(`  [n-1 sweep] ${preset.label}: ${status} (n-1 = ${n1Iso})`);
      }
    }

    const reportPath = writeVisualForgeConceptDateFilterReport(reportEntries);
    console.log(`DVI date filter TC-9 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-9 n-1 sweep failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

});
