import { expect, test } from '@playwright/test';

test('CRM keeps the same section menu when changing lists and using Back', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBe(true);
  await page.addInitScript(session => localStorage.setItem('sm-techno-auth-session', JSON.stringify(session)), await login.json());
  await page.goto('/settings');
  const dock = page.getByRole('navigation', { name: 'Основная навигация' });
  const sidebar = page.getByRole('navigation', { name: 'Главное меню' });
  if (page.viewportSize()!.width < 1280) {
    await dock.getByRole('link', { name: 'CRM', exact: true }).click();
  } else {
    const group = sidebar.getByRole('button', { name: 'CRM', exact: true });
    await group.click();
    const links = sidebar.locator(`[id="${await group.getAttribute('aria-controls')}"]`);
    await links.getByRole('link', { name: 'Клиенты', exact: true }).click();
  }
  // «CRM» в доке открывает сразу список заявок; пункт «Клиенты» в боковом меню — клиентов.
  const viaDock = page.viewportSize()!.width < 1280;
  await expect(page).toHaveURL(viaDock ? /\/requests(?:\?|$)/ : /\/crm(?:\?|$)/);
  const menu = page.getByRole('navigation', { name: 'Разделы CRM' });
  await expect(menu.getByRole('link', { name: 'Клиенты' })).toBeVisible();
  await expect(menu.locator('[aria-current="page"]')).toHaveText(viaDock ? 'Заявки' : 'Клиенты');
  const original = await menu.elementHandle();
  const position = await menu.boundingBox();
  for (const section of ['Клиенты', 'Заявки', 'Снабжение', 'Клиенты']) {
    const link = menu.getByRole('link', { name: section, exact: true });
    const target = new URL((await link.getAttribute('href'))!, page.url());
    await link.click();
    await expect(page).toHaveURL(target.href);
    await expect(menu.getByRole('link', { name: section })).toHaveAttribute('aria-current', 'page');
    await expect(menu).toBeVisible();
    expect(await original!.evaluate(el => el.isConnected)).toBe(true);
    if (await dock.isVisible()) {
      await expect(dock.getByRole('link', { name: 'CRM', exact: true })).toHaveAttribute('aria-current', 'page');
    } else {
      await expect(sidebar.getByRole('button', { name: 'CRM', exact: true })).toHaveAttribute('aria-expanded', 'true');
    }
    const current = await menu.boundingBox();
    expect(Math.abs(current!.y - position!.y)).toBeLessThan(2);
    expect(Math.abs(current!.x - position!.x)).toBeLessThan(2);
  }
  await page.goBack();
  await expect(menu.getByRole('link', { name: 'Снабжение' })).toHaveAttribute('aria-current', 'page');
});

test('supplier does not get a section menu with a single tab', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'supplier', password: 'supplier-e2e-password' } });
  expect(login.ok()).toBe(true);
  await page.addInitScript(session => localStorage.setItem('sm-techno-auth-session', JSON.stringify(session)), await login.json());
  await page.goto('/supply');
  await expect(page.getByRole('heading', { name: 'Снабжение' }).first()).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Разделы CRM' })).toHaveCount(0);
});
