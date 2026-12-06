import { expect, test } from '@playwright/test';

const companyId = '00000000000000000000000000000001';
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRaoAAAAASUVORK5CYII=', 'base64');

test('opens a message older than the latest page and downloads its protected attachment', async ({ browser, page, request }, info) => {
  test.setTimeout(60_000);
  const title = `Длинная переписка ${info.project.name}`;
  async function login(username: string) {
    const response = await request.post('/api/auth/login', {
      data: { username, password: `${username}-e2e-password` },
    });
    expect(response.ok()).toBe(true);
    const { token } = await response.json();
    return { Authorization: `Bearer ${token}`, 'X-Company-Id': companyId };
  }
  const operator = await login('operator');
  const supplier = await login('supplier');
  const created = await request.post('/api/requests', {
    headers: operator,
    data: { title, contact_name: 'Тестовый контакт', contact_phone: '555-0199', operation_key: title },
  });
  expect(created.ok()).toBe(true);
  const { request: { id } } = await created.json();
  const base = `/api/requests/${id}`;
  const handoff = await request.post(`${base}/handoff`, {
    headers: operator,
    multipart: { operation_key: 'handoff-long', body: 'Сверьте маркировку', files: {
      name: 'marking.png', mimeType: 'image/png',
      buffer: pixel,
    } },
  });
  expect(handoff.ok()).toBe(true);
  const queueEntry = `/api/supply/${id}`;
  expect((await request.post(`${queueEntry}/claim`, { headers: supplier })).ok()).toBe(true);
  expect((await request.post(`${queueEntry}/answer`, {
    headers: supplier,
    multipart: { operation_key: 'answer-long', body: 'Маркировка подтверждена' },
  })).ok()).toBe(true);
  const answerMessages: number[] = [];
  for (let index = 0; index < 52; index++) {
    const message = await request.post(`${queueEntry}/messages`, {
      headers: supplier,
      multipart: {
        operation_key: `message-${index}`, body: `Проверка маркировки ${index}`,
        ...(index === 51 ? { files: { name: 'recent.png', mimeType: 'image/png', buffer: pixel } } : {}),
      },
    });
    expect(message.ok()).toBe(true);
    answerMessages.push((await message.json()).message_id);
  }
  const lastPage = await request.get(`${base}/messages`, { headers: operator });
  expect(lastPage.ok()).toBe(true);
  const { before } = await lastPage.json();
  expect(before).toBeTruthy();
  const previous = await request.get(`${base}/messages?before=${before}`, { headers: operator });
  expect(previous.ok()).toBe(true);
  const { messages } = await previous.json();
  const first = messages.find((message: { id: number }) => message.id === answerMessages[0]);
  expect(first).toBeDefined();
  expect(first.body).toBe('Внутреннее сообщение.');

  await page.goto('/');
  await page.getByLabel('Логин').fill('operator');
  await page.getByLabel('Пароль').fill('operator-e2e-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByText('E2E Operator', { exact: true }).filter({ visible: true }).first()).toBeVisible();

  const detail = `/requests?request=${id}&companyId=${companyId}`;
  const mobile = (info.project.use.viewport?.width ?? 1280) < 768;
  async function unreadCount() {
    const response = await request.get('/api/requests', { headers: operator });
    expect(response.ok()).toBe(true);
    const { requests } = await response.json();
    return requests.find((entry: { id: number }) => entry.id === id).unread_count;
  }

  if (mobile) {
    await page.goto(`${detail}&tab=files`);
    const photo = page.getByRole('button', { name: 'Открыть фото marking.png' });
    await photo.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('img', { name: 'marking.png' })).toBeVisible();
    await expect.poll(() => dialog.getByRole('img', { name: 'marking.png' }).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    await dialog.getByRole('button', { name: 'Закрыть фото' }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Скачать marking.png' }).click();
    expect((await download).suggestedFilename()).toBe('marking.png');
    expect(await unreadCount()).toBe(53);
    // Непрочитанный ответ снабжения: основная кнопка «Открыть ответ» ведёт к нему в чат.
    const opener = page.getByRole('group', { name: 'Основное действие' }).getByRole('link', { name: 'Открыть ответ' });
    await expect(opener).toHaveAttribute('href', /tab=chat&message=answer/);
  }
  await page.goto(`${detail}&tab=chat&message=${first.id}`);
  if (!mobile) await expect(page.getByRole('heading', { name: 'Переписка со снабжением', exact: true })).toBeVisible();
  const target = page.locator(`#request-message-${first.id}`);
  await expect(target).toContainText('Внутреннее сообщение.');
  await expect(target).toHaveAttribute('aria-current', 'true');
  await expect(target).toBeInViewport();
  await expect.poll(unreadCount).toBe(51);
  if (mobile) {
    // Ответ прочитан, вопросы снабжения — нет: «Ответить снабжению (N)» ведёт к первому непрочитанному.
    const listed = await request.get('/api/requests', { headers: operator });
    const { first_unread_message_id: firstUnread } = (await listed.json()).requests.find((entry: { id: number }) => entry.id === id);
    await page.goto(`${detail}&tab=card`);
    const reply = page.getByRole('group', { name: 'Основное действие' }).getByRole('link', { name: 'Ответить снабжению (51)' });
    await expect(reply).toBeInViewport();
    await expect(reply).toHaveAttribute('href', new RegExp(`message=${firstUnread}(&|$)`));
  }
  await page.goto(`${detail}&tab=chat&message=answer`);
  const answer = page.locator('li[aria-current="true"]').filter({ hasText: 'Ответ снабжения получен.' });
  await expect(answer).toBeInViewport();
  await expect.poll(unreadCount).toBe(51);
  const latest = page.locator('#request-message-' + answerMessages.at(-1));
  await expect(latest).not.toBeInViewport();
  await answer.hover();
  await page.mouse.wheel(0, 100000);
  await latest.scrollIntoViewIfNeeded();
  await expect(latest).toBeInViewport({ ratio: 0.5 });
  await expect.poll(unreadCount).toBe(0);

  if (mobile) {
    const header = page.locator('[data-mobile-request-header]');
    await expect(header).toHaveAttribute('data-collapsed', 'true');
    await expect(header.getByRole('navigation', { name: 'Разделы заявки' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Сообщение', exact: true })).toBeInViewport();
    await page.mouse.wheel(0, -100000);
    await expect(header).not.toHaveAttribute('data-collapsed');

    const admin = await login('admin');
    const username = 'observer-chat-history';
    const password = 'observer-chat-e2e-password';
    const observer = await request.post('/api/users', {
      headers: admin, data: { username, fullName: 'Наблюдатель переписки', role: 'observer', password },
    });
    expect(observer.ok()).toBe(true);
    const { user } = await observer.json();
    expect((await request.put(`/api/companies/${companyId}/members/${user.id}`, {
      headers: admin, data: { role: 'observer', username },
    })).ok()).toBe(true);
    const context = await browser.newContext({ viewport: info.project.use.viewport });
    try {
      const observerPage = await context.newPage();
      await observerPage.goto('/');
      await observerPage.getByLabel('Логин').fill(username);
      await observerPage.getByLabel('Пароль').fill(password);
      await observerPage.getByRole('button', { name: 'Войти', exact: true }).click();
      await expect(observerPage.getByText('Наблюдатель переписки', { exact: true }).filter({ visible: true }).first()).toBeVisible();
      await observerPage.goto(`${detail}&tab=card`);
      const requestTabs = observerPage.getByRole('navigation', { name: 'Разделы заявки', exact: true });
      await expect(requestTabs.getByLabel('Непрочитанные · 54', { exact: true })).toBeVisible();
      let readRequests = 0;
      observerPage.on('request', (pending) => {
        if (pending.method() === 'POST' && pending.url().includes(`${base}/messages/read`)) readRequests++;
      });
      await observerPage.goto(`${detail}&tab=chat&message=unread`);
      const oldest = observerPage.locator('li[aria-current="true"]').filter({ hasText: 'Сверьте маркировку' });
      await expect(oldest).toBeInViewport();
      await expect(requestTabs.getByLabel('Непрочитанные · 53', { exact: true })).toBeVisible();
      expect(readRequests).toBe(0);
    } finally {
      await context.close();
    }

    expect((await request.post(`${base}/messages`, {
      headers: operator,
      multipart: { operation_key: 'manager-recent', files: {
        name: 'manager.png', mimeType: 'image/png', buffer: pixel,
      } },
    })).ok()).toBe(true);
    let denyOlderPage!: () => void;
    const denied = new Promise<void>((resolve) => { denyOlderPage = resolve; });
    await page.route((url) => url.pathname === `${base}/messages` && url.searchParams.has('before'), async (route) => {
      await denied;
      await route.fulfill({ status: 403, json: { detail: 'Доступ к заявке отозван.' } });
    });
    await page.goto(`${detail}&tab=files`);
    await expect(page.getByRole('button', { name: 'Открыть фото recent.png' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Открыть фото manager.png' }).click();
    const preview = page.getByRole('dialog');
    await expect(preview.getByRole('img', { name: 'manager.png' })).toBeVisible();
    denyOlderPage();
    await expect(page.getByRole('alert').filter({ hasText: /недоступна|отозван/ }).first()).toBeVisible();
    await expect(preview).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Открыть фото manager.png' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Разделы заявки' })).toHaveCount(0);
  }
});
