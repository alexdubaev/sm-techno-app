import path from 'node:path';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Этап 2 «Требует действия»: согласие клиента по КП, цепочка, проверка перед счётом, статус оплаты.
// Обе компании, менеджер, наблюдатель. Данные синтетические; склад и цену двигает e2e-маршрут запуска (не приложение).

const legacyId = '00000000000000000000000000000001';
const screenshotDir = path.resolve(process.cwd(), '../.autopilot/2026-12-06-crm-action-queue--wip/screenshots');
const companies = [
  { label: 'СМ ТЕХНО', slug: 'smtechno', prefix: 'CMT', client: 'Клиент СМ ТЕХНО E2E', catalogOnly: false, source: '1С (чтения оплат в приложении нет)' },
  { label: 'SIRNICE', slug: 'sirnice', prefix: 'SRN', client: 'Тест-клиент SIRNICE E2E', catalogOnly: true, source: 'Банковские выписки и номер счёта в сделке — сопоставление не настроено' },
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

type OfferRecord = { id: number; number: string; stage: string };
type Line = { id: number; qty: number };

/** Товар с ценой (и складом у СМ ТЕХНО) через e2e-маршрут запуска; повторный вызов двигает цену, остаток, склад. */
async function stockItem(admin: Api, company: Company, key: string, change: { price: number; quantity?: number; active?: boolean }) {
  const response = await admin.request.post('/api/e2e/offer-stock', {
    headers: admin.headers,
    data: {
      sku: `${company.prefix}-AC-${key}`, name: `Позиция согласия ${key}`, price: change.price, quantity: change.quantity ?? 20,
      warehouse: company.catalogOnly ? '' : `Склад согласия ${key}`, catalogOnly: company.catalogOnly, active: change.active ?? true,
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return await response.json() as { itemId: number; warehouseId: number | null };
}

/** КП из остатков: одна строка на 10 штук, привязанная к товару и складу. */
async function offerFor(manager: Api, company: Company, key: string, ids: { itemId: number; warehouseId: number | null }) {
  const line = {
    name: `Позиция согласия ${key}`, article: `${company.prefix}-AC-${key}`, qty: 10, priceVat: 1250, deliveryTime: 'в наличии',
    itemId: ids.itemId, ...(ids.warehouseId ? { warehouseId: ids.warehouseId, warehouseName: `Склад согласия ${key}` } : {}),
  };
  const created = await manager.request.post('/api/commercial-offers/from-draft', {
    headers: manager.headers,
    data: { clientSource: 'local', clientId: await clientId(manager, company), notes: '', lines: [line], operationKey: `acc-${key}`.replace(/\W/g, '-').slice(0, 100) },
  });
  expect(created.ok(), await created.text()).toBe(true);
  const body = await created.json() as { offer: OfferRecord; lines: Line[] };
  return { offer: body.offer, lines: body.lines };
}

async function markSent(api: Api, id: number) {
  const response = await api.request.post(`/api/commercial-offers/${id}/mark-sent`, { headers: api.headers, data: { sentTo: '', notes: '' } });
  expect(response.ok(), await response.text()).toBe(true);
}

async function acceptViaApi(api: Api, id: number, lines: Line[], qty: number, key: string) {
  const response = await api.request.post(`/api/commercial-offers/${id}/acceptance`, {
    headers: api.headers, data: { operationKey: `acc-${key}`.replace(/\W/g, '-'), lines: lines.map((line) => ({ lineId: line.id, qty })) },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()) as { acceptance: { id: number }; check: unknown };
}

const cardPath = (api: Api, id: number, query = '') => `/commercial-offers/${id}?companyId=${api.companyId}${query}`;
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const width = (info: { project: { name: string } }) => info.project.name.replace('chromium-', '');

/** `?check=1`: заголовок блока проверки целиком в видимой области и в её верхней трети (страница прокручена к нему). */
async function expectCheckScrolledTo(page: Page) {
  const heading = page.getByRole('heading', { name: /Проверка перед счётом/ });
  await expect(heading).toBeInViewport({ ratio: 1 });
  const height = page.viewportSize()!.height;
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThanOrEqual(height / 3);
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeGreaterThanOrEqual(0);
}

for (const company of companies) {
  test.describe(company.label, () => {
    test('7 of 10: mark sent, record the acceptance once, see the group, then the check and «Не сверено»', async ({ page, request }, info) => {
      test.setTimeout(150_000);
      const key = `a-${company.slug}-${width(info)}`;
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const ids = await stockItem(admin, company, key, { price: 1250 });
      const { offer } = await offerFor(manager, company, key, ids as { itemId: number; warehouseId: number | null });

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(cardPath(manager, offer.id));
      // Черновик: согласие недоступно, подсказка есть.
      await expect(page.getByRole('button', { name: 'Клиент согласился', exact: true })).toBeDisabled();
      await expect(page.getByText('Сначала отметьте отправку.')).toBeVisible();

      await page.getByRole('button', { name: 'Отметить отправку', exact: true }).click();
      const markSheet = page.getByRole('dialog', { name: 'Отметить отправку' });
      await markSheet.getByRole('button', { name: 'Отметить отправленным' }).click();
      await expect(markSheet).toHaveCount(0);

      // Согласие 7 из 10. Двойное нажатие даёт один запрос.
      let posts = 0;
      page.on('request', (item) => { if (item.method() === 'POST' && item.url().endsWith(`/api/commercial-offers/${offer.id}/acceptance`)) posts += 1; });
      const accept = page.getByRole('button', { name: 'Клиент согласился', exact: true });
      await expect(accept).toBeEnabled();
      await accept.click();
      const sheet = page.getByRole('dialog', { name: 'Клиент согласился' });
      await sheet.getByLabel('Количество, строка 1').fill('11');
      await expect(sheet.getByText('Не больше 10, как в КП')).toBeVisible();
      await expect(sheet.getByRole('button', { name: 'Записать согласие' })).toBeDisabled();
      await sheet.getByLabel('Количество, строка 1').fill('7');
      await sheet.getByRole('button', { name: 'Записать согласие' }).dblclick();
      await expect(sheet).toHaveCount(0);
      expect(posts).toBe(1);

      const chain = page.getByRole('region', { name: 'Цепочка' });
      await expect(chain.getByText('1 из 1 строк')).toBeVisible();
      await expect(chain.getByText('Счёт: не связан')).toBeVisible();
      await expect(chain.getByText('Не сверено', { exact: true })).toBeVisible();
      await expect(chain.getByText(`Источник: ${company.source}`)).toBeVisible();
      await chain.getByText(/Согласованные строки/).click();
      await expect(chain.getByText(/7 из 10/)).toBeVisible();
      await expect(page.getByText('Согласовано').first()).toBeVisible();
      const state = await (await request.get(`/api/commercial-offers/${offer.id}`, { headers: manager.headers })).json();
      expect(state.offer.stage).toBe('accepted');
      expect(state.lines[0].qty).toBe(10);

      // Группа «Клиент согласился, счёта нет» и переход в проверку.
      await page.goto(`/crm/actions?companyId=${manager.companyId}&bucket=accepted_no_invoice`);
      const queued = page.getByRole('article', { name: new RegExp(`${escape(offer.number)}(?![-0-9])`) });
      await expect(queued).toContainText('Клиент согласился, счёта нет');
      await queued.getByRole('link', { name: 'Проверить перед счётом' }).click();
      await expect(page).toHaveURL(/\/commercial-offers\/\d+\?.*check=1/);
      const toggle = page.getByRole('button', { name: /Проверка перед счётом/ });
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      const check = page.locator('#invoice-check');
      await expect(check.getByText('Нужна проверка')).toBeVisible();
      await expectCheckScrolledTo(page);
      await expect(check.getByText(/Источник: /)).toBeVisible();
      if (company.catalogOnly) {
        await expect(check.getByText('Нет данных', { exact: true })).toBeVisible();
        await expect(check.getByText(/Каталог \(SIRNICE, остатков по складам нет\)/)).toBeVisible();
        await expect(check.getByText(/В этой компании 1С не подключена/)).toBeVisible();
        await expect(check.getByRole('link', { name: 'Открыть «Работу со счётом»' }))
          .toHaveAttribute('href', '/work-with-invoice?companyId=' + manager.companyId);
      } else {
        await expect(check.getByText(/Импорт остатков, обновлено \d\d\.\d\d \d\d:\d\d/)).toBeVisible();
        await expect(check.getByText('Цена изменилась')).toHaveCount(0);
        const link = check.getByRole('link', { name: 'Открыть «Работу со счётом»' });
        await expect(link).toHaveAttribute('href', '/work-with-invoice');
      }
      if (info.project.name === 'chromium-390') expect(await noOverflow(page)).toBe(true);
      if (/^chromium-(390|1280)$/.test(info.project.name)) {
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: path.join(screenshotDir, `${company.slug}-offer-acceptance-${width(info)}.png`), fullPage: true });
      }
    });

    test('a changed price, a short or closed warehouse and a changed catalog price are flagged in the check', async ({ page, request }, info) => {
      test.setTimeout(150_000);
      const key = `b-${company.slug}-${width(info)}`;
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const ids = await stockItem(admin, company, key, { price: 1250 }) as { itemId: number; warehouseId: number | null };
      const { offer, lines } = await offerFor(manager, company, key, ids);
      await markSent(manager, offer.id);
      await acceptViaApi(manager, offer.id, lines, 7, key);

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(cardPath(manager, offer.id, '&check=1'));
      const check = page.locator('#invoice-check');
      await expect(check.getByText('Нужна проверка')).toBeVisible();
      await expectCheckScrolledTo(page);
      await expect(check.getByText('Цена изменилась')).toHaveCount(0);

      // Цена изменилась; у СМ ТЕХНО ещё и остаток склада ниже согласованного.
      await stockItem(admin, company, key, { price: 1400, quantity: company.catalogOnly ? 20 : 3 });
      await page.reload();
      await expect(check.getByText('Цена изменилась')).toBeVisible();
      await expect(check.getByText(/1\s400,00/).first()).toBeVisible();
      if (company.catalogOnly) {
        await expect(check.getByText('Нет данных', { exact: true })).toBeVisible();
        await expect(check.getByText('Склад недоступен')).toHaveCount(0);
      } else {
        await expect(check.getByText('Не хватает на складе')).toBeVisible();
        // Склад закрыт: остаток и цена склада больше недоступны.
        await stockItem(admin, company, key, { price: 1400, quantity: 3, active: false });
        await page.reload();
        await expect(check.getByText('Склад недоступен')).toBeVisible();
        await expect(check.getByText('Цена изменилась')).toHaveCount(0);
      }
      // Проверка ничего не пишет: остаток и КП прежние.
      const after = await (await request.get(`/api/commercial-offers/${offer.id}`, { headers: manager.headers })).json();
      expect(after.offer.stage).toBe('accepted');
      if (info.project.name === 'chromium-390') expect(await noOverflow(page)).toBe(true);
      if (/^chromium-(390|1280)$/.test(info.project.name)) {
        await page.waitForLoadState('networkidle');
        await page.screenshot({ path: path.join(screenshotDir, `${company.slug}-offer-check-flags-${width(info)}.png`), fullPage: true });
      }
      // «Классическая» тема включает плавную прокрутку страницы, данные согласия приходят с задержкой:
      // `?check=1` всё равно приводит к блоку проверки.
      await page.evaluate(() => localStorage.setItem('sm-techno-ui-theme', 'classic'));
      await page.route(/\/api\/commercial-offers\/\d+\/acceptance$/, async (route) => {
        await new Promise((done) => setTimeout(done, 900));
        await route.fallback();
      });
      await page.goto(cardPath(manager, offer.id, '&check=1'));
      await expect(page.locator('html')).toHaveAttribute('data-ui-theme', 'classic');
      await expect(check.getByText('Нужна проверка')).toBeVisible();
      await expectCheckScrolledTo(page);
      await page.evaluate(() => localStorage.removeItem('sm-techno-ui-theme'));
    });

    test('revoking the acceptance removes the offer from the group and a new acceptance can be recorded', async ({ page, request }, info) => {
      test.setTimeout(120_000);
      const key = `c-${company.slug}-${width(info)}`;
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const ids = await stockItem(admin, company, key, { price: 1250 }) as { itemId: number; warehouseId: number | null };
      const { offer, lines } = await offerFor(manager, company, key, ids);
      await markSent(manager, offer.id);
      await acceptViaApi(manager, offer.id, lines, 7, key);

      await login(page, 'operator', 'operator-e2e-password');
      await page.goto(cardPath(manager, offer.id));
      const chain = page.getByRole('region', { name: 'Цепочка' });
      await expect(chain.getByText('1 из 1 строк')).toBeVisible();
      await chain.getByRole('button', { name: 'Отменить согласие' }).click();
      await chain.getByRole('button', { name: 'Да, отменить согласие' }).click();
      await expect(chain.getByText('Согласия нет')).toBeVisible();
      await expect.poll(async () => (await (await request.get(`/api/commercial-offers/${offer.id}`, { headers: manager.headers })).json()).offer.stage).toBe('sent');

      const queue = await (await request.get('/api/crm/action-queue?bucket=accepted_no_invoice', { headers: manager.headers })).json();
      expect((queue.items as { offer: { id: number } | null }[]).map((item) => item.offer?.id)).not.toContain(offer.id);

      // Новое согласие после отмены записывается.
      await page.getByRole('button', { name: 'Клиент согласился', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Клиент согласился' });
      await sheet.getByRole('button', { name: 'Записать согласие' }).click();
      await expect(sheet).toHaveCount(0);
      await expect(chain.getByText('1 из 1 строк')).toBeVisible();
      await chain.getByText(/Согласованные строки/).click();
      await expect(chain.getByText(/10 из 10/)).toBeVisible();
    });

    test('an observer sees the chain and the check but has no acceptance buttons', async ({ page, request }, info) => {
      test.setTimeout(90_000);
      const key = `d-${company.slug}-${width(info)}`;
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const ids = await stockItem(admin, company, key, { price: 1250 }) as { itemId: number; warehouseId: number | null };
      const { offer, lines } = await offerFor(manager, company, key, ids);
      await markSent(manager, offer.id);
      await acceptViaApi(manager, offer.id, lines, 7, key);

      await login(page, 'observer', 'observer-e2e-password');
      await page.goto(cardPath(manager, offer.id, '&check=1'));
      const chain = page.getByRole('region', { name: 'Цепочка' });
      await expect(chain.getByText('1 из 1 строк')).toBeVisible();
      await expect(page.locator('#invoice-check').getByText('Нужна проверка')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Отменить согласие' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Клиент согласился', exact: true })).toHaveCount(0);
    });
  });
}
