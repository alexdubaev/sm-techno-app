"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";

import { AppShell } from "@/components/app-shell";
import { useAuth } from "@/components/auth-provider";
import { useAccountDirectory } from "@/components/settings/users/use-account-directory";
import { UsersSettings } from "@/components/settings/users/users-settings";
import {
  createAppUser,
  deleteAppUser,
  revealAppPassword,
  revealOneCPassword,
  updateAppUser,
  type AppUserUpdatePayload,
} from "@/lib/api";
import { withCompanyContext } from "@/lib/company-context";
import { SettingsAccessDenied } from "../settings-access";

export default function UsersSettingsPage() {
  const router = useRouter();
  const { isAdmin, isObserver, isOwner, refreshUser, user, companyId, companies } = useAuth();
  const { canManageAccounts, directoryId, loadUsers } = useAccountDirectory();

  const updateUser = useCallback(
    async (userId: number, payload: AppUserUpdatePayload) => {
      const updated = await updateAppUser(userId, payload, directoryId);
      if (updated.id === user.id) {
        await refreshUser();
      }
      return updated;
    },
    [directoryId, refreshUser, user.id],
  );
  const settingsHref = withCompanyContext("/settings", companyId ?? null);
  const returnToSettings = useCallback(() => router.push(settingsHref), [router, settingsHref]);

  return (
    <AppShell>
      {isAdmin || isObserver ? (
        <UsersSettings
          key={`${user.id}:${companyId}:${directoryId}:${canManageAccounts}`}
          loadUsers={loadUsers}
          readOnly={!canManageAccounts}
          defaultCompanyId={companyId ?? undefined}
          membershipHref={isAdmin ? withCompanyContext("/settings/companies", companyId) : undefined}
          managedCompanies={companies.filter((item) => isOwner || item.role === 'admin')}
          incomingMailScope={companyId ? {
            activeCompanyId: companyId,
            companies: companies.filter((item) => item.role === 'admin'),
          } : undefined}
          createUser={(payload) => createAppUser(payload, directoryId)}
          updateUser={updateUser}
          deleteUser={(id) => deleteAppUser(id, directoryId)}
          revealAppPassword={(id) => revealAppPassword(id, directoryId)}
          revealOnecPassword={(id) => revealOneCPassword(id, directoryId)}
          currentUserId={user.id}
          onBack={returnToSettings}
        />
      ) : (
        <SettingsAccessDenied />
      )}
    </AppShell>
  );
}
