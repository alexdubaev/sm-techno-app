import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

async function loginApi(request: APIRequestContext, username: 'admin' | 'operator') {
  const response = await request.post('/api/auth/login', {
    data: { username, password: `${username}-e2e-password` },
  });
  expect(response.ok()).toBe(true);
  return response.json();
}

async function loginOperator(page: Page) {
  await page.goto('/');
  await page.getByLabel('Логин').fill('operator');
  await page.getByLabel('Пароль').fill('operator-e2e-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByText('E2E Operator', { exact: true }).filter({ visible: true }).first()).toBeVisible();
}

test('manager creates, moves and archives a request from the board', async ({ page, request }, testInfo) => {
  const width = testInfo.project.use.viewport?.width;
  const mobile = width !== undefined && width < 768;
  const stageName = `Уточнение ${width}`;
  const contactName = `Заявка ${width}`;
  const { token } = await loginApi(request, 'admin');
  const stage = await request.post('/api/requests/stages', {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: stageName },
  });
  expect(stage.ok()).toBe(true);

  await loginOperator(page);
  await page.goto('/requests');
  const board = page.getByRole('main');
  await expect(board.getByRole('heading', { name: 'Заявки', exact: true })).toHaveCount(1);
  await board.getByRole('button', { name: 'Новая заявка' }).click();
  const sheet = page.getByRole('dialog', { name: 'Новая заявка' });
  await sheet.getByLabel('Имя контакта').fill(contactName);
  await sheet.getByRole('button', { name: 'Создать заявку' }).click();
  await expect(board.getByRole('heading', { name: contactName })).toBeVisible();
  await expect(board.getByText(/№CMT-\d{4,}/).filter({ visible: true }).first()).toBeVisible();
  if (mobile) {
    await expect(board.getByRole('link', { name: 'Карточка' })).toHaveCSS('color', 'rgb(255, 255, 255)');
    await page.screenshot({ path: testInfo.outputPath('mobile-request.png') });
  }
  await board.getByRole('button', { name: 'Действия с заявкой' }).click();
  await page.getByRole('dialog', { name: 'Действия с заявкой' }).getByRole('button', { name: 'Переместить' }).click();
  await page.getByRole('dialog', { name: 'Переместить заявку' }).getByRole('button', { name: stageName }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(board.getByText('Новые → ' + stageName, { exact: false })).toBeVisible();
  const moved = board.getByRole('link', { name: new RegExp(contactName) });
  if (mobile) {
    await board.getByRole('link', { name: 'К доске заявок' }).click();
    // Единый список по срочности показывает заявки всех этапов сразу.
    await expect(board.getByRole('list', { name: 'Заявки по срочности' }).getByRole('link', { name: new RegExp(contactName) })).toBeVisible();
    await board.getByRole('button', { name: /^Фильтры/ }).click();
    const filters = page.getByRole('dialog', { name: 'Фильтры' });
    await filters.getByRole('button', { name: 'Доска' }).click();
    await filters.getByRole('button', { name: /^Показать/ }).click();
    const tabs = board.getByRole('navigation', { name: 'Этапы заявок' });
    await tabs.getByRole('button', { name: new RegExp(`^${stageName}`) }).click();
    await expect(page).toHaveURL(/layout=board/);
    await expect(moved).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath('mobile-board.png') });
    await moved.click();
    await expect(board.getByRole('link', { name: 'Карточка' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('navigation', { name: 'Основная навигация' })).toBeHidden();
    await board.getByRole('link', { name: 'К доске заявок' }).click();
    // «Назад» возвращает к той же доске и этапу.
    await expect(tabs.getByRole('button', { name: new RegExp(`^${stageName}`) })).toHaveAttribute('aria-pressed', 'true');
    await expect(moved).toBeVisible();
    await moved.click();
  }
  await board.getByRole('button', { name: 'Действия с заявкой' }).click();
  await page.getByRole('dialog', { name: 'Действия с заявкой' }).getByRole('button', { name: 'В архив', exact: true }).click();
  const archive = page.getByRole('dialog', { name: 'Архивировать заявку' });
  await archive.getByLabel('Причина архивации').fill('Обращение обработано');
  await archive.getByRole('button', { name: 'В архив', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(board.getByText('В архиве', { exact: true }).first()).toBeVisible();
  await board.getByRole('link', { name: 'К доске заявок' }).click();
  if (mobile) {
    await board.getByRole('button', { name: /^Фильтры/ }).click();
    const filters = page.getByRole('dialog', { name: 'Фильтры' });
    await filters.getByRole('button', { name: /^Архив/ }).click();
    await filters.getByRole('button', { name: /^Показать/ }).click();
  } else {
    await board.getByRole('group', { name: 'Подборки' }).getByRole('button', { name: /^Архив/ }).click();
  }
  await expect(page).toHaveURL(/preset=archived/);
  await expect(moved).toBeVisible();
  await page.reload();
  await expect(moved).toBeVisible();
});

test('start screen shows requests first: phone list and desktop board', async ({ page, request }, testInfo) => {
  const width = testInfo.project.use.viewport?.width ?? 0;
  test.skip(width > 1300, 'Phone and 1440 desktop are measured once');
  const mobile = width < 768;
  const operator = await loginApi(request, 'operator');
  const headers = { Authorization: `Bearer ${operator.token}` };
  for (let index = 0; index < 8; index += 1) {
    const created = await request.post('/api/requests', {
      headers, data: { title: `Стартовая заявка ${width}-${index}`, contact_name: 'Контакт', operation_key: `start-${width}-${index}` },
    });
    expect(created.ok()).toBe(true);
  }
  await page.addInitScript((session) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(session)), operator);
  if (!mobile) await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/requests');
  const board = page.getByRole('main');

  if (mobile) {
    const list = board.getByRole('list', { name: 'Заявки по срочности' });
    const items = list.getByRole('listitem');
    await expect(items.first()).toBeVisible();
    await expect(board.getByRole('button', { name: 'Мои' })).toHaveAttribute('aria-pressed', 'true');
    await expect(board.getByText('Оповещения в Telegram')).toHaveCount(0);
    await expect(board.getByText('Настроить этапы')).toHaveCount(0);
    await expect(board.getByRole('button', { name: 'Найти' })).toHaveCount(0);
    const first = await items.first().boundingBox();
    expect(first?.y ?? Infinity).toBeLessThanOrEqual(220);
    const dock = await page.locator('.app-shell-dock').boundingBox();
    const fullyVisible = await items.evaluateAll((nodes, bottom) => nodes.filter((node) => {
      const box = node.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= bottom;
    }).length, dock?.y ?? 844);
    expect(fullyVisible).toBeGreaterThanOrEqual(4);
    await expect(board.getByRole('button', { name: 'Новая заявка' })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('requests-start-390.png') });

    const header = page.getByTestId('mobile-shell-header');
    await items.first().hover();
    await page.mouse.wheel(0, 600);
    await expect(header).toHaveAttribute('data-collapsed', 'true');
    await expect(header).not.toBeInViewport();
    await page.mouse.wheel(0, -300);
    await expect(header).not.toHaveAttribute('data-collapsed', 'true');
    await expect(header).toBeInViewport();
  } else {
    const kanban = board.getByRole('region', { name: 'Доска заявок', exact: true });
    const card = kanban.getByRole('link', { name: new RegExp(`Стартовая заявка ${width}-`) }).first();
    await expect(card).toBeVisible();
    await expect(card.locator('[data-status]')).toHaveText('Не передана');
    const column = await kanban.getByRole('region').first().boundingBox();
    expect(column?.y ?? Infinity).toBeLessThanOrEqual(200);
    await page.screenshot({ path: testInfo.outputPath('requests-start-1440.png') });
  }

  // Фильтры живут в URL и переживают перезагрузку.
  await board.getByRole('button', { name: 'Все' }).click();
  await board.getByRole('searchbox', { name: 'Поиск заявок' }).fill(`Стартовая заявка ${width}-3`);
  await expect(page).toHaveURL(/mine=0/);
  await expect(page).toHaveURL(/q=/);
  await page.reload();
  await expect(board.getByRole('searchbox', { name: 'Поиск заявок' })).toHaveValue(`Стартовая заявка ${width}-3`);
  await expect(board.getByRole('button', { name: 'Все' })).toHaveAttribute('aria-pressed', 'true');
  await expect(board.getByRole('link', { name: new RegExp(`Стартовая заявка ${width}-3`) })).toBeVisible();
  await expect(board.getByRole('link', { name: new RegExp(`Стартовая заявка ${width}-2`) })).toHaveCount(0);
});
