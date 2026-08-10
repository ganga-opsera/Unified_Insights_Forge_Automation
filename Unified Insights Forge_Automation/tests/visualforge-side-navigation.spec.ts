import { expect, test, type Locator, type Page } from '@playwright/test';
import {
  buildPortalLoginUrl,
  resolveTestUser
} from './utils/visualforge-env';
import { navigateToUnifiedInsights } from './utils/visualforge-login-utils';
import {
  LOAD_TIME_THRESHOLD_MS,
  setupVisualForgeApiMonitoring,
  waitForVisualForgeApiSettle,
  waitForVisualForgePageLoad,
  writeVisualForgeNavigationReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

// Suite index 1 → picks the secondary user (manideep)
const user = resolveTestUser(1);

type HttpFailure = {
  label: string;
  status: number;
  method: string;
  url: string;
};

async function loginToVisualForge(page: Page, email: string, password: string) {
  test.skip(!email || !password, 'Set VISUAL_FORGE credentials to run navigation test');

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();

  const passwordInput = page.getByRole('textbox', { name: 'Password' });
  await expect(passwordInput).toBeVisible();

  await passwordInput.fill(password);

  const landingLoadStartedAt = Date.now();
  await page.getByRole('button', { name: 'Sign In' }).click();

  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});
  await navigateToUnifiedInsights(page);
  await expect(page.getByRole('complementary', { name: 'Primary' })).toBeVisible();

  return Date.now() - landingLoadStartedAt;
}

async function clickNavigationTarget(page: Page, label: string, locator: Locator): Promise<number> {
  await locator.click({ timeout: 10_000 });
  const loadMs = await waitForVisualForgeApiSettle(page);

  if (label === 'Dashboards') {
    const sidebar = page.getByRole('complementary', { name: 'Primary' });
    const personaViewsLink = sidebar.getByRole('link', { name: 'Persona Views' });

    if (!(await personaViewsLink.isVisible())) {
      await locator.click({ timeout: 10_000 });
      await expect(personaViewsLink).toBeVisible();
    }
  }

  return loadMs;
}

function getApiCallsForStep(apiCalls: VisualForgeApiCall[], step: string) {
  return apiCalls.filter(call => call.context === step);
}

function buildReportEntry(
  step: string,
  startUrl: string,
  endUrl: string,
  apiCalls: VisualForgeApiCall[],
  errors: string[] = [],
  loadMs?: number
): VisualForgeNavigationReportEntry {
  const failedApiCalls = apiCalls.filter(call => call.status >= 400);
  const thresholdErr = loadMs !== undefined && loadMs > LOAD_TIME_THRESHOLD_MS
    ? `⏱ Load time ${loadMs.toLocaleString()}ms exceeds 10s threshold`
    : undefined;
  const allErrors = thresholdErr ? [...errors, thresholdErr] : errors;

  return {
    step,
    status: allErrors.length || failedApiCalls.length ? 'FAILED' : 'PASSED',
    startUrl,
    endUrl,
    timestamp: new Date().toISOString(),
    apiCalls,
    errors: allErrors,
    ...(loadMs !== undefined ? { loadMs } : {})
  };
}

function formatFailures(failures: HttpFailure[]) {
  return failures
    .map(({ label, method, status, url }) => `${label}: ${method} ${status} ${url}`)
    .join('\n');
}

test.describe(`VisualForge side navigation › ${user.label}`, () => {
  test('does not produce 4xx or 5xx responses while clicking left panel links', async ({ page }) => {
    test.setTimeout(180_000);

    const reportEntries: VisualForgeNavigationReportEntry[] = [];
    const apiCalls: VisualForgeApiCall[] = [];
    const currentContext = { value: 'Login' };
    let reportPath = '';

    setupVisualForgeApiMonitoring(page, apiCalls, currentContext);

    const landingLoadTimeMs = await loginToVisualForge(page, user.email, user.password);
    console.log(`Landing page load time after login: ${landingLoadTimeMs}ms`);

    reportEntries.push({
      step: `Landing page after login`,
      status: 'PASSED',
      startUrl: buildPortalLoginUrl(),
      endUrl: page.url(),
      timestamp: new Date().toISOString(),
      apiCalls: [],
      errors: [],
      loadMs: landingLoadTimeMs
    });

    await waitForVisualForgeApiSettle(page);

    const sidebar = page.getByRole('complementary', { name: 'Primary' });
    await expect(sidebar).toBeVisible();

    const clickTargets = [
      { label: 'Overview', locator: sidebar.getByRole('link', { name: 'Overview' }) },
      { label: 'Dashboards', locator: sidebar.getByText('Dashboards', { exact: true }) },
      // Custom Views removed from Unified Insights sidebar
      // { label: 'Custom Views', locator: sidebar.getByRole('link', { name: 'Custom Views' }) },
      { label: 'Persona Views', locator: sidebar.getByRole('link', { name: 'Persona Views' }) },
      { label: 'Concept Views', locator: sidebar.getByRole('link', { name: 'Concept Views' }) },
      { label: 'Mapping Studio', locator: sidebar.getByRole('link', { name: 'Mapping Studio' }) },
      { label: 'Ask HummingBird AI', locator: sidebar.getByRole('link', { name: 'Ask HummingBird AI' }) },
      { label: 'Utilities', locator: sidebar.getByRole('link', { name: 'Utilities' }) },
      { label: 'Admin Space', locator: sidebar.getByRole('link', { name: 'Admin Space' }) }
    ];

    for (const target of clickTargets) {
      currentContext.value = target.label;
      const startUrl = page.url();
      const stepErrors: string[] = [];
      let loadMs: number | undefined;

      try {
        loadMs = await clickNavigationTarget(page, target.label, target.locator);
        console.log(`  ⏱ ${target.label}: ${loadMs}ms`);
      } catch (error) {
        stepErrors.push((error as Error).message);
      }

      const stepApiCalls = getApiCallsForStep(apiCalls, target.label);
      reportEntries.push(buildReportEntry(
        target.label,
        startUrl,
        page.url(),
        stepApiCalls,
        stepErrors,
        loadMs
      ));
    }

    currentContext.value = 'Documentation expand';
    let startUrl = page.url();
    let stepErrors: string[] = [];
    let loadMs: number | undefined;
    const documentationButton = sidebar.getByRole('button', { name: 'Documentation' });
    try {
      await documentationButton.click({ timeout: 10_000 });
      await expect(sidebar.getByRole('link', { name: 'Getting Started' })).toBeVisible();
      loadMs = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Documentation expand: ${loadMs}ms`);
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Documentation expand',
      startUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Documentation expand'),
      stepErrors,
      loadMs
    ));

    currentContext.value = 'Documentation link';
    startUrl = page.url();
    stepErrors = [];
    loadMs = undefined;
    try {
      await sidebar.getByRole('link', { name: 'Getting Started' }).click({ timeout: 10_000 });
      loadMs = await waitForVisualForgeApiSettle(page);
      console.log(`  ⏱ Documentation link: ${loadMs}ms`);
    } catch (error) {
      stepErrors.push((error as Error).message);
    }
    reportEntries.push(buildReportEntry(
      'Documentation link',
      startUrl,
      page.url(),
      getApiCallsForStep(apiCalls, 'Documentation link'),
      stepErrors,
      loadMs
    ));

    // Sign out removed — portal Unified Insights uses profile menu, not a sidebar Sign out button
    // currentContext.value = 'Sign out';
    // startUrl = page.url();
    // stepErrors = [];
    // try {
    //   await page.getByRole('button', { name: 'Sign out' }).click();
    //   await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible({ timeout: 30_000 });
    //   await waitForVisualForgeApiSettle(page);
    // } catch (error) {
    //   stepErrors.push((error as Error).message);
    // }
    // reportEntries.push(buildReportEntry(
    //   'Sign out',
    //   startUrl,
    //   page.url(),
    //   getApiCallsForStep(apiCalls, 'Sign out'),
    //   stepErrors
    // ));

    reportPath = writeVisualForgeNavigationReport(reportEntries);
    console.log(`VisualForge side navigation HTML report: ${reportPath}`);

    const failedEntries = reportEntries.filter(entry => entry.status === 'FAILED');
    const reportFailures = failedEntries.flatMap(entry => {
      const apiFailures = entry.apiCalls
        .filter(call => call.status >= 400)
        .map(call => ({
          label: entry.step,
          status: call.status,
          method: call.method,
          url: call.url
        }));

      const stepFailures = entry.errors.map(error => ({
        label: entry.step,
        status: 0,
        method: 'STEP',
        url: error
      }));

      return [...apiFailures, ...stepFailures];
    });

    expect(reportFailures, `Unexpected side navigation failures:\n${formatFailures(reportFailures)}`).toHaveLength(0);
  });
});
