import { expect, test, type Locator, type Page } from '@playwright/test';

import type { CrmPrimaryArchiveClient, CrmWorkspaceClient } from '../../lib/types';

const legacyId = '00000000000000000000000000000001';
const sirniceId = '00000000000000000000000000000002';
const localClient = 'ООО Синтетический клиент SIRNICE';
const assignedClient = 'ООО Синтетический закреплённый клиент';
const legacyClient = 'ООО Синтетический клиент СМ ТЕХНО';
const legacyArchivedClient = 'ООО Синтетическая архивная карточка СМ ТЕХНО';
const newClient = 'ООО Синтетическая новая карточка';
const workTabId = 7;

function card(id: number, name: string, linkedCounterpartyId: number | null = null): CrmWorkspaceClient {
  return {
    id, name, documentName: name, fullName: name, version: 1,
    inn: '', kpp: '', city: 'Казань', website: '', contactPerson: 'Тестовый контакт',
    phone: '+70000000001', email: '', notes: '', linkedCounterpartyId,
    syncStatus: linkedCounterpartyId ? 'synced' : 'local', syncError: '',
    createdAt: '', updatedAt: '', assignment: null, workOwners: [],
  };
}

async function installCrmFixture(page: Page, user: { id: number }) {
  const legacy = card(1401, legacyClient, 101);
  const local = card(1501, localClient);
  const assigned = card(1502, assignedClient);
  const clients = [local, assigned];
  const workTab = { id: workTabId, name: 'Обзвон', systemKind: 'work', sortOrder: 0 };
  const manager = { id: 20, name: 'Тестовый менеджер' };
  let archive: CrmPrimaryArchiveClient | null = null;
  const created = new Date().toISOString();
  const legacyArchive = {
    ...card(1402, legacyArchivedClient, 102),
    archivedAt: created, archivedByUserId: user.id, archivedByFullName: 'Administrator', archiveReason: '',
  };

  await page.route(/\/api\/companies$/, (route) => route.fulfill({ json: { isOwner: true, items: [
    { id: legacyId, name: 'СМ ТЕХНО', role: 'admin', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } },
    { id: sirniceId, name: 'SIRNICE', role: 'admin', isLegacy: false, timezone: 'Europe/Moscow', capabilities: { onec: false } },
  ] } }));
  await page.route(/\/api\/users$/, (route) => route.fulfill({ json: { items: [user] } }));
  await page.route(/\/api\/requests$/, (route) => {
    const companyId = route.request().headers()['x-company-id'];
    const pending = { id: 1042, title: 'Фильтр гидравлики', updated_at: created, supply_status: 'claimed' };
    return route.fulfill({ json: {
      can_create: true,
      requests: companyId === legacyId ? [
        { ...pending, unread_count: 1, first_unread_message_id: 17 },
        { ...pending, id: 1038, title: 'Гидронасос', supply_status: 'answered', answer_unread: true },
        { ...pending, id: 1037, title: 'Прочитанный ответ', supply_status: 'answered', answer_unread: false },
        { ...pending, id: 1036, title: 'Коронки ковша', due_at: '2026-12-03T13:00:00Z' },
      ] : [],
    } });
  });
  await page.route(/\/api\/crm\//, (route) => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    const isSirnice = request.headers()['x-company-id'] === sirniceId;
    const active = isSirnice ? clients.filter(({ id }) => id !== archive?.id) : [legacy];
    const respond = (json: object, status = 200) => route.fulfill({ status, json });

    switch (pathname) {
      case '/api/crm/tabs':
        return respond({ items: [isSirnice ? workTab : { ...workTab, name: 'В работе' }] });
      case '/api/crm/clients':
        if (request.method() === 'POST' && isSirnice) {
          expect(request.postDataJSON()).toMatchObject({ documentName: newClient, city: 'Казань' });
          const client = {
            ...card(1503, newClient),
            assignment: { id: 37, tabId: workTabId, tabName: workTab.name, archivedAt: null },
          };
          clients.push(client);
          return respond({ ownerId: user.id, client, assignment: client.assignment }, 201);
        }
        return respond({ ownerId: user.id, orderVersion: 0, items: searchParams.has('tabId')
          ? active.filter(({ assignment }) => assignment?.tabId === Number(searchParams.get('tabId')))
          : active });
      case '/api/crm/primary-archive': {
        const items = isSirnice ? (archive ? [archive] : []) : [legacyArchive];
        return respond({ activeCount: active.length, archivedCount: items.length, items });
      }
      case '/api/crm/queue':
        expect(isSirnice).toBe(true);
        return respond({ managers: [manager], locations: ['Казань'], items: active.map(({ id, name, city }) => ({
          id, name, city, region: '', released: 0, managerId: id === assigned.id ? manager.id : null,
        })) });
      case '/api/crm/sync-status':
        return respond({ status: 'synced', lastSyncAt: created });
      case '/api/crm/sync':
        expect(isSirnice).toBe(false);
        return respond({ status: 'synced', counterparties: 1 });
      case `/api/crm/clients/${local.id}`:
        expect(isSirnice).toBe(true);
        return respond({ client: local });
      case `/api/crm/clients/${local.id}/move`:
        expect(isSirnice).toBe(true);
        expect(request.method()).toBe('POST');
        expect(request.postDataJSON()).toEqual({ tabId: workTabId });
        local.assignment = { id: 38, tabId: workTabId, tabName: workTab.name, archivedAt: null };
        return respond({ assignment: local.assignment });
      case `/api/crm/clients/${local.id}/primary-archive`:
        expect(isSirnice).toBe(true);
        expect(request.method()).toBe('POST');
        archive = { ...local, archivedAt: created, archivedByUserId: user.id, archivedByFullName: 'Administrator',
          archiveReason: request.postDataJSON().reason ?? '' };
        return respond({ ok: true });
      case `/api/crm/clients/${local.id}/primary-restore`:
        expect(isSirnice).toBe(true);
        expect(request.method()).toBe('POST');
        archive = null;
        return respond({ ok: true });
      case `/api/crm/clients/${local.id}/note`:
        return respond({ note: null });
      case `/api/crm/clients/${local.id}/phone-statuses`:
        return respond({ statuses: [] });
      case `/api/crm/clients/${local.id}/deals`:
        return respond({ items: [], offers: [], invoices: [], payments: [] });
      case '/api/crm/home-summary': {
        const day = (offset: number) => new Date(Date.UTC(2026, 11, 5 + offset)).toISOString().slice(0, 10);
        return respond({
          scope: 'company', generated_at: created,
          today: { calls: 0, reminders_done: 0, offers_sent: 0, done: 0, reminders_due: 0, reminders_overdue: 0 },
          week: { calls: 0, calls_by_day: [0, 1, 2, 3, 4, 5, 6].map((offset) => ({ date: day(offset), count: 0 })) },
          clients: { total: 0, stale_30d: 0, never_contacted: 0 },
        });
      }
      case '/api/crm/action-queue':
        return respond({
          items: [], counts: { answer_no_offer: 0, offer_not_sent: 0, contact_due: 0, accepted_no_invoice: 0, contact_due_urgent: 0 },
          stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: created, by_responsible: [],
        });
      case '/api/crm/offer-funnel':
        return respond({
          company_name: '', start: '2026-12-01', end: '2026-12-11', metrics: [],
          coverage: { requests_since: null, request_offer_links_since: null, sent_offers: 0, legacy_first_sent: 0, note: '' },
        });
      case '/api/crm/reminders':
      case '/api/crm/reminders/due':
      case `/api/crm/clients/${local.id}/audit`:
      case `/api/crm/clients/${local.id}/contacts`:
      case `/api/crm/clients/${local.id}/events`:
        return respond({ items: [] });
      default:
        return route.fallback();
    }
  });
}

/** Главная CRM одинакова в обеих компаниях: заголовок дня, четыре плитки, «План дня», воронка и команда. */
async function expectHome(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: /^Сегодня,/ })).toBeVisible();
  const tiles = page.getByRole('list', { name: 'Ключевые показатели' });
  for (const name of ['Просрочено', 'На сегодня', 'Заявки', 'КП в работе']) {
    await expect(tiles.getByRole('link', { name: new RegExp(`^${name}:`) })).toBeVisible();
  }
  const plan = page.getByRole('region', { name: 'План дня' });
  await expect(plan).toBeVisible();
  await expect(page.getByRole('region', { name: /^Воронка КП/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Команда · просрочки' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  return plan;
}

function listSelector(workspace: Locator) {
  return workspace.getByRole('combobox', { name: 'Список клиентов' });
}

async function selectList(workspace: Locator, page: Page, name: string | RegExp) {
  await listSelector(workspace).click();
  await page.getByRole('listbox').getByRole('option', { name }).click();
}

async function layoutEdges(workspace: Locator, clientName: string) {
  const toolbar = workspace.getByRole('heading', { name: 'CRM', exact: true }).locator('xpath=ancestor::header');
  const firstRow = [
    toolbar.getByRole('link', { name: 'Требуют внимания' }),
    listSelector(toolbar),
    toolbar.getByRole('button', { name: /Фильтры и сортировка/ }),
    toolbar.getByRole('button', { name: 'Добавить клиента', exact: true }),
    toolbar.getByLabel('Ещё действия CRM'),
  ];
  const search = toolbar.getByRole('searchbox', { name: 'Поиск клиента' });
  const createTab = toolbar.getByRole('button', { name: '+ Новая вкладка', exact: true });
  const card = workspace.getByRole('article').filter({ hasText: clientName });
  const [panel, ...boxes] = await Promise.all([toolbar, ...firstRow, search, createTab, card].map(async (region) => {
    await expect(region).toBeVisible();
    const bounds = await region.boundingBox();
    if (!bounds) throw new Error('Видимый элемент CRM не имеет границ');
    return bounds;
  }));
  const searchBox = boxes.at(-3)!;
  const createBox = boxes.at(-2)!;
  const cardBox = boxes.at(-1)!;
  for (const box of boxes.slice(0, firstRow.length)) {
    expect(Math.abs(box.y - boxes[0].y)).toBeLessThan(2);
    expect(box.x).toBeGreaterThanOrEqual(panel.x);
    expect(box.x + box.width).toBeLessThanOrEqual(panel.x + panel.width);
  }
  expect(searchBox.y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
  expect(panel.height).toBeLessThanOrEqual(112);
  expect(cardBox.y).toBeGreaterThanOrEqual(panel.y + panel.height);
  expect(Math.abs(searchBox.x - boxes[0].x)).toBeLessThan(2);
  const lastButton = boxes[firstRow.length - 1];
  expect(Math.abs(searchBox.y - createBox.y)).toBeLessThan(2);
  expect(searchBox.x + searchBox.width).toBeLessThanOrEqual(createBox.x);
  expect(Math.abs(createBox.x + createBox.width - lastButton.x - lastButton.width)).toBeLessThan(2);
  return [panel, ...boxes].map(({ x, width }) => ({ x, width }));
}

async function checkSearch(workspace: Locator, clientName: string) {
  const search = workspace.getByRole('searchbox', { name: 'Поиск клиента' });
  await search.fill('несуществующий клиент');
  await expect(workspace.getByText('Клиенты не найдены', { exact: true })).toBeVisible();
  await search.fill(clientName);
  await expect(workspace.getByRole('heading', { name: clientName, exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'Очистить поиск', exact: true }).click();
  await expect(search).toHaveValue('');
}

test('company admins share the mobile CRM and SIRNICE can add, archive and restore a client', async ({ request, page }, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-390', 'mobile CRM journey');
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBeTruthy();
  const session = await login.json();
  await page.addInitScript((auth) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(auth)), session);
  await installCrmFixture(page, session.user);

  let clientDataRequests = 0;
  page.on('request', (request) => {
    if (/\/api\/crm\/(clients|tabs)(?:\?|$)/.test(request.url())) clientDataRequests += 1;
  });
  await page.goto(`/crm?companyId=${legacyId}`);
  const plan = await expectHome(page);
  const events = plan.getByRole('list', { name: 'Дела по срочности' });
  await expect(events.getByRole('link', { name: /Новое сообщение.*1042/ }))
    .toHaveAttribute('href', `/requests?request=1042&tab=chat&message=17&from=crm&companyId=${legacyId}`);
  await expect(events.getByRole('link', { name: /Ответ готов.*1038/ })).toBeVisible();
  await expect(events.getByRole('link', { name: /Просрочено.*Коронки ковша/ })).toHaveAttribute('href', /tab=card/);
  await expect(events.getByRole('link', { name: /Прочитанный ответ/ })).toHaveCount(0);
  await expect(events.getByRole('link')).toHaveCount(3);
  // Просроченная заявка идёт первой, и она же попадает в плитку «Просрочено».
  await expect(events.getByRole('link').first()).toHaveAccessibleName(/Просрочено.*Коронки ковша/);
  await expect(page.getByRole('list', { name: 'Ключевые показатели' }).getByRole('link', { name: /^Просрочено: 1\. 1 заявка/ })).toBeVisible();
  const fab = page.getByRole('link', { name: 'Новая заявка', exact: true });
  await expect(fab).toHaveAttribute('href', `/requests?new=1&from=crm&companyId=${legacyId}`);
  await expect(fab).toBeInViewport();
  const overflow = await events.getByRole('link').evaluateAll((links) => links.map((link) => {
    const panel = link.closest('section')!.getBoundingClientRect();
    return link.getBoundingClientRect().right - panel.right;
  }));
  for (const value of overflow) expect(value).toBeLessThanOrEqual(0);
  const sections = page.getByRole('navigation', { name: 'Разделы CRM' });
  await expect(sections.locator('[aria-current="page"]')).toHaveCount(1);
  await expect(sections.getByRole('link', { name: 'Главная', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(sections.getByRole('link', { name: 'Заявки', exact: true }))
    .toHaveAttribute('href', `/requests?companyId=${legacyId}`);
  await expect(sections.getByRole('link', { name: 'Снабжение', exact: true }))
    .toHaveAttribute('href', `/supply?companyId=${legacyId}`);
  // Полная очередь `queue=all` остаётся прежним экраном с лентой «Требуют внимания» и её фильтрами.
  await page.goto(`/crm?companyId=${legacyId}&queue=all`);
  const attention = page.getByRole('region', { name: 'Требуют внимания' });
  await expect(attention.getByRole('link')).toHaveCount(3);
  await page.getByRole('button', { name: 'Фильтры событий' }).click();
  await page.getByRole('button', { name: 'Сообщения', exact: true }).click();
  await expect(attention.getByRole('link')).toHaveCount(1);
  expect(clientDataRequests).toBe(0);
  await sections.getByRole('link', { name: 'Клиенты', exact: true }).click();
  const workspace = page.locator('[data-mobile-crm-workspace]');
  const selector = listSelector(workspace);
  await expect(selector).toHaveText('Клиенты · Активные');
  await expect(workspace.getByRole('link', { name: 'Требуют внимания' })).toHaveAttribute('href', `/crm?companyId=${legacyId}`);
  await checkSearch(workspace, legacyClient);
  await selectList(workspace, page, 'В работе');
  await selectList(workspace, page, 'Архив');
  await expect(workspace.getByRole('article', { name: legacyArchivedClient })).toBeVisible();
  await selectList(workspace, page, /Клиенты.*Активные 1/);
  const legacyEdges = await layoutEdges(workspace, legacyClient);
  await page.screenshot({ path: testInfo.outputPath('sm-techno-crm.png'), style: 'nextjs-portal { display: none; }' });
  const addButton = workspace.getByRole('button', { name: 'Добавить клиента', exact: true });
  const legacyAddColor = await addButton.evaluate((button) => getComputedStyle(button).backgroundColor);
  await addButton.click();
  const form = page.getByRole('dialog', { name: 'Новый клиент' });
  await expect(form.getByLabel('Наименование компании *')).toBeVisible();
  await form.getByRole('button', { name: 'Закрыть форму' }).click();

  await page.goto(`/crm?companyId=${sirniceId}`);
  const sirnicePlan = await expectHome(page);
  await expect(sirnicePlan.getByText('На сегодня всё сделано')).toBeVisible();
  await sections.getByRole('link', { name: 'Клиенты', exact: true }).click();
  await expect(selector).toHaveText('Клиенты · Активные');
  await checkSearch(workspace, localClient);
  expect(await layoutEdges(workspace, localClient)).toEqual(legacyEdges);
  expect(await addButton.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(legacyAddColor);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath('sirnice-crm.png'), style: 'nextjs-portal { display: none; }' });

  const menu = workspace.getByLabel('Ещё действия CRM');
  await menu.click();
  await expect(workspace.getByRole('button', { name: 'Загрузить клиентов', exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'Распределить клиентов', exact: true })).toBeEnabled();
  await menu.click();

  await addButton.click();
  await form.getByLabel('Наименование компании *').fill(newClient);
  await form.getByLabel('Город', { exact: true }).fill('Казань');
  await form.getByRole('button', { name: 'Добавить клиента', exact: true }).click();
  await expect(selector).toHaveText('В работе');
  await expect(workspace.getByRole('heading', { name: newClient, exact: true })).toBeVisible();
  await selectList(workspace, page, 'Клиенты');
  await expect(workspace.getByRole('button', { name: `Ещё действия: ${newClient}`, exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: `Ещё действия: ${assignedClient}`, exact: true })).toHaveCount(0);

  const filter = workspace.getByRole('button', { name: /Фильтры и сортировка/ });
  await filter.click();
  const filters = page.getByRole('dialog', { name: 'Фильтры и сортировка' });
  await filters.getByRole('combobox', { name: 'Менеджер', exact: true }).selectOption('20');
  await filters.getByRole('button', { name: 'Показать 1 клиента' }).click();
  await expect(workspace.getByRole('heading', { name: assignedClient, exact: true })).toBeVisible();
  await expect(workspace.getByRole('heading', { name: localClient, exact: true })).toHaveCount(0);
  await filter.click();
  await filters.getByRole('button', { name: 'Сбросить фильтры' }).click();
  await filters.getByRole('button', { name: /^Показать/ }).click();

  await workspace.getByRole('button', { name: new RegExp(`^${localClient}`) }).click();
  const details = page.getByRole('dialog', { name: localClient });
  await details.getByRole('button', { name: 'Ещё действия с клиентом' }).click();
  const [moved] = await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname === '/api/crm/clients/1501/move' && response.request().method() === 'POST'),
    details.getByRole('button', { name: 'Добавить во вкладку «В работе»', exact: true }).click(),
  ]);
  expect(moved.ok()).toBe(true);
  await details.getByRole('button', { name: 'Назад к списку клиентов' }).click();
  await expect(workspace.getByText('Клиент добавлен во вкладку «В работе».', { exact: true })).toBeVisible();
  await selectList(workspace, page, 'В работе');
  await expect(workspace.getByRole('heading', { name: localClient, exact: true })).toBeVisible();
  await selectList(workspace, page, 'Клиенты');

  await workspace.getByRole('button', { name: new RegExp(`^${localClient}`) }).click();
  await details.getByRole('button', { name: 'Ещё действия с клиентом' }).click();
  await details.getByRole('button', { name: 'Архивировать', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Подтверждение архивации клиента', exact: true })
    .getByRole('button', { name: 'Подтвердить архивирование' }).click();
  await expect(details).toBeHidden();

  await selectList(workspace, page, 'Архив 1');
  await workspace.getByRole('article', { name: localClient })
    .getByRole('button', { name: 'Открыть архивную карточку' }).click();
  await details.getByRole('button', { name: 'Восстановить', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Подтверждение восстановления' })
    .getByRole('button', { name: 'Подтвердить восстановление' }).click();
  await expect(details).toBeHidden();
  await selector.click();
  const list = page.getByRole('listbox');
  await expect(list.getByRole('option', { name: 'Архив 0', exact: true })).toBeVisible();
  await list.getByRole('option', { name: /Клиенты.*Активные 3/ }).click();
  await expect(workspace.getByRole('heading', { name: localClient, exact: true })).toBeVisible();
});

async function checkManagerFilters(page: Page, mobile: boolean, city: string, managerId: number) {
  const filterButton = page.getByRole('button', { name: /Фильтры и сортировка/ });
  if (mobile) await filterButton.click();
  const scope = mobile ? page.getByRole('dialog', { name: 'Фильтры и сортировка' }) : page;
  const location = scope.getByRole('combobox', { name: 'Город или регион' });
  const assignment = scope.getByRole('combobox', { name: 'Закрепление', exact: true });
  const manager = scope.getByRole('combobox', { name: 'Менеджер', exact: true });
  await location.selectOption({ label: city });
  await manager.selectOption(String(managerId));
  await expect(assignment).toHaveCount(0);
  if (mobile) await scope.getByRole('button', { name: 'Показать 1 клиента', exact: true }).click();
  const displayed = page.locator('[data-mobile-crm-card-id], [data-crm-row-id]').filter({ visible: true });
  await expect(displayed).toHaveCount(1);
  await expect(displayed).toContainText(city);
  if (mobile) {
    await filterButton.click();
    await scope.getByRole('button', { name: 'Сбросить фильтры' }).click();
    await scope.getByRole('button', { name: /^Показать/ }).click();
  } else {
    await manager.selectOption('');
    await location.selectOption('');
  }
}

test('a manager adds, exports and moves their client in either company', async ({ request, page }, testInfo) => {
  const managerLogin = await request.post('/api/auth/login', { data: { username: 'operator', password: 'operator-e2e-password' } });
  expect(managerLogin.ok()).toBe(true);
  const manager = await managerLogin.json();
  const companies = await request.get('/api/companies', { headers: { Authorization: `Bearer ${manager.token}` } });
  expect(companies.ok()).toBe(true);
  const sirnice = (await companies.json()).items.find((company: { name: string }) => company.name === 'SIRNICE');
  expect(sirnice).toBeTruthy();
  await page.addInitScript((auth) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(auth)), manager);
  const mobile = page.viewportSize()!.width < 768;
  const selector = listSelector(page.locator('[data-mobile-crm-workspace]'));

  for (const company of [
    { id: sirnice.id as string, name: 'SIRNICE' },
    { id: legacyId, name: 'СМ ТЕХНО' },
  ]) {
    const local = company.id !== legacyId;
    const clientName = `Рабочие вкладки ${company.name} ${testInfo.project.name}`;
    const tabName = `Поставки ${company.name} ${testInfo.project.name}`;
    const city = `Синтетический город ${company.name} ${testInfo.project.name}`;
    await page.goto(`/crm?view=clients&companyId=${company.id}`);
    await page.getByRole('button', { name: 'Добавить клиента', exact: true }).filter({ visible: true }).first().click();
    const newClientDialog = page.getByRole('dialog', { name: 'Новый клиент', exact: true });
    await newClientDialog.getByLabel('Наименование компании *').fill(clientName);
    await newClientDialog.getByLabel('Город', { exact: true }).fill(city);
    const [created] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/crm/clients') && response.request().method() === 'POST'),
      newClientDialog.getByRole('button', { name: 'Добавить клиента', exact: true }).click(),
    ]);
    expect(created.status()).toBe(201);
    await expect(newClientDialog).toBeHidden();
    await expect(page.getByText('Клиент добавлен во вкладку «В работе».', { exact: true }).filter({ visible: true })).toBeVisible();
    const actions = page.locator(mobile ? 'summary[aria-label="Ещё действия CRM"]' : 'summary').filter({
      ...(mobile ? {} : { hasText: 'Выгрузить Excel' }), visible: true,
    });
    await actions.click();
    await expect(page.getByRole('button', { name: 'Загрузить клиентов', exact: true }).filter({ visible: true })).toBeVisible();
    const [exported] = await Promise.all([
      page.waitForResponse((response) => response.url().includes('/api/crm/export')),
      page.getByRole('button', { name: 'Вся личная вкладка', exact: true }).click(),
    ]);
    expect(exported.status()).toBe(200);
    if (await actions.evaluate((summary) => summary.parentElement instanceof HTMLDetailsElement && summary.parentElement.open)) await actions.click();
    const tabs = page.getByRole('navigation', { name: 'Вкладки CRM' });
    const newTab = page.getByRole('button', { name: '+ Новая вкладка', exact: true });
    const choose = async (label: string) => {
      if (mobile) {
        await selector.click();
        const lists = page.getByRole('listbox');
        await lists.getByRole('option', { name: label, exact: true }).click();
        await expect(lists).toBeHidden();
        await expect(selector).toHaveText(label);
      } else {
        await tabs.getByRole('button', { name: label, exact: true }).click();
      }
    };
    if (!local) {
      if (mobile) {
        await selector.click();
        const lists = page.getByRole('listbox');
        await expect(lists.getByRole('option', { name: /Поставки SIRNICE/ })).toHaveCount(0);
        await lists.getByRole('option', { name: 'Клиенты', exact: true }).click();
      } else {
        await expect(tabs.getByRole('button', { name: /Поставки SIRNICE/ })).toHaveCount(0);
      }
    }
    await newTab.click();
    const editor = page.getByRole('dialog', { name: 'Новая вкладка' });
    await editor.getByLabel('Название').fill(tabName);
    await editor.getByRole('button', { name: 'Сохранить', exact: true }).click();
    await expect(editor).toBeHidden();
    await choose('В работе');
    const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: clientName, exact: true }) });
    const row = page.locator('[data-crm-row-id]').filter({ hasText: clientName, visible: true });
    await expect(mobile ? card : row).toBeVisible();
    await checkManagerFilters(page, mobile, city, manager.user.id);
    if (mobile) {
      await card.getByRole('button', { name: `Ещё действия: ${clientName}` }).click();
      const actions = page.getByRole('dialog', { name: 'Действия клиента' });
      await actions.getByRole('button', { name: tabName, exact: true }).click();
    } else {
      await row.getByRole('combobox', { name: `Переместить ${clientName} во вкладку` }).selectOption({ label: tabName });
    }
    if (local) {
      await expect(page.getByText(`Клиент перемещён во вкладку «${tabName}».`, { exact: true }).filter({ visible: true })).toBeVisible();
      await choose('В работе');
    }
    await expect(mobile ? card : row).toHaveCount(0);
    await page.reload();
    await choose(tabName);
    await expect(mobile ? card : row).toBeVisible();
  }
});

async function expectNoHorizontalScroll(scope: Locator) {
  const overflow = await scope.evaluate((root) => {
    const scrollable = [root, ...root.querySelectorAll<HTMLElement>('*')].filter((element) => {
      if (!(element instanceof HTMLElement) || !element.clientWidth || !element.getClientRects().length) return false;
      const mode = getComputedStyle(element).overflowX;
      return (mode === 'auto' || mode === 'scroll') && element.scrollWidth > element.clientWidth + 1;
    });
    return {
      page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      panels: scrollable.map((element) => ({
        name: element.getAttribute('aria-label') || element.getAttribute('class') || element.tagName,
        extraWidth: element.scrollWidth - element.clientWidth,
      })),
    };
  });
  expect(overflow.page).toBeLessThanOrEqual(1);
  expect(overflow.panels).toEqual([]);
}

test('clicking the client row opens its bounded card, while assignment stays in the list', async ({ request, page }, testInfo) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBe(true);
  const session = await login.json();
  await page.addInitScript((auth) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(auth)), session);
  await installCrmFixture(page, session.user);
  await page.goto(`/crm?view=clients&companyId=${sirniceId}`);
  const client = page.locator('[data-mobile-crm-card-id="1501"], [data-crm-row-id="1501"]').filter({ visible: true });
  await expect(client).toBeVisible();
  const dialog = page.getByRole('dialog', { name: localClient, exact: true });
  await expectNoHorizontalScroll(page.locator('body'));
  await page.screenshot({ path: testInfo.outputPath('client-list.png'), style: 'nextjs-portal { display: none; }' });
  const assignment = client.locator('summary').filter({ hasText: 'Закрепление' });
  await assignment.click();
  await expect(client.getByRole('combobox', { name: /Ответственный за/ })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await assignment.click();

  // Open the card via passive text rather than its keyboard-accessible company button.
  await client.getByText(page.viewportSize()!.width < 768 ? 'Свободен' : 'Локальный', { exact: true }).click();
  await expect(dialog).toBeVisible();
  await expectNoHorizontalScroll(dialog);
  const viewport = page.viewportSize()!;
  const bounds = await dialog.boundingBox();
  expect(bounds!.x).toBeGreaterThanOrEqual(-1);
  expect(bounds!.y).toBeGreaterThanOrEqual(-1);
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width + 1);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height + 1);
  await page.screenshot({ path: testInfo.outputPath('client-overview.png'), style: 'nextjs-portal { display: none; }' });
  if (viewport.width >= 768) {
    const sections = dialog.getByRole('navigation', { name: 'Разделы карточки клиента' });
    await expect(sections.getByRole('button', { name: 'Обзор' })).toBeInViewport();
    await expect(dialog.getByText('Ближайшее напоминание', { exact: true })).toBeInViewport();

    for (const section of ['Реквизиты и контакты', 'Продажи и заявки', 'Документы']) {
      await sections.getByRole('button', { name: section, exact: true }).click();
      await expectNoHorizontalScroll(dialog);
    }
  }
});
