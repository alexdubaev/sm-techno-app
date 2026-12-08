import { chromium, expect, test } from '@playwright/test';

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

test('desktop app ignores a trackpad pinch and still scrolls', async ({ baseURL }, info) => {
  test.skip(info.project.name !== 'production-chromium-1600', 'Desktop Chromium app mode');

  const url = new URL('/login', baseURL).href;
  const context = await chromium.launchPersistentContext(info.outputPath('chromium-app-profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--app=${url}`],
    viewport: { width: 900, height: 700 },
  });
  try {
    const [page] = context.pages();
    await page.goto(url);
    await expect.poll(() => page.evaluate(() => matchMedia('(display-mode: standalone)').matches)).toBe(true);
    await expect.poll(() => page.evaluate(() => !window.dispatchEvent(
      new WheelEvent('wheel', { ctrlKey: true, cancelable: true }),
    ))).toBe(true);

    const session = await context.newCDPSession(page);
    await session.send('Input.synthesizePinchGesture', {
      x: 350, y: 240, scaleFactor: 1.6, relativeSpeed: 480, gestureSourceType: 'mouse',
    });
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);

    await page.evaluate(() => { document.body.style.minHeight = '250vh'; });
    await page.mouse.move(350, 240);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  } finally {
    await context.close();
  }
});
