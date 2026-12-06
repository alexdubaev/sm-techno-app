import { spawnSync } from 'node:child_process';
import { expect, test, type APIRequestContext } from '@playwright/test';

const legacyId = '00000000000000000000000000000001';
const purchase = '953741';
const privateFile = purchase + '-purchase.xlsx';
const companies = [
  { name: 'СМ ТЕХНО', client: 'Клиент СМ ТЕХНО E2E', supplier: 'supplier', password: 'supplier-e2e-password' },
  { name: 'SIRNICE', client: 'Тест-клиент SIRNICE E2E', supplier: 'supplier-sirnice', password: 'supplier-sirnice-e2e-password' },
];

function workbook(mode: 'answer' | 'unclear' | 'original') {
  const program = [
    'import io, sys',
    'from openpyxl import Workbook',
    'book = Workbook()',
    'book.active.title = "Титульный лист"',
    'book.active.append(["Внутренний документ"])',
    'sheet = book.create_sheet("Позиции")',
    'if sys.argv[1] == "original":',
    '    sheet.append(["Наименование", "Артикул", "Количество", "№"])',
    '    sheet.append(["Позиция первая", "00121", 10, 1])',
    '    sheet.append(["Позиция вторая", "00121", 10, 2])',
    'else:',
    '    sheet.append(["Срок поставки", "Закупочная цена", sys.argv[1], "Артикул", "Запрошенное количество", "Доступное количество", "№", "Наименование"])',
    '    sheet.append(["5 рабочих дней", 953741, 119.5, "00121", 10, 4, 2, "Втулка 953741"])',
    '    sheet.append(["в наличии", 953741, 120, 121, 10, 10, 1, "Втулка 953741"])',
    '    sheet["D3"].number_format = "00000"',
    'output = io.BytesIO()',
    'book.save(output)',
    'sys.stdout.buffer.write(output.getvalue())',
  ].join('\n');
  const result = spawnSync(process.env.SM_TECHNO_TEST_PYTHON || 'python', [
    '-X', 'utf8', '-c', program, { answer: 'Цена клиенту за единицу, руб. с НДС', unclear: 'Цена', original: 'original' }[mode],
  ]);
  if (result.status !== 0) throw new Error(result.stderr?.toString() || String(result.error));
  return result.stdout;
}

async function session(request: APIRequestContext, username: string, password: string) {
  const response = await request.post('/api/auth/login', { data: { username, password } });
  expect(response.ok()).toBe(true);
  return response.json();
}

for (const company of companies) {
  test(company.name + ' prepares a draft from Excel and keeps purchasing material private', async ({ page, request }, info) => {
    test.setTimeout(120_000);
    const manager = await session(request, 'operator', 'operator-e2e-password');
    const buyer = await session(request, company.supplier, company.password);
    const observer = await session(request, 'observer', 'observer-e2e-password');
    const list = await (await request.get('/api/companies', { headers: { Authorization: 'Bearer ' + manager.token } })).json();
    const sirnice = list.items.find((entry: { name: string }) => entry.name === 'SIRNICE').id;
    const companyId = company.name === 'SIRNICE' ? sirnice : legacyId;
    const headersFor = (token: string, selected = companyId) => ({ Authorization: 'Bearer ' + token, 'X-Company-Id': selected });
    const headers = headersFor(manager.token);
    const buyerHeaders = headersFor(buyer.token);
    const clients = await (await request.get('/api/requests/clients?q=' + encodeURIComponent(company.client), { headers })).json();
    const title = 'Excel КП ' + company.name + ' ' + info.project.name;
    const created = await request.post('/api/requests', { headers, data: {
      title, operation_key: 'excel-offer-' + info.project.name, client_id: clients.clients[0].id,
      contact_name: 'Синтетический контакт',
    } });
    expect(created.ok(), await created.text()).toBe(true);
    const { request: { id, request_number } } = await created.json();
    const crm = '/api/requests/' + id;
    const supply = '/api/supply/' + id;
    const throughChat = company.name === 'SIRNICE';
    const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    async function addLines() {
      const added = await request.post(crm + '/lines', { headers, data: {
        operation_key: 'add-lines-' + id,
        lines: ['Позиция первая', 'Позиция вторая'].map((name) => ({ source: 'manual', article: '00121', name, qty: 10 })),
      } });
      expect(added.ok(), await added.text()).toBe(true);
    }
    if (!throughChat) await addLines();
    expect((await request.post(crm + '/handoff', { headers, multipart: {
      operation_key: 'handoff-excel',
      files: { name: 'Запрос менеджера.txt', mimeType: 'text/plain', buffer: Buffer.from('manager') },
    } })).ok()).toBe(true);
    if (throughChat) {
      const sent = await request.post(crm + '/messages', { headers, multipart: {
        operation_key: 'send-original-in-chat',
        files: { name: 'Позиции запроса.xlsx', mimeType: xlsx, buffer: workbook('original') },
      } });
      expect(sent.ok(), await sent.text()).toBe(true);
    }
    expect((await request.post(supply + '/claim', { headers: buyerHeaders })).ok()).toBe(true);

    async function answer(confirmed: boolean, expected: number) {
      const result = await request.post(supply + '/answer', { headers: buyerHeaders, multipart: {
        operation_key: confirmed ? 'confirmed' : 'unconfirmed',
        expected_answer_id: String(expected), body: 'Закупка ' + purchase,
        files: { name: privateFile, mimeType: xlsx, buffer: workbook(confirmed ? 'answer' : 'unclear') },
      } });
      expect(result.ok(), await result.text()).toBe(true);
      return (await result.json()).message_id as number;
    }

    const firstId = await answer(false, 0);
    await page.addInitScript((user) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(user)), manager);
    const detail = '/requests?request=' + id + '&companyId=' + companyId;
    await page.goto(detail);
    await expect(page.getByRole('region', { name: 'Ответ снабжения' })).toContainText('Ответ снабжения получен.');
    await expect(page.getByText(purchase, { exact: false })).toHaveCount(0);
    const draft = page.getByRole('link', { name: 'Черновик КП из Excel' });
    await draft.click();
    await expect(page.getByRole('heading', { name: 'Черновик КП из Excel' })).toBeVisible();
    await expect(page.getByText(/Укажите столбец «Цена клиенту за единицу/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Сохранить КП' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Вернуть на уточнение в снабжение' }).click();
    await expect(page.getByRole('status')).toContainText('Уточнение отправлено');
    const clarification = await (await request.get(supply + '/offer-excel', { headers: buyerHeaders })).json();
    expect(clarification).toMatchObject({ status: 'clarify', answerId: firstId });
    const revised = await answer(true, firstId);
    expect(revised).toBeGreaterThan(firstId);

    await page.goto(detail);
    await draft.click();
    const lines = page.getByRole('list', { name: 'Позиции КП' });
    await expect(lines.getByRole('listitem')).toHaveCount(2);
    await expect(lines.getByRole('listitem').nth(0)).toContainText('Позиция вторая · 00121');
    await expect(lines.getByRole('listitem').nth(1)).toContainText('Позиция первая · 00121');
    await expect(page.getByText(company.client).first()).toBeVisible();
    await expect(page.getByLabel('Цена с НДС, строка 1')).toHaveValue('119.5');
    await expect(page.getByLabel('Цена с НДС, строка 2')).toHaveValue('120');
    await expect(page.getByLabel('Количество, строка 1')).toHaveValue('4');
    await expect(page.getByLabel('Срок, строка 1')).toHaveValue('5 рабочих дней');
    await expect(page.getByText(/запрошено 10, доступно 4/)).toBeVisible();
    await expect(page.getByText(purchase, { exact: false })).toHaveCount(0);
    await page.getByLabel('Клиентские цены проверены').check();
    await page.getByRole('button', { name: 'Сохранить КП' }).click();
    await expect(page.getByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'Заявка ' + request_number })).toBeVisible();

    const { offers } = await (await request.get(crm + '/offers', { headers })).json();
    expect(offers).toHaveLength(1);
    expect(offers[0].sent_at).toBeNull();
    expect(offers[0].total_amount).toBe(1678);
    const downloadPath = '/api/commercial-offers/' + offers[0].id + '/download/';
    expect((await request.get(downloadPath + 'source', { headers })).status()).toBe(404);
    const output = await request.get(downloadPath + 'output', { headers });
    expect(output.ok()).toBe(true);
    const inspect = spawnSync(process.env.SM_TECHNO_TEST_PYTHON || 'python', ['-X', 'utf8', '-c', [
      'import io, sys',
      'from openpyxl import load_workbook',
      'book = load_workbook(io.BytesIO(sys.stdin.buffer.read()), read_only=True)',
      'rows = [row for sheet in book for row in sheet.values]',
      'assert sum("00121" in row for row in rows) == 2',
      'assert not any("953741" in str(cell) for row in rows for cell in row)',
    ].join('\n')], { input: await output.body() });
    expect(inspect.status, inspect.stderr?.toString()).toBe(0);
    const journal = await (await request.get('/api/commercial-offers', { headers })).json();
    expect(journal.items).toEqual(expect.arrayContaining([expect.objectContaining({
      id: offers[0].id, requestId: id, requestNumber: request_number,
    })]));

    const managerThread = await (await request.get(crm + '/messages', { headers })).json();
    expect(JSON.stringify(managerThread)).not.toContain(purchase);
    const buyerThread = await (await request.get(supply + '/messages', { headers: buyerHeaders })).json();
    const privateId = buyerThread.messages.find((item: { id: number }) => item.id === revised).files[0].id;
    expect((await request.get(crm + '/files/' + privateId, { headers })).status()).toBe(404);
    expect((await request.get(supply + '/files/' + privateId, { headers })).status()).toBe(403);
    expect((await request.get(crm + '/offer-excel', { headers: buyerHeaders })).status()).toBe(403);
    expect((await request.get(crm + '/offer-excel', { headers: headersFor(observer.token) })).status()).toBe(403);
    const other = companyId === legacyId ? sirnice : legacyId;
    expect((await request.get(supply + '/files/' + privateId, { headers: headersFor(buyer.token, other) })).status()).toBe(403);

    const own = managerThread.messages[0].files[0].id;
    expect(await (await request.get(crm + '/files/' + own, { headers })).text()).toBe('manager');
    if (throughChat) await addLines();
    await page.goto(detail);
    await expect(page.getByRole('region', { name: 'КП заявки' })).toContainText('Черновик');
    await page.getByRole('link', { name: 'Создать КП', exact: true }).click();
    await expect(page.getByLabel('Цена с НДС, строка 1')).toHaveValue('');
    await expect(page.getByRole('list', { name: 'Позиции КП' }).getByRole('listitem')).toHaveCount(2);
  });
}
