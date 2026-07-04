import { expect, test } from '@playwright/test';
import { buildVisualForgeEntryUrl } from './utils/visualforge-env';

type BoundingBox = {
  x: number;
  y: number;
  width: number;
  height: number;
  bottom: number;
  right: number;
};

const ALIGNMENT_TOLERANCE_PX = 2;
const MIN_VERTICAL_COMPONENT_GAP_PX = 12;
// UAT renders ~33 px gap between input and button; allow up to 40 px as the accepted upper bound
const MAX_VERTICAL_COMPONENT_GAP_PX = 40;

test.describe('VisualForge login page UI', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(buildVisualForgeEntryUrl());
  });

  test('loads the sign-in screen', async ({ page }) => {
    await expect(page).toHaveTitle(/Unified Insights|VisualForge/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  test('enables next after entering an email address', async ({ page }) => {
    const emailInput = page.getByRole('textbox', { name: 'Email Address' });
    const nextButton = page.getByRole('button', { name: 'Next' });

    await emailInput.fill('qa.automation@opsera.io');

    await expect(nextButton).toBeEnabled();
  });

  test('keeps sign-in form components aligned with common spacing', async ({ page }) => {
    await expect(page.getByRole('textbox', { name: 'Email Address' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next' })).toBeVisible();

    const metrics = await page.evaluate(() => {
      const findTextBox = (targetText: string) => {
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node = walker.nextNode();

        while (node) {
          const text = node.textContent ?? '';
          const textIndex = text.indexOf(targetText);

          if (textIndex >= 0) {
            const range = document.createRange();
            range.setStart(node, textIndex);
            range.setEnd(node, textIndex + targetText.length);

            const rect = range.getBoundingClientRect();

            return {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
              bottom: rect.bottom,
              right: rect.right
            };
          }

          node = walker.nextNode();
        }

        return null;
      };

      const getElementBox = (selector: string) => {
        const element = document.querySelector(selector);

        if (!element) {
          return null;
        }

        const rect = element.getBoundingClientRect();

        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
          bottom: rect.bottom,
          right: rect.right
        };
      };

      return {
        label: findTextBox('Email Address'),
        input: getElementBox('input'),
        button: getElementBox('button')
      };
    });

    expect(metrics.label, 'Email Address label should be measurable').not.toBeNull();
    expect(metrics.input, 'Email Address input should be measurable').not.toBeNull();
    expect(metrics.button, 'Next button should be measurable').not.toBeNull();

    const label = metrics.label as BoundingBox;
    const input = metrics.input as BoundingBox;
    const button = metrics.button as BoundingBox;
    const inputToButtonGap = button.y - input.bottom;

    expect(Math.abs(input.x - label.x), 'Email label and input should share the same left edge')
      .toBeLessThanOrEqual(ALIGNMENT_TOLERANCE_PX);
    expect(Math.abs(button.x - input.x), 'Next button and input should share the same left edge')
      .toBeLessThanOrEqual(ALIGNMENT_TOLERANCE_PX);
    expect(inputToButtonGap, 'Input and Next button should not visually touch')
      .toBeGreaterThanOrEqual(MIN_VERTICAL_COMPONENT_GAP_PX);
    expect(inputToButtonGap, 'Input and Next button spacing should stay within the common form rhythm')
      .toBeLessThanOrEqual(MAX_VERTICAL_COMPONENT_GAP_PX);
  });
});
