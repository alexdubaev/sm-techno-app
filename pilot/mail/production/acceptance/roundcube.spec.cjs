const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');
const frontend = createRequire(join(__dirname, '../../../../sm-techno-web/package.json'));
const { test, expect } = frontend('@playwright/test');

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
    await mail.locator('a.compose:visible').first().click();
    const format = mail.locator('#editor-selector');
    await expect.poll(() => format.evaluate(() =>
      !!window.rcmail?.commands['toggle-editor']).catch(() => false)).toBe(true);
    await format.evaluate((select) => {
      select.value = 'html';
      select.dispatchEvent(new Event('change', {bubbles: true}));
    });
    const editor = mail.frameLocator('#composebody_ifr');
    await expect(editor.locator('html')).toHaveCSS('touch-action', 'pan-x pan-y');
    await expect(editor.locator('body')).toHaveCSS('font-size', '16px');
  } finally {
    await page.close();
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
