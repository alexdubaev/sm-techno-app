import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

const companyId = '00000000000000000000000000000001';

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
}

// Заявка менеджера, переданная в снабжение через API: очередь строится без прохода по экранам менеджера.
async function sentRequest(request: APIRequestContext, title: string) {
  const session = await request.post('/api/auth/login', { data: { username: 'operator', password: 'operator-e2e-password' } });
  const { token } = await session.json();
  const headers = { Authorization: `Bearer ${token}`, 'X-Company-Id': companyId };
  const created = await request.post('/api/requests', {
    headers,
    data: { title, contact_name: 'Контакт очереди', contact_phone: '+7 495 000-11-22', operation_key: title },
  });
  expect(created.ok()).toBe(true);
  const { request: { id, request_number: number } } = await created.json();
  const handoff = await request.post(`/api/requests/${id}/handoff`, { headers, form: { operation_key: `handoff-${id}`, body: '' } });
  expect(handoff.ok()).toBe(true);
  return { id: id as number, number: number as string };
}

test('supplier takes a free request from the queue row and finds it under "Мои"', async ({ page, request }, info) => {
  const width = info.project.use.viewport?.width ?? 1280;
  const mobile = width < 768;
  const title = `Очередь снабжения ${width}`;
  const { id, number } = await sentRequest(request, title);

  await login(page, 'supplier', 'supplier-e2e-password');
  await expect(page.getByRole('heading', { name: 'Снабжение', exact: true })).toBeVisible();
  await expect(page.getByRole('tab', { name: /^Свободные · \d+$/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  await expect(page.getByRole('link', { name: new RegExp(title) }).getByLabel(/Непрочитанные/)).toHaveCount(0);

  await page.getByRole('button', { name: `Взять заявку №${number}`, exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: `Заявка №${number} взята в работу` })).toBeVisible();
  await expect(page).not.toHaveURL(/request=/);
  await expect(page.getByRole('link', { name: new RegExp(title) })).toHaveCount(0);

  await page.getByRole('tab', { name: /^Мои · \d+$/ }).click();
  const row = page.getByRole('link', { name: new RegExp(title) });
  await expect(row).toBeVisible();
  await expect(page).toHaveURL(/queue=mine/);

  await row.click();
  await expect(page).toHaveURL(new RegExp(`request=${id}`));
  const card = page.getByRole('region', { name: 'Карточка заявки' });
  await expect(card.getByRole('link', { name: /\+7 495/ })).toHaveAttribute('href', 'tel:+74950001122');
  if (mobile) {
    await expect(page.getByRole('tab', { name: /^Мои/ })).toBeHidden();
    await page.getByRole('link', { name: 'К списку', exact: true }).click();
    await expect(page).toHaveURL(/queue=mine/);
    await expect(page.getByRole('tab', { name: /^Мои · \d+$/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
  } else {
    await expect(page.getByRole('tab', { name: /^Мои · \d+$/ })).toBeVisible();
    await expect(page.getByRole('link', { name: new RegExp(title) })).toBeVisible();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();

    await page.evaluate(() => {
      const url = new URL(window.location.href);
      url.searchParams.set('queue', 'free');
      window.history.pushState(null, '', url);
    });
    await expect(page.getByRole('tab', { name: /^Свободные · \d+$/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('link', { name: 'К списку', exact: true })).toHaveAttribute('href', /queue=free/);
    await page.goBack();
    await expect(page.getByRole('tab', { name: /^Мои · \d+$/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('link', { name: 'К списку', exact: true })).toHaveAttribute('href', /queue=mine/);
  }
});
