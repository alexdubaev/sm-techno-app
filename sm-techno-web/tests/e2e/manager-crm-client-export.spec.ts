import { spawnSync } from 'node:child_process';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

type Value = string | number | null;
type Workbook = Record<string, Value[][]>;
const legacy = '00000000000000000000000000000001';
const required = ['Клиент', 'Город', 'Телефон', 'Почта'];
const technical = ['ID', '__crm_client_id', 'Код', 'Статус', 'Связь с 1С', 'Системная пометка'];

async function login(request: APIRequestContext, username: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { username, password } });
  expect(response.ok(), await response.text()).toBe(true);
  return response.json();
}

async function openCrm(page: Page, session: object, id: string) {
  await page.addInitScript((identity) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(identity)), session);
  await page.goto('/crm?view=clients&companyId=' + id);
}

function search(page: Page, mobile: boolean) {
  return page.getByLabel(mobile ? 'Поиск клиента' : 'Поиск клиентов', { exact: true });
}

async function applyControls(page: Page, mobile: boolean) {
  if (mobile) {
    await page.getByRole('button', { name: /Фильтры и сортировка/ }).click();
    const filters = page.getByRole('dialog');
    await filters.getByText('По названию: Я–А', { exact: true }).click();
    await filters.getByRole('group', { name: 'Почта', exact: true }).getByText('Есть', { exact: true }).click();
    await filters.getByRole('button', { name: /^Показать/ }).click();
  } else {
    await page.getByRole('combobox', { name: 'Сортировка', exact: true }).selectOption('name_desc');
    await page.getByRole('combobox', { name: 'Почта', exact: true }).selectOption('present');
  }
}

async function exportFile(page: Page, mobile: boolean, option: string) {
  const action = page.getByRole('button', { name: option, exact: true });
  if (!(await action.isVisible())) {
    const trigger = mobile
      ? page.getByLabel('Ещё действия CRM', { exact: true })
      : page.locator('summary').filter({ hasText: 'Выгрузить Excel' });
    await trigger.click();
  }
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20_000 }), action.click()]);
  const filename = await download.path();
  expect(filename).toBeTruthy();
  const result = spawnSync(process.env.SM_TECHNO_TEST_PYTHON || 'python', [
    '-X', 'utf8', '-c', [
      'import json, sys',
      'from openpyxl import load_workbook',
      'with open(sys.argv[1], "rb") as stream: book = load_workbook(stream, data_only=False)',
      'assert not any(cell.data_type == "f" for sheet in book for row in sheet for cell in row)',
      'print(json.dumps({sheet.title: list(sheet.values) for sheet in book}, default=str))',
      'book.close()',
    ].join('\n'), filename!,
  ], { encoding: 'utf8' });
  expect(result.status, result.stderr || String(result.error)).toBe(0);
  const sheets: Workbook = JSON.parse(result.stdout);
  expect(sheets['Клиенты'][0].slice(0, 4)).toEqual(required);
  for (const sheet of Object.values(sheets)) {
    expect(sheet[0].filter((header) => technical.includes(String(header)))).toEqual([]);
  }
  return { sheets, filename: download.suggestedFilename() };
}

for (const company of ['СМ ТЕХНО', 'SIRNICE']) {
  test('manager exports the CRM view and private list in ' + company, async ({ page, request, browser }, info) => {
    test.setTimeout(75_000);
    page.setDefaultTimeout(12_000);
    const shared = company === 'SIRNICE';
    const admin = await login(request, 'admin', 'admin-e2e-password');
    const token = { Authorization: 'Bearer ' + admin.token };
    const companies = await (await request.get('/api/companies', { headers: token })).json();
    const id = shared ? companies.items.find((entry: { name: string }) => entry.name === company).id : legacy;
    const headers = { ...token, 'X-Company-Id': id };
    const seeded = await request.post('/api/e2e/crm-export', {
      headers, data: { run: (shared ? 'srn-' : 'cmt-') + info.project.name },
    });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const fixture = await seeded.json();
    const session = await login(request, fixture.username, fixture.password);
    const managerHeaders = { Authorization: 'Bearer ' + session.token, 'X-Company-Id': id };
    const view = '/api/crm/export?ownerId=' + fixture.managerId;
    expect((await request.post(view, { headers: managerHeaders, data: { clientIds: [fixture.private] } })).status()).toBe(403);
    expect((await request.post('/api/crm/export?ownerId=' + fixture.peerId, {
      headers: managerHeaders, data: { clientIds: [] },
    })).status()).toBe(403);
    if (!shared) {
      const otherCompany = companies.items.find((entry: { name: string }) => entry.name === 'SIRNICE').id;
      expect((await request.post(view, {
        headers: { ...managerHeaders, 'X-Company-Id': otherCompany }, data: { clientIds: [] },
      })).status()).toBe(403);
    }

    const mobile = (page.viewportSize()?.width ?? 1600) < 768;
    await openCrm(page, session, id);
    await expect(page.getByText(fixture.prefix + ' 00', { exact: true }).filter({ visible: true })).toBeVisible();
    await search(page, mobile).fill(fixture.prefix);
    await applyControls(page, mobile);

    const current = await exportFile(page, mobile, 'Текущий срез');
    expect(current.filename).toContain('Текущий срез');
    const expectedNames = Array.from({ length: fixture.total }, (_, index) =>
      fixture.prefix + ' ' + String(index).padStart(2, '0')).reverse();
    expect(current.sheets['Клиенты'].slice(1).map((row) => row[0])).toEqual(expectedNames);
    const row = current.sheets['Клиенты'].find((entry) => entry[0] === fixture.prefix + ' 00')!;
    const clientHeaders = current.sheets['Клиенты'][0];
    expect(row.slice(1, 6)).toEqual(['Казань', '0012300; +7 900 100-10-10', 'office@example.test', 'Общий отдел', '001234567890']);
    expect(row[clientHeaders.indexOf('Личная заметка')]).toBe('=личная заметка');
    expect(row[clientHeaders.indexOf('Общие сведения о клиенте')]).toBe(shared ? 'Общие сведения синтетического клиента' : null);
    expect(current.sheets['Контакты'].slice(1).map((contact) => contact.slice(1, 4))).toEqual([
      ['Мария', '001225', 'maria@example.test'], ['Иван', '+7 900 111-22-33', 'ivan@example.test'],
    ]);
    expect(current.sheets['Звонки'][1][2]).toBe('Перезвонить завтра');
    expect(JSON.stringify(current.sheets)).not.toContain('Скрытая заметка коллеги');
    if (shared) {
      expect(current.sheets['Звонки'][2][3]).toBe('Общий результат');
      expect(row[clientHeaders.indexOf('Общие пометки о телефонах')]).toBe('001225 — Дозвонились');
    }

    if (mobile) {
      // Close the action menu before opening the list selector.
      await page.getByLabel('Ещё действия CRM', { exact: true }).click();
      await page.getByLabel('Список клиентов', { exact: true }).click();
      await page.getByRole('option', { name: fixture.tabName, exact: true }).click();
    } else {
      await page.getByRole('navigation', { name: 'Вкладки CRM' }).getByRole('button', { name: fixture.tabName, exact: true }).click();
    }
    await expect(page.getByText(fixture.prefix + ' 00', { exact: true }).filter({ visible: true })).toBeVisible();
    await search(page, mobile).fill(fixture.prefix + ' 00');
    const personalView = await exportFile(page, mobile, 'Текущий срез');
    expect(personalView.sheets['Клиенты'].slice(1).map((entry) => entry[0])).toEqual([fixture.prefix + ' 00']);
    await search(page, mobile).fill('Нет совпадений CRM export');
    const empty = await exportFile(page, mobile, 'Текущий срез');
    expect(empty.sheets['Клиенты']).toHaveLength(1);
    const entire = await exportFile(page, mobile, 'Вся личная вкладка');
    const entireNames = entire.sheets['Клиенты'].slice(1).map((entry) => entry[0]);
    expect(entireNames).toHaveLength(fixture.total + 1);
    expect(entireNames).toEqual(expect.arrayContaining([...expectedNames, fixture.prefix + ' без почты']));
    const all = await exportFile(page, mobile, 'Все доступные клиенты');
    const allNames = all.sheets['Клиенты'].slice(1).map((entry) => entry[0]);
    expect(allNames).toEqual(expect.arrayContaining(expectedNames));
    expect(allNames).not.toContain(fixture.prefix + ' недоступный');

    if (shared && !mobile && info.project.name.endsWith('1600')) {
      // The allocation administrator's main screen renders only 50 rows at first.
      const adminPage = await browser.newPage({ viewport: { width: 1600, height: 900 } });
      adminPage.setDefaultTimeout(12_000);
      try {
        await openCrm(adminPage, admin, id);
        await expect(search(adminPage, false)).toBeVisible();
        await search(adminPage, false).fill(fixture.prefix);
        await applyControls(adminPage, false);
        await expect(adminPage.getByRole('button', { name: 'Показать ещё' })).toBeVisible();
        const exported = await exportFile(adminPage, false, 'Текущий срез');
        expect(exported.sheets['Клиенты'].slice(1).map((entry) => entry[0])).toEqual(expectedNames);
      } finally {
        await adminPage.close();
      }
    }
  });
}
