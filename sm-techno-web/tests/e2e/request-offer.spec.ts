import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const legacyId = '00000000000000000000000000000001';
const companies = [
  { label: 'СМ ТЕХНО', client: 'Клиент СМ ТЕХНО E2E', number: /^CMT-/, supplier: ['supplier', 'supplier-e2e-password'] },
  { label: 'SIRNICE', client: 'Тест-клиент SIRNICE E2E', number: /^SRN-/, supplier: ['supplier-sirnice', 'supplier-sirnice-e2e-password'] },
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
  test(`${company.label}: supplier answers with a price only and the manager saves one quote from the request`, async ({ browser, page, request }, info) => {
    test.setTimeout(120_000);
    const suffix = `${company.label === 'SIRNICE' ? 'srn' : 'cmt'}-${info.project.name}`;
    const title = `КП по цене ${suffix}`;
    const session = await (await request.post('/api/auth/login', {
      data: { username: 'operator', password: 'operator-e2e-password' },
    })).json();
    const companyId = await companyIdByName(request, session.token, company.label);
    const headers = { Authorization: `Bearer ${session.token}`, 'X-Company-Id': companyId };
    const clients = await (await request.get(`/api/requests/clients?q=${encodeURIComponent(company.client)}`, { headers })).json();
    expect(clients.clients).toHaveLength(1);
    const created = await request.post('/api/requests', {
      headers,
      data: { title, client_id: clients.clients[0].id, contact_name: 'Тестовый контакт', contact_phone: '555-0101', operation_key: `offer-${suffix}` },
    });
    expect(created.ok(), await created.text()).toBe(true);
    const { request: { id, request_number: requestNumber } } = await created.json();
    expect(requestNumber).toMatch(company.number);

    // Менеджер передаёт заявку в снабжение.
    await login(page, 'operator', 'operator-e2e-password');
    await page.goto(`/requests?request=${id}&companyId=${companyId}`);
    const primary = page.getByRole('group', { name: 'Основное действие' });
    await primary.getByRole('button', { name: 'Отправить в снабжение', exact: true }).click();
    const handoff = page.getByRole('dialog', { name: 'Передача в снабжение' });
    await handoff.getByRole('button', { name: 'Отправить в снабжение', exact: true }).click();
    await expect(handoff).toHaveCount(0);

    // Снабженец отвечает только ценой: ни текста, ни файла. Продажных цен и блока КП он не видит.
    const buyerContext = await browser.newContext({ viewport: info.project.use.viewport });
    try {
      const buyer = await buyerContext.newPage();
      await login(buyer, company.supplier[0], company.supplier[1]);
      await buyer.goto(`/supply?companyId=${companyId}`);
      await buyer.getByRole('link', { name: new RegExp(title) }).click();
      const buyerPrimary = buyer.getByRole('group', { name: 'Основное действие' });
      await buyerPrimary.getByRole('button', { name: 'Взять в работу' }).click();
      await buyerPrimary.getByRole('button', { name: 'Отправить ответ' }).click();
      const sheet = buyer.getByRole('dialog', { name: 'Ответ менеджеру' });
      await sheet.getByLabel('Закупочная цена с НДС: заявке').fill('12500');
      await buyer.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
      const sent = buyer.waitForResponse((response) =>
        new URL(response.url()).pathname === `/api/supply/${id}/answer` && response.request().method() === 'POST');
      const submit = sheet.getByRole('button', { name: 'Отправить менеджеру' });
      if (info.project.use.hasTouch) await submit.tap(); else await submit.click();
      const response = await sent;
      expect(response.ok(), await response.text()).toBe(true);
      await expect(sheet).toHaveCount(0);
      await expect(buyer.getByRole('region', { name: 'КП заявки' })).toHaveCount(0);
      await expect(buyer.getByText('Цена с НДС')).toHaveCount(0);
    } finally {
      await buyerContext.close();
    }

    // Менеджер видит «Создать КП» и открывает редактор.
    await page.goto(`/requests?request=${id}&companyId=${companyId}`);
    const create = page.getByRole('link', { name: 'Создать КП', exact: true }).first();
    await expect(create).toBeVisible();
    await create.click();
    await expect(page).toHaveURL(/\/commercial-offers\/new\?(.*&)?request=\d+/);
    await expect(page.getByText(company.client).first()).toBeVisible();
    await expect(page.getByText(/Закупка \(снабжение\):.*12.?500/)).toHaveCount(0);
    const price = page.getByLabel('Цена с НДС, строка 1');
    await expect(price).toHaveValue('');
    const save = page.getByRole('button', { name: 'Сохранить КП', exact: true });
    await expect(save).toBeDisabled();
    await price.fill('15000');
    await page.getByLabel('Клиентские цены проверены').check();
    await expect(save).toBeEnabled();
    // Двойной клик даёт одно КП.
    await save.dblclick();
    await expect(page).toHaveURL(/\/commercial-offers\/\d+/);
    await expect(page.getByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeVisible();
    await expect(page.getByRole('link', { name: `Заявка ${requestNumber}` })).toBeVisible();

    const offersList = await (await request.get('/api/commercial-offers', { headers })).json();
    const linked = (offersList.items as { requestId: number | null; requestNumber: string | null }[])
      .filter((offer) => offer.requestId === id);
    expect(linked).toHaveLength(1);
    expect(linked[0].requestNumber).toBe(requestNumber);
    expect((await (await request.get(`/api/requests/${id}/offers`, { headers })).json()).offers).toHaveLength(1);

    // Журнал показывает номер заявки ссылкой, заявка — КП со статусом «Черновик».
    await page.goto(`/commercial-offers?companyId=${companyId}`);
    await expect(page.getByRole('link', { name: requestNumber }).first()).toBeVisible();
    await page.goto(`/requests?request=${id}&companyId=${companyId}`);
    await expect(page.getByRole('region', { name: 'КП заявки' })).toContainText('Черновик');
  });
}
