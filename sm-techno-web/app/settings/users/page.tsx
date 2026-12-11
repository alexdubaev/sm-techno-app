"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import { AppShell } from "@/components/app-shell";
import { useAuth } from "@/components/auth-provider";
import { SettingsShell } from "@/components/settings/shared/settings-shell";
import { UsersSettings } from "@/components/settings/users/users-settings";
import {
  createAppUser,
  deleteAppUser,
  fetchUsers,
  revealAppPassword,
  revealOneCPassword,
  updateAppUser,
  type AppUserUpdatePayload,
} from "@/lib/api";
import { LEGACY_COMPANY_ID, withCompanyContext } from "@/lib/company-context";
import { CompanyMembers } from "../companies/company-members";
import { SettingsAccessDenied } from "../settings-access";

export default function UsersSettingsPage() {
  const router = useRouter();
  const { isAdmin, isObserver, isOwner, refreshUser, user, company, companyId, companies } = useAuth();

  const updateUser = useCallback(
    async (userId: number, payload: AppUserUpdatePayload) => {
      const updated = await updateAppUser(userId, payload);
      if (updated.id === user.id) {
        await refreshUser();
      }
      return updated;
    },
    [refreshUser, user.id],
  );
  const settingsHref = withCompanyContext("/settings", companyId ?? null);
  const returnToSettings = useCallback(() => router.push(settingsHref), [router, settingsHref]);

  return (
    <AppShell>
      {isAdmin && company && !company.isLegacy ? (
        <SettingsShell title="Пользователи" backHref={settingsHref}>
          <CompanyMembers key={company.id} company={company} isOwner={isOwner} activeCompanyId={companyId}
            canCreateManager={companies.some((item) => item.id === LEGACY_COMPANY_ID && item.role === 'admin')} />
        </SettingsShell>
      ) : isAdmin || isObserver ? (
        <UsersSettings
          loadUsers={fetchUsers}
          readOnly={isObserver}
          managedCompanies={companies.filter((item) => isOwner || item.role === 'admin')}
          incomingMailScope={companyId ? {
            activeCompanyId: companyId,
            companies: companies.filter((item) => item.role === 'admin'),
          } : undefined}
          createUser={createAppUser}
          updateUser={updateUser}
          deleteUser={deleteAppUser}
          revealAppPassword={revealAppPassword}
          revealOnecPassword={revealOneCPassword}
          currentUserId={user.id}
          onBack={returnToSettings}
        />
      ) : (
        <SettingsAccessDenied />
      )}
    </AppShell>
  );
}
