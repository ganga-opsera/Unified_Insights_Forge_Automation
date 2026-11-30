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
      let loginFlow: 'direct' | 'sso' | 'none' = 'none';
      try {
        // Click + pressSequentially ensures React controlled inputs pick up the value
        const emailInput = page.locator('input[type="email"], input[placeholder*="Email"], input[name*="email"]')
          .or(page.getByRole('textbox', { name: /email/i })).first();
        await emailInput.click();
        await emailInput.fill('');
        await emailInput.pressSequentially(user.email, { delay: 30 });

        await page.waitForTimeout(500);
        await page.getByRole('button', { name: 'Next' }).click();

        // Wait up to 20 s for either direct password field or SSO button
        const passwordInput = page.locator('input[type="password"]').first();
        const ssoLink       = page.locator('a, button').filter({ hasText: /click here to sign in/i }).first();
        await Promise.race([
          passwordInput.waitFor({ state: 'visible', timeout: 20_000 }),
          ssoLink.waitFor({ state: 'visible', timeout: 20_000 }),
        ]).catch(() => {});

        if (await passwordInput.isVisible().catch(() => false)) {
          loginFlow = 'direct';
        } else if (await ssoLink.isVisible().catch(() => false)) {
          loginFlow = 'sso';
        } else {
          throw new Error('Neither password field nor SSO button appeared after entering email');
        }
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
        if (loginFlow === 'direct') {
          // Direct email/password login (UAT, PROD)
          const passwordInput = page.locator('input[type="password"]').first();
          await passwordInput.fill(user.password);
          await page.getByRole('button', { name: 'Sign In' }).click();
        } else if (loginFlow === 'sso') {
          // SSO popup flow (test env — Okta via auth-dev.opsera.io)
          // "Click here to sign in!" opens a new tab; we fill Okta creds and let popup close
          const ssoLink = page.locator('a, button').filter({ hasText: /click here to sign in/i }).first();
          const [popup] = await Promise.all([
            page.context().waitForEvent('page', { timeout: 15_000 }),
            ssoLink.click(),
          ]);
          await popup.waitForLoadState('domcontentloaded');

          const userField = popup.locator('input[name="identifier"], input[type="text"]').first();
          await expect(userField).toBeVisible({ timeout: 15_000 });
          await userField.fill(user.email);

          const pwdField = popup.locator('input[type="password"]').first();
          await expect(pwdField).toBeVisible({ timeout: 10_000 });
          await pwdField.fill(user.password);

          const submitBtn = popup.locator('input[type="submit"], button[type="submit"]').first();
          await submitBtn.click();

          // Wait for Okta popup to close and auth token to be delivered to main tab
          await popup.waitForEvent('close', { timeout: 30_000 }).catch(() => {});
        } else {
          throw new Error('Login flow not detected — cannot enter password');
        }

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
