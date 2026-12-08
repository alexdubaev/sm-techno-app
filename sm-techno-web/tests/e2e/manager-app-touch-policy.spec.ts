import { expect, test } from '@playwright/test';

test('mobile CRM locks zoom and keeps one-finger scrolling', async ({ page, browserName }) => {
  await page.goto('/');

  const mobile = browserName === 'webkit';
  const viewport = page.locator('meta[name="viewport"]');
  await expect(viewport).toHaveAttribute('content', /width=device-width/);
  if (mobile) {
    await expect(viewport).toHaveAttribute('content', /maximum-scale=1, user-scalable=no/);
    await expect.poll(() => page.locator('input[autocomplete="username"]').evaluate(
      input => parseFloat(getComputedStyle(input).fontSize),
    )).toBeGreaterThanOrEqual(16);
  } else {
    await expect(viewport).not.toHaveAttribute('content', /user-scalable|maximum-scale/);
  }

  const rules = await page.evaluate(() => {
    const zoomGesture = new Event('gesturestart', { cancelable: true });
    const touchMove = (fingers: number) => {
      const event = new Event('touchmove', { cancelable: true });
      Object.defineProperty(event, 'touches', { value: Array(fingers) });
      return window.dispatchEvent(event);
    };
    return {
      touch: matchMedia('(pointer: coarse)').matches,
      directions: getComputedStyle(document.documentElement).touchAction.split(' ').sort(),
      gestureAllowed: window.dispatchEvent(zoomGesture),
      oneFingerAllowed: touchMove(1),
      twoFingersAllowed: touchMove(2),
    };
  });
  expect(rules.touch).toBe(mobile);
  expect(rules.directions).toEqual(mobile ? ['pan-x', 'pan-y'] : ['auto']);
  expect(rules.gestureAllowed).toBe(!mobile);
  expect(rules.oneFingerAllowed).toBe(true);
  expect(rules.twoFingersAllowed).toBe(!mobile);
});
