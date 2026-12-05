import { expect, test, type Page } from '@playwright/test';

// Связь «карточка клиента → новая заявка → возврат в карточку → заявка в блоке «Заявки»» (СМ ТЕХНО, ?documents=ID).
async function login(page: Page) {
  await page.goto('/');
  await page.getByLabel('Логин').fill('operator');
  await page.getByLabel('Пароль').fill('operator-e2e-password');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByText('E2E Operator', { exact: true }).filter({ visible: true }).first()).toBeVisible();
}

test('создание заявки из карточки клиента возвращает в карточку, заявка видна в блоке', async ({ page, request }, info) => {
  const width = info.project.use.viewport?.width ?? 0;
  const mobile = width < 768;
  const clientName = `Клиент для заявки ${width}`;
  const title = `Подобрать насос ${width}`;
  const session = await (await request.post('/api/auth/login', {
    data: { username: 'operator', password: 'operator-e2e-password' },
  })).json();
  const created = await request.post(`/api/crm/clients?ownerId=${session.user.id}`, {
    headers: { Authorization: `Bearer ${session.token}` },
    data: { documentName: clientName, fullName: clientName, legalType: 'individual', contactPerson: `Контакт ${width}`, phone: '555-0150' },
  });
  expect(created.status(), await created.text()).toBe(201);
  const clientId = (await created.json()).client.id as number;
  const onCard = (url: URL) => url.pathname === '/crm' && url.searchParams.get('documents') === String(clientId);

  async function openCard() {
    await page.goto(`/crm?documents=${clientId}`);
    await expect(page.getByRole('heading', { name: clientName }).first()).toBeVisible();
    if (mobile) await page.getByRole('tab', { name: 'Обзор' }).click();
  }

  await login(page);
  await openCard();
  await page.getByRole('link', { name: 'Новая заявка' }).first().click();
  await expect(page).toHaveURL((url) => url.pathname === '/requests' && url.searchParams.get('client') === String(clientId)
    && url.searchParams.get('new') === '1' && url.searchParams.get('from') === 'client');
  const sheet = page.getByRole('dialog', { name: 'Новая заявка' });
  await expect(sheet.getByText(clientName)).toBeVisible();
  await expect(sheet.getByLabel('Телефон')).toHaveValue('555-0150');
  const box = await sheet.boundingBox();
  const viewport = page.viewportSize()!;
  if (mobile) expect(box!.width).toBeGreaterThanOrEqual(viewport.width - 1);
  else expect(box!.width).toBeLessThan(viewport.width / 2);

  // «Отмена» возвращает в карточку того же клиента.
  // Индикатор Next в dev-режиме перекрывает левый нижний угол шторки, поэтому клик отправляем в сам элемент.
  await sheet.getByRole('button', { name: 'Отмена' }).dispatchEvent('click');
  await expect(page).toHaveURL(onCard);

  await openCard();
  await page.getByRole('link', { name: 'Новая заявка' }).first().click();
  await sheet.getByLabel('Что нужно').fill(title);
  await expect(sheet.getByLabel('Телефон')).toHaveValue('555-0150');
  await sheet.getByRole('button', { name: 'Создать заявку', exact: true }).click();
  await expect(page).toHaveURL(onCard);

  // Возврат открывает карточку сразу на вкладке с блоком «Заявки», без ручного перехода на «Обзор».
  if (mobile) await expect(page.getByRole('tab', { name: 'Обзор' })).toHaveAttribute('aria-selected', 'true');
  const block = page.getByRole('region', { name: /^Заявки/ });
  const entry = block.getByRole('link', { name: new RegExp(title) });
  await expect(entry).toBeVisible();
  await expect(entry.getByText('Не передана')).toBeVisible();

  // Из блока заявка открывается, а «К карточке клиента» возвращает обратно.
  await entry.click();
  await expect(page).toHaveURL((url) => url.pathname === '/requests' && /^\d+$/.test(url.searchParams.get('request') ?? '')
    && url.searchParams.get('from') === 'client' && url.searchParams.get('client') === String(clientId));
  await page.getByRole('link', { name: /К карточке клиента/ }).first().click();
  await expect(page).toHaveURL(onCard);
  await expect(page.getByRole('region', { name: /^Заявки/ }).getByRole('link', { name: new RegExp(title) })).toBeVisible();
});
