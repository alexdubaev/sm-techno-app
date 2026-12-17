import { expect, test } from '@playwright/test';

test('admin reviews a mail draft inside the numbered request before handoff', async ({ request, page }, testInfo) => {
  const width = testInfo.project.use.viewport?.width;
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const session = await (await request.post('/api/auth/login', {
    data: { username: 'admin', password: 'admin-e2e-password' },
  })).json();
  const response = await request.post('/api/requests', {
    headers: { Authorization: 'Bearer ' + session.token },
    data: { title: 'Из почты · Запрос цены', contact_name: 'purchase@example.org',
      contact_phone: '+70001234567', operation_key: 'mail-review-' + width },
  });
  expect(response.ok()).toBeTruthy();
  const card = (await response.json()).request;
  const url = '/api/requests/' + card.id;
  const draft = {
    id: 'mail-review', version: 1, status: 'review', requestId: card.id, newClient: true,
    client: { id: 21, name: 'purchase@example.org' }, clientCandidates: [], requisites: {}, reviewFields: [],
    original: { from: 'purchase@example.org', subject: 'Запрос цены', receivedAt: '2026-12-17T10:00:00Z',
      body: 'Предложите гидронасос для экскаватора' },
    attachments: [], sources: [], items: [{ id: 'row1', name: 'Гидронасос', article: 'AB-123', quantity: '2' }],
  };
  // Only the mail integration is simulated. The account, request and navigation use the isolated stack.
  const headers = { Authorization: 'Bearer ' + session.token };
  const detail = await (await request.get(url, { headers })).json();
  const thread = await (await request.get(url + '/messages', { headers })).json();
  await page.route('**' + url, (route) => route.fulfill({
    json: { ...detail, request: { ...detail.request, mail_draft: { id: draft.id, status: draft.status } } },
  }));
  await page.route('**' + url + '/messages*', (route) => route.fulfill({ json: { ...thread, can_handoff: false } }));
  let handoffs = 0;
  await page.route('**/api/incoming-mail/drafts/mail-review', async (route) => {
    if (route.request().method() === 'PATCH') {
      draft.items = route.request().postDataJSON().items;
      draft.version++;
    }
    await route.fulfill({ json: draft });
  });
  await page.route('**/api/incoming-mail/drafts/mail-review/handoff', async (route) => {
    handoffs++;
    expect(route.request().postDataJSON()).toEqual({ version: 2, confirmed: true, clientId: 21 });
    draft.status = 'sent';
    await route.fulfill({ json: draft });
  });
  await page.addInitScript((data) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(data)), session);
  await page.goto('/requests?request=' + card.id);
  await expect(page).toHaveURL(/requests\?request=/);
  await expect(page.getByText('Предложите гидронасос для экскаватора')).toBeVisible();
  await expect(page.locator('a[href="tel:+70001234567"]').filter({ visible: true }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Исправить', exact: true }).click();
  const qty = page.getByLabel('Количество', { exact: true });
  await qty.fill('4');
  if (width && width < 768) expect(await qty.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await page.getByRole('button', { name: 'Сохранить исправления' }).click();
  await expect(page.getByRole('list', { name: 'Позиции черновика' }).getByText('4', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByText('Почтовый черновик и оригинал письма').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: testInfo.outputPath('mail-request.png') });
  await page.getByRole('button', { name: 'Отправить в снабжение' }).click();
  expect(handoffs).toBe(0);
  await page.getByRole('button', { name: 'Подтвердить передачу' }).click();
  await expect.poll(() => handoffs).toBe(1);
  const summary = page.getByText('Почтовый черновик и оригинал письма');
  await expect(summary.locator('..')).not.toHaveAttribute('open', '');
  await summary.click();
  await expect(page.getByText('Передан в снабжение', { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
