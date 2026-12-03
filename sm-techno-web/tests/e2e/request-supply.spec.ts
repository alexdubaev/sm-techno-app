import { expect, test, type Page } from '@playwright/test';

const companyId = '00000000000000000000000000000001';

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
}

test('operator sends a photo and downloads the answer in the same request', async ({ browser, page, request }, info) => {
  const width = info.project.use.viewport?.width;
  const mobile = width !== undefined && width < 768;
  const title = `Шильдик ${info.project.use.viewport?.width}`;
  const session = await request.post('/api/auth/login', {
    data: { username: 'operator', password: 'operator-e2e-password' },
  });
  const { token } = await session.json();
  const created = await request.post('/api/requests', {
    headers: { Authorization: `Bearer ${token}` },
    data: { title, contact_name: 'Тестовый контакт', contact_phone: '555-0101', operation_key: title },
  });
  expect(created.ok()).toBe(true);
  const { request: { id } } = await created.json();

  await login(page, 'operator', 'operator-e2e-password');
  await expect(page.getByText('E2E Operator', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.goto(`/requests?request=${id}&companyId=${companyId}`);
  await page.getByRole('button', { name: 'Отправить в снабжение' }).click();
  const picker = mobile ? 'Снять фото' : 'Прикрепить файлы';
  await page.getByLabel(picker, { exact: true }).setInputFiles({
    name: 'nameplate.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRaoAAAAASUVORK5CYII=', 'base64'),
  });
  await page.getByLabel('Пояснение').fill('Проверьте маркировку');
  await page.getByRole('button', { name: 'Отправить в снабжение' }).click();
  await expect(page.getByText('Проверьте маркировку')).toBeVisible();

  const buyerContext = await browser.newContext({ viewport: info.project.use.viewport });
  try {
    const buyer = await buyerContext.newPage();
    await login(buyer, 'supplier', 'supplier-e2e-password');
    await expect(buyer.getByRole('heading', { name: 'Снабжение', exact: true })).toBeVisible();
    await expect(buyer.getByRole('link', { name: 'Заявки', exact: true })).toHaveCount(0);
    await buyer.getByRole('link', { name: new RegExp(title) }).click();
    await buyer.getByRole('button', { name: 'Взять в работу' }).click();
    await buyer.getByRole('button', { name: 'Подготовить ответ' }).click();
    await buyer.getByLabel('Прикрепить файлы', { exact: true }).setInputFiles({
      name: 'answer.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
    await buyer.getByLabel('Пояснение').fill('Ответ по маркировке');
    await buyer.getByRole('button', { name: 'Отправить менеджеру' }).click();
    if (mobile) await buyer.getByRole('link', { name: /^Чат/ }).click();
    await expect(buyer.getByText('Ответ по маркировке')).toBeVisible();
  } finally {
    await buyerContext.close();
  }

  await page.goto(`/requests?companyId=${companyId}`);
  await page.getByLabel('Подборка').selectOption('answers');
  const answer = page.getByRole('link', { name: new RegExp(title) });
  await expect(mobile ? answer.getByLabel('Непрочитанные · 1') : answer.getByText('Непрочитанные · 1')).toBeVisible();
  await answer.click();
  async function answerReadState() {
    const response = await request.get('/api/requests', {
      headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': companyId },
    });
    expect(response.ok()).toBe(true);
    const { requests } = await response.json() as { requests: { id: number; unread_count: number; first_unread_message_id: number | null }[] };
    const row = requests.find((entry) => entry.id === id);
    expect(row).toBeDefined();
    return row!;
  }
  if (mobile) {
    await expect(page.getByText('Описание передачи')).toBeVisible();
    expect((await answerReadState()).unread_count).toBe(1);
    await page.getByRole('link', { name: 'Файлы', exact: true }).click();
  }
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: mobile ? 'Скачать answer.pdf' : 'answer.pdf · Скачать' }).click();
  expect((await downloaded).suggestedFilename()).toBe('answer.pdf');
  if (mobile) {
    const { unread_count, first_unread_message_id } = await answerReadState();
    expect(unread_count).toBe(1);
    expect(first_unread_message_id).not.toBeNull();
    await page.goto(`/requests?request=${id}&tab=chat&message=${first_unread_message_id}&from=crm&companyId=${companyId}`);
    const target = page.locator(`#request-message-${first_unread_message_id}`);
    await expect(target).toContainText('Ответ по маркировке');
    await expect(target).toHaveAttribute('aria-current', 'true');
    await expect.poll(async () => (await answerReadState()).unread_count).toBe(0);
    await page.getByRole('link', { name: 'К ближайшим событиям' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/crm' && url.searchParams.get('companyId') === companyId);
  }
});
