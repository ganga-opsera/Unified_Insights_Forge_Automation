import { expect, test, type Page, type Response, type Locator } from '@playwright/test';
import {
  buildPortalLoginUrl,
  buildVisualForgeAppUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  LOAD_TIME_THRESHOLD_MS,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgePersonaDateFilterReport,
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

/** n-1 = yesterday (midnight-normalised) */
function expectedEndDate(): Date {
  const d = startOfDay(new Date());
  d.setDate(d.getDate() - 1);
  return d;
}

/** today - n days (for "Last N days" start-date) */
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

/** "Jun 10, 2026" → Date */
function parseChipDate(text: string): Date {
  return startOfDay(new Date(text.trim()));
}

/** Date → "YYYY-MM-DD" */
function toIsoDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth()    === b.getMonth()    &&
    a.getDate()     === b.getDate()
  );
}

// ---------------------------------------------------------------------------
// Date-param API interceptor
// ---------------------------------------------------------------------------

type DateApiCapture = {
  url: string;
  fromDate:  string | null;
  toDate:    string | null;
  startDate: string | null;
  endDate:   string | null;
};

function attachDateApiInterceptor(page: Page): { get: () => DateApiCapture[]; reset: () => void } {
  let captured: DateApiCapture[] = [];

  page.on('response', (res: Response) => {
    const url = res.url();
    if (!url.includes('/unifiedinsights/')) return;
    if (
      !url.includes('fromDate') &&
      !url.includes('toDate')   &&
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
    } catch { /* non-parseable URL, skip */ }
  });

  return {
    get:   () => [...captured],
    // Call reset() right before clicking a filter option to discard
    // background calls from the login / initial page-load phase.
    reset: () => { captured = []; }
  };
}

// ---------------------------------------------------------------------------
// Login helper
// ---------------------------------------------------------------------------

// Suite index 0 → picks the primary user (ganga)
const user = resolveTestUser(0);

async function loginAndGoToPersonaViews(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set credentials to run Persona Views tests');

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
  await expect(sidebar).toBeVisible();

  const personaLink = sidebar.getByRole('link', { name: 'Persona Views' });
  if (!(await personaLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(personaLink).toBeVisible({ timeout: 10_000 });
  }

  await personaLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 60_000 });
  await waitForVisualForgeApiSettle(page);
}

// ---------------------------------------------------------------------------
// Report helpers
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
// Shared locators
// ---------------------------------------------------------------------------

const DATE_BUTTON_TESTID     = 'concept-filters-date-button';
const DATE_CHIP_TESTID       = 'concept-active-filter-datePreset';
const CHIP_LABEL_SELECTOR    = '.concept-filters__chip-label';
const PERSONA_NAV_TESTID     = 'vf-pillnav-persona';
const TIER_LEADERSHIP_TESTID = 'vf-pillnav-tier-leadership';

// ---------------------------------------------------------------------------
// Dynamic tab discovery helpers (mirrored from persona-view-tab-validation)
// ---------------------------------------------------------------------------

/**
 * Returns visible display label of a pill, stripping trailing badge words
 * ("inner", "outer", "new") and numeric count badges (e.g. "Persona\n7 → "Persona").
 */
async function getPillLabel(pill: Locator): Promise<string> {
  const raw = ((await pill.innerText().catch(() => '')) ?? '').trim();
  // Take only the first non-empty line to drop newline-separated count badges
  const firstLine = raw.split('\n').map(l => l.trim()).find(l => l.length > 0) ?? raw;
  // Also strip trailing lowercase badge words
  return firstLine.replace(/\s+(inner|outer|new)$/i, '').trim();
}

/**
 * Discovers all currently visible persona pills inside the nav container.
 * Matches [data-testid^="vf-pillnav-persona-"] (individual pills only,
 * not tier tabs which use "vf-pillnav-tier-*").
 */
async function discoverPersonaPills(
  nav: Locator
): Promise<Array<{ label: string; locator: Locator }>> {
  const pills = nav.locator('[data-testid^="vf-pillnav-persona-"]');
  const count = await pills.count();
  const result: Array<{ label: string; locator: Locator }> = [];
  for (let i = 0; i < count; i++) {
    const pill = pills.nth(i);
    if (!(await pill.isVisible().catch(() => false))) continue;
    const label = await getPillLabel(pill);
    if (label) result.push({ label, locator: pill });
  }
  return result;
}

/**
 * Discovers the second tier tab (Persona / Staff) dynamically.
 * Skips the Leadership tab and returns the first other visible tier tab.
 */
async function discoverSecondTierTab(
  nav: Locator
): Promise<{ label: string; locator: Locator } | null> {
  const tierTabs = nav.locator('[data-testid^="vf-pillnav-tier-"]');
  const count = await tierTabs.count();
  for (let i = 0; i < count; i++) {
    const tab = tierTabs.nth(i);
    const testId = await tab.getAttribute('data-testid');
    if (testId === TIER_LEADERSHIP_TESTID) continue;
    if (!(await tab.isVisible().catch(() => false))) continue;
    const label = await getPillLabel(tab);
    return { label, locator: tab };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Shared chip & API validation helpers
// ---------------------------------------------------------------------------

function validateChip(
  chipText: string,
  n1Iso: string,
  expectedStartIso: string
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[]  = [`Chip text: "${chipText}"`];

  const parts     = chipText.split(/\s*[–—-]\s*/);
  const startPart = parts[0]?.trim() ?? '';
  const endPart   = parts[parts.length - 1]?.trim() ?? '';

  notes.push(`End date extracted:   "${endPart}"   | Expected n-1: ${n1Iso}`);
  notes.push(`Start date extracted: "${startPart}" | Expected:    ${expectedStartIso}`);

  if (!endPart) {
    errors.push(`Could not extract end date from chip: "${chipText}"`);
  } else {
    const parsedEnd = parseChipDate(endPart);
    if (!isSameDay(parsedEnd, parseChipDate(n1Iso))) {
      errors.push(`UI end date "${endPart}" (${toIsoDate(parsedEnd)}) ≠ n-1 (${n1Iso}). Both UI and API end date must be n-1.`);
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

function validateApiDates(
  dateCalls: DateApiCapture[],
  n1Iso: string,
  expectedStartIso: string
): { errors: string[]; notes: string[] } {
  const errors: string[] = [];
  const notes: string[]  = [`API calls with date params captured: ${dateCalls.length}`];

  if (dateCalls.length === 0) {
    notes.push('No API calls with date params captured.');
    return { errors, notes };
  }

  for (const call of dateCalls) {
    const endParam   = call.toDate   ?? call.endDate;
    const startParam = call.fromDate ?? call.startDate;
    const shortUrl   = call.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 120);
    notes.push(`→ ${shortUrl}`);
    if (startParam) notes.push(`   start = ${startParam} (expected ≈ ${expectedStartIso})`);
    if (endParam) {
      notes.push(`   end   = ${endParam} (expected n-1: ${n1Iso})`);
      if (endParam === n1Iso) {
        notes.push(`   ✓ API end = n-1`);
      } else {
        errors.push(`API end date "${endParam}" ≠ n-1 (${n1Iso}) — URL: ${shortUrl}`);
      }
    }
  }

  return { errors, notes };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe(`Persona Views – date filter › ${user.label}`, () => {

  // ─────────────────────────────────────────────────────────────────────────
  // TC-1  Default filter = Last 90 days, end date = n-1, API end param = n-1
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-1: default filter is Last 90 days with end date n-1 in UI and API', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page, user.email, user.password);
    // Discard background calls made during login / initial page load
    dateInterceptor.reset();
    await waitForVisualForgeApiSettle(page);
    const pageUrl = page.url();

    // Step 1: URL
    {
      const errors: string[] = [];
      try {
        await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(
        errors.length
          ? failed('Navigated to Persona Views', pageUrl, errors)
          : passed('Navigated to Persona Views', pageUrl, [`URL: ${pageUrl}`])
      );
    }

    // Step 2: Default dropdown label = "Last 90 days"
    {
      const errors: string[] = [];
      const dateButton = page.getByTestId(DATE_BUTTON_TESTID);
      try {
        await expect(dateButton).toBeVisible({ timeout: 10_000 });
        await expect(dateButton).toContainText('Last 90 days');
      } catch (e) {
        errors.push((e as Error).message);
      }
      const buttonText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      reportEntries.push(
        errors.length
          ? failed('Default date filter = "Last 90 days"', pageUrl, errors)
          : passed('Default date filter = "Last 90 days"', pageUrl, [`Button text: "${buttonText?.trim()}"`])
      );
    }

    // Step 3: Active date chip is visible
    {
      const errors: string[] = [];
      try {
        await expect(page.getByTestId(DATE_CHIP_TESTID)).toBeVisible({ timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(
        errors.length
          ? failed('Active date chip is visible', pageUrl, errors)
          : passed('Active date chip is visible', pageUrl)
      );
    }

    // Step 4: Chip end date = n-1, start date ≈ n-90
    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start90  = toIsoDate(expectedStartDate(90));
      const { errors, notes } = validateChip(chipText, n1Iso, start90);
      reportEntries.push(
        errors.length
          ? failed('Chip end date = n-1 (yesterday)', pageUrl, [...errors, ...notes])
          : passed('Chip end date = n-1 (yesterday)', pageUrl, notes)
      );
    }

    // Step 5: API end-date param = n-1
    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start90   = toIsoDate(expectedStartDate(90));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start90);
      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1', pageUrl, notes)
      );
    }

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-1 report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `Persona Views date filter TC-1 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-2  Dropdown shows all expected options
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-2: date filter dropdown shows all expected options', async ({ page }) => {
    test.setTimeout(120_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    await loginAndGoToPersonaViews(page, user.email, user.password);
    const pageUrl = page.url();

    const EXPECTED_OPTIONS = [
      'This Month',
      'Last 7 days',
      'Last 30 days',
      'Last 60 days',
      'Last 90 days',
      'Last 180 days',
      'Last 270 days',
      'Custom range'
    ];

    const errors: string[] = [];
    try {
      await page.getByTestId(DATE_BUTTON_TESTID).click();
      await expect(page.getByRole('listbox', { name: 'Date range' })).toBeVisible({ timeout: 10_000 });
    } catch (e) {
      errors.push((e as Error).message);
    }

    const notes: string[] = [];
    const listbox = page.getByRole('listbox', { name: 'Date range' });

    for (const optionLabel of EXPECTED_OPTIONS) {
      try {
        await expect(listbox.getByRole('option', { name: optionLabel })).toBeVisible({ timeout: 5_000 });
        notes.push(`✓ Option visible: "${optionLabel}"`);
      } catch {
        errors.push(`✗ Option not found: "${optionLabel}"`);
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

    reportEntries.push(
      errors.length
        ? failed('Dropdown shows all expected options and Last 90 days is selected', pageUrl, [...errors, ...notes])
        : passed('Dropdown shows all expected options and Last 90 days is selected', pageUrl, notes)
    );

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-2 report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => e.step);
    expect(failures, `TC-2 failures: ${failures.join(', ')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-3  Changing to "Last 30 days" updates chip and API params
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-3: selecting Last 30 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page, user.email, user.password);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset(); // clear pre-existing page-load calls
        await listbox.getByRole('option', { name: 'Last 30 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      const loadMs30 = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Selected "Last 30 days" settled in ${loadMs30}ms`);
      pageUrl = page.url();
      reportEntries.push(
        errors.length
          ? failed('Selected "Last 30 days" from dropdown', pageUrl, errors, loadMs30)
          : passed('Selected "Last 30 days" from dropdown', pageUrl, [], loadMs30)
      );
    }

    {
      const errors: string[] = [];
      const btnText = await page.getByTestId(DATE_BUTTON_TESTID).textContent().catch(() => '');
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 30 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(
        errors.length
          ? failed('Dropdown label updated to "Last 30 days"', pageUrl, errors)
          : passed('Dropdown label updated to "Last 30 days"', pageUrl, [`Button text: "${btnText?.trim()}"`])
      );
    }

    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start30  = toIsoDate(expectedStartDate(30));
      const { errors, notes } = validateChip(chipText, n1Iso, start30);
      reportEntries.push(
        errors.length
          ? failed('Chip shows correct Last 30 days range (end=n-1, start=n-30)', pageUrl, [...errors, ...notes])
          : passed('Chip shows correct Last 30 days range (end=n-1, start=n-30)', pageUrl, notes)
      );
    }

    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start30   = toIsoDate(expectedStartDate(30));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start30);
      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1 after Last 30 days change', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1 after Last 30 days change', pageUrl, notes)
      );
    }

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-3 report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-3 date filter change failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-4  Changing to "Last 7 days" updates chip and API params
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-4: selecting Last 7 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page, user.email, user.password);
    let pageUrl = page.url();

    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        dateInterceptor.reset(); // clear pre-existing page-load calls
        await listbox.getByRole('option', { name: 'Last 7 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      await waitForVisualForgeApiSettle(page);
      pageUrl = page.url();
      reportEntries.push(
        errors.length
          ? failed('Selected "Last 7 days" from dropdown', pageUrl, errors)
          : passed('Selected "Last 7 days" from dropdown', pageUrl)
      );
    }

    {
      const errors: string[] = [];
      try {
        await expect(page.getByTestId(DATE_BUTTON_TESTID)).toContainText('Last 7 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(
        errors.length
          ? failed('Dropdown label updated to "Last 7 days"', pageUrl, errors)
          : passed('Dropdown label updated to "Last 7 days"', pageUrl)
      );
    }

    {
      const chipText = (await page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR).textContent().catch(() => ''))?.trim() ?? '';
      const n1Iso    = toIsoDate(expectedEndDate());
      const start7   = toIsoDate(expectedStartDate(7));
      const { errors, notes } = validateChip(chipText, n1Iso, start7);
      reportEntries.push(
        errors.length
          ? failed('Chip shows correct Last 7 days range (end=n-1)', pageUrl, [...errors, ...notes])
          : passed('Chip shows correct Last 7 days range (end=n-1)', pageUrl, notes)
      );
    }

    {
      const dateCalls = dateInterceptor.get();
      const n1Iso     = toIsoDate(expectedEndDate());
      const start7    = toIsoDate(expectedStartDate(7));
      const { errors, notes } = validateApiDates(dateCalls, n1Iso, start7);
      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1 after Last 7 days change', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1 after Last 7 days change', pageUrl, notes)
      );
    }

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-4 report: ${reportPath}`);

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

    await loginAndGoToPersonaViews(page, user.email, user.password);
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

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-5 report: ${reportPath}`);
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

    await loginAndGoToPersonaViews(page, user.email, user.password);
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

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-6 report: ${reportPath}`);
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

    await loginAndGoToPersonaViews(page, user.email, user.password);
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

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-7 report: ${reportPath}`);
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

    await loginAndGoToPersonaViews(page, user.email, user.password);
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

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-8 report: ${reportPath}`);
    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-8 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-9  Dynamic tab traversal — every discovered pill on both tiers must
  //       show chip end-date = n-1 and API toDate = n-1 (Last 90 days default)
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-9: every persona tab (Leadership + Persona tier, dynamic) shows n-1 in chip and API', async ({ page }) => {
    test.setTimeout(600_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const dateInterceptor = attachDateApiInterceptor(page);
    const n1Iso  = toIsoDate(expectedEndDate());
    const start90 = toIsoDate(expectedStartDate(90));

    await loginAndGoToPersonaViews(page, user.email, user.password);
    dateInterceptor.reset(); // discard login / page-load calls
    await waitForVisualForgeApiSettle(page);

    const nav = page.getByTestId(PERSONA_NAV_TESTID);

    // Helper: click a pill/tab, wait for API settle, then verify n-1
    async function verifyPillDates(
      pillLabel: string,
      pillLocator: Locator,
      stepPrefix: string
    ) {
      const startUrl = page.url();
      const stepErrors: string[] = [];

      let pillLoadMs: number | undefined;
      try {
        await pillLocator.scrollIntoViewIfNeeded();
        dateInterceptor.reset();
        await pillLocator.click();
        pillLoadMs = await waitForVisualForgeApiSettle(page);
        console.log(`  ⏱ ${stepPrefix} › ${pillLabel}: ${pillLoadMs}ms`);
      } catch (e) {
        stepErrors.push((e as Error).message);
      }

      const pageUrl = page.url();

      // Chip end-date check
      const chipText = (
        await page.getByTestId(DATE_CHIP_TESTID)
          .locator(CHIP_LABEL_SELECTOR)
          .textContent()
          .catch(() => '')
      )?.trim() ?? '';
      const { errors: chipErrors, notes: chipNotes } = validateChip(chipText, n1Iso, start90);

      // API end-date check
      const dateCalls = dateInterceptor.get();
      const { errors: apiErrors, notes: apiNotes } = validateApiDates(dateCalls, n1Iso, start90);

      const allErrors = [...stepErrors, ...chipErrors, ...apiErrors];
      const allNotes  = [...chipNotes, ...apiNotes];

      reportEntries.push(
        allErrors.length
          ? failed(`${stepPrefix} › ${pillLabel}`, pageUrl, [...allErrors, ...allNotes], pillLoadMs)
          : passed(`${stepPrefix} › ${pillLabel}`, pageUrl, allNotes, pillLoadMs)
      );

      const status = allErrors.length ? '✘' : '✓';
      console.log(`  ${status} ${stepPrefix} › ${pillLabel}${allErrors.length ? ` — ${allErrors[0]}` : ''}`);
    }

    // ── Leadership tier pills ─────────────────────────────────────────────
    {
      const leadershipTab = nav.getByTestId(TIER_LEADERSHIP_TESTID);
      const isActive = await leadershipTab.getAttribute('aria-selected');
      if (isActive !== 'true') {
        await leadershipTab.click();
        await waitForVisualForgeApiSettle(page);
      }

      const leadershipPills = await discoverPersonaPills(nav);
      console.log(`\nTC-9 Leadership tier: ${leadershipPills.length} pill(s) — ${leadershipPills.map(p => p.label).join(', ')}`);

      if (leadershipPills.length === 0) {
        reportEntries.push(failed('TC-9 · Leadership pills discovery', page.url(), [
          'No persona pills found under Leadership tier — check PERSONA_NAV_TESTID or DOM structure'
        ]));
      }

      for (const pill of leadershipPills) {
        await verifyPillDates(pill.label, pill.locator, 'TC-9 · Leadership');
      }
    }

    // ── Second tier (Persona / Staff) pills ──────────────────────────────
    {
      const secondTier = await discoverSecondTierTab(nav);
      if (!secondTier) {
        reportEntries.push(failed('TC-9 · Second tier discovery', page.url(), [
          'Could not find second tier tab (Persona/Staff) — only Leadership tier visible'
        ]));
      } else {
        console.log(`\nTC-9 Switching to second tier: "${secondTier.label}"`);
        await secondTier.locator.scrollIntoViewIfNeeded();
        dateInterceptor.reset();
        await secondTier.locator.click();
        await waitForVisualForgeApiSettle(page);

        const personaPills = await discoverPersonaPills(nav);
        console.log(`TC-9 ${secondTier.label} tier: ${personaPills.length} pill(s) — ${personaPills.map(p => p.label).join(', ')}`);

        if (personaPills.length === 0) {
          reportEntries.push(failed(`TC-9 · ${secondTier.label} pills discovery`, page.url(), [
            `No persona pills found under "${secondTier.label}" tier — tier switch may have failed or testId changed`
          ]));
        }

        for (const pill of personaPills) {
          await verifyPillDates(pill.label, pill.locator, `TC-9 · ${secondTier.label}`);
        }
      }
    }

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`\nPersona date filter TC-9 (dynamic tabs) report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);
    expect(failures, `TC-9 dynamic tab n-1 failures:\n${failures.join('\n')}`).toHaveLength(0);
  });

});
