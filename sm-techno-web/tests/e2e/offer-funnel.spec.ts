import path from 'node:path';

import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

// Этап 3 «Требует действия»: «Воронка КП» на /dashboard. Числа сверяются с длиной списков под ними
// на наборе, созданном в самом тесте (КП разных стадий, закрытие с причиной, ответ снабжения). Обе компании.

const legacyId = '00000000000000000000000000000001';
const screenshotDir = path.resolve(process.cwd(), '../.autopilot/2026-12-06-crm-action-queue--wip/screenshots');
const companies = [
  { label: 'СМ ТЕХНО', slug: 'smtechno', prefix: 'CMT', client: 'Клиент СМ ТЕХНО E2E', supplier: ['supplier', 'supplier-e2e-password'] },
  { label: 'SIRNICE', slug: 'sirnice', prefix: 'SRN', client: 'Тест-клиент SIRNICE E2E', supplier: ['supplier-sirnice', 'supplier-sirnice-e2e-password'] },
] as const;
type Company = (typeof companies)[number];
type Api = { request: APIRequestContext; headers: Record<string, string>; companyId: string };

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

/** Заявка менеджера, переданная в снабжение и отвеченная ценой: попадает в «Заявка → ответ снабжения». */
async function answeredRequest(api: Api, company: Company, title: string) {
  const created = await api.request.post('/api/requests', {
    headers: api.headers,
    data: { title, contact_name: 'Тестовый контакт', contact_phone: '555-0101', operation_key: `f-${title}`.replace(/\W/g, '-').slice(0, 100), client_id: await clientId(api, company) },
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

type OfferRecord = { id: number; number: string };

async function stockOffer(api: Api, company: Company, label: string, opts: { manualClient?: string } = {}) {
  const lines = [{ name: `${label} позиция`, article: `${company.prefix}-100`, qty: 2, priceVat: 1250, deliveryTime: 'в наличии' }];
  // Подпись по-русски, поэтому ключ собираем из случайной части, а не из подписи.
  const key = `o-${Math.random().toString(36).slice(2, 12)}-${Date.now()}`;
  const body = opts.manualClient
    ? { clientSource: 'manual', clientName: opts.manualClient, notes: '', lines, operationKey: key }
    : { clientSource: 'local', clientId: await clientId(api, company), notes: '', lines, operationKey: key };
  const created = await api.request.post('/api/commercial-offers/from-draft', { headers: api.headers, data: body });
  expect(created.ok(), await created.text()).toBe(true);
  return (await created.json()).offer as OfferRecord;
}

async function markSent(api: Api, id: number) {
  const response = await api.request.post(`/api/commercial-offers/${id}/mark-sent`, { headers: api.headers, data: { sentTo: '', notes: '' } });
  expect(response.ok(), await response.text()).toBe(true);
}

const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const digits = (text: string | null) => Number((text ?? '').replace(/\D/g, ''));

for (const company of companies) {
  test.describe(company.label, () => {
    test('every number opens a list of the same length; definitions, coverage and «Не сверено» are shown', async ({ page, request }, info) => {
      test.setTimeout(240_000);
      const suffix = `${company.slug}-${info.project.name}`;
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const admin = await apiFor(request, company, 'admin', 'admin-e2e-password');

      // Набор: ответ снабжения; КП: отправлено без перезвона, отправлено с перезвоном, закрыто с причиной «Цена», черновик; чужое КП admin.
      await answeredRequest(manager, company, `Воронка заявка ${suffix}`);
      const idle = await stockOffer(manager, company, `Воронка без шага ${suffix}`);
      const planned = await stockOffer(manager, company, `Воронка с перезвоном ${suffix}`);
      const lost = await stockOffer(manager, company, `Воронка потеря ${suffix}`);
      const draft = await stockOffer(manager, company, `Воронка черновик ${suffix}`);
      const foreign = await stockOffer(admin, company, `Воронка чужое ${suffix}`, { manualClient: `Чужой клиент ${suffix}` });
      for (const offer of [idle, planned, lost, foreign]) await markSent(offer === foreign ? admin : manager, offer.id);
      const callback = await request.post(`/api/commercial-offers/${planned.id}/callback`, {
        headers: manager.headers, data: { dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(), operationKey: `cb-${suffix}-funnel` },
      });
      expect(callback.ok(), await callback.text()).toBe(true);
      const closed = await request.post(`/api/commercial-offers/${lost.id}/close`, { headers: manager.headers, data: { reason: 'price', note: '' } });
      expect(closed.ok(), await closed.text()).toBe(true);

      await login(page, 'admin', 'admin-e2e-password');
      await page.goto(`/dashboard?companyId=${manager.companyId}`);
      const funnel = page.getByRole('region', { name: 'Воронка КП' });
      await expect(funnel).toBeVisible();
      await expect(funnel.locator('[data-metric]')).toHaveCount(8);

      // Подписи периода, знаменателя и источника у каждой метрики; конверсия — «Не сверено», не число.
      for (const card of await funnel.locator('[data-metric]').all()) {
        await expect(card).toContainText(/Период \d\d\.\d\d\.\d{4} — \d\d\.\d\d\.\d{4} \(МСК\)|На сегодня/);
        await expect(card).toContainText('знаменатель:');
        await expect(card).toContainText('источник:');
      }
      const paid = funnel.locator('[data-metric="paid_conversion"]');
      await expect(paid).toContainText('Не сверено');
      await expect(paid).not.toContainText('%');
      await expect(paid.getByRole('button')).toHaveCount(0);
      const coverage = funnel.getByRole('region', { name: 'Покрытие данных' });
      await expect(coverage).toContainText('Заявки есть с');
      await expect(coverage).toContainText('восстановлена из прежней отметки');

      // Число = длина списка, для каждой метрики с источником.
      const listFor = async (id: string) => {
        const card = funnel.locator(`[data-metric="${id}"]`);
        const title = await card.getByRole('heading').innerText();
        const button = card.getByRole('button').first();
        if (info.project.use.hasTouch) {
          // The mobile dock overlays the bottom edge of the scrolling dashboard.
          await button.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }));
          await button.tap();
        } else {
          await button.click();
        }
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        const list = funnel.getByRole('region', { name: `Список: ${title}`, exact: true });
        await expect(list).toBeVisible();
        await expect(list.getByText(/Загрузка/)).toHaveCount(0);
        return list;
      };
      const ids = ['supply_response', 'answer_to_send', 'sent_chains', 'accepted', 'no_next_step', 'loss_reasons', 'no_contact_share'];
      for (const id of ids) {
        const card = funnel.locator(`[data-metric="${id}"]`);
        const button = card.getByRole('button').first();
        const expected = digits(await button.textContent());
        const list = await listFor(id);
        if (expected === 0) await expect(list.getByText('Записей нет.', { exact: true })).toBeVisible();
        await expect(list.locator('tbody').getByRole('row'), `метрика ${id}`).toHaveCount(expected);
      }

      // Содержимое известного набора.
      let list = await listFor('sent_chains');
      for (const offer of [idle, planned, lost, foreign]) await expect(list.getByRole('link', { name: new RegExp(`КП ${offer.number}$`) })).toBeVisible();
      await expect(list.getByRole('link', { name: new RegExp(`КП ${draft.number}$`) })).toHaveCount(0);
      list = await listFor('no_next_step');
      await expect(list.getByRole('link', { name: new RegExp(`КП ${idle.number}$`) })).toBeVisible();
      await expect(list.getByRole('link', { name: new RegExp(`КП ${planned.number}$`) })).toHaveCount(0);
      await expect(list.getByRole('link', { name: new RegExp(`КП ${lost.number}$`) })).toHaveCount(0);
      const lossCard = funnel.locator('[data-metric="loss_reasons"]');
      const priceRow = lossCard.getByRole('button', { name: /^Цена/ });
      const priceCount = digits((await priceRow.textContent())?.match(/Цена\s*(\d+)/)?.[1] ?? '');
      await priceRow.click();
      list = funnel.getByRole('region', { name: 'Список: Причины потери: Цена' });
      await expect(list.getByRole('link', { name: new RegExp(`КП ${lost.number}$`) })).toBeVisible();
      await expect.poll(async () => (await list.getByRole('row').count()) - 1).toBe(priceCount);

      // Фильтр ответственного убирает чужое КП из цепочек.
      await funnel.getByLabel('Ответственный').selectOption({ label: 'E2E Operator' });
      list = await listFor('sent_chains');
      await expect(list.getByRole('link', { name: new RegExp(`КП ${idle.number}$`) })).toBeVisible();
      await expect(list.getByRole('link', { name: new RegExp(`КП ${foreign.number}$`) })).toHaveCount(0);
      await funnel.getByLabel('Ответственный').selectOption({ label: 'Все' });

      // Сравнение двух периодов: два столбца, обе метрики.
      await funnel.getByRole('button', { name: 'Сравнить периоды' }).click();
      const compare = funnel.getByRole('region', { name: 'Сравнение периодов' });
      await expect(compare.locator('tr[data-compare]')).toHaveCount(2);
      await expect(compare.locator('tr[data-compare="no_contact_share"] td')).toHaveCount(2);

      if (info.project.name === 'chromium-390') expect(await noOverflow(page)).toBe(true);
      if (/^chromium-(390|1280)$/.test(info.project.name)) {
        await page.waitForLoadState('networkidle');
        await funnel.scrollIntoViewIfNeeded();
        await funnel.screenshot({ path: path.join(screenshotDir, `${company.slug}-offer-funnel-${info.project.name.replace('chromium-', '')}.png`) });
      }
    });

    test('an observer sees the funnel and a manager is refused', async ({ page, request }) => {
      test.setTimeout(90_000);
      const manager = await apiFor(request, company, 'operator', 'operator-e2e-password');
      const refused = await request.get('/api/crm/offer-funnel', { headers: manager.headers });
      expect(refused.status()).toBe(403);

      await login(page, 'observer', 'observer-e2e-password');
      await page.goto(`/dashboard?companyId=${manager.companyId}`);
      await expect(page.getByRole('region', { name: 'Воронка КП' })).toBeVisible();
      await expect(page.locator('[data-metric]')).toHaveCount(8);
    });
  });
}
