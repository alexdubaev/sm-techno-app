import { expect, test } from '@playwright/test';

test('manager creates, moves and archives a request from the board', async ({ page, request }, testInfo) => {
  const width = testInfo.project.use.viewport?.width;
  const mobile = width !== undefined && width < 768;
  const stageName = `Уточнение ${width}`;
  const contactName = `Заявка ${width}`;
  const admin = await request.post('/api/auth/login', {
    data: { username: 'admin', password: 'admin-e2e-password' },
  });
  expect(admin.ok()).toBe(true);
  const { token } = await admin.json();
  const stage = await request.post('/api/requests/stages', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: stageName },
  });
  expect(stage.ok()).toBe(true);

  await page.goto('/');
  await page.getByLabel('Логин').fill('operator');
  await page.getByLabel('Пароль').fill('operator-e2e-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByText('E2E Operator', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await page.goto('/requests');
  const board = page.getByRole('main');
  await expect(board.getByRole('heading', { name: 'Заявки', exact: true })).toBeVisible();
  await board.getByRole('button', { name: 'Новая заявка' }).click();
  await board.getByLabel('Имя контакта').fill(contactName);
  await board.getByRole('button', { name: 'Создать заявку' }).click();
  await expect(board.getByRole('heading', { name: contactName })).toBeVisible();
  if (mobile) {
    await expect(board.getByRole('link', { name: 'Карточка' })).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.screenshot({ path: testInfo.outputPath('mobile-request.png') });
  }
  await board.getByRole('button', { name: 'Переместить' }).click();
  await board.getByLabel('Новый этап').selectOption({ label: stageName });
  await board.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(board.getByText('Новые → ' + stageName, { exact: false })).toBeVisible();
  if (mobile) {
    await board.getByRole('link', { name: 'К доске заявок' }).click();
    const next = board.getByRole('button', { name: 'Следующий этап' });
    const moved = board.getByRole('link', { name: new RegExp(contactName) });
    await expect(next).toBeEnabled();
    while (await next.isEnabled() && !(await moved.isVisible())) {
      await next.click();
    }
    await expect(moved).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('mobile-board.png') });
    await moved.click();
    await expect(board.getByRole('link', { name: 'Карточка' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: 'Основная навигация' })).toBeHidden();
    await board.getByRole('link', { name: 'К доске заявок' }).click();
    await expect(moved).toBeVisible();
    await moved.click();
  }
  await board.getByRole('button', { name: 'В архив', exact: true }).click();
  await board.getByLabel('Причина архивации').fill('Обращение обработано');
  await board.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(board.getByRole('button', { name: 'Переместить' })).toHaveCount(0);
  await board.getByRole('link', { name: 'К доске заявок' }).click();
  await board.getByLabel('Подборка').selectOption('archived');
  await expect(board.getByRole('link', { name: new RegExp(contactName) })).toBeVisible();
});
