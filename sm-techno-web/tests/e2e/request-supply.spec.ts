import { expect, test, type Page } from '@playwright/test';

const companyId = '00000000000000000000000000000001';

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
}

test('operator sends a photo and downloads the answer in the same request', async ({ browser, page, request }, info) => {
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
  const picker = info.project.use.viewport?.width === 390 ? 'Снять фото' : 'Прикрепить файлы';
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
    await expect(buyer.getByText('Ответ по маркировке')).toBeVisible();
  } finally {
    await buyerContext.close();
  }

  await page.goto(`/requests?companyId=${companyId}`);
  await page.getByLabel('Подборка').selectOption('answers');
  const answer = page.getByRole('link', { name: new RegExp(title) });
  await expect(answer.getByText('Непрочитанные · 1')).toBeVisible();
  await answer.click();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'answer.pdf · Скачать' }).click();
  expect((await downloaded).suggestedFilename()).toBe('answer.pdf');
});
