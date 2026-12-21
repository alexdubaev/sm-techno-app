"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchCrmAllocationQueue, type ClientResponsible, type CrmAllocationQueue } from "@/components/crm/crm-allocation-actions";
import { fetchPrimaryCrmClients, fetchUsers } from "@/lib/api";
import type { CrmWorkspaceClient } from "@/lib/types";

type Options = {
  client: CrmWorkspaceClient;
  userId: number;
  userName: string;
  /** SIRNICE: ответственных ведёт распределение клиентов. */
  usesAllocation: boolean;
  /** Админ или наблюдатель: видят закрепления всех менеджеров. */
  canViewAdminData: boolean;
  /** Только админ может передать клиента другому менеджеру. */
  isAdmin: boolean;
};

/**
 * Ответственный за клиента для карточки, открытой по прямой ссылке
 * (`/crm?client=ID` у SIRNICE, `/crm?documents=ID&section=overview` у СМ ТЕХНО),
 * где списка клиентов рядом нет. Данные берутся из тех же запросов, что и в общей базе.
 */
export function useDirectClientResponsible({ client, userId, userName, usesAllocation, canViewAdminData, isAdmin }: Options): ClientResponsible | undefined {
  const [queue, setQueue] = useState<CrmAllocationQueue>();
  const [names, setNames] = useState<Map<number, string>>(new Map());
  const [legacyOwners, setLegacyOwners] = useState<{ name: string; userId?: number }>();
  const viewsAllocation = usesAllocation && canViewAdminData;
  const viewsLegacyOwners = !usesAllocation && canViewAdminData;

  const loadQueue = useCallback(async () => {
    setQueue(await fetchCrmAllocationQueue());
  }, []);

  useEffect(() => {
    if (!viewsAllocation) return;
    let active = true;
    void fetchCrmAllocationQueue().then((next) => { if (active) setQueue(next); }, () => {});
    void fetchUsers().then((users) => { if (active) setNames(new Map(users.map((owner) => [owner.id, owner.fullName || owner.username]))); }, () => {});
    return () => { active = false; };
  }, [viewsAllocation, client.id]);

  useEffect(() => {
    if (!viewsLegacyOwners) return;
    let active = true;
    void fetchPrimaryCrmClients(userId).then(({ items }) => {
      if (!active) return;
      const owners = items.find(({ id }) => id === client.id)?.workOwners ?? [];
      setLegacyOwners({ name: owners.map((owner) => owner.fullName || `Сотрудник №${owner.userId}`).join(", "), userId: owners[0]?.userId });
    }, () => {});
    return () => { active = false; };
  }, [viewsLegacyOwners, userId, client.id]);

  if (usesAllocation) {
    if (!canViewAdminData) return { name: userName };
    const item = queue?.items.find(({ id }) => id === client.id);
    if (!queue || !item) return undefined;
    const manager = item.managerId === null ? undefined : queue.managers.find(({ id }) => id === item.managerId);
    return {
      name: item.managerId === null ? (item.released ? "Откреплён" : "Не назначен") : names.get(item.managerId) ?? manager?.name ?? `Сотрудник №${item.managerId}`,
      reminderOwnerId: item.managerId ?? undefined,
      transfer: isAdmin ? { managerId: item.managerId, managers: queue.managers, onChanged: loadQueue } : undefined,
    };
  }
  if (!canViewAdminData) return { name: client.assignment ? userName : "Не назначен" };
  if (legacyOwners === undefined) return undefined;
  return { name: legacyOwners.name || "Не назначен", reminderOwnerId: legacyOwners.userId };
}
