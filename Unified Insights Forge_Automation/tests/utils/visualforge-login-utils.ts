import { expect, type Page } from '@playwright/test';
import {
  buildPortalLoginUrl,
  resolveVisualForgeEnvConfig
} from './visualforge-env';
import { waitForVisualForgeApiSettle, waitForVisualForgePageLoad } from './visualforge-test-utils';

export async function openVisualForgeSignInPage(page: Page) {
  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgePageLoad(page);
  await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next' })).toBeVisible();
}

/**
 * After portal login, navigate into Unified Insights by clicking the
 * "Unified Insights" sidebar link (with "New" badge) and waiting for
 * the /unifiedinsights/app/ URL.
 *
 * The portal sidebar has two "Unified Insights" elements:
 *   1. Parent section header → navigates to old /nx01/insights/
 *   2. Child link with "New" badge → navigates to /unifiedinsights/app/
 * We need strategy #2. If the click-based approach fails, fall back
 * to a direct navigation since the session cookie is already set.
 */
export async function navigateToUnifiedInsights(page: Page) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(2_000);

  const allLinks = page.locator('a').filter({ hasText: /Unified Insights/i });
  const count = await allLinks.count();

  if (count >= 2) {
    await allLinks.nth(1).click({ timeout: 15_000 });
  } else if (count >= 1) {
    await allLinks.first().click({ timeout: 15_000 });
  }

  const atCorrectUrl = await page.waitForURL(/\/unifiedinsights\/app\//, { timeout: 15_000 }).then(() => true).catch(() => false);

  if (!atCorrectUrl) {
    const { entryPath } = resolveVisualForgeEnvConfig();
    await page.goto(`${entryPath}/app/get-started`);
  }

  await expect(page).toHaveURL(/\/unifiedinsights\/app\//, { timeout: 15_000 });
  await waitForVisualForgePageLoad(page);
}

export async function signInToVisualForge(page: Page, email: string, password: string) {
  await openVisualForgeSignInPage(page);

  await page.getByRole('textbox', { name: 'Email Address' }).fill(email);
  await page.getByRole('button', { name: 'Next' }).click();
  await waitForVisualForgeApiSettle(page);

  const passwordInput = page.getByRole('textbox', { name: 'Password' });
  await expect(passwordInput).toBeVisible();
  await passwordInput.fill(password);
  await page.getByRole('button', { name: 'Sign In' }).click();

  await expect(page.getByRole('textbox', { name: 'Email Address' })).not.toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  await navigateToUnifiedInsights(page);
}

export async function assertVisualForgeAuthenticatedLanding(page: Page) {
  await expect(page.getByRole('textbox', { name: 'Email Address' })).not.toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Primary' })).toBeVisible();
}

export async function signOutFromVisualForge(page: Page) {
  const signOutButton = page.getByRole('button', { name: 'Sign out' });

  if (await signOutButton.isVisible()) {
    await signOutButton.click();
    await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible({ timeout: 30_000 });
    await waitForVisualForgeApiSettle(page);
    return;
  }

  await page.goto(buildPortalLoginUrl());
  await waitForVisualForgeApiSettle(page);

  const emailField = page.getByRole('textbox', { name: 'Email Address' });
  const onSignInPage = await emailField.isVisible().catch(() => false);

  if (onSignInPage) {
    return;
  }

  throw new Error('Unable to locate a sign-out control or return to the sign-in page.');
}
