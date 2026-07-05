/**
 * Full-page screenshot utilities for Playwright tests.
 *
 * The default Playwright fullPage screenshot only captures the initial
 * viewport-sized snapshot. Many dashboards use lazy-loaded content and
 * virtual scroll containers that only render when scrolled into view.
 *
 * captureFullPageByScrolling() scrolls the page incrementally from top
 * to bottom, waiting for content to load at each position, then takes
 * a final fullPage screenshot capturing all rendered content.
 */

import { type Page } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';

const DEFAULT_SCROLL_STEP = 600;
const DEFAULT_SCROLL_DELAY = 1500;

export type ScrollScreenshotOptions = {
  /** Pixels to scroll each step (default 600) */
  scrollStep?: number;
  /** Milliseconds to wait after each scroll (default 1500) */
  scrollDelay?: number;
  /** Extra wait at the very bottom before taking screenshot (default 3000) */
  bottomDelay?: number;
  /** Wait for network idle between scrolls (default true) */
  waitForNetworkIdle?: boolean;
};

/**
 * Scroll the page from top to bottom to trigger all lazy-loaded content,
 * then scroll back to top and take a fullPage screenshot.
 *
 * Returns the absolute path to the saved screenshot.
 */
export async function captureFullPageByScrolling(
  page: Page,
  outputPath: string,
  options: ScrollScreenshotOptions = {},
): Promise<string> {
  const {
    scrollStep = DEFAULT_SCROLL_STEP,
    scrollDelay = DEFAULT_SCROLL_DELAY,
    bottomDelay = 3000,
    waitForNetworkIdle = true,
  } = options;

  const dir = path.dirname(outputPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const totalHeight = await page.evaluate(() => document.body.scrollHeight);
  const viewportHeight = await page.evaluate(() => window.innerHeight);

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);

  let currentPosition = 0;
  while (currentPosition < totalHeight) {
    currentPosition += scrollStep;
    await page.evaluate((y) => window.scrollTo(0, y), currentPosition);
    await page.waitForTimeout(scrollDelay);

    if (waitForNetworkIdle) {
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
    }
  }

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(bottomDelay);

  if (waitForNetworkIdle) {
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => {});
  }

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(1000);

  await page.screenshot({ path: outputPath, fullPage: true });

  return outputPath;
}

/**
 * Take multiple viewport-sized screenshots while scrolling down.
 * Useful when fullPage mode produces overly large images.
 * Returns array of screenshot paths.
 */
export async function captureScrollingViewportShots(
  page: Page,
  outputDir: string,
  baseName: string,
  options: ScrollScreenshotOptions = {},
): Promise<string[]> {
  const { scrollStep = DEFAULT_SCROLL_STEP, scrollDelay = DEFAULT_SCROLL_DELAY } = options;

  if (!fs.existsSync(outputDir)) fs.mkdirSync(outputDir, { recursive: true });

  const totalHeight = await page.evaluate(() => document.body.scrollHeight);
  const paths: string[] = [];
  let index = 0;
  let currentPosition = 0;

  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(500);

  while (currentPosition < totalHeight) {
    const shotPath = path.join(outputDir, `${baseName}-${String(index).padStart(2, '0')}.png`);
    await page.screenshot({ path: shotPath, fullPage: false });
    paths.push(shotPath);

    currentPosition += scrollStep;
    await page.evaluate((y) => window.scrollTo(0, y), currentPosition);
    await page.waitForTimeout(scrollDelay);
    index++;
  }

  const lastShot = path.join(outputDir, `${baseName}-${String(index).padStart(2, '0')}-bottom.png`);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForTimeout(scrollDelay);
  await page.screenshot({ path: lastShot, fullPage: false });
  paths.push(lastShot);

  return paths;
}
