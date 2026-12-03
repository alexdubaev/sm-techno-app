import { http, HttpResponse } from "msw";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import SettingsPage from "@/app/settings/page";
import UsersSettingsPage from "@/app/settings/users/page";
import OneCSettingsPage from "@/app/settings/onec/page";
import WorkWithPricePage from "@/app/work-with-price/page";
import { LEGACY_COMPANY_ID } from "@/lib/company-context";
import { AppShell } from "@/components/app-shell";
import { AuthProvider } from "@/components/auth-provider";
import { saveAuthSessionToStorage } from "@/lib/storage";
import type { AppUser } from "@/lib/types";
import { server } from "./server";


vi.mock("next/navigation", () => ({
  usePathname: () => window.location.pathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

function account(role: AppUser["role"]): AppUser {
  return {
    id: role === "admin" ? 1 : 2,
    username: role,
    role,
    fullName: role === "admin" ? "Administrator" : "Operator",
    onecUsername: "",
    hasOnecPassword: false,
    hasRecoverableAppPassword: false,
    isActive: true,
    createdAt: "",
    updatedAt: "",
  };
}

function installSession(role: AppUser["role"]) {
  const user = account(role);
  saveAuthSessionToStorage({ token: `${role}-token`, user });
  return user;
}

function commonHandlers(user: AppUser) {
  return [
    http.get("/api/auth/me", () => HttpResponse.json({ user })),
    http.get("/api/crm/reminders/due", () => HttpResponse.json({ items: [] })),
  ];
}

async function expandDesktopGroup(user: ReturnType<typeof userEvent.setup>, name: string) {
  const button = screen.getAllByRole("button", { name }).find(
    (candidate) => candidate.getAttribute("aria-controls")?.startsWith("desktop-"),
  );
  expect(button).toBeDefined();
  if (button?.getAttribute("aria-expanded") !== "true") {
    await user.click(button!);
  }
}

describe("rendered role gates", () => {
  test("ordinary users cannot see or trigger administrator surfaces", async () => {
    const operator = installSession("user");
    const settingsRequest = vi.fn();
    const usersRequest = vi.fn();
    server.use(
      ...commonHandlers(operator),
      http.get("/api/settings/system", () => {
        settingsRequest();
        return HttpResponse.json({});
      }),
      http.get("/api/users", () => {
        usersRequest();
        return HttpResponse.json({ items: [] });
      }),
    );
    const user = userEvent.setup();
    const settingsView = render(<AuthProvider><SettingsPage /></AuthProvider>);

    expect(await screen.findByRole("button", { name: "Команды iPhone" })).toBeVisible();
    expect(screen.queryByRole("link", { name: /Пользователи.*Учетные записи/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Интеграция с 1С.*Подключение/ })).not.toBeInTheDocument();
    await expandDesktopGroup(user, "Администрирование");
    expect(screen.getAllByRole("link", { name: "Настройки" })).not.toHaveLength(0);
    expect(settingsRequest).not.toHaveBeenCalled();
    expect(usersRequest).not.toHaveBeenCalled();

    settingsView.unmount();
    for (const Page of [UsersSettingsPage, OneCSettingsPage, WorkWithPricePage]) {
      const view = render(<AuthProvider><Page /></AuthProvider>);
      expect(await screen.findByText("Этот раздел доступен только администратору приложения.")).toBeVisible();
      view.unmount();
    }
    expect(settingsRequest).not.toHaveBeenCalled();
    expect(usersRequest).not.toHaveBeenCalled();
  });

  test("observers can open settings and read the company roster without management controls", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const observer = installSession("observer");
    const member = { ...account("user"), id: 8, username: "test-colleague", fullName: "Тестовый сотрудник" };
    server.use(
      ...commonHandlers(observer),
      http.get("/api/companies", () => HttpResponse.json({
        isOwner: false,
        items: [{
          id: LEGACY_COMPANY_ID,
          name: "СМ ТЕХНО",
          isLegacy: true,
          role: "observer",
          timezone: "Europe/Moscow",
          capabilities: { onec: true },
        }],
      })),
      http.get("/api/users", () => HttpResponse.json({ items: [member] })),
    );
    const settings = render(<AuthProvider><SettingsPage /></AuthProvider>);
    expect(await screen.findByRole("link", { name: /Пользователи.*Учетные записи/ })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Команды iPhone" })).not.toBeInTheDocument();
    settings.unmount();

    render(<AuthProvider><UsersSettingsPage /></AuthProvider>);
    expect(await screen.findByText("Тестовый сотрудник")).toBeVisible();
    await userEvent.setup().click(screen.getByRole("button", { name: /Тестовый сотрудник/ }));
    expect(screen.getByRole("heading", { name: "Тестовый сотрудник" })).toBeVisible();
    expect(screen.queryByRole("button", { name: /новый пользователь|показать пароль|удалить пользователя|сохранить изменения/i })).not.toBeInTheDocument();
    vi.unstubAllGlobals();
  });

  test("a supplier sees only procurement and cannot mount the settings page", async () => {
    const supplier = installSession("supplier");
    server.use(
      http.get("/api/auth/me", () => HttpResponse.json({ user: supplier })),
      http.get("/api/companies", () => HttpResponse.json({
        isOwner: false,
        items: [{
          id: LEGACY_COMPANY_ID, name: "СМ ТЕХНО", isLegacy: true, role: "supplier",
          timezone: "Europe/Moscow", capabilities: { onec: false },
        }],
      })),
    );
    window.history.replaceState(null, "", "/settings/users");
    const settings = render(<AuthProvider><UsersSettingsPage /></AuthProvider>);
    expect(await screen.findByRole("link", { name: "Открыть снабжение" })).toHaveAttribute(
      "href", `/supply?companyId=${LEGACY_COMPANY_ID}`,
    );
    expect(screen.queryByRole("heading", { name: "Пользователи" })).not.toBeInTheDocument();
    settings.unmount();

    window.history.replaceState(null, "", "/supply");
    render(<AuthProvider><AppShell><h1>Очередь снабжения</h1></AppShell></AuthProvider>);
    expect(await screen.findByRole("heading", { name: "Очередь снабжения" })).toBeVisible();
    expect(screen.getAllByRole("link", { name: "Снабжение" })).not.toHaveLength(0);
    expect(screen.queryByRole("link", { name: /Настройки|Продажи|Заявки/ })).not.toBeInTheDocument();
  });

  test("an observer cannot mount the procurement board", async () => {
    const observer = installSession("observer");
    server.use(
      ...commonHandlers(observer),
      http.get("/api/companies", () => HttpResponse.json({
        isOwner: false,
        items: [{
          id: LEGACY_COMPANY_ID, name: "СМ ТЕХНО", isLegacy: true, role: "observer",
          timezone: "Europe/Moscow", capabilities: { onec: true },
        }],
      })),
    );
    window.history.replaceState(null, "", "/supply");
    render(<AuthProvider><h1>Очередь снабжения</h1></AuthProvider>);
    expect(await screen.findByRole("heading", { name: "Доска снабжения недоступна" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Очередь снабжения" })).not.toBeInTheDocument();
  });

  test("administrators see guarded navigation and load the settings controls", async () => {
    const admin = installSession("admin");
    server.use(
      ...commonHandlers(admin),
      http.get("/api/settings/system", () => HttpResponse.json({
        base_url: "",
        default_organization_key: "",
        sale_operation: "ЗаказНаПродажу",
        currency_key: "",
        order_type_key: "",
        order_type_type: "",
        price_type_key: "",
        order_state_key: "",
        order_state_type: "",
        sale_unit_key: "",
        reserve_unit_key: "",
        business_operation_key: "",
        vat_rate_key: "",
        vat_percent: "22",
        vat_included: "1",
        sum_includes_vat: "1",
        unit_type: "",
      })),
      http.get("/api/users", () => HttpResponse.json({ items: [admin] })),
    );
    const user = userEvent.setup();
    render(<AuthProvider><SettingsPage /></AuthProvider>);

    expect(await screen.findByRole("heading", { name: "Настройки" })).toBeVisible();
    expect(screen.getByRole("link", { name: /Пользователи.*Учетные записи/ })).toHaveAttribute("href", "/settings/users");
    expect(screen.getByRole("link", { name: /Интеграция с 1С.*Подключение/ })).toHaveAttribute("href", "/settings/onec");

    await expandDesktopGroup(user, "Администрирование");
    expect(screen.getAllByRole("link", { name: "Настройки" })).not.toHaveLength(0);
    await expandDesktopGroup(user, "Прайсы");
    expect(screen.getAllByRole("link", { name: "Работа с прайсом" })).not.toHaveLength(0);
  });
});
