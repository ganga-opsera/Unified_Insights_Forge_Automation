import { expect, test } from '@playwright/test';
import {
  buildPortalLoginUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeLoginReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// Suite index 0 → picks the primary user (ganga)
const user = resolveTestUser(0);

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

test.describe(`VisualForge login › ${user.label}`, () => {
    test('opens portal, signs in, navigates to Unified Insights, and logs out', async ({ page }) => {
      test.skip(!user.email || !user.password, 'Set VISUAL_FORGE credentials to run login test');

      const apiCalls: VisualForgeApiCall[] = [];
      const reportEntries: VisualForgeNavigationReportEntry[] = [];
      const currentContext = { value: 'Open portal login page' };
      const startUrl = buildPortalLoginUrl();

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
        'Open portal login page',
        stepStartUrl,
        page.url(),
        getApiCallsForStep(apiCalls, 'Open portal login page'),
        stepErrors
      ));

      currentContext.value = 'Enter email and continue';
      stepStartUrl = page.url();
      stepErrors = [];
      try {
        await page.getByRole('textbox', { name: 'Email Address' }).fill(user.email);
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
        await passwordInput.fill(user.password);
        await page.getByRole('button', { name: 'Sign In' }).click();

        await expect(page.getByRole('textbox', { name: 'Email Address' })).not.toBeVisible({ timeout: 60_000 });
        await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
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

      currentContext.value = 'Navigate to Unified Insights';
      stepStartUrl = page.url();
      stepErrors = [];
      try {
        await navigateToUnifiedInsights(page);
      } catch (error) {
        stepErrors.push((error as Error).message);
      }
      reportEntries.push(buildReportEntry(
        'Navigate to Unified Insights',
        stepStartUrl,
        page.url(),
        getApiCallsForStep(apiCalls, 'Navigate to Unified Insights'),
        stepErrors
      ));

      currentContext.value = 'Validate landing dashboard';
      stepStartUrl = page.url();
      stepErrors = [];
      try {
        await expect(page.getByRole('link', { name: 'Persona Views' })).toBeVisible({ timeout: 30_000 });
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
        await page.locator('button:has(svg.tabler-icon-dots-vertical)').click({ timeout: 20_000 });
        await page.getByRole('menuitem', { name: 'Logout' }).first().click({ timeout: 10_000 });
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
      console.log(`VisualForge login HTML report [${user.label}]: ${reportPath}`);

      const failures = reportEntries.flatMap(entry => [
        ...entry.errors.map(error => `${entry.step}: ${error}`),
        ...entry.apiCalls
          .filter(call => call.status >= 400)
          .filter(call => !(call.url.includes('/users/logout') && call.status === 403))
          .map(call => `${entry.step}: ${call.method} ${call.status} ${call.url}`)
      ]);

      expect(failures, `Unexpected login failures:\n${failures.join('\n')}`).toHaveLength(0);
    });
});
