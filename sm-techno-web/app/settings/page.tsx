"use client";

import { useEffect, useState } from "react";
import { ChevronRight, Mail } from "lucide-react";
import Link from "next/link";

import { AppShell } from "@/components/app-shell";
import { useAuth } from "@/components/auth-provider";
import { IncomingMailPilotLink } from "@/components/incoming-mail/incoming-mail-pilot-link";
import { AppearanceSettings } from "@/components/settings/appearance-settings";
import { SettingsFeedback } from "@/components/settings/shared/settings-feedback";
import { SettingsLanding } from "@/components/settings/shared/settings-landing";
import { SettingsShell } from "@/components/settings/shared/settings-shell";
import { fetchUsers } from "@/lib/api";
import { StockShortcutsPanel } from "@/components/stock/stock-shortcuts-panel";
import { CompanySwitcher } from "@/components/settings/company-switcher";
import { withCompanyContext } from "@/lib/company-context";

type UserCounts = {
  total: number;
  active: number;
};

export default function SettingsPage() {
  const { isAdmin, isObserver, company, companyId } = useAuth();
  const isLegacy = company?.isLegacy ?? true;

  return (
    <AppShell>
      <SettingsShell title="Настройки" description={isAdmin && isLegacy ? "Личные настройки, учетные записи и параметры интеграции." : "Личные настройки."}>
        <div className="mb-6"><CompanySwitcher /></div>
        <AppearanceSettings />
        {(company?.role === "admin" || company?.role === "manager") && (
          <Link
            href={withCompanyContext("/settings/mail", companyId)}
            className="app-surface mb-6 flex min-h-12 items-center gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-4 py-2 text-sm font-semibold text-[var(--text-primary)] hover:border-[var(--text-secondary)]"
          >
            <Mail size={18} aria-hidden="true" />
            <span className="flex-1">Почта</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
        )}
        <IncomingMailPilotLink target="settings" />
        {isLegacy && !isObserver && <StockShortcutsPanel />}
        {(isAdmin && isLegacy || isObserver) && <AdminSettingsLanding showOneC={isLegacy} />}
      </SettingsShell>
    </AppShell>
  );
}

function AdminSettingsLanding({ showOneC }: { showOneC: boolean }) {
  const [counts, setCounts] = useState<UserCounts>({ total: 0, active: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isActive = true;

    void fetchUsers()
      .then((users) => {
        if (!isActive) return;
        setCounts({
          total: users.length,
          active: users.filter((user) => user.isActive).length,
        });
      })
      .catch((requestError: unknown) => {
        if (!isActive) return;
        setError(
          requestError instanceof Error && requestError.message.trim()
            ? requestError.message.trim()
            : "Не удалось загрузить сведения о пользователях.",
        );
      })
      .finally(() => {
        if (isActive) setIsLoading(false);
      });

    return () => {
      isActive = false;
    };
  }, []);

  return (
    <>
      <div className="mb-5">
        <SettingsFeedback
          message={error ?? (isLoading ? "Загружаем сведения о пользователях…" : undefined)}
          tone={error ? "error" : "info"}
        />
      </div>
      <SettingsLanding
        totalUsersCount={counts.total}
        activeUsersCount={counts.active}
        usersHref="/settings/users"
        onecHref={showOneC ? "/settings/onec" : undefined}
      />
    </>
  );
}
