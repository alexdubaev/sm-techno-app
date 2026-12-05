import { expect, test } from '@playwright/test';

test('mobile sales keeps the company controls aligned above the cabinet', async ({ page, request }, info) => {
  test.skip((info.project.use.viewport?.width ?? 1280) > 600, 'Mobile layout only');
  test.setTimeout(60_000);

  const login = await request.post('/api/auth/login', {
    data: { username: 'admin', password: 'admin-e2e-password' },
  });
  expect(login.ok()).toBe(true);
  const session = await login.json();
  const companies = await request.get('/api/companies', {
    headers: { Authorization: `Bearer ${session.token}` },
  });
  expect(companies.ok()).toBe(true);
  const { items } = await companies.json() as { items: { id: string; name: string }[] };
  const sirnice = items.find((company) => company.name === 'SIRNICE');
  expect(sirnice).toBeDefined();
  await page.addInitScript((session) => {
    localStorage.setItem('sm-techno-auth-session', JSON.stringify(session));
    localStorage.setItem('sm-techno-ui-theme', 'glassy');
  }, session);
  await page.goto(`/manager?companyId=${sirnice!.id}`);

  const select = page.getByRole('combobox', { name: 'Компания', exact: true });
  const settings = page.getByRole('link', { name: 'Компании', exact: true });
  await expect(select.locator('option:checked')).toHaveText('SIRNICE');
  const header = page.getByRole('heading', { name: 'Мои продажи', exact: true }).locator('..');
  await expect(header).toBeVisible();
  const selectBox = (await select.boundingBox())!;
  const settingsBox = (await settings.boundingBox())!;
  const headerBox = (await header.boundingBox())!;
  expect(Math.abs(selectBox.y - settingsBox.y)).toBeLessThan(1);
  expect(Math.abs(selectBox.height - settingsBox.height)).toBeLessThan(1);
  expect(settingsBox.x - selectBox.x - selectBox.width).toBeGreaterThanOrEqual(7.5);
  expect(headerBox.y - settingsBox.y - settingsBox.height).toBeGreaterThanOrEqual(11.5);
  await expect(settings).toHaveCSS('padding-left', '12px');
  await expect(settings).toHaveAttribute('href', /^\/settings\/companies/);
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
  await page.screenshot({ path: info.outputPath('mobile-company-switcher.png') });
});
