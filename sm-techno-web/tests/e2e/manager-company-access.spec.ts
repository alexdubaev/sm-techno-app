import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const legacy = "00000000000000000000000000000001";
const password = "manager-company-fixture";

async function login(page: Page, path: string, username: string, pass: string) {
  await page.goto(path);
  await page.getByLabel("Логин", { exact: true }).fill(username);
  await page.getByPlaceholder("Введите пароль").fill(pass);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

async function apiSession(request: APIRequestContext, username: string, pass: string) {
  const response = await request.post("/api/auth/login", { data: { username, password: pass } });
  expect(response.ok()).toBeTruthy();
  const loginResult = await response.json();
  return { headers: { Authorization: "Bearer " + loginResult.token }, userId: loginResult.user.id as number };
}

test("manager company selection and revocation take effect for an open session", async ({ page, browser, request }, info) => {
  test.setTimeout(120_000);
  await login(page, "/settings/users", "admin", "admin-e2e-password");
  await expect(page.getByRole("button", { name: "Новый пользователь", exact: true })).toBeVisible();
  const admin = await apiSession(request, "admin", "admin-e2e-password");
  const companiesResponse = await request.get("/api/companies", { headers: admin.headers });
  const companies: { items: { id: string; name: string }[] } = await companiesResponse.json();
  const sirnice = companies.items.find((company) => company.name === "SIRNICE")!.id;
  const people = [
    { suffix: "sirnice", names: ["SIRNICE"], ids: [sirnice] },
    { suffix: "legacy", names: ["СМ ТЕХНО"], ids: [legacy] },
    { suffix: "both", names: ["СМ ТЕХНО", "SIRNICE"], ids: [legacy, sirnice] },
  ];
  const groupName = "Доступ менеджера к компаниям";
  for (const person of people) {
    const username = "company-" + info.project.name + "-" + person.suffix;
    if (person.suffix === "sirnice") {
      await page.goto("/settings?companyId=" + sirnice);
      await expect(page.getByRole("link", { name: /Интеграция с 1С/ })).toHaveAttribute("href", "/settings/onec?companyId=" + sirnice);
      await expect(page.getByRole("button", { name: "Команды iPhone" })).toBeVisible();
      await page.getByRole("link", { name: /Пользователи.*Учетные записи/ }).click();
      await expect(page).toHaveURL("/settings/users?companyId=" + sirnice);
    }
    await expect(page.getByRole("searchbox", { name: "Поиск пользователей" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Управление участниками компании" })).toBeVisible();
    await page.getByRole("button", { name: "Новый пользователь", exact: true }).click();
    await page.getByLabel("ФИО").fill(username);
    await page.getByLabel("Логин", { exact: true }).fill(username);
    await page.getByLabel("Пароль CRM", { exact: true }).fill(password);
    await page.getByLabel("Повторите пароль", { exact: true }).fill(password);
    const group = page.getByRole("group", { name: groupName });
    await expect(group.getByRole("checkbox", { checked: true })).toHaveCount(1);
    const current = person.suffix === "sirnice" ? "SIRNICE" : "СМ ТЕХНО";
    await expect(group.getByRole("checkbox", { name: current, exact: true })).toBeChecked();
    for (const name of person.names) await group.getByRole("checkbox", { name, exact: true }).check();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Создать пользователя", exact: true }).click();
    await expect(page.getByText("Пользователь создан.")).toBeVisible();
    if (person.suffix === "sirnice") {
      await expect(page.getByRole("heading", { name: "Обработка входящих писем" })).toBeVisible();
      await page.getByLabel("ФИО").fill(username + " updated");
      await page.getByRole("button", { name: "Сохранить изменения" }).click();
      await expect(page.getByText("Изменения сохранены.")).toBeVisible();
      await expect(page).toHaveURL("/settings/users?companyId=" + sirnice);
    }
    const actor = await apiSession(request, username, password);
    const access = await (await request.get("/api/companies", { headers: actor.headers })).json();
    expect(access.items.map((company: { id: string }) => company.id)).toEqual(person.ids);
    if (person.suffix !== "both") await page.goto("/settings/users?companyId=" + legacy);
  }

  const username = "company-" + info.project.name + "-both";
  const actor = await apiSession(request, username, password);
  const scoped = (id: string) => ({ ...actor.headers, "X-Company-Id": id });
  const created = await request.post("/api/crm/clients", {
    headers: scoped(legacy), data: { documentName: "Синтетический клиент " + info.project.name },
  });
  expect(created.status()).toBe(201);
  const client = (await created.json()).client;
  const managerContext = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
  try {
    const manager = await managerContext.newPage();
    await login(manager, "/settings", username, password);
    const selector = manager.getByRole("combobox", { name: "Компания", exact: true });
    await selector.selectOption(sirnice);
    await expect(manager).toHaveURL(new RegExp("companyId=" + sirnice));
    await manager.goto("/settings?companyId=" + sirnice);
    await expect(selector.locator("option:checked")).toHaveText("SIRNICE");
    await selector.selectOption(legacy);
    await expect(manager).toHaveURL(new RegExp("companyId=" + legacy));
    const edit = page.getByRole("group", { name: groupName });
    await edit.getByRole("checkbox", { name: "СМ ТЕХНО", exact: true }).uncheck();
    await expect(edit.getByRole("status")).toContainText("iPhone будут отключены");
    await page.getByRole("button", { name: "Сохранить изменения", exact: true }).click();
    await expect(page.getByText("Изменения сохранены.")).toBeVisible();

    for (const route of ["/api/crm/clients", "/api/crm/clients/" + client.id, "/api/crm/export?scope=all"]) {
      expect((await request.get(route, { headers: scoped(legacy) })).status()).toBe(403);
    }
    const deniedView = await request.post("/api/crm/export", {
      headers: scoped(legacy), data: { clientIds: [client.id] },
    });
    expect(deniedView.status()).toBe(403);
    expect((await request.get("/api/crm/clients", { headers: scoped(sirnice) })).ok()).toBeTruthy();
    expect((await request.get("/api/crm/export?scope=all", { headers: scoped(sirnice) })).ok()).toBeTruthy();
    await manager.goto("/crm?view=clients&companyId=" + legacy);
    await expect(manager.getByText(/Компания недоступна/)).toBeVisible();
    await manager.getByRole("link", { name: "SIRNICE", exact: true }).click();
    await expect(manager).toHaveURL(new RegExp("companyId=" + sirnice));
  } finally {
    await managerContext.close();
  }
});
