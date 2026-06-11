import { expect, type Page } from '@playwright/test';
import {
  buildVisualForgeEntryUrl,
  resolveVisualForgeEnvConfig
} from './visualforge-env';
import { waitForVisualForgeApiSettle, waitForVisualForgePageLoad } from './visualforge-test-utils';

export async function openVisualForgeSignInPage(page: Page) {
  await page.goto(buildVisualForgeEntryUrl());
  await waitForVisualForgePageLoad(page);
  await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Next' })).toBeVisible();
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

  await expect(page).toHaveURL(/\/app\//, { timeout: 30_000 });
  await waitForVisualForgePageLoad(page);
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

  const { entryPath } = resolveVisualForgeEnvConfig();
  await page.goto(buildVisualForgeEntryUrl());
  await waitForVisualForgeApiSettle(page);

  const emailField = page.getByRole('textbox', { name: 'Email Address' });
  const onSignInPage = await emailField.isVisible().catch(() => false);

  if (onSignInPage) {
    return;
  }

  throw new Error('Unable to locate a sign-out control or return to the sign-in page.');
}
