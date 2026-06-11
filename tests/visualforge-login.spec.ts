import { expect, test } from '@playwright/test';
import {
  buildVisualForgeEntryUrl,
  resolveVisualForgeEnvConfig
} from './utils/visualforge-env';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeLoginReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

const { email, password } = resolveVisualForgeEnvConfig();

function getApiCallsForStep(apiCalls: VisualForgeApiCall[], step: string) {
  return apiCalls.filter(call => call.context === step);
}

function buildReportEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  errors: string[] = []
): VisualForgeNavigationReportEntry {
  const failedApiCalls = apiCalls.filter(call => call.status >= 400);

  return {
    step,
    status: errors.length || failedApiCalls.length ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors
  };
}

test.describe('VisualForge login', () => {
  test('opens VisualForge, signs in, validates landing page, and logs out', async ({ page }) => {
    test.skip(!email || !password, 'Set VISUAL_FORGE_EMAIL and VISUAL_FORGE_PASSWORD to run login test');

    const apiCalls: VisualForgeApiCall[] = [];
    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const currentContext = { value: 'Open VisualForge landing page' };
    const startUrl = buildVisualForgeEntryUrl();

    setupVisualForgeApiMonitoring(page, apiCalls, currentContext);

    let stepStartUrl = startUrl;
    let stepErrors: string[] = [];
    try {
      await page.goto(stepStartUrl);
      await waitForVisualForgePageLoad(page);
      await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Next' })).toBeVisible();
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Open VisualForge landing page',
      stepStartUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Open VisualForge landing page'),
      stepErrors
    ));

    currentContext.value = 'Enter email and continue';
    stepStartUrl = page.url();
    stepErrors = [];
    try {
      await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
      await page.getByRole('button', { name: 'Next' }).click();
      await waitForVisualForgeApiSettle(page);

      const passwordInput = page.getByRole('textbox', { name: 'Password' });
      await expect(passwordInput).toBeVisible();
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Enter email and continue',
      stepStartUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Enter email and continue'),
      stepErrors
    ));

    currentContext.value = 'Enter password and sign in';
    stepStartUrl = page.url();
    stepErrors = [];
    try {
      const passwordInput = page.getByRole('textbox', { name: 'Password' });
      await passwordInput.fill(password);
      await page.getByRole('button', { name: 'Sign In' }).click();

      await expect(page).toHaveURL(/\/app\/dashboard/, { timeout: 30_000 });
      await waitForVisualForgePageLoad(page);
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Enter password and sign in',
      stepStartUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Enter password and sign in'),
      stepErrors
    ));

    currentContext.value = 'Validate landing dashboard';
    stepStartUrl = page.url();
    stepErrors = [];
    try {
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Persona Views' })).toBeVisible();
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Validate landing dashboard',
      stepStartUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Validate landing dashboard'),
      stepErrors
    ));

    currentContext.value = 'Logout';
    stepStartUrl = page.url();
    stepErrors = [];
    try {
      await page.getByRole('button', { name: 'Sign out' }).click();
      await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole('button', { name: 'Next' })).toBeVisible();
      await waitForVisualForgeApiSettle(page);
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Logout',
      stepStartUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Logout'),
      stepErrors
    ));

    const reportPath = writeVisualForgeLoginReport(reportEntries);
    console.log(`VisualForge login HTML report: ${reportPath}`);

    const failures = reportEntries.flatMap(entry => [
      ...entry.errors.map(error => `${entry.step}: ${error}`),
      ...entry.apiCalls
        .filter(call => call.status >= 400)
        .map(call => `${entry.step}: ${call.method} ${call.status} ${call.url}`)
    ]);

    expect(failures, `Unexpected login failures:\n${failures.join('\n')}`).toHaveLength(0);
  });
});
