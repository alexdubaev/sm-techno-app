import { expect, test } from '@playwright/test';

test('switching companies in the inbox opens only the selected company mailbox without another login', async ({ page, request }) => {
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
  const mailbox = { id: 'mailbox-sirnice', address: 'operator@example.test', provider: 'reg_ru', revision: 1 };
  await page.route('**/api/mail/account', route => route.fulfill({ json: {
    account: route.request().headers()['x-company-id'] === sirnice.id ? mailbox : null,
  } }));
  await page.route('**/api/mail/launch', route => {
    expect(route.request().headers()['x-company-id']).toBe(sirnice.id);
    return route.fulfill({ json: { ticket: 'synthetic-ticket', launchUrl: webmail } });
  });
  await page.route(webmail, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><h1>Почта SIRNICE</h1>' +
      '<script>parent.postMessage({type:"sm-techno-mail",status:"ready"},"http://127.0.0.1:13000");</script>',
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

test('mail settings are separate and the inbox fits between CRM navigation and the mobile dock', async ({ page, request }) => {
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
  await page.route('**/api/mail/launch', route => route.fulfill({ json: { ticket: 'synthetic-ticket', launchUrl: webmail } }));
  await page.route(webmail, route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><h1>Входящие</h1><p>Контрольное письмо</p>' +
      '<script>parent.postMessage({type:"sm-techno-mail",status:"ready"},"http://127.0.0.1:13000");</script>',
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

  await page.goto('/crm/mail');
  const navigation = page.getByRole('navigation', { name: 'Разделы CRM' });
  const mailTab = navigation.getByRole('link', { name: /^Почта/ });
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
