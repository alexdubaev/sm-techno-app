import { expect, test, type Locator, type Page } from '@playwright/test';

import type { CrmPrimaryArchiveClient, CrmWorkspaceClient } from '../../lib/types';

const legacyId = '00000000000000000000000000000001';
const sirniceId = '00000000000000000000000000000002';
const localClient = 'ООО Синтетический клиент SIRNICE';
const assignedClient = 'ООО Синтетический закреплённый клиент';
const legacyClient = 'ООО Синтетический клиент СМ ТЕХНО';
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
      case '/api/crm/primary-archive':
        return respond({ activeCount: active.length, archivedCount: isSirnice && archive ? 1 : 0,
          items: isSirnice && archive ? [archive] : [] });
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

async function layoutEdges(workspace: Locator, clientName: string) {
  const regions = [
    workspace.getByRole('heading', { name: 'CRM', exact: true }).locator('xpath=ancestor::header'),
    workspace.getByRole('button', { name: 'Добавить клиента', exact: true }),
    workspace.getByRole('button', { name: /Фильтры и сортировка/ }),
    workspace.getByRole('navigation', { name: 'Вкладки CRM' }),
    workspace.getByRole('group', { name: 'Режим основной CRM' }),
    workspace.getByRole('searchbox', { name: 'Поиск клиента' }),
    workspace.getByRole('article').filter({ hasText: clientName }),
  ];
  return Promise.all(regions.map(async (region) => {
    await expect(region).toBeVisible();
    const bounds = await region.boundingBox();
    if (!bounds) throw new Error('Видимый элемент CRM не имеет границ');
    return { left: bounds.x, width: bounds.width };
  }));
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
  const attention = page.getByRole('region', { name: 'Требуют внимания' });
  await expect(attention.getByRole('link', { name: /Новое сообщение.*1042/ }))
    .toHaveAttribute('href', `/requests?request=1042&tab=chat&message=17&from=crm&companyId=${legacyId}`);
  await expect(attention.getByRole('link', { name: /Ответ готов.*1038/ })).toBeVisible();
  await expect(attention.getByRole('link', { name: /Просрочено.*Коронки ковша/ })).toHaveAttribute('href', /tab=card/);
  await expect(attention.getByRole('link', { name: /Прочитанный ответ/ })).toHaveCount(0);
  await expect(attention.getByRole('link')).toHaveCount(3);
  const fab = page.getByRole('link', { name: 'Новая заявка', exact: true });
  await expect(fab).toHaveAttribute('href', `/requests?new=1&from=crm&companyId=${legacyId}`);
  await expect(fab).toBeInViewport();
  const overflow = await attention.getByRole('link').evaluateAll((links) => links.map((link) => {
    const panel = link.closest('section')!.getBoundingClientRect();
    return link.getBoundingClientRect().right - panel.right;
  }));
  for (const value of overflow) expect(value).toBeLessThanOrEqual(0);
  const sections = page.getByRole('navigation', { name: 'Разделы CRM' });
  await expect(sections.getByRole('link', { name: 'Заявки', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(sections.getByRole('link', { name: 'Заявки', exact: true }))
    .toHaveAttribute('href', `/requests?companyId=${legacyId}`);
  await expect(sections.getByRole('link', { name: 'Снабжение', exact: true }))
    .toHaveAttribute('href', `/supply?companyId=${legacyId}`);
  await page.getByRole('button', { name: 'Фильтры событий' }).click();
  await page.getByRole('button', { name: 'Сообщения', exact: true }).click();
  await expect(attention.getByRole('link')).toHaveCount(1);
  expect(clientDataRequests).toBe(0);
  await sections.getByRole('link', { name: 'Клиенты', exact: true }).click();
  const workspace = page.locator('[data-mobile-crm-workspace]');
  const tabs = workspace.getByRole('navigation', { name: 'Вкладки CRM' });
  await expect(tabs.getByRole('button', { name: 'Клиенты 1С', exact: true })).toBeVisible();
  await expect(tabs.getByRole('button', { name: 'В работе', exact: true })).toBeVisible();
  const legacyEdges = await layoutEdges(workspace, legacyClient);
  await page.screenshot({ path: testInfo.outputPath('sm-techno-crm.png') });
  const addButton = workspace.getByRole('button', { name: 'Добавить клиента', exact: true });
  const legacyAddColor = await addButton.evaluate((button) => getComputedStyle(button).backgroundColor);
  await addButton.click();
  const form = page.getByRole('dialog', { name: 'Новый клиент' });
  await expect(form.getByLabel('Наименование компании *')).toBeVisible();
  await form.getByRole('button', { name: 'Закрыть форму' }).click();

  await page.goto(`/crm?companyId=${sirniceId}`);
  await expect(attention.getByText('Нет событий, требующих внимания.')).toBeVisible();
  await sections.getByRole('link', { name: 'Клиенты', exact: true }).click();
  const primary = tabs.getByRole('button', { name: 'Общая база', exact: true });
  const work = tabs.getByRole('button', { name: 'В работе', exact: true });
  await expect(primary).toBeVisible();
  await expect(work).toBeVisible();
  expect(await layoutEdges(workspace, localClient)).toEqual(legacyEdges);
  expect(await addButton.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe(legacyAddColor);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.screenshot({ path: testInfo.outputPath('sirnice-crm.png') });

  const menu = workspace.getByLabel('Ещё действия CRM');
  await menu.click();
  await expect(workspace.getByRole('button', { name: 'Загрузить клиентов', exact: true })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'Распределить клиентов', exact: true })).toBeEnabled();
  await menu.click();

  await addButton.click();
  await form.getByLabel('Наименование компании *').fill(newClient);
  await form.getByLabel('Город', { exact: true }).fill('Казань');
  await form.getByRole('button', { name: 'Добавить клиента', exact: true }).click();
  await expect(work).toHaveAttribute('aria-current', 'page');
  await expect(workspace.getByRole('heading', { name: newClient, exact: true })).toBeVisible();
  await primary.click();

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
  await details.getByRole('button', { name: 'Архивировать', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Подтверждение архивации клиента', exact: true })
    .getByRole('button', { name: 'Подтвердить архивирование' }).click();
  await expect(details).toBeHidden();

  await workspace.getByRole('button', { name: 'Архив 1', exact: true }).click();
  await workspace.getByRole('article', { name: localClient })
    .getByRole('button', { name: 'Открыть архивную карточку' }).click();
  await details.getByRole('button', { name: 'Восстановить', exact: true }).click();
  await page.getByRole('alertdialog', { name: 'Подтверждение восстановления' })
    .getByRole('button', { name: 'Подтвердить восстановление' }).click();
  await expect(details).toBeHidden();
  await expect(workspace.getByRole('button', { name: 'Архив 0', exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: 'Активные 3', exact: true }).click();
  await expect(workspace.getByRole('heading', { name: localClient, exact: true })).toBeVisible();
});
