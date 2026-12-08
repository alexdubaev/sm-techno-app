import { expect, test, type Page } from "@playwright/test";

const TEST_PASSWORD = "observer-browser-fixture";

async function login(page: Page, path: string, username: string, password: string) {
  await page.goto(path);
  await page.getByLabel("Логин", { exact: true }).fill(username);
  await page.getByPlaceholder("Введите пароль").fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).press("Enter");
}

async function crmArchiveAction(page: Page) {
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await page.getByRole("combobox", { name: "Список клиентов", exact: true }).click();
    return page.getByRole("listbox").getByRole("option", { name: /^Архив/ });
  }
  return page.getByRole("button", { name: /^Архив/ }).filter({ visible: true }).first();
}

test("an assigned observer can browse across companies without editing controls", async ({ page }, testInfo) => {
  const username = `observer-${testInfo.project.name}`;
  await login(page, "/settings/users", "admin", "admin-e2e-password");
  await page.getByRole("button", { name: "Новый пользователь", exact: true }).click();
  await page.getByLabel("ФИО").fill("Тестовый наблюдатель");
  await page.getByLabel("Логин", { exact: true }).fill(username);
  await page.getByRole("combobox", { name: /^Роль/ }).selectOption("observer");
  await page.getByLabel("Пароль СМ ТЕХНО", { exact: true }).fill(TEST_PASSWORD);
  await page.getByLabel("Повторите пароль", { exact: true }).fill(TEST_PASSWORD);
  await page.getByRole("button", { name: "Создать пользователя", exact: true }).click();
  await expect(page.getByText("Пользователь создан.")).toBeVisible();

  await page.goto("/settings/companies");
  for (const name of ["СМ ТЕХНО", "SIRNICE"]) {
    await page.getByLabel("Компания для управления").selectOption({ label: name });
    await page.getByLabel("Точный логин").fill(username);
    await page.getByRole("button", { name: "Найти", exact: true }).press("Enter");
    await page.getByRole("button", { name: "Добавить наблюдателя", exact: true }).click();
    await expect(page.getByText("Доступ сотрудника обновлён.")).toBeVisible();
  }

  const more = page.getByRole("button", { name: "Ещё", exact: true });
  if (await more.isVisible()) await more.click();
  await page.getByRole("button", { name: "Выйти", exact: true }).filter({ visible: true }).click();
  await login(page, "/dashboard", username, TEST_PASSWORD);
  await expect(page.getByRole("button", { name: "Выбрать дату" })).toBeVisible();

  const writeRequests: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/") && !["GET", "HEAD"].includes(request.method())) {
      writeRequests.push(`${request.method()} ${path}`);
    }
  });

  await page.getByRole("button", { name: "Банковские выписки" }).click();
  await expect(page.getByRole("heading", { name: "История загрузок" })).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.goto("/work-with-price");
  await expect(page.getByRole("heading", { name: "Работа с прайсом", exact: true })).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.goto("/commercial-offers/new");
  await expect(page.getByRole("link", { name: "Журнал КП" }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.locator('input[type="file"]')).toHaveCount(0);

  await page.goto("/crm");
  const sections = page.getByRole("navigation", { name: "Разделы CRM" });
  if ((page.viewportSize()?.width ?? 0) < 768) {
    await expect(sections.getByRole("link", { name: "Заявки", exact: true })).toBeVisible();
    await expect(sections.getByRole("link", { name: "Снабжение", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Новая заявка", exact: true })).toHaveCount(0);
  }
  await sections.getByRole("link", { name: "Клиенты", exact: true }).click();
  await expect(await crmArchiveAction(page)).toBeVisible();

  await page.goto("/settings");
  const company = page.getByRole("combobox", { name: "Компания", exact: true });
  const [companyId] = await company.selectOption({ label: "SIRNICE" }, { timeout: 5000 });
  expect(companyId).toBeTruthy();
  await expect(page).toHaveURL(url => url.pathname === '/crm' && url.searchParams.get('companyId') === companyId);
  await sections.getByRole("link", { name: "Клиенты", exact: true }).click();
  await expect(page.getByText("Клиент SIRNICE для просмотра", { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /создать клиента|добавить клиента|импорт|синхронизировать/i })).toHaveCount(0);
  const allocation = page.locator("summary").filter({ hasText: /^Закрепление$/ }).filter({ visible: true }).first();
  await expect(allocation).toBeVisible();
  await allocation.click();
  const history = page.locator("summary").filter({ hasText: /^История закреплений$/ }).filter({ visible: true }).first();
  const historyResponse = page.waitForResponse((response) =>
    /\/api\/crm\/clients\/\d+\/allocation$/.test(new URL(response.url()).pathname)
    && response.request().method() === "GET");
  await history.click();
  const response = await historyResponse;
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ items: [] });
  await expect(page.getByText("Назначений пока не было.").filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Ответственный за/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^(Назначить|Передать|Открепить)$/ })).toHaveCount(0);
  await (await crmArchiveAction(page)).click();
  await expect(page.getByText("Архив пуст").filter({ visible: true }).first()).toBeVisible();
  expect(writeRequests).toEqual([]);
});
