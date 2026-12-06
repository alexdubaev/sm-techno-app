import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const legacyId = '00000000000000000000000000000001';
const companies = [
  { label: 'СМ ТЕХНО', prefix: 'CMT', client: 'Клиент СМ ТЕХНО E2E', number: /^CMT-/ },
  { label: 'SIRNICE', prefix: 'SRN', client: 'Тест-клиент SIRNICE E2E', number: /^SRN-/ },
] as const;

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
}

async function companyIdByName(request: APIRequestContext, token: string, label: string) {
  const response = await request.get('/api/companies', { headers: { Authorization: `Bearer ${token}` } });
  const { items } = await response.json() as { items: { id: string; name: string }[] };
  const found = items.find((company) => (label === 'SIRNICE' ? company.name === 'SIRNICE' : company.id === legacyId));
  expect(found).toBeDefined();
  return found!.id;
}

for (const company of companies) {
  test(`${company.label}: prices from the stock page go to a request and become a quote without supply`, async ({ browser, page, request }, info) => {
    test.setTimeout(90_000);
    const width = info.project.use.viewport?.width;
    const mobile = width !== undefined && width < 768;
    const session = await (await request.post('/api/auth/login', {
      data: { username: 'operator', password: 'operator-e2e-password' },
    })).json();
    const companyId = await companyIdByName(request, session.token, company.label);
    const headers = { Authorization: `Bearer ${session.token}`, 'X-Company-Id': companyId };
    const priced = `${company.prefix} позиция с ценой`;
    const unpriced = `${company.prefix} позиция без цены`;

    await login(page, 'operator', 'operator-e2e-password');
    await page.goto(`/stock?companyId=${companyId}`);
    const search = page.getByRole('textbox', { name: 'Поиск по артикулу или названию' });
    for (const [index, name] of [priced, unpriced].entries()) {
      if (mobile) await search.fill(name);
      await page.getByText(name, { exact: true }).filter({ visible: true }).first().click();
      if (mobile) {
        const dialog = page.getByRole('dialog', { name: 'Остатки по складам' });
        await dialog.getByRole('button', { name: /^В заявку: / }).first().dblclick();
        await expect(dialog.getByRole('status')).toContainText('Выбрано: ' + (index + 1));
        await expect(dialog.getByRole('button', { name: /^Добавлено: / }).first()).toBeDisabled();
        await expect(page.getByRole('dialog', { name: 'Выбранные позиции' })).toHaveCount(0);
        await expect(page).toHaveURL(/\/stock\?/);
        await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click();
        await expect(search).toHaveValue(name);
        await expect(page.getByRole('button', { name: 'Выбрано: ' + (index + 1), exact: true })).toBeVisible();
      } else {
        const add = page.locator('button[data-app-action="secondary"]').filter({ hasText: 'В заявку' }).first();
        await expect(add).toBeEnabled();
        await add.click();
      }
    }
    await page.getByRole('button', { name: mobile ? 'Выбрано: 2' : 'В заявку · 2', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Выбранные позиции' });
    await expect(sheet.getByText('Цены нет — уйдёт в снабжение')).toHaveCount(1);
    await expect(sheet.getByText('Наличие не резервируется и подтверждается отдельно.')).toBeVisible();
    await expect(sheet.getByLabel('Количество: ' + priced, { exact: true })).toHaveValue('1');
    await sheet.getByLabel('Клиент CRM').fill(company.client);
    await sheet.getByRole('button', { name: company.client }).click();
    await sheet.getByRole('button', { name: 'Добавить в заявку', exact: true }).click();
    await expect(page).toHaveURL(/\/requests\?(.*&)?request=\d+/);
    const id = Number(new URL(page.url()).searchParams.get('request'));

    // В заявке две позиции, строка без цены отмечена «Нужна цена/условия».
    const lines = page.getByRole('region', { name: 'Позиции заявки' });
    await expect(lines).toContainText(priced);
    await expect(lines).toContainText(unpriced);
    const pricedItem = lines.getByRole('listitem').filter({ hasText: priced });
    const unpricedItem = lines.getByRole('listitem').filter({ hasText: unpriced });
    await expect(unpricedItem.getByLabel('Нужна цена/условия')).toBeChecked();
    await expect(pricedItem.getByLabel('Нужна цена/условия')).not.toBeChecked();
    await expect(pricedItem).toContainText('1 250,00');

    // Удаляем строку без цены: основная кнопка становится «Создать КП».
    await unpricedItem.getByRole('button', { name: `Удалить позицию ${unpriced}` }).click();
    await expect(lines).not.toContainText(unpriced);
    const primary = page.getByRole('group', { name: 'Основное действие' });
    await expect(primary.getByRole('link', { name: 'Создать КП', exact: true })).toBeVisible();
    await primary.getByRole('link', { name: 'Создать КП', exact: true }).click();

    // Редактор: клиент и позиция из заявки, цена прайса подставлена; сохранение без снабжения.
    await expect(page.getByText(company.client).first()).toBeVisible();
    await expect(page.getByLabel('Цена с НДС, строка 1')).toHaveValue('1250');
    const save = page.getByRole('button', { name: 'Сохранить КП', exact: true });
    await expect(save).toBeDisabled();
    await page.getByLabel('Клиентские цены проверены').check();
    await save.click();
    await expect(page).toHaveURL(/\/commercial-offers\/\d+/);
    await expect(page.getByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeVisible();

    const offers = await request.get(`/api/requests/${id}/offers`, { headers });
    expect((await offers.json()).offers).toHaveLength(1);
    const detail = await (await request.get(`/api/requests/${id}`, { headers })).json();
    expect(detail.request.request_number).toMatch(company.number);
    expect(detail.request.supply_status ?? 'none').toBe('none');

    // Наблюдатель видит позиции и КП без кнопок изменения.
    const observerContext = await browser.newContext({ viewport: info.project.use.viewport });
    try {
      const observer = await observerContext.newPage();
      await login(observer, 'observer', 'observer-e2e-password');
      await observer.goto(`/requests?request=${id}&companyId=${companyId}`);
      await expect(observer.getByRole('region', { name: 'Позиции заявки' })).toContainText(priced);
      await expect(observer.getByRole('region', { name: 'КП заявки' })).toContainText('Черновик');
      await expect(observer.getByRole('link', { name: 'Создать КП' })).toHaveCount(0);
      await expect(observer.getByRole('button', { name: /^Удалить позицию/ })).toHaveCount(0);
    } finally {
      await observerContext.close();
    }
  });
}
