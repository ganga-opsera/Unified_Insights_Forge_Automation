import { expect, test } from '@playwright/test';
import {
  assertVisualForgeAuthenticatedLanding,
  signInToVisualForge
} from './utils/visualforge-login-utils';
import { resolveRbacCredentials, type RbacCredential } from './utils/visualforge-rbac-credentials';
import { resolveVisualForgeEnvConfig } from './utils/visualforge-env';
import {
  setupVisualForgeApiMonitoring,
  writeVisualForgeRbacLoginReport,
  type VisualForgeApiCall,
  type VisualForgeNavigationReportEntry
} from './utils/visualforge-test-utils';

const rbacCredentials = resolveRbacCredentials();
const { environment } = resolveVisualForgeEnvConfig();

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

async function runRbacLoginFlow(page: import('@playwright/test').Page, credential: RbacCredential) {
  const apiCalls: VisualForgeApiCall[] = [];
  const reportEntries: VisualForgeNavigationReportEntry[] = [];
  const currentContext = { value: `${credential.label}: Sign in` };

  setupVisualForgeApiMonitoring(page, apiCalls, currentContext);

  let stepStartUrl = page.url();
  let stepErrors: string[] = [];

  try {
    await signInToVisualForge(page, credential.email, credential.password);
  } catch (error) {
    stepErrors.push((error as Error).message);
  }
  reportEntries.push(buildReportEntry(
    `${credential.label}: Sign in`,
    stepStartUrl,
    page.url(),
    getApiCallsForStep(apiCalls, currentContext.value),
    stepErrors
  ));

  currentContext.value = `${credential.label}: Validate authenticated landing`;
  stepStartUrl = page.url();
  stepErrors = [];
  try {
    await assertVisualForgeAuthenticatedLanding(page);
  } catch (error) {
    stepErrors.push((error as Error).message);
  }
  reportEntries.push(buildReportEntry(
    `${credential.label}: Validate authenticated landing`,
    stepStartUrl,
    page.url(),
    getApiCallsForStep(apiCalls, currentContext.value),
    stepErrors
  ));

  return reportEntries;
}

test.describe('VisualForge RBAC login', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(() => {
    test.skip(
      rbacCredentials.length === 0,
      'No RBAC credentials resolved for the selected environment'
    );
  });

  for (const credential of rbacCredentials) {
    test(`${credential.label} can sign in on ${environment.toUpperCase()}`, async ({ page }) => {
      test.setTimeout(120_000);

      const reportEntries = await runRbacLoginFlow(page, credential);
      const reportPath = writeVisualForgeRbacLoginReport(reportEntries);
      console.log(`VisualForge RBAC login HTML report (${credential.role}): ${reportPath}`);

      const failures = reportEntries.flatMap(entry =>
        entry.errors.map(error => `${entry.step}: ${error}`)
      );

      expect(
        failures,
        `${credential.label} RBAC login failures:\n${failures.join('\n')}`
      ).toHaveLength(0);
    });
  }
});
