import { expect, test } from '@playwright/test';

test('switching companies in the inbox opens only the selected company mailbox without another login', async ({ page, request, baseURL }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBe(true);
  const session = await login.json();
  const companies = await request.get('/api/companies', { headers: { Authorization: `Bearer ${session.token}` } });
  expect(companies.ok()).toBe(true);
  const { items } = await companies.json() as { items: { id: string; name: string; isLegacy: boolean }[] };
  const sirnice = items.find(company => company.name === 'SIRNICE')!;
  const techno = items.find(company => company.isLegacy)!;
  await page.addInitScript(saved => {
    if (sessionStorage.getItem('mail-switch-test-started')) return;
    sessionStorage.setItem('mail-switch-test-started', 'yes');
    localStorage.setItem('sm-techno-auth-session', JSON.stringify(saved));
  }, session);

  const webmail = 'http://127.0.0.1:18000/webmail/';
  // Запуск почты сам сообщает, что ящик не подключён: отдельный запрос учётной записи не нужен.
  await page.route('**/api/mail/launch', route => route.request().headers()['x-company-id'] === sirnice.id
    ? route.fulfill({ json: { ticket: 'synthetic-ticket', launchUrl: webmail } })
    : route.fulfill({ status: 404, json: { detail: 'Почтовый ящик не подключён.' } }));
  await page.route(webmail, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><h1>Почта SIRNICE</h1>' +
      `<script>parent.postMessage({type:"sm-techno-mail",status:"ready"},${JSON.stringify(baseURL)});</script>`,
  }));

  const companySwitch = page.getByRole('combobox', { name: 'Компания', exact: true });
  const inbox = page.frameLocator('iframe[title="Почта CRM"]');
  await page.goto(`/crm/mail?companyId=${sirnice.id}`);
  await expect(inbox.getByRole('heading', { name: 'Почта SIRNICE' })).toBeVisible();
  await companySwitch.selectOption(techno.id);
  await expect(page).toHaveURL(url => url.pathname === '/crm/mail' && url.searchParams.get('companyId') === techno.id);
  await expect(page.getByText('Почтовый ящик не подключён.')).toBeVisible();
  await expect(page.locator('iframe[title="Почта CRM"]')).toHaveCount(0);
  await companySwitch.selectOption(sirnice.id);
  await expect(page).toHaveURL(url => url.pathname === '/crm/mail' && url.searchParams.get('companyId') === sirnice.id);
  await expect(inbox.getByRole('heading', { name: 'Почта SIRNICE' })).toBeVisible();
});

test('both companies keep CRM actions reachable at the available width', async ({ page, request }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBe(true);
  const session = await login.json();
  const companies = await request.get('/api/companies', { headers: { Authorization: `Bearer ${session.token}` } });
  expect(companies.ok()).toBe(true);
  const { items } = await companies.json() as { items: { id: string; name: string; isLegacy: boolean }[] };
  await page.addInitScript(saved => localStorage.setItem('sm-techno-auth-session', JSON.stringify(saved)), session);

  const longName = 'Поставка'.repeat(14);
  await page.route(/\/api\/crm\/tabs(?:\?|$)/, route => route.fulfill({ json: {
    items: [{ id: 211, name: longName, systemKind: 'custom', sortOrder: 1 }],
  } }));
  await page.route('**/api/incoming-mail/drafts', route => route.fulfill({ json: {
    available: true, drafts: [], stats: { pending: 123, acceptedUnchanged: 0, acceptedEdited: 0, rejected: 0 },
  } }));
  const main = page.getByRole('main');
  const nav = page.getByRole('navigation', { name: 'Разделы CRM' });
  const mobile = page.viewportSize()!.width < 768;
  const overflow = () => main.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

  for (const company of [items.find(company => company.isLegacy)!, items.find(company => company.name === 'SIRNICE')!]) {
    await page.goto(`/crm?companyId=${company.id}`);
    // Плитки занимают всю ширину главной: их правый край совпадает с краем навигации.
    const attention = main.getByRole('list', { name: 'Ключевые показатели' });
    await expect(attention).toBeVisible();
    const [panelBox, navBox] = await Promise.all([attention.boundingBox(), nav.boundingBox()]);
    expect(Math.abs(panelBox!.x + panelBox!.width - navBox!.x - navBox!.width)).toBeLessThanOrEqual(1);
    await expect.poll(overflow).toBeLessThanOrEqual(1);

    await nav.getByRole('link', { name: 'Клиенты', exact: true }).click();
    if (mobile) {
      const list = main.getByRole('combobox', { name: 'Список клиентов' });
      await list.press('Enter');
      const longOption = page.getByRole('option', { name: longName });
      await expect(longOption).toBeVisible();
      await page.getByRole('option', { name: /^Архив/ }).click();
      await expect(list).toHaveText(/Архив/);
    } else {
      const tabs = main.getByRole('navigation', { name: 'Вкладки CRM' });
      await expect(tabs.getByRole('button', { name: longName, exact: true })).toBeVisible();
      const archive = main.getByRole('button', { name: /^Архив/ });
      await expect(archive).toBeEnabled();
      const [tabsBox, archiveBox] = await Promise.all([tabs.boundingBox(), archive.boundingBox()]);
      expect(archiveBox!.x).toBeGreaterThan(tabsBox!.x + tabsBox!.width);
      expect(archiveBox!.y).toBeGreaterThanOrEqual(tabsBox!.y);
      expect(archiveBox!.y + archiveBox!.height).toBeLessThanOrEqual(tabsBox!.y + tabsBox!.height);
      await archive.press('Enter');
      await expect(archive).toHaveAttribute('aria-pressed', 'true');
    }
    await expect.poll(overflow).toBeLessThanOrEqual(1);

    await nav.getByRole('link', { name: 'Заявки', exact: true }).click();
    await expect(main.getByRole('group', { name: 'Отбор заявок' }).getByRole('searchbox')).toBeVisible();
    const drafts = main.getByRole('link', { name: /^Почтовые черновики/ });
    await expect(drafts).toBeVisible();
    await expect(drafts).toHaveAttribute('href', `/requests/incoming-mail?companyId=${company.id}`);
    const filterSheet = page.getByRole('dialog', { name: 'Фильтры' });
    if (mobile) {
      await main.getByRole('button', { name: /^Фильтры/ }).press('Enter');
      await expect(filterSheet).toBeVisible();
    }
    const listView = (mobile ? filterSheet : main).getByRole('group', { name: 'Вид заявок' }).getByRole('button', { name: 'Список' });
    await listView.press('Enter');
    await expect(listView).toHaveAttribute('aria-pressed', 'true');
    if (mobile) {
      await page.keyboard.press('Escape');
      await expect(filterSheet).toHaveCount(0);
    }
    const menu = main.getByRole('group', { name: 'Действия с заявками' }).getByRole('button', { name: 'Настройки заявок' });
    await menu.press('Enter');
    const settings = page.getByRole('dialog', { name: 'Настройки заявок' });
    await expect(settings).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
    await expect(main.getByRole('button', { name: 'Новая заявка' })).toBeVisible();
    await expect.poll(overflow).toBeLessThanOrEqual(1);
  }
});

test('mail settings are separate and the inbox fits between CRM navigation and the mobile dock', async ({ page, request, baseURL }) => {
  const login = await request.post('/api/auth/login', { data: { username: 'admin', password: 'admin-e2e-password' } });
  expect(login.ok()).toBe(true);
  await page.addInitScript(session => localStorage.setItem('sm-techno-auth-session', JSON.stringify(session)), await login.json());

  const mailbox = { id: 'mailbox-test', address: 'operator@example.test', provider: 'reg_ru', revision: 1 };
  const webmail = 'http://127.0.0.1:18000/webmail/';
  let connected = false;
  let answerUnread = true;
  await page.route('**/api/requests?mine=1', route => route.fulfill({
    json: { requests: [{ answer_unread: answerUnread }, { answer_unread: false }] },
  }));
  await page.route('**/api/supply', route => route.fulfill({
    json: { requests: [{ supply_status: 'pending' }, { supply_status: 'claimed' }, { supply_status: 'answered' }] },
  }));
  await page.route('**/api/crm/action-queue', route => route.fulfill({
    json: { counts: { answer_no_offer: 2, offer_not_sent: 1, contact_due: 3, accepted_no_invoice: 1, contact_due_urgent: 1 } },
  }));
  await page.route('**/api/mail/account', async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ address: mailbox.address, password: 'synthetic-mail-password' });
      connected = true;
    }
    await route.fulfill({ json: { account: connected ? mailbox : null } });
  });
  await page.route('**/api/mail/unread', route => route.fulfill({
    json: connected
      ? { status: 'ok', accountId: mailbox.id, count: 123 }
      : { status: 'unconfigured', accountId: null, count: null },
  }));
  // Как настоящий backend: без подключённого ящика запуск отвечает 404, после подключения выдаёт тикет.
  await page.route('**/api/mail/launch', route => connected
    ? route.fulfill({ json: { ticket: 'synthetic-ticket', launchUrl: webmail } })
    : route.fulfill({ status: 404, json: { detail: 'Почтовый ящик не подключён.' } }));
  await page.route(webmail, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><h1>Входящие</h1><p>Контрольное письмо</p>' +
      `<script>parent.postMessage({type:"sm-techno-mail",status:"ready"},${JSON.stringify(baseURL)});</script>`,
  }));

  await page.goto('/crm/mail');
  await expect(page.getByText('Почтовый ящик не подключён.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Подключить ящик' })).toHaveCount(0);
  await expect(page.getByText('Профили доменов почты')).toHaveCount(0);

  await page.goto('/settings');
  await page.getByRole('link', { name: 'Почта', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/mail(?:\?|$)/);
  await page.getByLabel('Адрес электронной почты').fill(mailbox.address);
  await page.getByLabel('Пароль почты', { exact: true }).fill('synthetic-mail-password');
  await page.getByRole('button', { name: 'Подключить ящик' }).click();
  await expect(page.getByText(mailbox.address)).toBeVisible();
  await expect(page.getByLabel('Новый пароль почты')).not.toBeVisible();
  await page.getByText('Сменить пароль', { exact: true }).click();
  await expect(page.getByLabel('Новый пароль почты')).toBeVisible();
  if (await page.evaluate(() => matchMedia('(pointer: coarse)').matches)) {
    await expect(page.getByLabel('Новый пароль почты')).toHaveCSS('font-size', '16px');
  }
  await expect(page.getByLabel('Домен', { exact: true })).not.toBeVisible();
  await page.getByText('Профили доменов почты', { exact: true }).click();
  await expect(page.getByLabel('Домен', { exact: true })).toBeVisible();
  await expect(page.getByTitle('Почта CRM')).toHaveCount(0);

  // Пока открыта почта, бейдж не опрашивает backend: счётчик берём на другой странице CRM и входим в почту из меню.
  await page.goto('/crm?view=clients');
  const navigation = page.getByRole('navigation', { name: 'Разделы CRM' });
  const mailTab = navigation.getByRole('link', { name: /^Почта/ });
  await expect(mailTab.getByText('123', { exact: true })).toBeVisible();
  await mailTab.click();
  await expect(page).toHaveURL(/\/crm\/mail(?:\?|$)/);
  const iframe = page.getByTitle('Почта CRM');
  await expect(iframe.contentFrame().getByRole('heading', { name: 'Входящие' })).toBeVisible();
  await expect(page.getByText('Открываем почту…')).toHaveCount(0);
  await expect(mailTab).toHaveAttribute('aria-current', 'page');
  await expect(mailTab).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(mailTab.getByText('123', { exact: true })).toBeVisible();
  const requestsTab = navigation.getByRole('link', { name: 'Заявки', exact: true });
  await expect(requestsTab).toHaveAccessibleDescription('Непрочитанных ответов снабжения: 1');
  await expect(navigation.getByRole('link', { name: 'Снабжение', exact: true })).toHaveAccessibleDescription('Заявок без ответа: 2');
  await expect(navigation.getByRole('link', { name: 'Требует действия', exact: true })).toHaveCount(0);
  await expect(page.getByText('Профили доменов почты')).toHaveCount(0);
  await expect(page.getByLabel('Новый пароль почты')).toHaveCount(0);

  const dock = page.getByRole('navigation', { name: 'Основная навигация' });
  await expect.poll(async () => {
    const [mail, navigation] = await Promise.all([iframe.boundingBox(), dock.isVisible().then(visible => visible ? dock.boundingBox() : null)]);
    const bottom = navigation?.y ?? page.viewportSize()!.height;
    return mail ? bottom - mail.y - mail.height : Infinity;
  }).toBeLessThanOrEqual(24);

  if (page.viewportSize()!.width < 768) {
    for (const width of [page.viewportSize()!.width, 320]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => navigation.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await expect.poll(() => navigation.locator('.crm-section-label:visible').evaluateAll(labels => labels.every(label => {
        const range = document.createRange();
        range.selectNodeContents(label);
        const text = range.getBoundingClientRect();
        const tab = label.closest('a');
        const link = tab?.getBoundingClientRect();
        const badge = tab?.querySelector('.crm-section-counter')?.getBoundingClientRect();
        return link && range.getClientRects().length === 1 && text.left >= link.left - 1 && text.right <= link.right + 1
          && (!badge || (badge.left >= text.right - 1 && badge.right <= link.right + 1
            && Math.abs((badge.top + badge.bottom) - (text.top + text.bottom)) <= 4));
      }))).toBe(true);
      await expect.poll(async () => {
        const [mail, dock] = await Promise.all([
          iframe.boundingBox(),
          page.getByRole('navigation', { name: 'Основная навигация' }).boundingBox(),
        ]);
        return mail && dock && mail.height >= 256 && mail.y + mail.height <= dock.y;
      }).toBe(true);
    }
  }
  answerUnread = false;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(requestsTab.getByText('1', { exact: true })).toHaveCount(0);
});
