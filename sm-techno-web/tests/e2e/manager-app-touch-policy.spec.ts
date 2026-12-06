import { expect, test } from '@playwright/test';

test('CRM limits mobile page gestures to scrolling without disabling browser zoom controls', async ({ page, browserName }) => {
  await page.goto('/login');

  const viewport = page.locator('meta[name="viewport"]');
  await expect(viewport).toHaveAttribute('content', /width=device-width/);
  await expect(viewport).not.toHaveAttribute('content', /user-scalable|maximum-scale/);

  const rules = await page.locator('html').evaluate((root) => ({
    touch: window.matchMedia('(pointer: coarse)').matches,
    directions: getComputedStyle(root).touchAction.split(' ').sort(),
  }));
  const mobile = browserName === 'webkit';
  expect(rules.touch).toBe(mobile);
  expect(rules.directions).toEqual(mobile ? ['pan-x', 'pan-y'] : ['auto']);
});
