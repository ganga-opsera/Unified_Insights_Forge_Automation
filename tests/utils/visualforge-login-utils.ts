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

/**
 * Wait for either the direct password field OR the SSO "Click here to sign in!" button
 * to appear after clicking Next, then return which flow was detected.
 * Waits up to 20 s before giving up.
 */
async function detectLoginFlow(page: Page): Promise<'direct' | 'sso' | 'none'> {
  const passwordInput = page.locator('input[type="password"]').first();
  const ssoLink       = page.locator('a, button').filter({ hasText: /click here to sign in/i }).first();

  try {
    await Promise.race([
      passwordInput.waitFor({ state: 'visible', timeout: 20_000 }),
      ssoLink.waitFor({ state: 'visible', timeout: 20_000 }),
    ]);
  } catch {
    // Neither appeared within 20 s
    return 'none';
  }

  if (await passwordInput.isVisible().catch(() => false)) return 'direct';
  if (await ssoLink.isVisible().catch(() => false))       return 'sso';
  return 'none';
}

/**
 * Fill the email field reliably for React-controlled inputs.
 * Clicks first to focus, then uses pressSequentially to fire all key events.
 */
async function fillEmailReliably(page: Page, email: string) {
  const emailInput = page.locator('input[type="email"], input[placeholder*="Email"], input[name*="email"]')
    .or(page.getByRole('textbox', { name: /email/i }))
    .first();
  await emailInput.click();
  await emailInput.fill('');
  await emailInput.pressSequentially(email, { delay: 30 });
}

/**
 * Performs ONLY the portal sign-in step (email → Next → SSO/password → authenticated).
 * Does NOT navigate to Unified Insights — callers handle their own post-login navigation.
 * Handles both direct email/password login (UAT, PROD) and SSO popup (test env via Okta).
 */
export async function performPortalSignIn(page: Page, email: string, password: string) {
  // Click + pressSequentially ensures React controlled inputs pick up the value
  await fillEmailReliably(page, email);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Next' }).click();

  const flow = await detectLoginFlow(page);

  if (flow === 'direct') {
    const passwordInput = page.locator('input[type="password"]').first();
    await passwordInput.fill(password);
    await page.getByRole('button', { name: 'Sign In' }).click();
    await expect(page.getByRole('textbox', { name: 'Email Address' })).not.toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  } else if (flow === 'sso') {
    const ssoLink = page.locator('a, button').filter({ hasText: /click here to sign in/i }).first();
    const [popup] = await Promise.all([
      page.context().waitForEvent('page', { timeout: 15_000 }),
      ssoLink.click(),
    ]);
    await popup.waitForLoadState('domcontentloaded');

    const userField = popup.locator('input[name="identifier"], input[type="text"]').first();
    await expect(userField).toBeVisible({ timeout: 15_000 });
    await userField.fill(email);

    const pwdField = popup.locator('input[type="password"]').first();
    await expect(pwdField).toBeVisible({ timeout: 10_000 });
    await pwdField.fill(password);

    const submitBtn = popup.locator('input[type="submit"], button[type="submit"]').first();
    await submitBtn.click();

    await popup.waitForEvent('close', { timeout: 30_000 }).catch(() => {});
    await expect(page.getByRole('textbox', { name: 'Email Address' })).not.toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  } else {
    throw new Error(`Sign-in failed for ${email}: neither password field nor SSO button appeared after clicking Next`);
  }
}

export async function signInToVisualForge(page: Page, email: string, password: string) {
  await openVisualForgeSignInPage(page);
  await performPortalSignIn(page, email, password);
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
