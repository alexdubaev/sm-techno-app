import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const legacyId = '00000000000000000000000000000001';
const companies = [
  { label: 'СМ ТЕХНО', prefix: 'CMT' },
  { label: 'SIRNICE', prefix: 'SRN' },
] as const;

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

async function companyIdByName(request: APIRequestContext, label: string) {
  const session = await (await request.post('/api/auth/login', {
    data: { username: 'admin', password: 'admin-e2e-password' },
  })).json();
  const response = await request.get('/api/companies', { headers: { Authorization: `Bearer ${session.token}` } });
  const { items } = await response.json() as { items: { id: string; name: string }[] };
  const found = items.find((company) => (label === 'SIRNICE' ? company.name === 'SIRNICE' : company.id === legacyId));
  expect(found).toBeDefined();
  return found!.id;
}

for (const company of companies) {
  test(`${company.label}: admin adds a product to the request picks from the price page`, async ({ page, request }, info) => {
    const width = info.project.use.viewport?.width;
    const mobile = width !== undefined && width < 768;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const companyId = await companyIdByName(request, company.label);
    const name = `${company.prefix} позиция с ценой`;

    await login(page, 'admin', 'admin-e2e-password');
    await page.goto(`/work-with-price?companyId=${companyId}`);
    await page.getByPlaceholder('Поиск по артикулу или названию').fill(name);
    const row = page.getByRole('row').filter({ hasText: name });
    await expect(row).toHaveCount(1);

    if (mobile) {
      // Телефон: меню «…» в широкой таблице закрывается прокруткой, поэтому у строки своя кнопка.
      const add = row.getByRole('button', { name: `В заявку: ${name}`, exact: true });
      // Кнопка видна без горизонтальной прокрутки таблицы.
      const box = await add.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x + box!.width).toBeLessThanOrEqual(width!);
      await add.click();
    } else {
      await row.getByRole('button', { name: new RegExp(`быстрые действия для ${name}`) }).click();
      await page.locator('body > [data-row-actions-root="true"]').getByRole('button', { name: 'В заявку', exact: true }).click();
    }
    await expect(page.getByText(`Позиция «${name}» добавлена в выбранные позиции для заявки.`)).toBeVisible();

    await page.getByRole('button', { name: 'В заявку · 1', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Выбранные позиции' });
    await expect(sheet).toContainText(name);
    expect(errors).toEqual([]);
  });
}
