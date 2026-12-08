const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const frontend = createRequire(join(__dirname, '../../../../sm-techno-web/package.json'));
const { chromium, test, expect } = frontend('@playwright/test');

const api = 'http://localhost:17481';
const crm = 'http://localhost:17480';
const mail = 'http://localhost:17482';
const legacyCompany = '00000000000000000000000000000001';
const dir = join(tmpdir(), 'sm-techno-release-mail-acceptance/synthetic');
const inbox = (page) => page.frameLocator('iframe[name=webmail]');

async function login(request, username, password) {
  const reply = await request.post(api + '/api/auth/login', { data: {username, password} });
  expect(reply.status()).toBe(200);
  return { Authorization: 'Bearer ' + (await reply.json()).token };
}

async function prepareAccount(request, admin, username, address, password) {
  const users = await request.get(api + '/api/users', {headers: admin});
  expect(users.status()).toBe(200);
  if (!(await users.json()).items.some(user => user.username === username)) {
    const created = await request.post(api + '/api/users', {
      headers: admin, data: {username, password, role: 'user', fullName: 'Mail acceptance'},
    });
    expect(created.status()).toBe(200);
  }
  const headers = await login(request, username, password);
  const existing = await request.get(api + '/api/mail/account', {headers});
  expect(existing.status()).toBe(200);
  if (!(await existing.json()).account) {
    const created = await request.post(api + '/api/mail/account', {
      headers: {...headers, 'X-Company-Id': legacyCompany}, data: {address, password},
    });
    expect(created.status()).toBe(200);
  }
  return headers;
}

async function open(page, request, headers) {
  await page.bringToFront();
  // A real loopback response establishes the CRM origin without mounting Next's app or dev client.
  const response = await page.goto(crm + '/api/health');
  expect(response.status()).toBe(200);
  expect(await response.headerValue('content-type')).toContain('application/json');
  await page.setContent('<!doctype html><iframe name="webmail" style="border:0;width:99vw;height:97vh"></iframe>');

  const issued = await request.post(api + '/api/mail/launch', {headers});
  expect(issued.status()).toBe(200);
  const {ticket, launchUrl} = await issued.json();
  expect(launchUrl).toBe(mail + '/webmail/');
  await page.evaluate(({ticket, launchUrl}) => {
    const form = Object.assign(document.createElement('form'), {method: 'post', action: launchUrl, target: 'webmail'});
    const input = Object.assign(document.createElement('input'), {type: 'hidden', name: 'crm_ticket', value: ticket});
    form.append(input);
    document.body.append(form);
    document.querySelector('iframe').addEventListener('load', () => form.remove(), {once: true});
    form.submit();
  }, {ticket, launchUrl});
  await expect.poll(() => inbox(page).locator('html').evaluate(() =>
    !!window.rcmail?.commands.compose && !window.rcmail.busy).catch(() => false)).toBe(true);
}

async function editor(frame) {
  const body = frame.locator('#composebody');
  await expect.poll(() => body.evaluate(() => !!window.rcmail.editor && !!window.rcmail.commands.send).catch(() => false)).toBe(true);
  return await body.evaluate(el => el.classList.contains('mce_editor'))
    ? frame.frameLocator('#composebody_ifr').locator('body') : body;
}

async function openHtmlEditor(mail) {
  await mail.locator('a.compose:visible').first().click();
  const format = mail.locator('#editor-selector');
  await expect.poll(() => format.evaluate(() =>
    !!window.rcmail?.commands['toggle-editor']).catch(() => false)).toBe(true);
  await format.evaluate((select) => {
    select.value = 'html';
    select.dispatchEvent(new Event('change', {bubbles: true}));
  });
  return mail.frameLocator('#composebody_ifr');
}

async function send(frame) {
  await frame.locator('#layout-content .send:visible').first().click();
  await expect(frame.getByText('Сообщение отправлено.', {exact: true})).toBeVisible();
}

test('the embedded inbox and HTML editor limit touch gestures to scrolling', async ({browser, request}) => {
  const [adminName, adminPass] = (await readFile(join(dir, 'crm-login.txt'), 'utf8')).split(/\r?\n/);
  const accounts = JSON.parse(await readFile(join(dir, 'tls/mailboxes.json'), 'utf8'));
  const admin = await login(request, adminName, adminPass);
  const headers = await prepareAccount(request, admin, 'mail-acceptance-sender', 'operator@ya.ru', accounts['operator@ya.ru']);
  const page = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true});
  try {
    await open(page, request, headers);
    const mail = inbox(page);
    await expect(mail.locator('html')).toHaveCSS('touch-action', 'pan-x pan-y');
    const editor = await openHtmlEditor(mail);
    await expect(editor.locator('html')).toHaveCSS('touch-action', 'pan-x pan-y');
    await expect(editor.locator('body')).toHaveCSS('font-size', '16px');
  } finally {
    await page.close();
  }
});

test('desktop app ignores a trackpad pinch inside the inbox and HTML editor', async ({request}, info) => {
  const [adminName, adminPass] = (await readFile(join(dir, 'crm-login.txt'), 'utf8')).split(/\r?\n/);
  const accounts = JSON.parse(await readFile(join(dir, 'tls/mailboxes.json'), 'utf8'));
  const admin = await login(request, adminName, adminPass);
  const headers = await prepareAccount(request, admin, 'mail-acceptance-sender', 'operator@ya.ru', accounts['operator@ya.ru']);
  const context = await chromium.launchPersistentContext(info.outputPath('chromium-app-profile'), {
    channel: 'chromium',
    headless: true,
    args: [`--app=${crm}/api/health`],
    viewport: { width: 1200, height: 900 },
  });
  try {
    const [page] = context.pages();
    await open(page, request, headers);
    const mail = inbox(page);
    await expect.poll(() => mail.locator('html').evaluate(() =>
      matchMedia('(display-mode: standalone)').matches)).toBe(true);

    const session = await context.newCDPSession(page);
    const expectUnchangedScale = async (target) => {
      await expect.poll(() => target.evaluate((element) => !element.dispatchEvent(
        new WheelEvent('wheel', { ctrlKey: true, cancelable: true, bubbles: true }),
      ))).toBe(true);
      const { x, y, width, height } = await target.boundingBox();
      await session.send('Input.synthesizePinchGesture', {
        x: Math.round(x + width / 2), y: Math.round(y + height / 2),
        scaleFactor: 1.5, relativeSpeed: 480, gestureSourceType: 'mouse',
      });
      expect(await page.evaluate(() => window.visualViewport.scale)).toBe(1);
    };
    await expectUnchangedScale(mail.locator('#layout-list'));
    await expectUnchangedScale(mail.frameLocator('#messagecontframe').locator('html'));
    const editor = await openHtmlEditor(mail);
    await expectUnchangedScale(editor.locator('html'));
  } finally {
    await context.close();
  }
});

test('two fixed TLS profiles exchange an attachment and reply, and company switch closes the native URL', async ({browser, request}) => {
  const [adminName, adminPass] = (await readFile(join(dir, 'crm-login.txt'), 'utf8')).split(/\r?\n/);
  const accounts = JSON.parse(await readFile(join(dir, 'tls/mailboxes.json'), 'utf8'));
  const admin = await login(request, adminName, adminPass);
  const profile = await request.put(api + '/api/mail/domain-profiles/example.test', {headers: admin, data: {provider: 'reg_ru'}});
  expect(profile.status()).toBe(200);
  const sender = await prepareAccount(request, admin, 'mail-acceptance-sender', 'operator@ya.ru', accounts['operator@ya.ru']);
  const receiver = await prepareAccount(request, admin, 'mail-acceptance-recipient', 'manager@example.test', accounts['manager@example.test']);
  const first = await browser.newPage();
  const second = await browser.newPage();
  try {
    await open(first, request, sender);
    const outgoing = inbox(first);
    await outgoing.locator('a.compose:visible').first().click();
    await expect(outgoing.locator('#compose-subject')).toBeVisible();
    const text = await editor(outgoing);
    const to = outgoing.locator('#compose_to input[type=text]:visible').first();
    await to.fill('manager@example.test');
    await to.press('Enter');
    const subject = 'Mail acceptance ' + randomUUID();
    await outgoing.locator('#compose-subject').fill(subject);
    await text.fill('Fixture body');
    const picker = first.waitForEvent('filechooser');
    await outgoing.locator('a.attach:visible').first().click();
    await (await picker).setFiles({name: 'acceptance.txt', mimeType: 'text/plain', buffer: Buffer.from(subject)});
    await expect(outgoing.locator('#attachment-list li:not(.uploading)')).toContainText('acceptance.txt');
    await send(outgoing);

    await open(second, request, receiver);
    const incoming = inbox(second);
    await incoming.locator('#messagelist').getByText(subject, {exact: true}).dblclick();
    await expect(incoming.locator('#messagebody')).toContainText('Fixture body');
    const attachment = incoming.locator('#attachment-list a.filename').first();
    const url = await attachment.evaluate(el => el.href);
    const getAttachment = () => second.context().request.get(url);
    const opened = await getAttachment();
    expect(opened.status()).toBe(200);
    expect(await opened.text()).toContain(subject);
    await incoming.locator('a.reply:visible:not(.disabled)').first().click();
    const reply = await editor(incoming);
    await incoming.locator('#compose-subject').fill('Reply ' + subject);
    await reply.fill('Fixture reply');
    await send(incoming);
    await outgoing.locator('a.refresh:visible').first().click();
    await outgoing.locator('#messagelist').getByText('Reply ' + subject, {exact: true}).dblclick();
    await expect(outgoing.locator('#messagebody')).toContainText('Fixture reply');
    expect((await request.post(api + '/api/mail/revoke', {headers: receiver})).status()).toBe(200);
    expect((await getAttachment()).status()).toBe(403);
    const proof = await readFile(join(__dirname, 'verify-runtime.php'));
    execFileSync('docker', ['exec', '-i', 'crm-mail-release-synthetic-roundcube-1', 'php'], {input: proof});
  } finally {
    await first.close();
    await second.close();
  }
});

function mailFixture(action, token, ...params) {
  return execFileSync('docker', [
    'exec', '-i', 'crm-mail-release-synthetic-mail_fixture-1', '/usr/bin/python3', '-', action, token, ...params,
  ], { input: require('node:fs').readFileSync(join(__dirname, 'reply_fixture.py')), encoding: 'utf8' });
}

test('CRM offer replies in the original thread and records only confirmed SMTP delivery', async ({page, request}) => {
  test.setTimeout(180_000);
  const [adminName, adminPass] = (await readFile(join(dir, 'crm-login.txt'), 'utf8')).split(/\r?\n/);
  const accounts = JSON.parse(await readFile(join(dir, 'tls/mailboxes.json'), 'utf8'));
  const admin = { ...await login(request, adminName, adminPass), 'X-Company-Id': legacyCompany };
  const path = '/api/incoming-mail';
  const user = 'mail-acceptance-recipient';
  const mailbox = 'manager@example.test';
  const customer = 'operator@ya.ru';
  const supplierName = 'mail-acceptance-supplier';
  const supplierPassword = accounts[customer];
  const profile = await request.put(api + '/api/mail/domain-profiles/example.test', {headers: admin, data: {provider: 'reg_ru'}});
  expect(profile.status()).toBe(200);
  const manager = { ...await prepareAccount(request, admin, user, mailbox, accounts[mailbox]), 'X-Company-Id': legacyCompany };

  async function sendApi(method, url, options) {
    const response = await request[method](api + url, options);
    expect(response.ok(), url + ' returned HTTP ' + response.status()).toBe(true);
    return response.json();
  }

  const {items: users} = await sendApi('get', '/api/users', {headers: admin});
  const managerId = users.find(({username}) => username === user).id;
  const supplierId = users.find(({username}) => username === supplierName)?.id
    ?? (await sendApi('post', '/api/users', {headers: admin, data: {
      username: supplierName, password: supplierPassword, role: 'supplier', fullName: 'Synthetic supplier',
    }})).user.id;
  await sendApi('put', `/api/companies/${legacyCompany}/members/${supplierId}`, {
    headers: admin, data: {role: 'supplier'},
  });
  const supplier = { ...await login(request, supplierName, supplierPassword), 'X-Company-Id': legacyCompany };
  const {account} = await sendApi('get', '/api/mail/account', {headers: manager});
  const settings = path + `/admin/users/${managerId}/settings?targetCompanyId=${legacyCompany}`;
  // A rebuilt synthetic IMAP container can have a new UIDVALIDITY while CRM keeps its volume.
  await sendApi('put', settings, {headers: admin, data: {enabled: false, mailboxIds: []}});
  await sendApi('put', settings, {headers: admin, data: {enabled: true, mailboxIds: [account.id]}});

  const {client} = await sendApi('post', '/api/crm/clients', {
    headers: manager, data: {documentName: 'Synthetic Quote Client ' + randomUUID()},
  });
  const cases = ['sent', 'refused', 'revoked', 'missing', 'recover'].map(label => ({
    label, token: `${label}-${randomUUID()}`, replyAddress: label === 'refused' ? 'unavailable@fixture.test' : customer,
  }));
  for (const {token, replyAddress} of cases) mailFixture('seed', token, replyAddress);
  const drafts = new Map();
  await expect.poll(async () => {
    const {drafts: rows} = await sendApi('get', path + '/drafts', {headers: manager});
    for (const {token} of cases) {
      const row = rows.find(({subject}) => subject?.endsWith(token));
      if (row) drafts.set(token, row);
    }
    return drafts.size;
  }, {timeout: 40_000, intervals: [1000, 2000]}).toBe(cases.length);

  const session = await sendApi('post', '/api/auth/login', {data: {username: user, password: accounts[mailbox] }});
  // The browser and API use the same live CRM session, including explicit lease revocation.
  const browserHeaders = {Authorization: 'Bearer ' + session.token, 'X-Company-Id': legacyCompany};
  await page.addInitScript((data) => localStorage.setItem('sm-techno-auth-session', JSON.stringify(data)), session);
  for (const {label, token, replyAddress} of cases) {
    const draft = drafts.get(token);
    const handoff = await sendApi('post', path + `/drafts/${draft.id}/handoff`, {
      headers: manager, data: {version: draft.version, confirmed: true, clientId: client.id,
        dueAt: new Date(Date.now() + 3600000).toISOString()},
    });
    const requestId = handoff.requestId;
    await sendApi('post', `/api/supply/${requestId}/claim`, {headers: supplier});
    await sendApi('post', `/api/supply/${requestId}/answer`, {headers: supplier, multipart: {
      operation_key: 'answer-' + token, body: 'Внутренний комментарий снабжения',
      files: {name: 'internal-supplier.txt', mimeType: 'text/plain', buffer: Buffer.from('Закупочная цена 517')},
    }});
    const {offer} = await sendApi('post', '/api/commercial-offers/from-draft', {headers: manager, data: {
      clientSource: 'local', clientId: client.id, requestId, operationKey: 'offer-' + token,
      lines: [{article: 'BRG-201', name: 'Подшипник', qty: 3, priceVat: 1500}],
    }});

    if (label === 'missing') mailFixture('delete', token);
    if (label === 'revoked') await page.setViewportSize({width: 390, height: 844});
    if (label === 'recover') await page.setViewportSize({width: 1440, height: 980});
    await page.goto(crm + `/requests?request=${requestId}&companyId=${legacyCompany}`);
    const panel = page.getByRole('region', {name: 'КП заявки'});
    await panel.getByRole('button', {name: 'Ответить клиенту с КП'}).click();
    const modal = page.getByRole('dialog', {name: 'Ответ клиенту с КП'});
    const frame = modal.frameLocator('iframe');
    const subject = `Re: Запрос запчастей ${token}`;
    const currentOffers = () => sendApi('get', `/api/requests/${requestId}/offers`, {headers: manager});
    const requestEvents = async () => (await sendApi('get', `/api/requests/${requestId}`, {headers: manager})).events
      .filter(({kind}) => kind === 'offer_emailed');
    if (label === 'missing') {
      await expect(modal.getByRole('alert')).toContainText('Исходное письмо перемещено, удалено или изменилось');
    } else {
      await expect(frame.locator('#compose-subject')).toHaveValue(subject);
      await expect(frame.locator('#compose_from')).toContainText(mailbox);
      await expect(frame.locator('#compose_to')).toContainText(replyAddress);
      await expect(frame.locator('#attachment-list li')).toHaveCount(1);
      await expect(frame.locator('#attachment-list li')).toContainText(offer.number);
      expect((await currentOffers()).offers[0].sent_at).toBeNull();
      expect(await requestEvents()).toHaveLength(0);
      const body = await editor(frame);
      await body.fill('Синтетическое письмо с клиентским КП');
      await expect(body).toHaveValue('Синтетическое письмо с клиентским КП');
      let sendResponse;
      if (label === 'revoked') {
        await sendApi('post', '/api/mail/revoke', {headers: browserHeaders});
        sendResponse = page.waitForResponse(response => new URL(response.url()).origin === mail
          && response.request().method() === 'POST');
      }
      const sendButton = frame.locator('#layout-content .send:visible').first();
      if (label === 'recover') {
        const webmail = 'crm-mail-release-synthetic-roundcube-1';
        const privateNetwork = 'crm-mail-release-synthetic_mail_bridge';
        const sending = sendButton.click();
        try {
          await expect.poll(() => mailFixture('receipt-ready', token).trim(), {
            timeout: 3500, intervals: [100],
          }).toBe('1');
          execFileSync('docker', ['network', 'disconnect', privateNetwork, webmail]);
          try {
            mailFixture('receipt-release', token);
            await sending;
            await expect(modal.getByRole('alert')).toContainText('Почтовый сервер принял письмо');
            expect((await currentOffers()).offers[0].sent_at).toBeNull();
            await page.goto('about:blank');
          } finally {
            execFileSync('docker', ['network', 'connect', privateNetwork, webmail]);
          }
        } finally {
          await sending;
        }

        expect((await currentOffers()).offers[0].sent_at).toBeNull();
        execFileSync('docker', ['restart', webmail]);
        await expect.poll(async () => (await request.get(mail + '/webmail/static.php/plugins/crm_mail/bridge.js')).status())
          .toBe(200);
        const replacement = await page.context().browser().newPage();
        try {
          await open(replacement, request, manager);
          await expect.poll(async () => (await requestEvents()).length, {timeout: 30_000}).toBe(1);
        } finally {
          await replacement.close();
        }
      } else {
        await sendButton.click();
      }
      if (sendResponse) expect((await sendResponse).status()).toBe(403);
      if (label === 'refused') {
        await expect(frame.getByText('Почтовый сервер отклонил письмо.', {exact: false})).toBeVisible();
        const retry = await request.post(api + `/api/requests/${requestId}/offers/${offer.id}/reply`, {headers: manager});
        expect(retry.status()).toBe(200);
      }
    }

    const readDelivery = () => JSON.parse(mailFixture('proof', token));
    if (label === 'sent' || label === 'recover') {
      if (label === 'sent') await expect(panel.getByText('КП отправлено клиенту.', {exact: true})).toBeVisible();
      const quoteFile = await request.get(api + `/api/commercial-offers/${offer.id}/download/output`, {headers: manager});
      expect(quoteFile.status()).toBe(200);
      const digest = require('node:crypto').createHash('sha256').update(await quoteFile.body()).digest('hex');
      expect(readDelivery()).toEqual([{
        from: mailbox, to: [customer], cc: '', bcc: '', subject,
        replyTo: `<${token}@fixture.test>`, references: `<previous-${token}@fixture.test> <${token}@fixture.test>`,
        body: 'Синтетическое письмо с клиентским КП', attachments: [{
          file: `КП_${offer.number}.xlsx`,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', sha256: digest,
        }],
      }]);
      expect((await currentOffers()).offers[0].sent_at).toBeTruthy();
      expect((await requestEvents()).map(({body}) => body)).toEqual([offer.number]);
      const offerDetail = await sendApi('get', `/api/commercial-offers/${offer.id}`, {headers: manager});
      expect(offerDetail.emailDeliveries.map(({recipient}) => recipient)).toEqual([customer]);
    } else {
      expect(readDelivery()).toEqual([]);
      expect((await currentOffers()).offers[0].sent_at).toBeNull();
      expect(await requestEvents()).toHaveLength(0);
    }
  }
});
