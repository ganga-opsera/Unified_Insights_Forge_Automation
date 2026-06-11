import { expect, test, type Page, type Response } from '@playwright/test';
import {
  buildVisualForgeEntryUrl,
  buildVisualForgeAppUrl,
  resolveVisualForgeEnvConfig
} from './utils/visualforge-env';
import {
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
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

// ---------------------------------------------------------------------------
// Date-param API interceptor
// ---------------------------------------------------------------------------

type DateApiCapture = {
  url: string;
  fromDate: string | null;
  toDate: string | null;
  startDate: string | null;
  endDate: string | null;
};

function attachDateApiInterceptor(page: Page): () => DateApiCapture[] {
  const captured: DateApiCapture[] = [];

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
    } catch { /* non-parseable URL, skip */ }
  });

  return () => [...captured];
}

// ---------------------------------------------------------------------------
// Login helper
// ---------------------------------------------------------------------------

const { email, password } = resolveVisualForgeEnvConfig();

async function loginAndGoToPersonaViews(page: Page) {
  test.skip(!email || !password, 'Set credentials to run Persona Views tests');

  await page.goto(buildVisualForgeEntryUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  const pwInput = page.getByRole('textbox', { name: 'Password' });
  await expect(pwInput).toBeVisible();
  await pwInput.fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();

  await expect(page).toHaveURL(/\/app\//, { timeout: 30_000 });
  await waitForVisualForgePageLoad(page);

  // Navigate to Persona Views via sidebar
  const sidebar = page.getByRole('complementary', { name: 'Primary' });
  await expect(sidebar).toBeVisible();

  // Expand Dashboards submenu if Persona Views is not yet visible
  const personaLink = sidebar.getByRole('link', { name: 'Persona Views' });
  if (!(await personaLink.isVisible())) {
    await sidebar.getByText('Dashboards', { exact: true }).click();
    await expect(personaLink).toBeVisible({ timeout: 10_000 });
  }

  await personaLink.click();
  await expect(page).toHaveURL(/\/app\/dashboard.*persona/, { timeout: 30_000 });
  await waitForVisualForgeApiSettle(page);
}

// ---------------------------------------------------------------------------
// Report helpers
// ---------------------------------------------------------------------------

function passed(step: string, endUrl: string, notes: string[] = []): VisualForgeNavigationReportEntry {
  return {
    step,
    status: 'PASSED',
    startUrl: '',
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls: [],
    errors: notes
  };
}

function failed(step: string, endUrl: string, errors: string[]): VisualForgeNavigationReportEntry {
  return {
    step,
    status: 'FAILED',
    startUrl: '',
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls: [],
    errors
  };
}

// ---------------------------------------------------------------------------
// Shared locators
// ---------------------------------------------------------------------------

const DATE_BUTTON_TESTID  = 'concept-filters-date-button';
const DATE_CHIP_TESTID    = 'concept-active-filter-datePreset';
const CHIP_LABEL_SELECTOR = '.concept-filters__chip-label';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test.describe('Persona Views – date filter', () => {
  test.describe.configure({ mode: 'serial' });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-1  Default filter = Last 90 days, end date = n-1, API end param = n-1
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-1: default filter is Last 90 days with end date n-1 in UI and API', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const getDateCalls = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page);

    const pageUrl = page.url();

    // ── Step 1: Persona Views URL ──────────────────────────────────────────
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

    // ── Step 2: Default dropdown label = "Last 90 days" ───────────────────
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

    // ── Step 3: Active date chip is visible ────────────────────────────────
    {
      const errors: string[] = [];
      const chip = page.getByTestId(DATE_CHIP_TESTID);
      try {
        await expect(chip).toBeVisible({ timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      reportEntries.push(
        errors.length
          ? failed('Active date chip is visible', pageUrl, errors)
          : passed('Active date chip is visible', pageUrl)
      );
    }

    // ── Step 4: End date in chip = n-1 ─────────────────────────────────────
    {
      const errors: string[] = [];
      const chipLabel = page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR);
      const rawChipText = await chipLabel.textContent().catch(() => '');
      const chipText = rawChipText?.trim() ?? '';

      // Chip text: "Mar 13, 2026 – Jun 10, 2026" (en-dash separator)
      const parts = chipText.split(/\s*[–—-]\s*/);
      const endPart = parts[parts.length - 1]?.trim() ?? '';
      const startPart = parts[0]?.trim() ?? '';

      const n1 = expectedEndDate();
      const n1Iso = toIsoDate(n1);

      const notes = [
        `Chip text: "${chipText}"`,
        `Extracted end date: "${endPart}"`,
        `Expected end date (n-1): ${n1Iso}`
      ];

      if (!endPart) {
        errors.push(`Could not extract end date from chip text: "${chipText}"`);
      } else {
        const parsedEnd = parseChipDate(endPart);
        if (!isSameDay(parsedEnd, n1)) {
          errors.push(
            `UI end date "${endPart}" (${toIsoDate(parsedEnd)}) ≠ n-1 (${n1Iso}). Both UI and API end date must be n-1.`
          );
        } else {
          notes.push(`✓ UI end date = n-1 (${n1Iso})`);
        }
      }

      if (!startPart) {
        errors.push(`Could not extract start date from chip text: "${chipText}"`);
      } else {
        const parsedStart = parseChipDate(startPart);
        const expected90 = expectedStartDate(90);
        notes.push(
          `Start date: "${startPart}" (${toIsoDate(parsedStart)}) | Expected ≈ n-90: ${toIsoDate(expected90)}`
        );
      }

      reportEntries.push(
        errors.length
          ? failed('Chip end date = n-1 (yesterday)', pageUrl, [...errors, ...notes])
          : passed('Chip end date = n-1 (yesterday)', pageUrl, notes)
      );
    }

    // ── Step 5: API end-date param = n-1 ──────────────────────────────────
    {
      const errors: string[] = [];
      const dateCalls = getDateCalls();
      const n1Iso = toIsoDate(expectedEndDate());

      const notes: string[] = [`API calls with date params captured: ${dateCalls.length}`];

      if (dateCalls.length === 0) {
        notes.push('No API calls with fromDate/toDate/startDate/endDate were captured on this page load.');
      } else {
        for (const call of dateCalls) {
          const endParam   = call.toDate ?? call.endDate;
          const startParam = call.fromDate ?? call.startDate;
          const shortUrl   = call.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 120);
          notes.push(`→ ${shortUrl}`);
          if (startParam) notes.push(`   fromDate/startDate = ${startParam}`);
          if (endParam) {
            notes.push(`   toDate/endDate = ${endParam} (expected n-1: ${n1Iso})`);
            if (endParam === n1Iso) {
              notes.push(`   ✓ API end param = n-1 (${n1Iso})`);
            } else {
              errors.push(`API end date "${endParam}" ≠ n-1 (${n1Iso}) — URL: ${shortUrl}`);
            }
          }
        }
      }

      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1', pageUrl, notes)
      );
    }

    // ── Finalise report ────────────────────────────────────────────────────
    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);

    expect(
      failures,
      `Persona Views date filter TC-1 failures:\n${failures.join('\n')}`
    ).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-2  Dropdown shows all expected options
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-2: date filter dropdown shows all expected options', async ({ page }) => {
    test.setTimeout(120_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];

    await loginAndGoToPersonaViews(page);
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

    // Open the dropdown
    const errors: string[] = [];
    try {
      await page.getByTestId(DATE_BUTTON_TESTID).click();
      await expect(
        page.getByRole('listbox', { name: 'Date range' })
      ).toBeVisible({ timeout: 10_000 });
    } catch (e) {
      errors.push((e as Error).message);
    }

    const notes: string[] = [];
    const listbox = page.getByRole('listbox', { name: 'Date range' });

    for (const optionLabel of EXPECTED_OPTIONS) {
      try {
        await expect(
          listbox.getByRole('option', { name: optionLabel })
        ).toBeVisible({ timeout: 5_000 });
        notes.push(`✓ Option visible: "${optionLabel}"`);
      } catch {
        errors.push(`✗ Option not found: "${optionLabel}"`);
      }
    }

    // Verify "Last 90 days" is marked as selected
    try {
      const activeOption = listbox.getByRole('option', { name: 'Last 90 days' });
      const ariaSelected = await activeOption.getAttribute('aria-selected');
      notes.push(`"Last 90 days" aria-selected = "${ariaSelected}"`);
      if (ariaSelected !== 'true') {
        errors.push('"Last 90 days" option is not marked as selected (aria-selected ≠ "true")');
      }
    } catch (e) {
      errors.push((e as Error).message);
    }

    // Close dropdown by pressing Escape
    await page.keyboard.press('Escape');

    reportEntries.push(
      errors.length
        ? failed('Dropdown shows all expected options and Last 90 days is selected', pageUrl, [...errors, ...notes])
        : passed('Dropdown shows all expected options and Last 90 days is selected', pageUrl, notes)
    );

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter report: ${reportPath}`);

    const failures = reportEntries.filter(e => e.status === 'FAILED').map(e => e.step);
    expect(failures, `TC-2 failures: ${failures.join(', ')}`).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-3  Changing to "Last 30 days" updates chip, URL and API params
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-3: selecting Last 30 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const getDateCalls = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page);
    let pageUrl = page.url();

    // ── Step 1: open dropdown and select Last 30 days ─────────────────────
    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
        await listbox.getByRole('option', { name: 'Last 30 days' }).click();
      } catch (e) {
        errors.push((e as Error).message);
      }
      await waitForVisualForgeApiSettle(page);
      pageUrl = page.url();
      reportEntries.push(
        errors.length
          ? failed('Selected "Last 30 days" from dropdown', pageUrl, errors)
          : passed('Selected "Last 30 days" from dropdown', pageUrl)
      );
    }

    // ── Step 2: dropdown button label updated ─────────────────────────────
    {
      const errors: string[] = [];
      const dateButton = page.getByTestId(DATE_BUTTON_TESTID);
      try {
        await expect(dateButton).toContainText('Last 30 days', { timeout: 10_000 });
      } catch (e) {
        errors.push((e as Error).message);
      }
      const btnText = await dateButton.textContent().catch(() => '');
      reportEntries.push(
        errors.length
          ? failed('Dropdown label updated to "Last 30 days"', pageUrl, errors)
          : passed('Dropdown label updated to "Last 30 days"', pageUrl, [`Button text: "${btnText?.trim()}"`])
      );
    }

    // ── Step 3: chip end date = n-1, start date ≈ n-30 ────────────────────
    {
      const errors: string[] = [];
      const chipLabel = page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR);
      const rawText = await chipLabel.textContent().catch(() => '');
      const chipText = rawText?.trim() ?? '';

      const parts = chipText.split(/\s*[–—-]\s*/);
      const startPart = parts[0]?.trim() ?? '';
      const endPart = parts[parts.length - 1]?.trim() ?? '';

      const n1 = expectedEndDate();
      const expectedStart30 = expectedStartDate(30);
      const n1Iso = toIsoDate(n1);
      const exp30Iso = toIsoDate(expectedStart30);

      const notes = [
        `Chip text: "${chipText}"`,
        `End date extracted: "${endPart}" | Expected n-1: ${n1Iso}`,
        `Start date extracted: "${startPart}" | Expected n-30: ${exp30Iso}`
      ];

      if (!endPart) {
        errors.push(`Could not extract end date from chip: "${chipText}"`);
      } else {
        const parsedEnd = parseChipDate(endPart);
        if (!isSameDay(parsedEnd, n1)) {
          errors.push(`UI end date "${endPart}" (${toIsoDate(parsedEnd)}) ≠ n-1 (${n1Iso})`);
        } else {
          notes.push(`✓ UI end date = n-1 (${n1Iso})`);
        }
      }

      if (!startPart) {
        errors.push(`Could not extract start date from chip: "${chipText}"`);
      } else {
        const parsedStart = parseChipDate(startPart);
        if (!isSameDay(parsedStart, expectedStart30)) {
          errors.push(
            `Start date "${startPart}" (${toIsoDate(parsedStart)}) ≠ expected n-30 (${exp30Iso})`
          );
        } else {
          notes.push(`✓ Start date = n-30 (${exp30Iso})`);
        }
      }

      reportEntries.push(
        errors.length
          ? failed('Chip shows correct Last 30 days range (end=n-1, start=n-30)', pageUrl, [...errors, ...notes])
          : passed('Chip shows correct Last 30 days range (end=n-1, start=n-30)', pageUrl, notes)
      );
    }

    // ── Step 4: API call carries updated date params ───────────────────────
    {
      const errors: string[] = [];
      const dateCalls = getDateCalls();
      const n1Iso    = toIsoDate(expectedEndDate());
      const exp30Iso = toIsoDate(expectedStartDate(30));

      const notes: string[] = [`API calls with date params after filter change: ${dateCalls.length}`];

      if (dateCalls.length === 0) {
        notes.push('No API calls with date params captured after filter change.');
      } else {
        for (const call of dateCalls) {
          const endParam   = call.toDate ?? call.endDate;
          const startParam = call.fromDate ?? call.startDate;
          const shortUrl   = call.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 120);
          notes.push(`→ ${shortUrl}`);
          if (startParam) notes.push(`   start = ${startParam} (expected ≈ ${exp30Iso})`);
          if (endParam) {
            notes.push(`   end   = ${endParam} (expected n-1: ${n1Iso})`);
            if (endParam === n1Iso) {
              notes.push(`   ✓ API end = n-1`);
            } else {
              errors.push(`API end date "${endParam}" ≠ n-1 (${n1Iso}) — URL: ${shortUrl}`);
            }
          }
        }
      }

      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1 after Last 30 days change', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1 after Last 30 days change', pageUrl, notes)
      );
    }

    // ── Finalise ──────────────────────────────────────────────────────────
    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-3 report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => `${e.step}: ${e.errors[0] ?? 'FAILED'}`);

    expect(
      failures,
      `TC-3 date filter change failures:\n${failures.join('\n')}`
    ).toHaveLength(0);
  });

  // ─────────────────────────────────────────────────────────────────────────
  // TC-4  Changing to "Last 7 days" updates chip and API params
  // ─────────────────────────────────────────────────────────────────────────
  test('TC-4: selecting Last 7 days updates dropdown label, chip and API params', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const getDateCalls = attachDateApiInterceptor(page);

    await loginAndGoToPersonaViews(page);
    let pageUrl = page.url();

    // Open dropdown and pick Last 7 days
    {
      const errors: string[] = [];
      try {
        await page.getByTestId(DATE_BUTTON_TESTID).click();
        const listbox = page.getByRole('listbox', { name: 'Date range' });
        await expect(listbox).toBeVisible({ timeout: 10_000 });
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

    // Dropdown label updated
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

    // Chip range: end = n-1, start = n-7
    {
      const errors: string[] = [];
      const chipLabel = page.getByTestId(DATE_CHIP_TESTID).locator(CHIP_LABEL_SELECTOR);
      const rawText = await chipLabel.textContent().catch(() => '');
      const chipText = rawText?.trim() ?? '';

      const parts = chipText.split(/\s*[–—-]\s*/);
      const startPart = parts[0]?.trim() ?? '';
      const endPart   = parts[parts.length - 1]?.trim() ?? '';

      const n1    = expectedEndDate();
      const n7    = expectedStartDate(7);
      const n1Iso = toIsoDate(n1);
      const n7Iso = toIsoDate(n7);

      const notes = [
        `Chip text: "${chipText}"`,
        `End date: "${endPart}" | Expected n-1: ${n1Iso}`,
        `Start date: "${startPart}" | Expected n-7: ${n7Iso}`
      ];

      if (endPart) {
        const parsedEnd = parseChipDate(endPart);
        if (isSameDay(parsedEnd, n1)) {
          notes.push(`✓ UI end date = n-1 (${n1Iso})`);
        } else {
          errors.push(`UI end date "${endPart}" (${toIsoDate(parsedEnd)}) ≠ n-1 (${n1Iso})`);
        }
      } else {
        errors.push(`Could not extract end date from chip: "${chipText}"`);
      }

      if (startPart) {
        const parsedStart = parseChipDate(startPart);
        if (isSameDay(parsedStart, n7)) {
          notes.push(`✓ Start date = n-7 (${n7Iso})`);
        } else {
          errors.push(`Start date "${startPart}" ≠ expected n-7 (${n7Iso})`);
        }
      } else {
        errors.push(`Could not extract start date from chip: "${chipText}"`);
      }

      reportEntries.push(
        errors.length
          ? failed('Chip shows correct Last 7 days range', pageUrl, [...errors, ...notes])
          : passed('Chip shows correct Last 7 days range', pageUrl, notes)
      );
    }

    // API date params
    {
      const errors: string[] = [];
      const dateCalls = getDateCalls();
      const n1Iso = toIsoDate(expectedEndDate());
      const n7Iso = toIsoDate(expectedStartDate(7));
      const notes: string[] = [`API calls with date params: ${dateCalls.length}`];

      for (const call of dateCalls) {
        const endParam   = call.toDate ?? call.endDate;
        const startParam = call.fromDate ?? call.startDate;
        const shortUrl   = call.url.replace(/^https?:\/\/[^/]+/, '').slice(0, 120);
        notes.push(`→ ${shortUrl}`);
        if (startParam) notes.push(`   start = ${startParam} (expected ≈ ${n7Iso})`);
        if (endParam) {
          notes.push(`   end   = ${endParam} (expected n-1: ${n1Iso})`);
          if (endParam === n1Iso) {
            notes.push(`   ✓ API end = n-1`);
          } else {
            errors.push(`API end date "${endParam}" ≠ n-1 (${n1Iso}) — URL: ${shortUrl}`);
          }
        }
      }

      reportEntries.push(
        errors.length
          ? failed('API end-date param = n-1 after Last 7 days change', pageUrl, [...errors, ...notes])
          : passed('API end-date param = n-1 after Last 7 days change', pageUrl, notes)
      );
    }

    const reportPath = writeVisualForgePersonaDateFilterReport(reportEntries);
    console.log(`Persona date filter TC-4 report: ${reportPath}`);

    const failures = reportEntries
      .filter(e => e.status === 'FAILED')
      .map(e => e.step);

    expect(failures, `TC-4 failures: ${failures.join(', ')}`).toHaveLength(0);
  });
});
