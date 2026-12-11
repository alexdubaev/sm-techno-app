import path from 'node:path';

import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';

// Этап 1 «Требует действия»: очередь, отметка отправки, перезвон, журнал КП. Обе компании, менеджер и руководитель.
// Данные синтетические; backend и БД поднимает изолированный launcher.

const legacyId = '00000000000000000000000000000001';
const screenshotDir = path.resolve(process.cwd(), '../.autopilot/2026-12-06-crm-action-queue--wip/screenshots');
const companies = [
  { label: 'СМ ТЕХНО', slug: 'smtechno', client: 'Клиент СМ ТЕХНО E2E', number: /^CMT-/, supplier: ['supplier', 'supplier-e2e-password'] },
  { label: 'SIRNICE', slug: 'sirnice', client: 'Тест-клиент SIRNICE E2E', number: /^SRN-/, supplier: ['supplier-sirnice', 'supplier-sirnice-e2e-password'] },
] as const;
type Company = (typeof companies)[number];

type Api = { request: APIRequestContext; headers: Record<string, string>; companyId: string };

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function login(page: Page, username: string, password: string) {
  await page.goto('/');
  await page.getByLabel('Логин').fill(username);
  await page.getByLabel('Пароль').fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('main')).toBeVisible();
  await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
}

async function apiFor(request: APIRequestContext, company: Company, username: string, password: string): Promise<Api> {
  const session = await (await request.post('/api/auth/login', { data: { username, password } })).json();
  const authorization = { Authorization: `Bearer ${session.token}` };
  const { items } = await (await request.get('/api/companies', { headers: authorization })).json() as { items: { id: string; name: string }[] };
  const found = items.find((item) => (company.label === 'SIRNICE' ? item.name === 'SIRNICE' : item.id === legacyId));
  expect(found).toBeDefined();
  return { request, companyId: found!.id, headers: { ...authorization, 'X-Company-Id': found!.id } };
}

async function clientId(api: Api, company: Company) {
  const clients = await (await api.request.get(`/api/requests/clients?q=${encodeURIComponent(company.client)}`, { headers: api.headers })).json();
  expect(clients.clients).toHaveLength(1);
  return clients.clients[0].id as number;
}

/** Заявка менеджера, переданная в снабжение и отвеченная ценой без файла: «Ответ есть, КП нет». */
async function answeredRequest(api: Api, company: Company, title: string, withClient: boolean) {
  const created = await api.request.post('/api/requests', {
    headers: api.headers,
    data: {
      title, contact_name: 'Тестовый контакт', contact_phone: '555-0101', operation_key: `q-${title}`.replace(/\W/g, '-').slice(0, 100),
      ...(withClient ? { client_id: await clientId(api, company) } : {}),
    },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const record = (await created.json()).request as { id: number; request_number: string };
  const handoff = await api.request.post(`/api/requests/${record.id}/handoff`, { headers: api.headers, multipart: { operation_key: `h-${record.id}-handoff` } });
  expect(handoff.ok(), await handoff.text()).toBe(true);
  const buyer = await apiFor(api.request, company, company.supplier[0], company.supplier[1]);
  expect((await api.request.post(`/api/supply/${record.id}/claim`, { headers: buyer.headers })).ok()).toBe(true);
  const answer = await api.request.post(`/api/supply/${record.id}/answer`, {
    headers: buyer.headers,
    multipart: {
      operation_key: `a-${record.id}-answer`, body: '',
      line_quotes: JSON.stringify([{ line_id: null, purchase_price_vat: 12500, delivery_time: '', note: '' }]),
    },
  });
  expect(answer.ok(), await answer.text()).toBe(true);
  return record;
}

type OfferRecord = {
  id: number; number: string; stage: string; firstSentAt: string | null; sentAt: string;
  callback: { id: number; dueAt: string; status: string } | null;
};

/** КП «из остатков»: без заявки, строка по артикулу склада/каталога. */
async function stockOffer(api: Api, company: Company, label: string, opts: { manualClient?: string } = {}) {
  const lines = [{ name: `${label} позиция`, article: company.label === 'SIRNICE' ? 'SRN-100' : 'CMT-100', qty: 2, priceVat: 1250, deliveryTime: 'в наличии' }];
  const body = opts.manualClient
    ? { clientSource: 'manual', clientName: opts.manualClient, notes: '', lines, operationKey: `o-${label}`.replace(/\W/g, '-').slice(0, 100) }
    : { clientSource: 'local', clientId: await clientId(api, company), notes: '', lines, operationKey: `o-${label}`.replace(/\W/g, '-').slice(0, 100) };
  const created = await api.request.post('/api/commercial-offers/from-draft', { headers: api.headers, data: body });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()).offer as OfferRecord;
}

async function offerState(api: Api, id: number) {
  const response = await api.request.get(`/api/commercial-offers/${id}`, { headers: api.headers });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).offer as OfferRecord;
}

function card(page: Page, number: string): Locator {
  return page.getByRole('article', { name: new RegExp(`${escape(number)}(?![-0-9])`) });
}

async function press(page: Page, locator: Locator) {
  await locator.scrollIntoViewIfNeeded();
  await locator.click();
}

const queuePath = (api: Api, query = '') => `/crm/actions?companyId=${api.companyId}${query}`;

/** Нажатие попадёт в кнопку: в центре и у обоих краёв по горизонтали сверху лежит она сама (elementFromPoint). */
const onTop = (locator: Locator) => locator.evaluate((node) => {
  const box = node.getBoundingClientRect();
  const y = box.top + box.height / 2;
  return [box.left + 4, box.left + box.width / 2, box.right - 4].every((x) => {
    const hit = document.elementFromPoint(x, y);
    return hit !== null && (hit === node || node.contains(hit));
  });
});

async function actionButtonsOnTop(row: Locator) {
  const buttons = row.locator(':scope > a, :scope > button');
  const count = await buttons.count();
  expect(count).toBeGreaterThan(0);
  for (let index = 0; index < count; index += 1) await expect.poll(() => onTop(buttons.nth(index))).toBe(true);
}
/** Есть ли у элемента фон: цвет или градиент (в «Стекле» тона бейджей — градиенты). */
const hasBackground = (node: Element) => {
  const style = getComputedStyle(node);
  return style.backgroundColor !== 'rgba(0, 0, 0, 0)' || style.backgroundImage !== 'none';
};

for (const company of companies) {
  test.describe(company.label, () => {
    test('supplier answer with a price only becomes «Ответ есть, КП нет», then an offer from the request is «КП готово»', async ({ page, request }, info) => {
      test.setTimeout(120_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const record = await answeredRequest(manager, company, `Очередь ответ ${suffix}`, true);

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(queuePath(manager, '&bucket=answer_no_offer'));
      const requestCard = card(page, record.request_number);
      await expect(requestCard).toBeVisible();
      await expect(requestCard).toContainText('Ответ есть, КП нет');
      await expect(requestCard).toContainText(company.client);

      await press(page, requestCard.getByRole('link', { name: 'Создать КП', exact: true }));
      await expect(page).toHaveURL(/\/commercial-offers\/new\?(.*&)?request=\d+/);
      const price = page.getByLabel('Цена с НДС, строка 1');
      await price.fill('15000');
      await page.getByLabel('Клиентские цены проверены').check();
      await page.getByRole('button', { name: 'Сохранить КП', exact: true }).click();
      await expect(page).toHaveURL(/\/commercial-offers\/\d+/);
      await expect(page.getByText('КП сохранено в журнале. Клиенту не отправлено.')).toBeVisible();
      const offerId = Number(new URL(page.url()).pathname.split('/').pop());
      const saved = await offerState(manager, offerId);
      expect(saved.stage).toBe('draft');
      expect(saved.firstSentAt).toBeNull();

      await page.goto(queuePath(manager));
      const offerCard = card(page, saved.number);
      await expect(offerCard).toBeVisible();
      await expect(offerCard).toContainText('КП готово, не отправлено');
      await expect(offerCard).toContainText(`Заявка ${record.request_number}`);
      await expect(card(page, record.request_number).filter({ hasText: 'Ответ есть, КП нет' })).toHaveCount(0);
    });

    test('stock offer: download does not mark it sent, mark sent, schedule, move and complete a callback', async ({ page, request }, info) => {
      test.setTimeout(150_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const offer = await stockOffer(manager, company, `Остатки ${suffix}`);
      expect(offer.stage).toBe('draft');

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(queuePath(manager, '&bucket=offer_not_sent'));
      const draft = card(page, offer.number);
      await expect(draft).toContainText('КП готово, не отправлено');
      // Оформление CRM действует на карточке: у бейджа группы есть фон, у карточки — рамка.
      expect(await draft.locator('.crm-badge').first().evaluate(hasBackground)).toBe(true);
      expect(await draft.evaluate((node) => getComputedStyle(node).borderTopWidth)).not.toBe('0px');
      if ((page.viewportSize()?.width ?? 1280) < 768) {
        // На телефоне широкое только основное действие; «Скачать Excel» и «Закрыть КП» компактные, касание ≥ 44 px.
        const cardBox = (await draft.boundingBox())!;
        const primaryBox = (await draft.getByRole('button', { name: 'Отметить отправку' }).boundingBox())!;
        expect(primaryBox.width).toBeGreaterThan(cardBox.width / 2);
        for (const name of ['Скачать Excel', 'Закрыть КП']) {
          const box = (await draft.getByRole('button', { name }).boundingBox())!;
          expect(box.width).toBeLessThan(cardBox.width / 3);
          expect(Math.round(box.width)).toBeGreaterThanOrEqual(44);
          expect(Math.round(box.height)).toBeGreaterThanOrEqual(44);
        }
      }

      const download = page.waitForEvent('download');
      await press(page, draft.getByRole('button', { name: 'Скачать Excel' }));
      expect((await download).suggestedFilename()).toContain(offer.number);
      await page.reload();
      await expect(card(page, offer.number)).toContainText('КП готово, не отправлено');
      expect((await offerState(manager, offer.id)).stage).toBe('draft');

      // Отметка отправки. Двойное нажатие даёт один запрос и одну запись.
      let marks = 0;
      page.on('request', (item) => { if (item.method() === 'POST' && item.url().endsWith(`/api/commercial-offers/${offer.id}/mark-sent`)) marks += 1; });
      await press(page, card(page, offer.number).getByRole('button', { name: 'Отметить отправку' }));
      const markSheet = page.getByRole('dialog', { name: 'Отметить отправку' });
      await markSheet.getByRole('button', { name: 'Отметить отправленным' }).dblclick();
      await expect(markSheet).toHaveCount(0);
      await expect.poll(() => marks).toBe(1);
      const sent = await offerState(manager, offer.id);
      expect(sent.stage).toBe('sent');
      expect(sent.firstSentAt).not.toBeNull();
      await page.goto(queuePath(manager, '&bucket=contact_due'));
      const due = card(page, offer.number);
      await expect(due).toContainText('Отправлено, пора связаться');
      await expect(due).toContainText('Дата не назначена');

      // Назначить перезвон.
      await press(page, due.getByRole('button', { name: 'Назначить перезвон' }));
      const schedule = page.getByRole('dialog', { name: 'Назначить перезвон' });
      await schedule.getByRole('button', { name: 'Завтра утром' }).click();
      await schedule.getByRole('button', { name: 'Назначить перезвон' }).click();
      await expect(schedule).toHaveCount(0);
      await expect(card(page, offer.number)).toContainText(/Перезвон \d\d\.\d\d 09:00/);
      const first = (await offerState(manager, offer.id)).callback;
      expect(first?.status).toBe('active');

      // Перенести: тот же перезвон, другой срок.
      await press(page, card(page, offer.number).getByRole('button', { name: 'Перенести перезвон' }));
      const move = page.getByRole('dialog', { name: 'Перенести перезвон' });
      await move.getByRole('button', { name: 'Завтра после обеда' }).click();
      await move.getByRole('button', { name: 'Сохранить перенос' }).click();
      await expect(move).toHaveCount(0);
      await expect.poll(async () => (await offerState(manager, offer.id)).callback?.dueAt).not.toBe(first?.dueAt);
      expect((await offerState(manager, offer.id)).callback?.id).toBe(first?.id);

      // Завершить на карточке КП: результат обязателен.
      await page.goto(`/commercial-offers/${offer.id}?companyId=${manager.companyId}`);
      await press(page, page.getByRole('button', { name: 'Перезвон', exact: true }));
      const complete = page.getByRole('dialog', { name: 'Перезвон' });
      await expect(complete.getByRole('button', { name: 'Выполнено' })).toBeDisabled();
      await complete.getByLabel('Результат звонка').fill('Клиент берёт, ждём оплату');
      await complete.getByRole('button', { name: 'Выполнено' }).click();
      await expect(complete).toHaveCount(0);
      await expect.poll(async () => (await offerState(manager, offer.id)).callback).toBeNull();
      await page.goto(queuePath(manager, '&bucket=contact_due'));
      await expect(card(page, offer.number)).toContainText('Дата не назначена');
    });

    test('A sent with a callback and B draft stay in their own groups; completing A does not touch B', async ({ page, request }, info) => {
      test.setTimeout(120_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const offerA = await stockOffer(manager, company, `Пара A ${suffix}`);
      const offerB = await stockOffer(manager, company, `Пара B ${suffix}`);
      expect((await request.post(`/api/commercial-offers/${offerA.id}/mark-sent`, { headers: manager.headers, data: { sentTo: '', notes: '' } })).ok()).toBe(true);
      const dueAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
      const scheduled = await request.post(`/api/commercial-offers/${offerA.id}/callback`, {
        headers: manager.headers, data: { dueAt, operationKey: `cb-${suffix}-pair-a` },
      });
      expect(scheduled.ok(), await scheduled.text()).toBe(true);

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(queuePath(manager));
      await expect(card(page, offerA.number)).toContainText('Отправлено, пора связаться');
      await expect(card(page, offerA.number)).toContainText(/Перезвон \d\d\.\d\d/);
      await expect(card(page, offerB.number)).toContainText('КП готово, не отправлено');

      // Карточка A: завершить перезвон. B не меняется.
      await page.goto(`/commercial-offers/${offerA.id}?companyId=${manager.companyId}`);
      await press(page, page.getByRole('button', { name: 'Перезвон', exact: true }));
      const complete = page.getByRole('dialog', { name: 'Перезвон' });
      await complete.getByLabel('Результат звонка').fill('Созвонились');
      await complete.getByRole('button', { name: 'Выполнено' }).click();
      await expect(complete).toHaveCount(0);

      await page.goto(queuePath(manager));
      await expect(card(page, offerA.number)).toContainText('Дата не назначена');
      await expect(card(page, offerB.number)).toContainText('КП готово, не отправлено');
      const afterB = await offerState(manager, offerB.id);
      expect(afterB.stage).toBe('draft');
      expect(afterB.callback).toBeNull();
    });

    test('offer card: close with a reason and return to work', async ({ page, request }, info) => {
      test.setTimeout(90_000);
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const offer = await stockOffer(manager, company, `Закрытие ${company.slug}-${info.project.name}`);
      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(`/commercial-offers/${offer.id}?companyId=${manager.companyId}`);
      await press(page, page.getByRole('button', { name: 'Закрыть КП', exact: true }));
      const sheet = page.getByRole('dialog', { name: 'Закрыть КП' });
      await expect(sheet.getByRole('button', { name: 'Закрыть КП' })).toBeDisabled();
      await sheet.getByRole('button', { name: 'Цена', exact: true }).click();
      await sheet.getByRole('button', { name: 'Закрыть КП' }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByText('Закрыто: Цена').first()).toBeVisible();
      await page.goto(queuePath(manager));
      // /crm/actions redirects on the client: wait for the loaded queue, or «назад» races the redirect.
      await expect(page).toHaveURL(/\/crm\?queue=all/);
      await expect(page.getByRole('button', { name: /^Все · \d+/ })).toBeVisible();
      await expect(card(page, offer.number)).toHaveCount(0);
      await page.goBack();
      await press(page, page.getByRole('button', { name: 'Вернуть в работу' }));
      await expect.poll(async () => (await offerState(manager, offer.id)).stage).toBe('draft');
    });

    test('back button returns to the queue with the same filter and a reload keeps it', async ({ page, request }, info) => {
      test.setTimeout(90_000);
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const offer = await stockOffer(manager, company, `Назад ${company.slug}-${info.project.name}`);
      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(queuePath(manager, '&bucket=offer_not_sent'));
      await press(page, card(page, offer.number).getByRole('link').first());
      await expect(page).toHaveURL(new RegExp(`/commercial-offers/${offer.id}`));
      await page.goBack();
      await expect(page).toHaveURL(/bucket=offer_not_sent/);
      await expect(card(page, offer.number)).toBeVisible();
      await page.reload();
      await expect(page).toHaveURL(/bucket=offer_not_sent/);
      await expect(card(page, offer.number)).toBeVisible();
    });

    test('manager does not see another manager\'s or another company\'s records; admin sees all and filters by responsible', async ({ page, request }, info) => {
      test.setTimeout(150_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');
      const own = await stockOffer(manager, company, `Свой ${suffix}`);
      const foreign = await stockOffer(admin, company, `Чужой ${suffix}`, { manualClient: `Чужой клиент ${suffix}` });
      const foreignRequest = await answeredRequest(admin, company, `Чужая заявка ${suffix}`, false);

      // Прямое действие по чужой записи закрыто.
      const denied = await request.post(`/api/commercial-offers/${foreign.id}/close`, { headers: manager.headers, data: { reason: 'price' } });
      expect([403, 404]).toContain(denied.status());
      expect((await offerState(admin, foreign.id)).stage).toBe('draft');

      // Другая компания: её очередь не содержит записей этой.
      const other = companies.find((item) => item.label !== company.label)!;
      const otherManager = await apiFor(request, other, 'operator', 'operator-e2e-password');
      const otherQueue = await (await request.get('/api/crm/action-queue', { headers: otherManager.headers })).json();
      const otherKeys = (otherQueue.items as { offer: { number: string } | null }[]).map((item) => item.offer?.number);
      expect(otherKeys).not.toContain(own.number);
      // В другой компании записи нет: номера КП не пересекаются между базами компаний.
      const missing = await request.get('/api/commercial-offers', { headers: otherManager.headers });
      expect(((await missing.json()).items as { number: string }[]).map((item) => item.number)).not.toContain(own.number);

      // Менеджер видит своё, но не чужое.
      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(queuePath(manager));
      await expect(card(page, own.number)).toBeVisible();
      await expect(card(page, foreign.number)).toHaveCount(0);
      await expect(card(page, foreignRequest.request_number)).toHaveCount(0);
      await page.getByRole('button', { name: 'Фильтры', exact: true }).click();
      await expect(page.getByLabel('Ответственный')).toHaveCount(0);

      // Руководитель видит всех и фильтрует по ответственному.
      const adminContext = await page.context().browser()!.newContext({ viewport: info.project.use.viewport, ...(info.project.use.userAgent ? { userAgent: info.project.use.userAgent } : {}) });
      try {
        const adminPage = await adminContext.newPage();
        await login(adminPage, 'admin', 'admin-e2e-password');
        await adminPage.goto(queuePath(admin));
        await expect(card(adminPage, own.number)).toBeVisible();
        await expect(card(adminPage, foreign.number)).toBeVisible();
        await expect(card(adminPage, foreignRequest.request_number)).toBeVisible();
        await adminPage.getByRole('button', { name: 'Фильтры', exact: true }).click();
        await adminPage.getByLabel('Ответственный').selectOption({ label: 'E2E Operator' });
        await expect(adminPage).toHaveURL(/responsible=\d+/);
        await expect(card(adminPage, own.number)).toBeVisible();
        await expect(card(adminPage, foreign.number)).toHaveCount(0);
        await expect(card(adminPage, foreignRequest.request_number)).toHaveCount(0);
      } finally {
        await adminContext.close();
      }
    });

    test('journal: filter and search work and the page does not scroll sideways', async ({ page, request }, info) => {
      test.setTimeout(90_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const draft = await stockOffer(manager, company, `Журнал черновик ${suffix}`);
      const sent = await stockOffer(manager, company, `Журнал отправлен ${suffix}`);
      expect((await request.post(`/api/commercial-offers/${sent.id}/mark-sent`, { headers: manager.headers, data: { sentTo: '', notes: '' } })).ok()).toBe(true);

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(`/commercial-offers?companyId=${manager.companyId}`);
      await expect(page.getByRole('link', { name: draft.number, exact: true }).first()).toBeVisible();
      const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
      // Бейдж статуса в журнале с тоновым фоном (оформление CRM действует и вне раздела CRM).
      expect(await page.locator('[data-stage]').first().evaluate(hasBackground)).toBe(true);
      if ((page.viewportSize()?.width ?? 1280) < 768) {
        expect(await noOverflow()).toBe(true);
        await expect(page.getByRole('table')).toHaveCount(0);
      } else {
        await expect(page.getByRole('columnheader', { name: 'Следующий шаг' })).toBeVisible();
      }
      await page.getByRole('button', { name: 'Отправлено', exact: true }).click();
      await expect(page.getByRole('link', { name: sent.number, exact: true }).first()).toBeVisible();
      await expect(page.getByRole('link', { name: draft.number, exact: true })).toHaveCount(0);
      await page.getByRole('button', { name: 'Все', exact: true }).click();
      // Второе КП в ту же секунду получает суффикс «-2», поэтому ищем по его номеру: первое под него не попадает.
      await page.getByRole('searchbox').fill(sent.number);
      await expect(page.getByRole('link', { name: sent.number, exact: true }).first()).toBeVisible();
      await expect(page.getByRole('link', { name: draft.number, exact: true })).toHaveCount(0);
      if ((page.viewportSize()?.width ?? 1280) < 768) expect(await noOverflow()).toBe(true);
    });

    test('on a phone the shared «Новая заявка» stays visible and queue actions remain clear', async ({ page, request }, info) => {
      test.skip(info.project.name !== 'chromium-390', 'Плавающая кнопка есть только на телефоне; проверка — на chromium-390.');
      test.setTimeout(120_000);
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      for (const index of [1, 2, 3]) await stockOffer(manager, company, `FAB ${company.slug} ${index}`);
      await login(page, 'operator', 'operator-e2e-password');

      // Главная CRM: заголовок дня, четыре плитки и «План дня» с карточками очереди и их действиями.
      await page.goto(`/crm?companyId=${manager.companyId}`);
      await expect(page.getByRole('heading', { level: 1, name: /^Сегодня,/ })).toBeVisible();
      const tiles = page.getByRole('list', { name: 'Ключевые показатели' });
      for (const name of ['Просрочено', 'На сегодня', 'Заявки', 'КП в работе']) {
        await expect(tiles.getByRole('link', { name: new RegExp(`^${name}:`) })).toBeVisible();
      }
      const panel = page.getByRole('region', { name: 'План дня' });
      const fab = page.getByRole('link', { name: 'Новая заявка', exact: true });
      await expect(panel.getByRole('article').first()).toBeVisible();
      await expect(panel.getByRole('article').first().locator('[data-action-row]')).toBeVisible();
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await expect(fab).toBeVisible();
      await expect(fab).toHaveCSS('border-radius', '12px');
      const dockGap = (button: Locator) => button.evaluate((element) => {
        const dock = document.querySelector('.app-shell-dock')!;
        return dock.getBoundingClientRect().top - element.getBoundingClientRect().bottom;
      });
      const homeGap = await dockGap(fab);
      expect(homeGap).toBe(12);
      const lastRow = panel.getByRole('article').last().locator('[data-action-row]');
      await actionButtonsOnTop(panel.getByRole('article').first().locator('[data-action-row]'));
      const originalViewport = page.viewportSize()!;
      await page.setViewportSize({ width: 320, height: originalViewport.height });
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
      await expect(page.getByRole('heading', { level: 1, name: /^Сегодня,/ })).toBeVisible();
      await expect(fab).toBeVisible();
      await page.setViewportSize(originalViewport);
      // Конец очереди: крайние действия остаются над зоной FAB и нижним доком.
      await page.locator('.crm-home-scroll').evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }));
      await actionButtonsOnTop(lastRow);
      await expect(fab).toBeVisible();
      await expect.poll(() => onTop(fab)).toBe(true);

      // Полная очередь (`queue=all`) остаётся прежним экраном: FAB доступна, список раскрыт.
      await page.goto(queuePath(manager));
      const cards = page.getByRole('article');
      await expect(cards.first()).toBeVisible();
      await expect(page.getByRole('button', { name: 'Свернуть очередь' })).toBeVisible();
      await expect(fab).toBeVisible();
      await page.locator('.crm-home-scroll').evaluate((element) => element.scrollTo({ top: element.scrollHeight, behavior: 'instant' }));
      await actionButtonsOnTop(cards.last().locator('[data-action-row]'));

      await page.getByRole('navigation', { name: 'Разделы CRM' }).getByRole('link', { name: /^Заявки/ }).click();
      const requestFab = page.getByRole('button', { name: 'Новая заявка', exact: true });
      await expect(requestFab).toBeVisible();
      expect(await dockGap(requestFab)).toBe(homeGap);
    });

    test('screenshots of the queue, the /crm panel and the offer journal', async ({ page, request }, info) => {
      test.skip(!/^chromium-(390|1280)$/.test(info.project.name), 'Скриншоты нужны для 390 и 1280.');
      test.setTimeout(120_000);
      const width = info.project.name.replace('chromium-', '');
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const record = await answeredRequest(manager, company, `Скриншот ${company.slug}-${width}`, true);
      expect(record.request_number).toMatch(company.number);
      await stockOffer(manager, company, `Скриншот ${company.slug}-${width}`);
      await login(page, 'operator', 'operator-e2e-password');
      const shot = async (route: string, name: string, ready: Locator) => {
        await page.goto(route);
        await expect(ready).toBeVisible();
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: path.join(screenshotDir, `${company.slug}-${name}-${width}.png`), fullPage: true, animations: 'disabled' });
      };
      await shot(queuePath(manager), 'actions', card(page, record.request_number));
      // Главная готова, когда у плиток появились числа, а не заглушки загрузки.
      await shot(`/crm?companyId=${manager.companyId}`, 'crm-panel', page.getByRole('link', { name: /^КП в работе: \d/ }));
      await shot(`/commercial-offers?companyId=${manager.companyId}`, 'journal', page.getByRole('link', { name: /^КП-/ }).first());
    });
  });
}
