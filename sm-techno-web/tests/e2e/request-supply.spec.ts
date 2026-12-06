import { expect, test, type Page } from '@playwright/test';

const companyId = '00000000000000000000000000000001';

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
}

test('operator hands off, can download their photo and sees the supplier answer status', async ({ browser, page, request }, info) => {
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
  // Одна основная кнопка по состоянию, на телефоне видна без прокрутки.
  const primary = page.getByRole('group', { name: 'Основное действие' });
  await expect(primary).toBeInViewport();
  await primary.getByRole('button', { name: 'Отправить в снабжение', exact: true }).click();
  const handoffSheet = page.getByRole('dialog', { name: 'Передача в снабжение' });
  await expect(handoffSheet.getByLabel('Комментарий (необязательно)')).toHaveValue('');
  await handoffSheet.getByRole('button', { name: 'Отправить в снабжение', exact: true }).click();
  await expect(handoffSheet).toHaveCount(0);
  // История карточки обновляется сразу после передачи, а не по опросу раз в 15 с.
  await expect(page.getByText('Передана в снабжение', { exact: true })).toBeVisible({ timeout: 5_000 });
  if (mobile) await page.getByRole('link', { name: /^Чат/ }).click();
  const picker = mobile ? 'Снять фото' : 'Прикрепить файлы';
  await page.getByLabel(picker, { exact: true }).setInputFiles({
    name: 'nameplate.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRaoAAAAASUVORK5CYII=', 'base64'),
  });
  await page.getByLabel('Сообщение', { exact: true }).fill('Проверьте маркировку');
  await page.getByRole('button', { name: 'Отправить сообщение', exact: true }).click();
  await expect(page.getByText('Проверьте маркировку', { exact: true }).first()).toBeVisible();

  const buyerContext = await browser.newContext({ viewport: info.project.use.viewport });
  try {
    const buyer = await buyerContext.newPage();
    await login(buyer, 'supplier', 'supplier-e2e-password');
    await expect(buyer.getByRole('heading', { name: 'Снабжение', exact: true })).toBeVisible();
    await expect(buyer.getByRole('link', { name: 'Заявки', exact: true })).toHaveCount(0);
    await buyer.getByRole('link', { name: new RegExp(title) }).click();
    // Снабженец: липкая «Взять в работу», затем «Отправить ответ» — ответ не прячется за вторичной кнопкой.
    const buyerPrimary = buyer.getByRole('group', { name: 'Основное действие' });
    await expect(buyerPrimary).toBeInViewport();
    await buyerPrimary.getByRole('button', { name: 'Взять в работу' }).click();
    await expect(buyerPrimary.getByRole('button', { name: 'Отправить ответ' })).toBeVisible();
    await buyerPrimary.getByRole('button', { name: 'Отправить ответ' }).click();
    const answerSheet = buyer.getByRole('dialog', { name: 'Ответ менеджеру' });
    await answerSheet.getByLabel('Прикрепить файлы', { exact: true }).setInputFiles({
      name: 'answer.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
    await answerSheet.getByLabel('Итоговый ответ', { exact: true }).fill('Ответ по маркировке');
    await answerSheet.getByRole('button', { name: 'Отправить менеджеру' }).click();
    await expect(answerSheet).toHaveCount(0);
    await expect(buyer.getByRole('region', { name: 'Ответ снабжения' })).toContainText('Ответ по маркировке');
    if (!mobile) await expect(buyer.getByRole('heading', { name: 'Переписка с менеджером', exact: true })).toBeVisible();
  } finally {
    await buyerContext.close();
  }

  await page.goto(`/requests?preset=answers&companyId=${companyId}`);
  const answer = page.getByRole('link', { name: new RegExp(title) });
  await expect(answer.getByLabel('Непрочитанные · 1', { exact: true })).toBeVisible();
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
  await expect(page.getByRole('region', { name: 'Ответ снабжения' })).toContainText('Ответ снабжения получен.');
  await expect(page.getByText('Ответ по маркировке', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Скачать answer.pdf', exact: true })).toHaveCount(0);
  if (mobile) {
    await expect(page.getByRole('group', { name: 'Основное действие' }).getByRole('link', { name: 'Открыть ответ' })).toBeInViewport();
    expect((await answerReadState()).unread_count).toBe(1);
    await page.getByRole('link', { name: 'Файлы', exact: true }).click();
  } else {
    await page.getByText('Файлы заявки', { exact: true }).click();
  }
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать nameplate.png', exact: true }).click();
  expect((await downloaded).suggestedFilename()).toBe('nameplate.png');
  if (mobile) {
    const { unread_count, first_unread_message_id } = await answerReadState();
    expect(unread_count).toBe(1);
    expect(first_unread_message_id).not.toBeNull();
    await page.goto(`/requests?request=${id}&tab=chat&message=${first_unread_message_id}&from=crm&companyId=${companyId}`);
    const target = page.locator(`#request-message-${first_unread_message_id}`);
    await expect(target).toContainText('Ответ снабжения получен.');
    await expect(target).toHaveAttribute('aria-current', 'true');
    await expect.poll(async () => (await answerReadState()).unread_count).toBe(0);
    await page.getByRole('link', { name: 'К ближайшим событиям' }).click();
    await expect(page).toHaveURL((url) => url.pathname === '/crm' && url.searchParams.get('companyId') === companyId);
  }
});

// Regression: a supplier can answer with a price alone from the answer sheet.
test('supplier sends a price to the manager without an attachment', async ({ browser, page, request }, info) => {
  test.setTimeout(60_000);
  const title = `Цена без файла ${info.project.name}`;
  const session = await request.post('/api/auth/login', {
    data: { username: 'operator', password: 'operator-e2e-password' },
  });
  expect(session.ok()).toBe(true);
  const managerSession = await session.json();
  const { token } = managerSession;
  const headers = { Authorization: `Bearer ${token}`, 'X-Company-Id': companyId };
  const created = await request.post('/api/requests', {
    headers,
    data: { title, contact_name: 'Тестовый контакт', contact_phone: '555-0101', operation_key: `price-${info.project.name}` },
  });
  expect(created.ok()).toBe(true);
  const { request: { id } } = await created.json();
  const handedOff = await request.post(`/api/requests/${id}/handoff`, {
    headers, form: { operation_key: `handoff-price-${id}`, body: '' },
  });
  expect(handedOff.ok()).toBe(true);

  await login(page, 'supplier', 'supplier-e2e-password');
  await page.getByRole('link', { name: new RegExp(title) }).click();
  const primary = page.getByRole('group', { name: 'Основное действие' });
  await primary.getByRole('button', { name: 'Взять в работу' }).click();
  await primary.getByRole('button', { name: 'Отправить ответ' }).click();
  const sheet = page.getByRole('dialog', { name: 'Ответ менеджеру' });
  await sheet.getByLabel('Итоговый ответ', { exact: true }).fill('100₽');
  // The isolated dev server overlay can cover this bottom-sheet button on mobile.
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });

  const sent = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/supply/${id}/answer`
      && response.request().method() === 'POST');
  const submit = sheet.getByRole('button', { name: 'Отправить менеджеру' });
  if (info.project.use.hasTouch) await submit.tap();
  else await submit.click();
  const response = await sent;
  expect(response.ok(), await response.text()).toBe(true);
  await expect(sheet).toHaveCount(0);

  const manager = await browser.newContext(info.project.use);
  try {
    const managerPage = await manager.newPage();
    await managerPage.addInitScript((session) => {
      localStorage.setItem('sm-techno-auth-session', JSON.stringify(session));
    }, managerSession);
    await managerPage.goto(`/requests?request=${id}&companyId=${companyId}`);
    await expect(managerPage.getByRole('region', { name: 'Ответ снабжения' })).toContainText('Ответ снабжения получен.');
    await expect(managerPage.getByText('100₽', { exact: true })).toHaveCount(0);
  } finally {
    await manager.close();
  }
});
