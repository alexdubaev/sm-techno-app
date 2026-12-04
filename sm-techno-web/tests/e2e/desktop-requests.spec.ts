import { expect, test } from '@playwright/test';

test('desktop opens the card with chat and saves authorized stage drops', async ({ page, request }, info) => {
  const width = info.project.use.viewport?.width ?? 0;
  test.skip(width < 768, 'Desktop workflow');
  const stageName = `На проверке ${width}`;
  const ownTitle = `Заявка выбора клиента ${width}`;
  const foreignTitle = `Заявка коллеги ${width}`;
  const firstClient = `Первый клиент ${width}`;
  const firstContact = `Представитель первого клиента ${width}`;
  const secondClient = `Клиент без телефона ${width}`;

  async function login(username: 'admin' | 'operator') {
    const response = await request.post('/api/auth/login', {
      data: { username, password: `${username}-e2e-password` },
    });
    expect(response.ok()).toBe(true);
    return response.json();
  }

  const adminSession = await login('admin');
  const admin = { Authorization: `Bearer ${adminSession.token}` };
  const operatorSession = await login('operator');
  const operator = { Authorization: `Bearer ${operatorSession.token}` };
  const stageResponse = await request.post('/api/requests/stages', { headers: admin, data: { name: stageName } });
  expect(stageResponse.ok()).toBe(true);
  const stage = (await stageResponse.json()).stage;
  const foreignResponse = await request.post('/api/requests', {
    headers: admin,
    data: { title: foreignTitle, contact_name: 'Коллега', operation_key: `desktop-foreign-${width}` },
  });
  expect(foreignResponse.ok()).toBe(true);
  const foreign = (await foreignResponse.json()).request;

  async function createClient(name: string, extra?: { contactPerson: string; phone: string }, headers = operator, ownerId = operatorSession.user.id) {
    const response = await request.post(`/api/crm/clients?ownerId=${ownerId}`, {
      headers,
      data: { documentName: name, fullName: name, legalType: 'individual', ...extra },
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()).client.id as number;
  }
  const firstClientId = await createClient(firstClient, { contactPerson: firstContact, phone: '555-0130' });
  const contacts = await request.get(`/api/crm/clients/${firstClientId}/contacts`, { headers: operator });
  expect((await contacts.json()).items).toMatchObject([{ isPrimary: true, name: firstContact, phone: '555-0130' }]);
  const secondClientId = await createClient(secondClient);
  const hiddenClient = `Личный клиент другого сотрудника ${width}`;
  const hiddenClientId = await createClient(hiddenClient, {
    contactPerson: 'Личный контакт другого сотрудника', phone: '555-0140',
  }, admin, adminSession.user.id);
  const forbiddenContacts = await request.get(`/api/crm/clients/${hiddenClientId}/contacts`, { headers: operator });
  expect(forbiddenContacts.ok()).toBe(false);
  const bareResponse = await request.post('/api/requests', {
    headers: operator, data: { client_id: firstClientId, operation_key: `desktop-bare-client-${width}` },
  });
  expect(bareResponse.ok()).toBe(true);
  expect((await bareResponse.json()).request).toMatchObject({ contact_name: firstClient, contact_phone: '' });
  await page.addInitScript((session) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(session)), operatorSession);
  await page.goto('/requests');
  const board = page.getByRole('main');
  const navigation = board.getByRole('navigation', { name: 'Разделы CRM' });
  await expect(navigation.getByRole('link', { name: 'Клиенты' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Заявки' })).toHaveAttribute('aria-current', 'page');
  await expect(navigation.getByRole('link', { name: 'Снабжение' })).toHaveCount(0);

  await board.getByRole('button', { name: 'Новая заявка' }).click();
  const form = page.getByRole('dialog', { name: 'Новая заявка' });
  await form.getByLabel('Что нужно').fill(ownTitle);
  async function chooseClient(name: string) {
    await form.getByLabel('Клиент CRM').fill(name);
    await form.getByRole('button', { name: new RegExp(name) }).click();
  }
  await form.getByLabel('Клиент CRM').fill(hiddenClient);
  await form.getByLabel('Клиент CRM').press('Enter');
  await expect(form.getByText('Клиенты не найдены.')).toBeVisible();
  await chooseClient(firstClient);
  await expect(form.getByLabel('Имя контакта')).toHaveValue(firstContact);
  await expect(form.getByLabel('Телефон')).toHaveValue('555-0130');
  await form.getByRole('button', { name: 'Сбросить выбор' }).click();
  await expect(form.getByLabel('Имя контакта')).toHaveValue('');
  await expect(form.getByLabel('Телефон')).toHaveValue('');
  await chooseClient(secondClient);
  await expect(form.getByLabel('Имя контакта')).toHaveValue(secondClient);
  await form.getByLabel('Имя контакта').clear();
  const creating = page.waitForResponse((response) =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/requests');
  await form.getByRole('button', { name: 'Создать заявку' }).click();
  const created = await creating;
  expect(created.ok()).toBe(true);
  const own = (await created.json()).request;
  expect(own).toMatchObject({ client_id: secondClientId, contact_name: secondClient, contact_phone: '' });
  const handoffText = 'Уточните наличие фильтра гидравлики';
  const sent = await request.post(`/api/requests/${own.id}/handoff`, {
    headers: operator,
    form: { operation_key: `desktop-handoff-${width}`, body: handoffText, due_at: '2099-12-03T08:15:00Z' },
  });
  expect(sent.ok()).toBe(true);
  await expect(page).toHaveURL(new RegExp(`request=${own.id}(?:&|$)`));
  await page.reload();
  const card = board.getByRole('region', { name: 'Карточка заявки' });
  await expect(card.getByText(secondClient, { exact: true }).first()).toBeInViewport();
  await expect(card.locator('a[href^="tel:"]')).toHaveCount(0);
  await expect(board.getByRole('heading', { name: 'Переписка со снабжением', exact: true })).toBeInViewport();
  await expect(card).toContainText('Участники');
  await expect(board.getByText(handoffText, { exact: true }).last()).toBeInViewport();
  await page.screenshot({ path: info.outputPath('desktop-request.png') });

  // У менеджера по умолчанию «Мои»; заявку коллеги показывает «Все», выбор живёт в URL.
  await board.getByRole('button', { name: 'Все', exact: true }).click();
  await expect(page).toHaveURL(/mine=0/);
  const listing = board.getByRole('complementary', { name: 'Список заявок' });
  const ownLink = listing.getByRole('link', { name: new RegExp(ownTitle) });
  const foreignLink = listing.getByRole('link', { name: new RegExp(foreignTitle) });
  const target = board.getByRole('region', { name: 'Этапы заявок' }).getByText(stageName, { exact: true });
  await expect(ownLink).toHaveAttribute('draggable', 'true');
  await ownLink.dragTo(target);
  await expect(board.getByRole('status').filter({ hasText: 'перемещена в этап' })).toContainText(stageName);
  await page.reload();
  await expect(ownLink).toContainText(stageName);
  await board.getByRole('button', { name: 'Действия с заявкой' }).click();
  const actions = page.getByRole('dialog', { name: 'Действия с заявкой' });
  await expect(actions.getByRole('button', { name: 'Переместить' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toHaveCount(0);

  await expect(foreignLink).toHaveAttribute('draggable', 'false');
  await foreignLink.dragTo(target);
  await foreignLink.click();
  await expect(board.getByRole('heading', { name: foreignTitle, exact: true })).toBeVisible();
  // Чужую заявку менеджер не перемещает: в меню действий нет «Переместить» (или меню нет вовсе).
  const foreignMenu = board.getByRole('button', { name: 'Действия с заявкой' });
  if (await foreignMenu.count()) {
    await foreignMenu.click();
    await expect(page.getByRole('dialog', { name: 'Действия с заявкой' }).getByRole('button', { name: 'Переместить' })).toHaveCount(0);
    await page.keyboard.press('Escape');
  }
  const rejected = await request.patch(`/api/requests/${foreign.id}/stage`, {
    headers: operator, data: { stage_id: stage.id },
  });
  expect(rejected.status()).toBe(403);
  const unchanged = await request.get(`/api/requests/${foreign.id}`, { headers: operator });
  expect((await unchanged.json()).request.stage_id).toBe(foreign.stage_id);

  await board.getByRole('link', { name: 'К доске заявок', exact: true }).click();
  const kanban = board.getByRole('region', { name: 'Доска заявок', exact: true });
  await expect(kanban).toBeVisible();
  const emptyStageName = `Назначение ${width}`;
  const emptyStageResponse = await request.post('/api/requests/stages', { headers: admin, data: { name: emptyStageName } });
  expect(emptyStageResponse.ok()).toBe(true);
  const emptyStage = (await emptyStageResponse.json()).stage;
  await page.reload();
  const source = kanban.getByRole('region', { name: stageName, exact: true });
  const destination = kanban.getByRole('region', { name: emptyStageName, exact: true });
  await expect(source.getByLabel('Заявок: 1', { exact: true })).toBeVisible();
  await expect(destination.getByLabel('Заявок: 0', { exact: true })).toBeVisible();
  const kanbanCard = source.getByRole('link', { name: new RegExp(ownTitle) });
  await kanbanCard.dragTo(destination.getByText('Нет заявок', { exact: true }));
  await expect(destination.getByRole('link', { name: new RegExp(ownTitle) })).toBeVisible();
  await expect(source.getByLabel('Заявок: 0', { exact: true })).toBeVisible();
  await expect(destination.getByLabel('Заявок: 1', { exact: true })).toBeVisible();
  const moved = await request.get(`/api/requests/${own.id}`, { headers: operator });
  expect((await moved.json()).request.stage_id).toBe(emptyStage.id);
  await page.reload();
  await destination.getByRole('link', { name: new RegExp(ownTitle) }).click();
  await expect(kanban).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(board.getByRole('heading', { name: 'Переписка со снабжением', exact: true })).toBeVisible();
  await board.getByRole('link', { name: 'К доске заявок', exact: true }).click();
  await expect(destination.getByRole('link', { name: new RegExp(ownTitle) })).toBeVisible();
  await board.getByRole('searchbox', { name: 'Поиск заявок', exact: true }).fill(ownTitle);
  await expect(page).toHaveURL(/q=/);
  await expect(kanban.getByRole('link', { name: new RegExp(foreignTitle) })).toHaveCount(0);
  await expect(destination.getByLabel('Заявок: 1', { exact: true })).toBeVisible();
});
