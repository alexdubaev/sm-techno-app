"use client";

import type { CrmExportScope } from "@/lib/types";
import { openClientFromRow } from "@/components/crm/open-client-from-row";
import { Table } from "@/components/ui/table";
import { ChevronLeft, ChevronRight, Pencil, Plus, X } from "lucide-react";
import Link from "next/link";
import { NewClientRequestLink } from "@/components/requests/new-client-request-link";
import { ClientRequestsPanel } from "@/components/crm/client-requests-panel";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, type SetStateAction, type SubmitEvent } from "react";

import {
  downloadCrmExportFile,
  createCrmClient,
  createCrmTab,
  deleteCrmTab,
  fetchCrmClient,
  fetchCrmClients,
  fetchCrmSyncStatus,
  fetchPrimaryCrmClients,
  fetchCrmReminders,
  fetchCrmTabs,
  fetchPrimaryCrmArchive,
  fetchUsers,
  invalidateApiCache,
  moveCrmClient,
  saveCrmRowPreference,
  saveCrmPrimaryRowPreference,
  reorderCrmTabClients,
  reorderPrimaryCrmClients,
  renameCrmTab,
  syncCrmWorkspace,
  type CrmSyncStatus,
} from "@/lib/api";
import { useAuth } from "@/components/auth-provider";
import { useDirectClientResponsible } from "@/components/crm/use-direct-client-responsible";
import { ClientResponsibleLine, CrmAllocationDialogs, fetchCrmAllocationQueue, QueueClient, type ClientResponsible, type CrmAllocationAction, type CrmAllocationQueue } from "@/components/crm/crm-allocation-actions";
import { REMINDER_PRESETS, reminderPresetDueAt } from "@/components/crm/reminder-presets";
import { formatLastContact } from "@/components/crm/mobile/mobile-call-context";
import { CallCompanyProvider, resolveCallCompany, useCallCompanyId, useCallReturn, useMarkCallStarted } from "@/components/crm/use-call-return";
import { CrmClientPhoneActions } from "@/components/crm/crm-client-phone-actions";
import { getCrmClientEmail, getCrmClientPhones } from "@/components/crm/crm-client-phones";
import { withCompanyContext } from "@/lib/company-context";
import detailStyles from "@/components/crm/client-detail.module.css";
import { ClientDocumentsPanel } from "@/components/crm/client-documents-panel";
import { ClientSalesPanel } from "@/components/crm/client-sales-panel";
import { ClientDealsPanel } from "@/components/crm/client-deals-panel";
import { CallResultForm } from "@/components/crm/call-result-form";
import { MobileCrmWorkspace } from "@/components/crm/mobile/mobile-crm-workspace";
import { CrmAllocationMenuActions, MobileCrmActionsMenu } from "@/components/crm/mobile/mobile-crm-header";
import { MobileClientDetail } from "@/components/crm/mobile/mobile-client-detail";
import { useIsMobile } from "@/hooks/use-mobile";
import { countCrmOwnershipFilters, defaultCrmOwnershipFilters, filterAndSortCrmClients, getCrmClientLocation, getCrmLocationOptions, type CrmSortMode, type PresenceFilter } from "@/components/crm/crm-client-list-controls";
import { CrmOwnershipFilterFields } from "@/components/crm/crm-ownership-filter-fields";
import { getCrmContactSelectionRevision, getCrmDisplayContacts, resolveCrmDisplayContact, type CrmDisplayContact } from "@/components/crm/crm-contact-selection";
import { MessengerLinks } from "@/components/crm/messenger-links";
import { DesktopCrmImportDialog } from "@/components/crm/import/desktop-crm-import-dialog";
import { WorkOwnersStatus } from "@/components/crm/work-owners-status";
import { getImportantReminders, getNearestActiveReminderByClient, getSafeMailtoHref } from "@/components/crm/mobile/mobile-crm-utils";
import {
  applyOwnerReminderLoad,
  createRefreshActivityTracker,
  createMobileDetailSelection,
  getMobileListContextOnClose,
  getOwnerReminders,
  getWorkspaceClientsForView,
  resolveReminderDetailSelection,
  transitionWorkspaceClientView,
  type MobileDetailSelection,
  type OwnerReminderState,
  type WorkspaceClientView,
} from "@/components/crm/mobile/mobile-crm-workspace-state";
import type { ClientSiblingNav, MobileDetailSection } from "@/components/crm/mobile/types";
import { useCrmClientDetailController, type CrmClientDetailControllerOptions } from "@/components/crm/use-crm-client-detail";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Dialog, DialogBackdrop, DialogPortal, DialogPopup } from "@/components/ui/dialog";
import { readCrmWorkspaceCache, saveCrmWorkspaceCache, updateCrmWorkspaceCache } from "@/lib/crm-workspace-cache";
import type { AppUser, CrmClientNote, CrmPrimaryArchiveClient, CrmPrimaryArchiveResponse, CrmReminder, CrmTab, CrmWorkspaceClient } from "@/lib/types";

type ActiveTab = "primary" | number;
type SyncFilter = "all" | "synced" | "local" | "pending" | "blocked_capability" | "blocked_credentials" | "conflict" | "sync_error";
type LocalImportLoad = "activation" | "import";
type LocalImportFreshness = { ownerId: number; tab: ActiveTab; generation: number; pendingLoads: Set<LocalImportLoad> };
type PrimaryArchiveMode = "active" | "archive";

const PRIMARY_TAB: { id: ActiveTab; name: string; systemKind: "primary" } = {
  id: "primary",
  name: "Клиенты",
  systemKind: "primary",
};

const CRM_SYNC_FRESHNESS_MS = 10 * 60_000;
const CRM_SYNC_FAILURE_MESSAGE = "Не удалось обновить данные из 1С. Показаны сохранённые данные.";

const ROW_COLORS = [
  ["blue", "Синий", "#2563EB", "#DBEAFE"],
  ["cyan", "Бирюзовый", "#0891B2", "#CFFAFE"],
  ["teal", "Тёмно-бирюзовый", "#0F766E", "#CCFBF1"],
  ["green", "Зелёный", "#16A34A", "#DCFCE7"],
  ["lime", "Лаймовый", "#65A30D", "#ECFCCB"],
  ["yellow", "Жёлтый", "#CA8A04", "#FEF9C3"],
  ["amber", "Янтарный", "#D97706", "#FEF3C7"],
  ["orange", "Оранжевый", "#EA580C", "#FFEDD5"],
  ["red", "Красный", "#DC2626", "#FEE2E2"],
  ["pink", "Розовый", "#DB2777", "#FCE7F3"],
  ["purple", "Фиолетовый", "#7E22CE", "#F3E8FF"],
  ["gray", "Серый", "#475569", "#E2E8F0"],
] as const;

const colorByKey = new Map<string, string>(ROW_COLORS.map(([key, _label, _swatch, tint]) => [key, tint]));

function formatCrmSyncStatusText(syncStatus: CrmSyncStatus | null, isRefreshing: boolean) {
  if (isRefreshing) return "Обновляем…";
  if (!syncStatus) return null;
  if (syncStatus.status === "never") return "Данные из 1С ещё не обновлялись";
  const syncedAt = new Date(syncStatus.lastSyncAt);
  if (Number.isNaN(syncedAt.valueOf())) {
    return syncStatus.status === "error" ? "1С недоступна" : "Данные из 1С обновлены";
  }
  const time = syncedAt.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Moscow" });
  if (syncStatus.status === "error") {
    return `1С недоступна · данные от ${time}`;
  }
  const minutesAgo = Math.max(0, Math.floor((Date.now() - syncedAt.valueOf()) / 60_000));
  if (minutesAgo < 1) return "Обновлено только что";
  if (minutesAgo < 60) return `Обновлено ${minutesAgo} мин назад`;
  const today = new Date().toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
  const syncedDate = syncedAt.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
  return syncedDate === today ? `Обновлено сегодня в ${time}` : `Обновлено ${syncedDate} в ${time}`;
}

function emptyClientForm() {
  return { documentName: "", city: "", contactPerson: "", email: "", phone: "", telegram: "", maxLink: "", notes: "" };
}

export function CrmWorkspace() {
  return <Suspense fallback={<p>Загрузка карточки…</p>}><CrmWorkspaceEntry /></Suspense>;
}

function CrmWorkspaceEntry() {
  const search = useSearchParams();
  const { company, user } = useAuth();
  const usesAllocation = company?.isLegacy === false;
  // Resolve personal access before mounting the private detail controller.
  if (search === null) return <p>Загрузка карточки…</p>;
  const rawId = search.get("documents") ?? (usesAllocation ? search.get("client") : null);
  if (rawId !== null) {
    const clientId = Number(rawId);
    if (!/^[1-9][0-9]*$/.test(rawId) || !Number.isSafeInteger(clientId)) return <p role="alert">Некорректная карточка клиента.</p>;
    const requestedSection = search.get("section");
    const entrySection = requestedSection === "requests" ? "sales"
      : search.has("documents") && requestedSection !== "overview" ? "documents" : "overview";
    return <DocumentClientEntry key={`${company?.id}:${user.id}:${clientId}`} clientId={clientId} entrySection={entrySection} />;
  }
  return <CrmWorkspaceFull key={`${company?.id}:${user.id}`} usesAllocation={usesAllocation} />;
}

function DocumentClientEntry({clientId,entrySection}: {clientId: number; entrySection: "sales" | "documents" | "overview"}) {
  const {user,isAdmin,company,companyId}=useAuth();
  const returnHref = withCompanyContext("/crm?view=clients", companyId);
  const [resolved,setResolved]=useState<{client:CrmWorkspaceClient | null} | null>(null);
  useEffect(() => {
    let active=true;
    void fetchCrmClient(clientId,user.id).then((client) => {if(active)setResolved({client});},() => {if(active)setResolved({client:null});});
    return () => {active=false;};
  },[clientId,user.id]);
  if(!resolved) return <p>Проверяем доступ к карточке клиента…</p>;
  if(!resolved.client && company?.isLegacy === false) return <div className="grid gap-3"><Link href={returnHref} className="text-sm underline">К списку клиентов</Link><p role="alert">Карточка недоступна.</p></div>;
  if(!resolved.client) return <div className="mx-auto grid w-full max-w-5xl gap-3"><Link href={returnHref} className="text-sm underline">К списку клиентов</Link><ClientDocumentsPanel clientId={clientId} isAdmin={isAdmin} /></div>;
  return <DirectClientCard client={resolved.client} entrySection={entrySection} returnHref={returnHref} />;
}

function DirectClientCard({client,entrySection,returnHref}: {client: CrmWorkspaceClient; entrySection: "sales" | "documents" | "overview"; returnHref: string}) {
  const {user,isAdmin,isObserver,canViewAdminData=isAdmin||isObserver,company}=useAuth();
  const router=useRouter();
  const isMobile=useIsMobile();
  const responsible=useDirectClientResponsible({client,userId:user.id,userName:user.fullName || user.username,usesAllocation:company?.isLegacy === false,canViewAdminData,isAdmin});
  const options={client,ownerId:user.id,activeTab:client.assignment?.tabId ?? 'primary' as const,ownerName:user.fullName || user.username,isAdmin,readOnly:isObserver,canEditWorkspace:!isObserver,canManageReminders:!isObserver,canResolveSyncConflicts:!isObserver,pipelineCompanyId:company && !company.capabilities.onec ? company.id : undefined,responsible};
  const close=() => router.push(returnHref);
  return <CallCompanyProvider companyId={company?.id}><div className="mx-auto grid w-full max-w-5xl gap-3"><Link href={returnHref} className="text-sm underline">К списку клиентов</Link>{isMobile ? <MobileClientDetail key={entrySection} {...options} initialSection={entrySection === "documents" ? "documents" : "overview"} onClose={close} onDetailChanged={() => {}} /> : <ClientDetailDialog key={entrySection} {...options} initialSection={entrySection} onClose={close} onChanged={() => {}} />}</div></CallCompanyProvider>;
}

function CrmWorkspaceFull({ usesAllocation }: { usesAllocation: boolean }) {
  const { user, isAdmin, isObserver, canViewAdminData = isAdmin || isObserver, company } = useAuth();
  const isMobile = useIsMobile();
  const canViewAllocation = usesAllocation && canViewAdminData;
  const isAllocationAdmin = usesAllocation && isAdmin;
  const primaryLabel = PRIMARY_TAB.name;
  const pipelineCompanyId = company && !company.capabilities.onec ? company.id : undefined;
  const [initialWorkspaceCache] = useState(() => readCrmWorkspaceCache(user.id, "primary"));
  const [owners, setOwners] = useState<AppUser[]>([]);
  const [ownerId, setOwnerId] = useState(user.id);
  const canEditWorkspace = !isObserver && ownerId === user.id;
  const canAddClient = canEditWorkspace;
  const [tabs, setTabs] = useState<CrmTab[]>(() => initialWorkspaceCache?.tabs ?? []);
  const displayTabs = usesAllocation ? tabs.map((tab) => tab.systemKind === "work" ? { ...tab, name: "В работе" } : tab) : tabs;
  const [activeTab, setActiveTab] = useState<ActiveTab>("primary");
  const isAllocationPrimary = canViewAllocation && activeTab === "primary";
  const [primaryArchiveMode, setPrimaryArchiveMode] = useState<PrimaryArchiveMode>("active");
  const [primaryArchive, setPrimaryArchive] = useState<CrmPrimaryArchiveResponse | null>(null);
  const [isPrimaryArchiveLoading, setIsPrimaryArchiveLoading] = useState(false);
  const [primaryArchiveError, setPrimaryArchiveError] = useState<string | null>(null);
  const [clientView, setClientView] = useState<WorkspaceClientView>(() => ({
    ownerId: user.id,
    activeTab: "primary",
    clients: initialWorkspaceCache?.clients ?? [],
  }));
  const clients = getWorkspaceClientsForView(clientView, { ownerId, activeTab });
  const setClients = useCallback((next: SetStateAction<CrmWorkspaceClient[]>) => {
    setClientView((current) => ({
      ...current,
      clients: typeof next === "function" ? next(current.clients) : next,
    }));
  }, []);
  const [search, setSearch] = useState("");
  const [syncFilter, setSyncFilter] = useState<SyncFilter>("all");
  const [sortMode, setSortMode] = useState<CrmSortMode>("manual");
  const [phoneFilter, setPhoneFilter] = useState<PresenceFilter>("all");
  const [emailFilter, setEmailFilter] = useState<PresenceFilter>("all");
  const [storedOwnershipFilters, setOwnershipFilters] = useState(defaultCrmOwnershipFilters);
  const ownershipFilters = useMemo(() =>
    canViewAdminData || storedOwnershipFilters.assignment === "all" ? storedOwnershipFilters
      : { ...storedOwnershipFilters, assignment: "all" as const },
  [canViewAdminData, storedOwnershipFilters]);
  const [allocationQueue, setAllocationQueue] = useState<CrmAllocationQueue>();
  const [allocationError, setAllocationError] = useState<string | null>(null);
  const [allocationAction, setAllocationAction] = useState<CrmAllocationAction | null>(null);
  const mobileAllocationTrigger = useRef<HTMLElement>(null);
  const desktopAllocationTrigger = useRef<HTMLElement>(null);
  const desktopAllocationMenu = useRef<HTMLDetailsElement>(null);
  const allocationRequestId = useRef(0);
  const [primaryPageSize, setPrimaryPageSize] = useState(50);
  const [primaryOrderVersion, setPrimaryOrderVersion] = useState(() => initialWorkspaceCache?.primaryOrderVersion ?? 0);
  const [isLoading, setIsLoading] = useState(() => initialWorkspaceCache === null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [refreshActivityTracker] = useState(() => createRefreshActivityTracker(setIsRefreshing));
  const [syncStatus, setSyncStatus] = useState<CrmSyncStatus | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [isImportDialogOpen, setIsImportDialogOpen] = useState(false);
  const [isAdding, setIsAdding] = useState(false);
  const [selectedClient, setSelectedClient] = useState<CrmWorkspaceClient | null>(null);
  const [selectedArchivedClient, setSelectedArchivedClient] = useState<CrmPrimaryArchiveClient | null>(null);
  const [mobileDetail, setMobileDetail] = useState<MobileDetailSelection | null>(null);
  // Порядок клиентов на момент открытия карточки: «следующий» и стрелки идут по нему, а не по обновляемому списку.
  const [siblingIds, setSiblingIds] = useState<number[] | null>(null);
  const [callReturnClientId, setCallReturnClientId] = useState<number | null>(null);
  const [reminderState, setReminderState] = useState<OwnerReminderState>(null);
  const [reminderError, setReminderError] = useState<{ ownerId: number; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState(emptyClientForm);
  const [tabEditor, setTabEditor] = useState<CrmTab | "new" | null>(null);
  const [tabName, setTabName] = useState("");
  const tabNameInputRef = useRef<HTMLInputElement>(null);
  const [tabPendingDelete, setTabPendingDelete] = useState<CrmTab | null>(null);
  const [replacementTabId, setReplacementTabId] = useState<number | null>(null);
  const [isSavingTab, setIsSavingTab] = useState(false);
  // Tab metadata is shared across views for this mounted, authenticated CRM
  // workspace. Owner and role are part of the key; list data still uses
  // authoritative bypass-cache reads on every activation.
  const workspaceTabsCache = useRef(new Map<string, CrmTab[]>());
  const workspaceTabsGeneration = useRef(new Map<string, number>());
  const workspaceTabsKey = useCallback((requestOwnerId: number) => `${user.id}:${isObserver ? "observer" : isAdmin ? "admin" : "user"}:${requestOwnerId}`, [isAdmin, isObserver, user.id]);
  const invalidateWorkspaceTabs = useCallback((requestOwnerId: number) => {
    const key = workspaceTabsKey(requestOwnerId);
    workspaceTabsCache.current.delete(key);
    workspaceTabsGeneration.current.set(key, (workspaceTabsGeneration.current.get(key) ?? 0) + 1);
  }, [workspaceTabsKey]);
  const fetchWorkspaceTabs = useCallback(async (requestOwnerId: number) => {
    const key = workspaceTabsKey(requestOwnerId);
    const cached = workspaceTabsCache.current.get(key);
    if (cached) return cached;
    const generation = workspaceTabsGeneration.current.get(key) ?? 0;
    const result = await fetchCrmTabs(requestOwnerId, { bypassCache: true });
    if ((workspaceTabsGeneration.current.get(key) ?? 0) === generation) workspaceTabsCache.current.set(key, result);
    return result;
  }, [workspaceTabsKey]);
  const requestId = useRef(0);
  const crmSyncInFlight = useRef<Promise<void> | null>(null);
  const crmRefreshInFlight = useRef<{ ownerId: number; request: Promise<void> } | null>(null);
  const initialLocalLoad = useRef<{ ownerId: number; tab: ActiveTab; request: Promise<void> } | null>(null);
  const freshnessInFlight = useRef<{ ownerId: number; tab: ActiveTab; request: Promise<void> } | null>(null);
  const localImportFreshness = useRef<LocalImportFreshness | null>(null);
  const localImportFreshnessGeneration = useRef(0);
  const loadedSyncVersion = useRef<{ ownerId: number; tab: ActiveTab; lastSyncAt: number } | null>(null);
  const reminderRequestId = useRef(0);
  const primaryArchiveRequestId = useRef(0);
  // Written during render on purpose: async workspace loads capture this ref to
  // reject responses that arrive after the owner/tab changed. Do not move into
  // an effect — that would open a race window at the start of every switch.
  const currentView = useRef({ activeTab, ownerId });
  currentView.current = { activeTab, ownerId };
  const isCurrentWorkspaceView = useCallback((requestTab: ActiveTab, requestOwnerId: number) => currentView.current.activeTab === requestTab && currentView.current.ownerId === requestOwnerId, []);
  const isCurrentWorkspaceOwner = useCallback((requestOwnerId: number) => currentView.current.ownerId === requestOwnerId, []);
  const isLocalImportTransition = useCallback((tab: ActiveTab, requestOwnerId: number, generation?: number) => {
    const localImport = localImportFreshness.current;
    return localImport?.ownerId === requestOwnerId
      && localImport.tab === tab
      && (generation === undefined || localImport.generation === generation)
      && isCurrentWorkspaceView(tab, requestOwnerId);
  }, [isCurrentWorkspaceView]);
  const settleLocalImportTransition = useCallback((tab: ActiveTab, requestOwnerId: number, generation: number, load: LocalImportLoad) => {
    const localImport = localImportFreshness.current;
    if (localImport?.ownerId !== requestOwnerId || localImport.tab !== tab || localImport.generation !== generation) return false;
    localImport.pendingLoads.delete(load);
    if (localImport.pendingLoads.size === 0) localImportFreshness.current = null;
    return true;
  }, []);

  useEffect(() => {
    let active = true;
    if (!canViewAdminData) {
      setOwners([user]);
      setOwnerId(user.id);
      return () => { active = false; };
    }
    void fetchUsers()
      .then((items) => {
        if (!active) return;
        setOwners(isObserver
          ? [{ ...user, fullName: "Общий список" }, ...items.filter((item) => item.role !== "observer")]
          : items);
      })
      .catch((cause) => { if (active) setError(errorMessage(cause, "Не удалось загрузить список сотрудников.")); });
    return () => { active = false; };
  }, [canViewAdminData, isObserver, user]);

  const loadPrimaryArchive = useCallback(async () => {
    if (!canViewAdminData) return;
    const id = ++primaryArchiveRequestId.current;
    setIsPrimaryArchiveLoading(true);
    setPrimaryArchiveError(null);
    try {
      const archive = await fetchPrimaryCrmArchive();
      if (id === primaryArchiveRequestId.current) setPrimaryArchive(archive);
    } catch (cause) {
      if (id === primaryArchiveRequestId.current) {
        setPrimaryArchiveError(errorMessage(cause, "Не удалось загрузить архив клиентов."));
      }
    } finally {
      if (id === primaryArchiveRequestId.current) setIsPrimaryArchiveLoading(false);
    }
  }, [canViewAdminData]);

  useEffect(() => {
    if (canViewAdminData && activeTab === "primary") {
      void Promise.resolve().then(loadPrimaryArchive);
    }
  }, [activeTab, canViewAdminData, loadPrimaryArchive]);

  const refreshReminders = useCallback(async (ownerId: number) => {
    const id = ++reminderRequestId.current;
    try {
      const items = await fetchCrmReminders(ownerId);
      if (id !== reminderRequestId.current) return;
      const activeOwnerId = currentView.current.ownerId;
      setReminderState((current) => applyOwnerReminderLoad(current, activeOwnerId, ownerId, items));
      if (activeOwnerId !== ownerId) return;
      setReminderError(null);
    } catch (cause) {
      if (id === reminderRequestId.current) {
        const activeOwnerId = currentView.current.ownerId;
        setReminderState((current) => applyOwnerReminderLoad(current, activeOwnerId, ownerId, undefined));
        if (activeOwnerId !== ownerId) return;
        setReminderError({ ownerId, message: errorMessage(cause, "Не удалось загрузить напоминания. Карточки клиентов не изменены.") });
      }
    }
  }, []);

  useEffect(() => {
    void refreshReminders(ownerId);
  }, [ownerId, refreshReminders]);

  const refreshAllocationQueue = useCallback(async () => {
    if (!canViewAllocation) return;
    const id = ++allocationRequestId.current;
    try {
      const queue = await fetchCrmAllocationQueue();
      if (id !== allocationRequestId.current) return;
      setAllocationQueue(queue);
      setAllocationError(null);
    } catch (cause) {
      if (id === allocationRequestId.current) setAllocationError(errorMessage(cause, "Не удалось обновить закрепления клиентов."));
    }
  }, [canViewAllocation]);

  const loadLocalWorkspace = useCallback(async (tab: ActiveTab, { silent = false, lastSyncAt }: { silent?: boolean; lastSyncAt?: string } = {}) => {
    const id = ++requestId.current;
    const finishRefreshing = silent ? refreshActivityTracker.start() : null;
    if (!silent) setIsLoading(true);
    setError(null);
    if (tab === "primary") void refreshAllocationQueue();

    try {
      const nextTabsPromise = fetchWorkspaceTabs(ownerId);
      const [nextTabs, primaryResult, personalClients] = await Promise.all([
        nextTabsPromise,
        tab === "primary" ? fetchPrimaryCrmClients(ownerId, { bypassCache: true }) : Promise.resolve(null),
        tab === "primary" ? Promise.resolve(null) : fetchCrmClients({ ownerId, tabId: tab }, { bypassCache: true }),
      ]);
      if (id !== requestId.current || !isCurrentWorkspaceView(tab, ownerId)) return;
      setTabs(nextTabs);
      const nextClients = primaryResult?.items ?? personalClients ?? [];
      setClientView({ ownerId, activeTab: tab, clients: nextClients });
      if (lastSyncAt) loadedSyncVersion.current = { ownerId, tab, lastSyncAt: Date.parse(lastSyncAt) };
      if (primaryResult) setPrimaryOrderVersion(primaryResult.orderVersion);
      saveCrmWorkspaceCache(ownerId, tab, { tabs: nextTabs, clients: nextClients, primaryOrderVersion: primaryResult?.orderVersion ?? null });
    } catch (cause) {
      if (id === requestId.current) setError(errorMessage(cause, "Не удалось загрузить CRM."));
    } finally {
      if (id === requestId.current) {
        setIsLoading(false);
      }
      finishRefreshing?.();
    }
  }, [fetchWorkspaceTabs, isCurrentWorkspaceView, ownerId, refreshActivityTracker, refreshAllocationQueue]);

  const refreshAfterAllocation = async () => {
    const view = currentView.current;
    if (view.ownerId !== ownerId) {
      await Promise.all([refreshAllocationQueue(), loadPrimaryArchive()]);
      return;
    }
    await Promise.all([
      loadLocalWorkspace(view.activeTab, { silent: true }),
      view.activeTab === "primary" ? loadPrimaryArchive() : refreshAllocationQueue(),
    ]);
  };

  const refreshAfterDetailChange = useCallback((requestOwnerId: number, requestTab: ActiveTab) => {
    if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
    void loadLocalWorkspace(requestTab, { silent: true });
    void refreshReminders(requestOwnerId);
  }, [isCurrentWorkspaceView, loadLocalWorkspace, refreshReminders]);

  const reloadPrimaryAfterArchiveMutation = useCallback(async () => {
    const requestOwnerId = ownerId;
    void refreshAllocationQueue();
    setIsPrimaryArchiveLoading(true);
    setPrimaryArchiveError(null);
    const [primaryResult, archiveResult] = await Promise.allSettled([
      fetchPrimaryCrmClients(requestOwnerId, { bypassCache: true }),
      fetchPrimaryCrmArchive(),
    ]);

    if (primaryResult.status === "fulfilled") {
      const primary = primaryResult.value;
      const cached = readCrmWorkspaceCache(requestOwnerId, "primary");
      saveCrmWorkspaceCache(requestOwnerId, "primary", {
        tabs: cached?.tabs ?? tabs,
        clients: primary.items,
        primaryOrderVersion: primary.orderVersion,
      });
      if (isCurrentWorkspaceView("primary", requestOwnerId)) {
        setClientView({ ownerId: requestOwnerId, activeTab: "primary", clients: primary.items });
        setPrimaryOrderVersion(primary.orderVersion);
      }
    }
    if (archiveResult.status === "fulfilled") setPrimaryArchive(archiveResult.value);

    if (primaryResult.status === "rejected" || archiveResult.status === "rejected") {
      setPrimaryArchiveError("Изменение выполнено, но не удалось полностью обновить активный список и архив. Повторите загрузку.");
    }
    setSelectedClient(null);
    setSelectedArchivedClient(null);
    setMobileDetail(null);
    setIsPrimaryArchiveLoading(false);
    const view = currentView.current;
    if (view.ownerId === requestOwnerId && view.activeTab !== "primary") void loadLocalWorkspace(view.activeTab, { silent: true });
  }, [isCurrentWorkspaceView, loadLocalWorkspace, ownerId, refreshAllocationQueue, tabs]);

  const syncCrmBeforeReload = useCallback(() => {
    if (!crmSyncInFlight.current) {
      crmSyncInFlight.current = syncCrmWorkspace().then(() => undefined).finally(() => { crmSyncInFlight.current = null; });
    }
    return crmSyncInFlight.current;
  }, []);

  const syncAndReloadWorkspace = useCallback((tab: ActiveTab, { manual = false } = {}) => {
    if (usesAllocation || isObserver) return loadLocalWorkspace(tab, { silent: true });
    if (!manual && document.visibilityState !== "visible") return Promise.resolve();
    if (!isCurrentWorkspaceView(tab, ownerId)) return Promise.resolve();
    if (!manual && isLocalImportTransition(tab, ownerId)) return Promise.resolve();
    const pendingRefresh = crmRefreshInFlight.current;
    if (pendingRefresh?.ownerId === ownerId) return pendingRefresh.request;
    const requestOwnerId = ownerId;
    const finishRefreshing = refreshActivityTracker.start();
    const request = (async () => {
      setError(null);
      try {
        await syncCrmBeforeReload();
      } catch {
        try {
          invalidateApiCache();
          const failedSyncStatus = await fetchCrmSyncStatus();
          setSyncStatus(failedSyncStatus);
        } catch {
          // The saved client view and the actionable sync error remain available.
        }
        if (isCurrentWorkspaceOwner(requestOwnerId)) setError(CRM_SYNC_FAILURE_MESSAGE);
        return;
      }
      let lastSyncAt: string | undefined;
      try {
        const nextSyncStatus = await fetchCrmSyncStatus();
        setSyncStatus(nextSyncStatus);
        lastSyncAt = nextSyncStatus.lastSyncAt;
      } catch {
        // Status text is supplementary; a successful sync still reloads SQLite.
      }
      const latestView = currentView.current;
      if (latestView.ownerId !== requestOwnerId) return;
      invalidateWorkspaceTabs(requestOwnerId);
      await loadLocalWorkspace(latestView.activeTab, { silent: true, lastSyncAt });
    })().finally(finishRefreshing);
    crmRefreshInFlight.current = { ownerId: requestOwnerId, request };
    void request.finally(() => {
      if (crmRefreshInFlight.current?.request === request) crmRefreshInFlight.current = null;
    });
    return request;
  }, [invalidateWorkspaceTabs, isCurrentWorkspaceOwner, isCurrentWorkspaceView, isLocalImportTransition, loadLocalWorkspace, ownerId, refreshActivityTracker, syncCrmBeforeReload, usesAllocation, isObserver]);

  const checkWorkspaceFreshness = useCallback((tab: ActiveTab) => {
    if (usesAllocation || isObserver) return loadLocalWorkspace(tab, { silent: true });
    if (isLocalImportTransition(tab, ownerId)) {
      return Promise.resolve();
    }
    if (document.visibilityState !== "visible" || !isCurrentWorkspaceView(tab, ownerId)) return Promise.resolve();
    const pending = freshnessInFlight.current;
    if (pending?.ownerId === ownerId && pending.tab === tab) return pending.request;
    const request = (async () => {
      const initial = initialLocalLoad.current;
      if (initial?.ownerId === ownerId && initial.tab === tab) await initial.request;
      if (document.visibilityState !== "visible" || !isCurrentWorkspaceView(tab, ownerId) || isLocalImportTransition(tab, ownerId)) return;
      try {
        const nextSyncStatus = await fetchCrmSyncStatus();
        if (document.visibilityState !== "visible" || !isCurrentWorkspaceView(tab, ownerId) || isLocalImportTransition(tab, ownerId)) return;
        setSyncStatus(nextSyncStatus);
        const lastSyncAt = Date.parse(nextSyncStatus.lastSyncAt);
        const loaded = loadedSyncVersion.current;
        // A global sync can be fresh while this session still displays older
        // SQLite rows. Only acknowledge the version after a successful read.
        if (Number.isFinite(lastSyncAt) && (loaded?.ownerId !== ownerId || loaded.tab !== tab || lastSyncAt > loaded.lastSyncAt)) {
          await loadLocalWorkspace(tab, { silent: true, lastSyncAt: nextSyncStatus.lastSyncAt });
        }
        if (isLocalImportTransition(tab, ownerId)) return;
        if (Number.isFinite(lastSyncAt) && Date.now() - lastSyncAt < CRM_SYNC_FRESHNESS_MS) return;
        await syncAndReloadWorkspace(tab);
      } catch {
        if (isCurrentWorkspaceView(tab, ownerId)) setError(CRM_SYNC_FAILURE_MESSAGE);
      }
    })();
    freshnessInFlight.current = { ownerId, tab, request };
    void request.finally(() => {
      if (freshnessInFlight.current?.request === request) freshnessInFlight.current = null;
    });
    return request;
  }, [isCurrentWorkspaceView, isLocalImportTransition, loadLocalWorkspace, ownerId, syncAndReloadWorkspace, usesAllocation, isObserver]);

  useEffect(() => {
    let active = true;
    const localImport = localImportFreshness.current;
    const localImportGeneration = localImport?.ownerId === ownerId && localImport.tab === activeTab ? localImport.generation : null;
    const cachedWorkspace = readCrmWorkspaceCache(ownerId, activeTab);
    const request = loadLocalWorkspace(activeTab, { silent: cachedWorkspace !== null });
    initialLocalLoad.current = { ownerId, tab: activeTab, request };
    void request.then(() => {
      if (localImportGeneration !== null && settleLocalImportTransition(activeTab, ownerId, localImportGeneration, "activation")) return;
      if (active && !usesAllocation && !isObserver) void checkWorkspaceFreshness(activeTab);
    });
    return () => { active = false; };
  }, [activeTab, checkWorkspaceFreshness, loadLocalWorkspace, ownerId, settleLocalImportTransition, usesAllocation, isObserver]);

  useEffect(() => {
    const refreshVisibleWorkspace = () => {
      if (document.visibilityState !== "visible") return;
      void checkWorkspaceFreshness(activeTab);
    };
    const timer = window.setInterval(refreshVisibleWorkspace, usesAllocation ? 30_000 : 10 * 60_000);
    document.addEventListener("visibilitychange", refreshVisibleWorkspace);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisibleWorkspace);
    };
  }, [activeTab, checkWorkspaceFreshness, usesAllocation]);

  const canFilterOwnership = !canViewAdminData || (activeTab === "primary" && (!usesAllocation || Boolean(allocationQueue)));
  const activeOwnershipFilters = canFilterOwnership ? ownershipFilters : undefined;
  const allocationById = useMemo(() => new Map(allocationQueue?.items.map((item) => [item.id, item])), [allocationQueue]);
  const allocationManagers = useMemo(() => {
    const managers = new Map(allocationQueue?.managers.map(({ id, name }) => [id, name]));
    for (const owner of owners) managers.set(owner.id, owner.fullName || owner.username);
    for (const { managerId } of allocationQueue?.items ?? []) {
      if (managerId !== null && !managers.has(managerId)) managers.set(managerId, `Сотрудник №${managerId}`);
    }
    return managers;
  }, [allocationQueue, owners]);
  const getAllocationManagers = useCallback(({ id }: CrmWorkspaceClient) => {
    const managerId = allocationById.get(id)?.managerId;
    return managerId == null ? [] : [managerId];
  }, [allocationById]);
  const getVisibleWorkOwners = useCallback((client: CrmWorkspaceClient) => {
    // SIRNICE returns only a manager's own allocations. Legacy personal tabs
    // carry the current owner's assignment but omit the primary list's workOwners.
    if (!canViewAdminData && (usesAllocation || (activeTab !== "primary" && client.assignment && !client.workOwners.length))) {
      return [{ userId: user.id, fullName: user.fullName || user.username }];
    }
    return client.workOwners;
  }, [activeTab, canViewAdminData, user.fullName, user.id, user.username, usesAllocation]);
  const getWorkManagerIds = useCallback((client: CrmWorkspaceClient) =>
    getVisibleWorkOwners(client).map(({ userId }) => userId), [getVisibleWorkOwners]);
  const getManagerIds = isAllocationPrimary ? getAllocationManagers : getWorkManagerIds;
  const ownershipFilterOptions = useMemo(() => {
    if (!canFilterOwnership) return undefined;
    if (isAllocationPrimary && allocationQueue) {
      return { showAssignment: canViewAdminData, managers: allocationManagers, locations: getCrmLocationOptions(allocationQueue.locations) };
    }
    return {
      showAssignment: canViewAdminData,
      managers: new Map(clients.flatMap((client) => getVisibleWorkOwners(client).map((owner) =>
        [owner.userId, owner.fullName || `Сотрудник №${owner.userId}`] as const
      ))),
      locations: getCrmLocationOptions(clients.flatMap(({ city, region }) => [city, region])),
    };
  }, [allocationManagers, allocationQueue, canFilterOwnership, canViewAdminData, clients, getVisibleWorkOwners, isAllocationPrimary]);
  const visibleClients = useMemo(
    () => filterAndSortCrmClients(clients, { search, syncFilter, phoneFilter, emailFilter, sortMode, ownership: activeOwnershipFilters, getManagerIds }),
    [activeOwnershipFilters, clients, emailFilter, getManagerIds, phoneFilter, search, sortMode, syncFilter],
  );

  const ownerReminders = useMemo(() => getOwnerReminders(reminderState, ownerId), [ownerId, reminderState]);
  const importantReminders = useMemo(() => getImportantReminders(ownerReminders), [ownerReminders]);
  const nearestReminderByClient = useMemo(() => getNearestActiveReminderByClient(ownerReminders), [ownerReminders]);

  const personalOrderVersion = clients.reduce((version, client) => Math.max(version, client.rowPreference?.orderVersion ?? 0), 0);
  const isManualOrderAvailable = canEditWorkspace && (!usesAllocation || activeTab !== "primary") && sortMode === "manual" && !search.trim() && syncFilter === "all" && phoneFilter === "all" && emailFilter === "all"
    && (!activeOwnershipFilters || countCrmOwnershipFilters(activeOwnershipFilters) === 0);

  const activateTab = (tab: ActiveTab) => {
    if (!canViewAdminData && tab !== activeTab) setOwnershipFilters(defaultCrmOwnershipFilters);
    currentView.current = { activeTab: tab, ownerId };
    requestId.current += 1;
    const cachedWorkspace = readCrmWorkspaceCache(ownerId, tab);
    setClientView((current) => transitionWorkspaceClientView(current, { ownerId, activeTab: tab }, cachedWorkspace?.clients ?? null));
    if (cachedWorkspace) {
      setTabs(cachedWorkspace.tabs);
      if (cachedWorkspace.primaryOrderVersion !== null) setPrimaryOrderVersion(cachedWorkspace.primaryOrderVersion);
    }
    setIsLoading(cachedWorkspace === null);
    setActiveTab(tab);
  };

  const importIntoWorkspace = async (targetTabId: number) => {
    if (!canEditWorkspace) return;
    const wasAlreadyActive = isCurrentWorkspaceView(targetTabId, ownerId);
    const generation = ++localImportFreshnessGeneration.current;
    localImportFreshness.current = {
      ownerId,
      tab: targetTabId,
      generation,
      pendingLoads: new Set<LocalImportLoad>(wasAlreadyActive ? ["import"] : ["activation", "import"]),
    };
    activateTab(targetTabId);
    await loadLocalWorkspace(targetTabId, { silent: true });
    settleLocalImportTransition(targetTabId, ownerId, generation, "import");
    if (isCurrentWorkspaceView(targetTabId, ownerId)) setNotice("Клиенты импортированы в выбранную вкладку.");
  };

  const chooseTab = (tab: ActiveTab) => {
    localImportFreshness.current = null;
    activateTab(tab);
    setPrimaryArchiveMode("active");
    setSelectedArchivedClient(null);
    setSearch("");
    setSyncFilter("all");
    setPrimaryPageSize(50);
  };

  const chooseMobileTab = (tab: ActiveTab) => {
    localImportFreshness.current = null;
    activateTab(tab);
    setPrimaryArchiveMode("active");
    setSelectedArchivedClient(null);
    setPrimaryPageSize(50);
  };

  const chooseOwner = (nextOwnerId: number) => {
    // An empty <select> value coerces to 0 while the owner list is loading;
    // switching to it would load a workspace for a nonexistent owner.
    if (!Number.isInteger(nextOwnerId) || nextOwnerId <= 0) return;
    localImportFreshness.current = null;
    const cachedWorkspace = readCrmWorkspaceCache(nextOwnerId, "primary");
    currentView.current = { activeTab: "primary", ownerId: nextOwnerId };
    requestId.current += 1;
    setSelectedClient(null); setIsAdding(false); setForm(emptyClientForm()); setTabEditor(null);
    setSelectedArchivedClient(null);
    setPrimaryArchiveMode("active");
    setOwnershipFilters(defaultCrmOwnershipFilters);
    setMobileDetail(null);
    setTabPendingDelete(null);
    setIsSavingTab(false);
    setTabs(cachedWorkspace?.tabs ?? []);
    setClientView((current) => transitionWorkspaceClientView(current, { ownerId: nextOwnerId, activeTab: "primary" }, cachedWorkspace?.clients ?? null));
    setPrimaryOrderVersion(cachedWorkspace?.primaryOrderVersion ?? 0);
    setIsLoading(cachedWorkspace === null);
    setActiveTab("primary");
    setOwnerId(nextOwnerId);
  };

  async function loadCurrentClient(client: CrmWorkspaceClient) {
    if (!usesAllocation) return client;
    try {
      return await fetchCrmClient(client.id, ownerId);
    } catch (cause) {
      setClients((items) => items.filter((item) => item.id !== client.id));
      setError(errorMessage(cause, "Карточка недоступна."));
      return null;
    }
  }

  const rememberVisibleOrder = () => {
    if (canViewAllocation && !allocationQueue) void refreshAllocationQueue();
    setSiblingIds(visibleClients.map(({ id }) => id));
  };

  const openMobileClient = (client: CrmWorkspaceClient, initialSection: MobileDetailSection = "overview", { keepOrder = false }: { keepOrder?: boolean } = {}) => {
    if (!keepOrder) rememberVisibleOrder();
    void loadCurrentClient(client).then((current) => {
      if (current) setMobileDetail((previous) => createMobileDetailSelection(current, initialSection, previous && keepOrder ? previous.listContext : { search, scrollTop: window.scrollY }));
    });
  };

  const openDesktopClient = (client: CrmWorkspaceClient, { keepOrder = false }: { keepOrder?: boolean } = {}) => {
    if (!keepOrder) rememberVisibleOrder();
    void loadCurrentClient(client).then((current) => {
      if (current) setSelectedClient(current);
    });
  };

  const openDetailId = isMobile ? mobileDetail?.client.id : selectedClient?.id;
  const closeDetail = () => {
    if (isMobile) closeMobileClient();
    else setSelectedClient(null);
  };
  const goToSibling = (offset: 1 | -1) => {
    const index = siblingIds && openDetailId !== undefined ? siblingIds.indexOf(openDetailId) : -1;
    if (!siblingIds || index < 0) return;
    // Клиента могло уже не быть в списке после фонового обновления: идём к ближайшему оставшемуся.
    for (let position = index + offset; position >= 0 && position < siblingIds.length; position += offset) {
      const target = clients.find(({ id }) => id === siblingIds[position]);
      if (!target) continue;
      if (isMobile) openMobileClient(target, "overview", { keepOrder: true });
      else openDesktopClient(target, { keepOrder: true });
      return;
    }
    if (offset === 1) {
      closeDetail();
      setNotice("Это был последний клиент в списке");
    }
  };
  const siblingIndex = siblingIds && openDetailId !== undefined ? siblingIds.indexOf(openDetailId) : -1;
  const siblingNav: ClientSiblingNav | undefined = siblingIds && siblingIndex >= 0 ? {
    hasPrev: siblingIndex > 0,
    hasNext: siblingIndex < siblingIds.length - 1,
    goPrev: () => goToSibling(-1),
    goNext: () => goToSibling(1),
  } : undefined;

  // Возврат из звонка: если карточка этого клиента ещё не открыта, открываем её сразу с итогом.
  useCallReturn(resolveCallCompany(company?.id), (clientId) => {
    if (isObserver || !canEditWorkspace || openDetailId === clientId) return;
    setCallReturnClientId(clientId);
    const open = (client: CrmWorkspaceClient) => (isMobile ? openMobileClient(client, "overview") : openDesktopClient(client));
    const known = clients.find(({ id }) => id === clientId);
    if (known) open(known);
    else void fetchCrmClient(clientId, ownerId).then(open, () => setCallReturnClientId(null));
  });

  const getResponsible = (client: CrmWorkspaceClient): ClientResponsible | undefined => {
    if (usesAllocation) {
      if (!canViewAllocation) return { name: user.fullName || user.username };
      const item = allocationById.get(client.id);
      if (!allocationQueue || !item) return undefined;
      return {
        name: item.managerId === null ? (item.released ? "Откреплён" : "Не назначен") : allocationManagers.get(item.managerId) ?? `Сотрудник №${item.managerId}`,
        reminderOwnerId: item.managerId ?? undefined,
        transfer: isAllocationAdmin ? { managerId: item.managerId, managers: allocationQueue.managers, onChanged: refreshAfterAllocation } : undefined,
      };
    }
    const owners = getVisibleWorkOwners(client);
    if (owners.length) return { name: owners.map((owner) => owner.fullName || `Сотрудник №${owner.userId}`).join(", "), reminderOwnerId: canViewAdminData ? owners[0].userId : undefined };
    return { name: activeTab !== "primary" && client.assignment ? ownerName : "Не назначен" };
  };

  const closeMobileClient = () => {
    const listContext = mobileDetail ? getMobileListContextOnClose(mobileDetail) : null;
    setMobileDetail(null);
    if (!listContext) return;
    setSearch(listContext.search);
    window.requestAnimationFrame(() => window.scrollTo({ top: listContext.scrollTop }));
  };

  const openReminder = async (reminder: CrmReminder) => {
    const requestOwnerId = ownerId;
    const listContext = { search, scrollTop: window.scrollY };
    try {
      const selection = await resolveReminderDetailSelection({
        reminder,
        clients: usesAllocation ? [] : clients,
        ownerId,
        listContext,
        fetchClient: () => fetchCrmClient(reminder.clientId, ownerId),
      });
      if (!isCurrentWorkspaceOwner(requestOwnerId)) return;
      setMobileDetail(selection);
    } catch (cause) {
      if (isCurrentWorkspaceOwner(requestOwnerId)) setError(errorMessage(cause, "Не удалось открыть клиента для напоминания. Список не изменён."));
    }
  };

  const submitClient = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canAddClient || isSaving) return;
    if (!form.documentName.trim()) {
      setError("Укажите наименование компании.");
      return;
    }
    const requestOwnerId = ownerId;
    const requestTab = activeTab;
    setIsSaving(true);
    setError(null);
    try {
      const saved = await createCrmClient({
        documentName: form.documentName.trim(),
        city: form.city.trim(),
        contactPerson: form.contactPerson.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        telegram: form.telegram.trim(),
        maxLink: form.maxLink.trim(),
        notes: form.notes.trim(),
      }, requestOwnerId);
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      setForm(emptyClientForm());
      setIsAdding(false);
      setNotice("Клиент добавлен во вкладку «В работе».");
      const workTabId = saved?.assignment?.tabId ?? tabs.find((tab) => tab.systemKind === "work")?.id;
      if (workTabId === undefined || workTabId === requestTab) await loadLocalWorkspace(requestTab, { silent: true });
      else {
        invalidateWorkspaceTabs(requestOwnerId);
        chooseTab(workTabId);
      }
    } catch (cause) {
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      setError(errorMessage(cause, "Не удалось добавить клиента."));
    } finally {
      if (isCurrentWorkspaceOwner(requestOwnerId)) setIsSaving(false);
    }
  };

  // The shared base also contains clients outside the current personal workspace.
  const canOrganizeClient = (client: CrmWorkspaceClient) =>
    canEditWorkspace && (!isAllocationPrimary || Boolean(client.assignment));

  const moveClient = async (client: CrmWorkspaceClient, targetTabId: number) => {
    if (!canEditWorkspace) return;
    const target = displayTabs.find((tab) => tab.id === targetTabId);
    if (!target) return;
    const requestOwnerId = ownerId;
    const requestTab = activeTab;
    try {
      const savedAssignment = await moveCrmClient(client.id, targetTabId, ownerId);
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      setClients((current) => current.map((item) => item.id === client.id ? { ...item, assignment: savedAssignment } : item));
      setNotice(client.assignment ? `Клиент перемещён во вкладку «${target.name}».` : `Клиент добавлен во вкладку «${target.name}».`);
      await loadLocalWorkspace(requestTab, { silent: true });
    } catch (cause) {
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      setError(errorMessage(cause, client.assignment ? "Не удалось переместить клиента. Изменение отменено." : "Не удалось добавить клиента во вкладку. Изменение отменено."));
    }
  };

  const isCurrentPrimaryView = (requestOwnerId: number) => currentView.current.activeTab === "primary" && currentView.current.ownerId === requestOwnerId;
  const reloadPrimaryAfterFailure = async (requestOwnerId: number) => {
    try {
      const primary = await fetchPrimaryCrmClients(requestOwnerId);
      if (currentView.current.activeTab !== "primary" || currentView.current.ownerId !== requestOwnerId) return "stale";
      setClients(primary.items);
      setPrimaryOrderVersion(primary.orderVersion);
      updateCrmWorkspaceCache(requestOwnerId, "primary", (cached) => ({ ...cached, clients: primary.items, primaryOrderVersion: primary.orderVersion }));
      return "reloaded";
    } catch {
      return isCurrentPrimaryView(requestOwnerId) ? "reload_failed" : "stale";
    }
  };

  const setRowColor = async (client: CrmWorkspaceClient, colorKey: string | null) => {
    if (!canEditWorkspace || (usesAllocation && activeTab === "primary")) return;
    if (activeTab === "primary") {
      const requestOwnerId = ownerId;
      const previous = client.primaryRowPreference ?? null;
      setClients((current) => current.map((item) => item.id === client.id ? {
        ...item,
        primaryRowPreference: {
          clientId: client.id,
          colorKey,
          position: previous?.position ?? 0,
          orderVersion: previous?.orderVersion ?? primaryOrderVersion,
        },
      } : item));
      try {
        const preference = await saveCrmPrimaryRowPreference(client.id, { colorKey, expectedOrderVersion: primaryOrderVersion }, requestOwnerId);
        if (!isCurrentPrimaryView(requestOwnerId)) return;
        setClients((current) => {
          const nextClients = current.map((item) => item.id === client.id ? { ...item, primaryRowPreference: preference } : item);
          updateCrmWorkspaceCache(requestOwnerId, "primary", (cached) => ({ ...cached, clients: nextClients, primaryOrderVersion: preference.orderVersion }));
          return nextClients;
        });
        setPrimaryOrderVersion(preference.orderVersion);
        setNotice("Оформление строки сохранено.");
      } catch (cause) {
        const reload = await reloadPrimaryAfterFailure(requestOwnerId);
        if (reload === "reloaded") setError(`${errorMessage(cause, "Не удалось сохранить цвет строки.")} Изменение не сохранено; список обновлён.`);
        if (reload === "reload_failed") setError(`${errorMessage(cause, "Не удалось сохранить цвет строки.")} Изменение не сохранено; не удалось обновить список.`);
      }
      return;
    }
    const previous = client.rowPreference ?? null;
    setClients((current) => current.map((item) => item.id === client.id ? {
      ...item,
      rowPreference: { tabId: activeTab, clientId: client.id, colorKey, position: previous?.position ?? 0, orderVersion: previous?.orderVersion ?? 0 },
    } : item));
    try {
      const preference = await saveCrmRowPreference(client.id, { tabId: activeTab, colorKey, expectedOrderVersion: personalOrderVersion }, ownerId);
      if (currentView.current.activeTab !== activeTab || currentView.current.ownerId !== ownerId) return;
      setClients((current) => {
        const nextClients = current.map((item) => item.id === client.id ? { ...item, rowPreference: preference } : item);
        updateCrmWorkspaceCache(ownerId, activeTab, (cached) => ({ ...cached, clients: nextClients }));
        return nextClients;
      });
      setNotice("Оформление строки сохранено.");
    } catch (cause) {
      const reload = await reloadPersonalAfterFailure(activeTab, ownerId);
      if (reload === "stale") return;
      setError(errorMessage(cause, "Не удалось сохранить цвет. Изменение отменено."));
    }
  };

  const reorderPrimaryClients = async (clientId: number, insertionIndex: number) => {
    if (!isManualOrderAvailable) return;
    const requestOwnerId = ownerId;
    const reordered = moveClientInList(clients, clientId, insertionIndex);
    const nextIndex = reordered.findIndex((client) => client.id === clientId);
    if (nextIndex < 0 || reordered.every((client, index) => client.id === clients[index]?.id)) return;

    setClients(reordered);
    setError(null);
    try {
      const result = await reorderPrimaryCrmClients({
        clientId,
        beforeClientId: reordered[nextIndex + 1]?.id ?? null,
        afterClientId: reordered[nextIndex - 1]?.id ?? null,
        expectedOrderVersion: primaryOrderVersion,
      }, requestOwnerId);
      if (!isCurrentPrimaryView(requestOwnerId)) return;
      updateCrmWorkspaceCache(requestOwnerId, "primary", (cached) => ({ ...cached, clients: reordered, primaryOrderVersion: result.orderVersion }));
      setPrimaryOrderVersion(result.orderVersion);
      setNotice("Порядок клиентов сохранён.");
    } catch (cause) {
      const reload = await reloadPrimaryAfterFailure(requestOwnerId);
      if (reload === "reloaded") setError(`${errorMessage(cause, "Не удалось сохранить порядок клиентов.")} Изменение порядка не сохранено; список обновлён.`);
      if (reload === "reload_failed") setError(`${errorMessage(cause, "Не удалось сохранить порядок клиентов.")} Изменение порядка не сохранено; не удалось обновить список.`);
    }
  };

  const reloadPersonalAfterFailure = async (requestTab: number, requestOwnerId: number) => {
    try {
      const refreshed = await fetchCrmClients({ ownerId: requestOwnerId, tabId: requestTab });
      if (currentView.current.activeTab !== requestTab || currentView.current.ownerId !== requestOwnerId) return "stale";
      setClients(refreshed);
      updateCrmWorkspaceCache(requestOwnerId, requestTab, (cached) => ({ ...cached, clients: refreshed }));
      return "reloaded";
    } catch {
      return currentView.current.activeTab === requestTab && currentView.current.ownerId === requestOwnerId ? "reload_failed" : "stale";
    }
  };

  const reorderPersonalClients = async (clientId: number, insertionIndex: number) => {
    if (!isManualOrderAvailable || activeTab === "primary") return;
    const requestTab = activeTab;
    const requestOwnerId = ownerId;
    const reordered = moveClientInList(clients, clientId, insertionIndex);
    const nextIndex = reordered.findIndex((client) => client.id === clientId);
    if (nextIndex < 0 || reordered.every((client, index) => client.id === clients[index]?.id)) return;

    setClients(reordered);
    setError(null);
    try {
      const result = await reorderCrmTabClients(requestTab, {
        clientId,
        beforeClientId: reordered[nextIndex + 1]?.id ?? null,
        afterClientId: reordered[nextIndex - 1]?.id ?? null,
        expectedOrderVersion: personalOrderVersion,
      }, requestOwnerId);
      if (currentView.current.activeTab !== requestTab || currentView.current.ownerId !== requestOwnerId) return;
      const byId = new Map(reordered.map((item) => [item.id, item]));
      const nextClients = result.clientIds.flatMap((orderedClientId, index) => {
        const item = byId.get(orderedClientId);
        return item ? [{
          ...item,
          rowPreference: {
            tabId: requestTab,
            clientId: item.id,
            colorKey: item.rowPreference?.colorKey ?? null,
            position: (index + 1) * 1000,
            orderVersion: result.orderVersion,
          },
        }] : [];
      });
      setClients(nextClients);
      updateCrmWorkspaceCache(requestOwnerId, requestTab, (cached) => ({ ...cached, clients: nextClients }));
      setNotice("Порядок клиентов сохранён.");
    } catch (cause) {
      const reload = await reloadPersonalAfterFailure(requestTab, requestOwnerId);
      if (reload === "reloaded") setError(`${errorMessage(cause, "Не удалось сохранить порядок клиентов.")} Изменение порядка не сохранено; список обновлён.`);
      if (reload === "reload_failed") setError(`${errorMessage(cause, "Не удалось сохранить порядок клиентов.")} Изменение порядка не сохранено; не удалось обновить список.`);
    }
  };

  const resetListControls = () => {
    setSortMode("manual");
    setPhoneFilter("all");
    setEmailFilter("all");
    setOwnershipFilters(defaultCrmOwnershipFilters);
  };

  const exportCrm = async (scope: CrmExportScope) => {
    if (isExporting || isLoading || (scope === "tab" && activeTab === "primary")) return;
    const tabId = activeTab === "primary" || scope === "all" ? undefined : activeTab;
    setIsExporting(true);
    setError(null);
    setNotice(null);
    try {
      await downloadCrmExportFile(scope === "view"
        ? { scope, tabId, ownerId, clientIds: visibleClients.map(({ id }) => id) }
        : { scope, tabId, ownerId });
      setNotice(scope === "view" && visibleClients.length === 0
        ? "В текущем срезе нет клиентов. Выгружен файл с заголовками."
        : "Выгрузка Excel началась.");
    } catch (cause) {
      setError(errorMessage(cause, "Не удалось выгрузить CRM в Excel."));
    } finally {
      setIsExporting(false);
    }
  };

  const openTabEditor = (tab: CrmTab | "new") => {
    if (!canEditWorkspace) return;
    setTabEditor(tab);
    setTabName(tab === "new" ? "" : tab.name);
    setError(null);
  };

  const reloadAfterTabFailure = async (requestTab: ActiveTab, requestOwnerId: number, message: string) => {
    if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
    invalidateWorkspaceTabs(requestOwnerId);
    await loadLocalWorkspace(requestTab, { silent: true });
    if (isCurrentWorkspaceView(requestTab, requestOwnerId)) setError(message);
  };

  const saveTab = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canEditWorkspace) return;
    const name = tabName.trim();
    if (!name) { setError("Укажите название личной вкладки."); return; }
    if (!tabEditor) return;
    const requestOwnerId = ownerId;
    const requestTab = activeTab;
    const editor = tabEditor;
    setIsSavingTab(true);
    setError(null);
    try {
      const saved = editor === "new"
        ? await createCrmTab(name, requestOwnerId)
        : await renameCrmTab(editor.id, name, requestOwnerId);
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      invalidateWorkspaceTabs(requestOwnerId);
      setTabEditor(null);
      setNotice(editor === "new" ? "Личная вкладка создана." : "Личная вкладка переименована.");
      if (editor === "new") chooseTab(saved.id);
      await loadLocalWorkspace(editor === "new" ? saved.id : requestTab, { silent: true });
    } catch (cause) {
      await reloadAfterTabFailure(requestTab, requestOwnerId, errorMessage(cause, "Не удалось сохранить личную вкладку. Изменение отменено."));
    } finally {
      if (isCurrentWorkspaceOwner(requestOwnerId)) setIsSavingTab(false);
    }
  };

  const removeTab = async () => {
    if (!canEditWorkspace) return;
    if (!tabPendingDelete || replacementTabId === null) return;
    const tab = tabPendingDelete;
    const requestOwnerId = ownerId;
    const requestTab = activeTab;
    setIsSavingTab(true);
    setError(null);
    try {
      await deleteCrmTab(tab.id, replacementTabId, requestOwnerId);
      if (!isCurrentWorkspaceView(requestTab, requestOwnerId)) return;
      invalidateWorkspaceTabs(requestOwnerId);
      setTabPendingDelete(null);
      setNotice(`Личная вкладка «${tab.name}» удалена; карточки сохранены в выбранной вкладке.`);
      const nextTab = requestTab === tab.id ? replacementTabId : requestTab;
      chooseTab(nextTab);
      await loadLocalWorkspace(nextTab, { silent: true });
    } catch (cause) {
      await reloadAfterTabFailure(requestTab, requestOwnerId, errorMessage(cause, "Не удалось удалить личную вкладку. Изменение отменено."));
    } finally {
      if (isCurrentWorkspaceOwner(requestOwnerId)) setIsSavingTab(false);
    }
  };

  const ownerName = owners.find((owner) => owner.id === ownerId)?.fullName
    || owners.find((owner) => owner.id === ownerId)?.username
    || `сотрудник #${ownerId}`;
  const syncStatusText = usesAllocation
    ? canViewAllocation && allocationQueue
      ? `К распределению ${allocationQueue.items.filter((item) => item.managerId === null && !item.released).length}`
      : null
    : formatCrmSyncStatusText(syncStatus, isRefreshing);
  const isPrimaryArchiveView = canViewAdminData && activeTab === "primary" && primaryArchiveMode === "archive";
  const primaryActiveCount = primaryArchive?.activeCount ?? clients.length;
  const primaryArchivedCount = primaryArchive?.archivedCount ?? 0;
  const shownClients = isAllocationPrimary ? visibleClients.slice(0, primaryPageSize) : visibleClients;
  const showMore = isAllocationPrimary && visibleClients.length > primaryPageSize ? () => setPrimaryPageSize((size) => size + 50) : undefined;
  const allocationOwnership = ({ id }: CrmWorkspaceClient) => {
    const item = allocationById.get(id);
    if (!item) return undefined;
    return item.managerId === null ? (item.released ? "Откреплён" : "Свободен") : allocationManagers.get(item.managerId);
  };
  const renderAllocation = (client: CrmWorkspaceClient) => {
    const item = allocationById.get(client.id);
    if (!item || !allocationQueue) return null;
    return <QueueClient key={`${item.id}:${item.managerId}`} client={item} managers={allocationQueue.managers} names={allocationManagers} onChanged={refreshAfterAllocation} readOnly={isObserver} />;
  };
  const applyOwnershipFilters = (values: typeof ownershipFilters) => {
    setOwnershipFilters(values);
    setPrimaryPageSize(50);
  };
  const updateSearch = (value: string) => {
    setSearch(value);
    setPrimaryPageSize(50);
  };

  return (
    <CallCompanyProvider companyId={company?.id}>
    <section className="min-w-0">
      <div className="md:hidden">
        <MobileCrmWorkspace
          pipelineCompanyId={pipelineCompanyId}
          siblingNav={siblingNav}
          getResponsible={getResponsible}
          openCallResultClientId={callReturnClientId}
          onCallResultOpened={() => setCallReturnClientId(null)}
          attentionHref={company ? withCompanyContext("/crm", company.id) : undefined}
          activeTab={activeTab}
          usesAllocation={usesAllocation}
          primaryLabel={primaryLabel}
          canEditWorkspace={canEditWorkspace}
          clients={shownClients}
          onShowMore={showMore}
          renderCardExtras={isAllocationPrimary ? (client) => allocationById.has(client.id) ? (
            <div className="mt-3 border-t border-[var(--border-color)] pt-2">
              <p className="break-words text-xs text-[var(--text-secondary)]">{allocationOwnership(client)}</p>
              {renderAllocation(client)}
            </div>
          ) : null : undefined}
          allocationReady={Boolean(allocationQueue)}
          onAllocationAction={isAllocationAdmin ? setAllocationAction : undefined}
          allocationActionTrigger={mobileAllocationTrigger}
          initialDetailSection={mobileDetail?.initialSection ?? "overview"}
          isAdding={isAdding}
          importantReminders={importantReminders}
          isAdmin={isAdmin}
          readOnly={isObserver}
          isExporting={isExporting}
          isLoading={isLoading}
          isLoadingReminders={reminderState?.ownerId !== ownerId && reminderError?.ownerId !== ownerId}
          isRefreshing={isRefreshing}
          isSavingClient={isSaving}
          manualOrderAvailable={isManualOrderAvailable}
          nearestReminderByClient={nearestReminderByClient}
          newClientError={error}
          newClientForm={form}
          notice={notice}
          ownerId={ownerId}
          ownerName={ownerName}
          owners={owners}
          listControls={{ sortMode, phoneFilter, emailFilter }}
          ownershipFilterConfig={ownershipFilterOptions ? { values: ownershipFilters, options: ownershipFilterOptions, getManagerIds, onApply: applyOwnershipFilters } : undefined}
          allClients={clients}
          reminderError={reminderError?.ownerId === ownerId ? reminderError.message : null}
          search={search}
          selectedClient={mobileDetail?.client ?? null}
          selectedArchivedClient={selectedArchivedClient}
          primaryArchive={primaryArchive}
          primaryArchiveMode={primaryArchiveMode}
          isPrimaryArchiveLoading={isPrimaryArchiveLoading}
          primaryArchiveError={primaryArchiveError}
          syncFilter={syncFilter}
          syncStatusText={syncStatusText}
          tabs={displayTabs}
          totalClientCount={clients.length}
          workspaceError={error ?? (isAllocationPrimary ? allocationError : null)}
          onAddClient={() => setIsAdding(true)}
          onChangeClientForm={setForm}
          onCloseArchivedClient={() => setSelectedArchivedClient(null)}
          onCloseClient={closeMobileClient}
          onCloseNewClient={() => setIsAdding(false)}
          onColorClient={(client, color) => void setRowColor(client, color)}
          onCreateTab={() => openTabEditor("new")}
          onDeleteTab={(tab) => { setTabPendingDelete(tab); setReplacementTabId(tabs.find((item) => item.systemKind === "work")?.id ?? null); }}
          onDetailChanged={refreshAfterDetailChange}
          onExport={(scope) => void exportCrm(scope)}
          onImportCompleted={importIntoWorkspace}
          onMoveClient={(client, tabId) => void moveClient(client, tabId)}
          onOpenClient={openMobileClient}
          onOpenArchivedClient={setSelectedArchivedClient}
          onOpenReminder={(reminder) => void openReminder(reminder)}
          onOwnerChange={chooseOwner}
          onListControlsChange={(values) => { setSortMode(values.sortMode); setPhoneFilter(values.phoneFilter); setEmailFilter(values.emailFilter); }}
          onResetListControls={resetListControls}
          onRefresh={() => {
            void syncAndReloadWorkspace(activeTab, { manual: true });
            if (isAllocationPrimary) void loadPrimaryArchive();
          }}
          onPrimaryArchiveChanged={reloadPrimaryAfterArchiveMutation}
          onPrimaryArchiveModeChange={(mode) => {
            setPrimaryArchiveMode(mode);
            setSelectedClient(null);
            setMobileDetail(null);
            setSelectedArchivedClient(null);
          }}
          onRenameTab={openTabEditor}
          onReorder={activeTab === "primary" ? reorderPrimaryClients : reorderPersonalClients}
          onSearchChange={updateSearch}
          onSubmitClient={submitClient}
          onSyncFilterChange={setSyncFilter}
          onTabChange={chooseMobileTab}
        />
      </div>
      <div className="hidden md:block">
      <header className="app-surface flex flex-col justify-between gap-4 rounded-[22px] border border-[var(--border-color)] bg-white/90 px-4 py-4 shadow-[0_12px_30px_rgba(7,22,46,0.05)] sm:px-5 lg:flex-row lg:items-center">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--text-secondary)]">Рабочее пространство</p>
          <h1 className="mt-1 text-[25px] font-[700] tracking-[-0.045em] text-[var(--text-primary)]">CRM</h1>
          <p className="mt-1 text-[12px] text-[var(--text-secondary)]">Клиенты, личные вкладки и быстрые действия менеджера.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canViewAdminData ? <label className="flex h-10 items-center gap-2 rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[11px] font-semibold text-[var(--text-secondary)]"><span>CRM сотрудника</span><select value={ownerId} onChange={(event) => chooseOwner(Number(event.target.value))} className="min-w-28 bg-transparent text-[12px] font-semibold text-[var(--text-primary)] outline-none">{owners.map((owner) => <option key={owner.id} value={owner.id}>{owner.fullName || owner.username}</option>)}</select></label> : null}
          {!isPrimaryArchiveView ? <details className="relative">
            <summary className="flex h-10 cursor-pointer list-none items-center rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[#F8FAFD]">{isExporting ? "Выгружаем…" : "Выгрузить Excel"}</summary>
            <div className="absolute right-0 z-20 mt-1 grid w-52 gap-1 rounded-[12px] border border-[var(--border-color)] bg-white p-2 shadow-[0_12px_28px_rgba(7,22,46,0.16)]">
              <button type="button" disabled={isLoading || isExporting} onClick={() => void exportCrm("view")} className="rounded-[8px] px-2 py-2 text-left text-[11px] font-semibold hover:bg-[#F6F8FB] disabled:opacity-60">Текущий срез</button>
              {activeTab !== "primary" ? <button type="button" disabled={isLoading || isExporting} onClick={() => void exportCrm("tab")} className="rounded-[8px] px-2 py-2 text-left text-[11px] font-semibold hover:bg-[#F6F8FB] disabled:opacity-60">Вся личная вкладка</button> : null}
              <button type="button" disabled={isLoading || isExporting} onClick={() => void exportCrm("all")} className="rounded-[8px] px-2 py-2 text-left text-[11px] font-semibold hover:bg-[#F6F8FB] disabled:opacity-60">Все доступные клиенты</button>
            </div>
          </details> : null}
          {(canEditWorkspace || isAllocationAdmin) && !isPrimaryArchiveView ? <button data-app-action="secondary" type="button" onClick={() => isAllocationAdmin ? setAllocationAction("import") : setIsImportDialogOpen(true)} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[#F8FAFD]">Загрузить клиентов</button> : null}
          {isAdmin && !isPrimaryArchiveView ? (
            <MobileCrmActionsMenu menuRef={desktopAllocationMenu} triggerRef={desktopAllocationTrigger}>
              <CrmAllocationMenuActions supported={usesAllocation} ready={Boolean(allocationQueue)} onOpen={(action) => {
                if (desktopAllocationMenu.current) desktopAllocationMenu.current.open = false;
                setAllocationAction(action);
              }} />
            </MobileCrmActionsMenu>
          ) : null}
          {!isPrimaryArchiveView ? <button data-app-action="secondary" type="button" onClick={() => void syncAndReloadWorkspace(activeTab, { manual: true })} disabled={isRefreshing} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-3 text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[#F8FAFD] disabled:opacity-60">
            {isRefreshing ? "Обновляем…" : "Обновить"}
          </button> : null}
          {canAddClient && !isPrimaryArchiveView ? <button type="button" onClick={() => setIsAdding(true)} className="app-action-button h-10 rounded-[12px] px-4 text-[12px]">Добавить клиента</button> : null}
        </div>
      </header>

      <div className="mt-4 min-w-0">
        <div className="flex min-w-0 items-center gap-3 border-b border-[var(--border-color)] pb-1">
          <nav className="flex min-w-0 flex-1 items-center gap-2" aria-label="Вкладки CRM">
            <div className="crm-tab-strip flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1">
              <TabButton active={activeTab === "primary"} label={primaryLabel} onClick={() => chooseTab("primary")} />
              {displayTabs.map((tab) => (
                <div key={tab.id} className="flex shrink-0 items-center gap-1">
                  <TabButton active={activeTab === tab.id} label={tab.name} onClick={() => chooseTab(tab.id)} />
                  {canEditWorkspace && tab.systemKind === "custom" ? (
                    <>
                      <button type="button" aria-label={`Переименовать вкладку ${tab.name}`} onClick={() => openTabEditor(tab)} className="grid size-8 place-items-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--panel-muted)]">
                        <Pencil size={14} aria-hidden="true" />
                      </button>
                      <button data-app-action="danger" type="button" aria-label={`Удалить вкладку ${tab.name}`} onClick={() => { setTabPendingDelete(tab); setReplacementTabId(tabs.find((item) => item.systemKind === "work")?.id ?? null); }} className="grid size-8 place-items-center rounded-lg text-red-600 hover:bg-red-50">
                        <X size={15} aria-hidden="true" />
                      </button>
                    </>
                  ) : null}
                </div>
              ))}
            </div>
            {canEditWorkspace && !isPrimaryArchiveView ? (
              <button type="button" aria-label="+ Новая вкладка" onClick={() => openTabEditor("new")} className="inline-flex min-h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--border-color)] bg-white px-2.5 text-xs font-semibold text-[var(--text-primary)] hover:bg-[var(--panel-muted)]">
                <Plus size={15} aria-hidden="true" /> Новая вкладка
              </button>
            ) : null}
          </nav>
          {canViewAdminData && activeTab === "primary" ? <PrimaryArchiveSwitch label={primaryLabel} activeCount={primaryActiveCount} archivedCount={primaryArchivedCount} mode={primaryArchiveMode} disabled={isPrimaryArchiveLoading} onChange={setPrimaryArchiveMode} /> : null}
        </div>
        {!usesAllocation ? <p className="px-2 pt-2 text-xs leading-4 text-[var(--text-secondary)]">Новые клиенты автоматически попадают во вкладку «В работе».</p> : null}
        <div className="mt-2 min-w-0">
          <div className="app-surface rounded-[20px] border border-[var(--border-color)] bg-white/90 p-3 shadow-[0_10px_24px_rgba(7,22,46,0.04)] sm:p-4">
            {isPrimaryArchiveView ? <>
              {primaryArchiveError ? <Message tone="error">{primaryArchiveError}</Message> : null}
              {isPrimaryArchiveLoading && !primaryArchive ? <LoadingRows /> : <PrimaryArchiveList canRestore={isAdmin} clients={primaryArchive?.items ?? []} onOpenClient={setSelectedArchivedClient} />}
            </> : <>
            <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center">
              <label className="min-w-0 flex-1 md:min-w-[16rem]">
                <span className="sr-only">Поиск клиентов</span>
                <input value={search} onChange={(event) => updateSearch(event.target.value)} placeholder="Поиск по компании, контакту, телефону, почте или ИНН" className="h-10 w-full rounded-[12px] border border-[var(--border-color)] bg-[#FBFCFE] px-3 text-[12px] outline-none transition placeholder:text-[#94A3B8] focus:border-[var(--brand-yellow)] focus:ring-4 focus:ring-[rgba(255,196,0,0.12)]" />
              </label>
              <label className="flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)]">
                <span>Синхронизация</span>
                <select value={syncFilter} onChange={(event) => setSyncFilter(event.target.value as SyncFilter)} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]">
                  <option value="all">Все</option><option value="synced">Связанные с 1С</option><option value="local">Локальные</option><option value="pending">Ожидают отправки</option><option value="blocked_capability">Заблокировано</option><option value="blocked_credentials">Нужны учётные данные 1С</option><option value="conflict">Конфликт</option><option value="sync_error">С ошибкой</option>
                </select>
              </label>
              <label className="flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Сортировка</span><select value={sortMode} onChange={(event) => setSortMode(event.target.value as CrmSortMode)} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]"><option value="manual">Ручной порядок</option><option value="name_asc">По названию: А–Я</option><option value="name_desc">По названию: Я–А</option><option value="newest">Сначала новые</option><option value="oldest">Сначала старые</option><option value="free_first">Сначала свободные</option><option value="busy_first">Сначала занятые</option><option value="contact_oldest">Давно без звонка</option><option value="contact_newest">Недавно звонили</option></select></label>
              <label className="flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Телефон</span><select value={phoneFilter} onChange={(event) => setPhoneFilter(event.target.value as PresenceFilter)} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]"><option value="all">Все</option><option value="present">Есть</option><option value="missing">Нет</option></select></label>
              <label className="flex items-center gap-2 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Почта</span><select value={emailFilter} onChange={(event) => setEmailFilter(event.target.value as PresenceFilter)} className="h-10 rounded-[12px] border border-[var(--border-color)] bg-white px-2 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]"><option value="all">Все</option><option value="present">Есть</option><option value="missing">Нет</option></select></label>
            </div>
            {ownershipFilterOptions ? (
              <div className={`mt-3 grid gap-3 ${ownershipFilterOptions.showAssignment ? "grid-cols-3" : "grid-cols-2"}`}>
                <CrmOwnershipFilterFields values={ownershipFilters} options={ownershipFilterOptions} onChange={applyOwnershipFilters} disabled={isLoading} />
              </div>
            ) : null}
            {!isObserver && !isManualOrderAvailable ? <div className="mt-3 flex flex-wrap items-center gap-2 rounded-[10px] bg-[#F6F8FB] px-3 py-2 text-[11px] text-[var(--text-secondary)]"><span>Перемещение доступно только без поиска и фильтров в режиме «Ручной порядок».</span>{sortMode !== "manual" ? <button type="button" onClick={resetListControls} className="font-semibold text-[var(--brand-dark)] underline underline-offset-2">Вернуться к «Ручному порядку»</button> : null}</div> : null}
            {error ? <><Message tone="error">{error}</Message>{!isObserver && error === CRM_SYNC_FAILURE_MESSAGE ? <button data-app-action="danger" type="button" onClick={() => void syncAndReloadWorkspace(activeTab, { manual: true })} disabled={isRefreshing} className="mt-2 h-9 rounded-[9px] border border-[#F9D4D4] bg-white px-3 text-[11px] font-semibold text-[#B91C1C] disabled:opacity-60">Повторить</button> : null}</> : null}
            {notice ? <Message tone="success">{notice}</Message> : null}
            {isAllocationPrimary && allocationError ? <Message tone="error">{allocationError}</Message> : null}
            {isLoading ? <LoadingRows /> : clients.length > 0 && visibleClients.length === 0 ? <FilteredClientEmpty onReset={resetListControls} /> : <ClientList readOnly={isObserver} usesAllocation={usesAllocation} activeTab={activeTab} clients={shownClients} tabs={displayTabs} canOrganizeClient={canOrganizeClient} manualOrderEnabled={isManualOrderAvailable} onColor={setRowColor} onReorder={activeTab === "primary" ? reorderPrimaryClients : reorderPersonalClients} onMove={moveClient} onOpenAssignment={chooseTab} onOpenClient={openDesktopClient} renderAllocation={isAllocationPrimary ? renderAllocation : undefined} ownership={isAllocationPrimary ? allocationOwnership : undefined} />}
            {showMore ? <button type="button" className="mt-3 min-h-11 rounded-xl border border-[var(--border-color)] px-4 text-sm font-semibold" onClick={showMore}>Показать ещё</button> : null}
            </>}
          </div>
        </div>
      </div>

      {isAdding && !isMobile ? <ClientDialog form={form} isSaving={isSaving} onChange={setForm} onClose={() => setIsAdding(false)} onSubmit={submitClient} /> : null}
      {canEditWorkspace && isImportDialogOpen ? <DesktopCrmImportDialog ownerId={ownerId} tabs={tabs} onClose={() => setIsImportDialogOpen(false)} onImported={importIntoWorkspace} /> : null}
      {tabEditor ? (
        <Dialog open onOpenChange={(open) => { if (!open) setTabEditor(null); }} disablePointerDismissal>
          <DialogPortal>
            <DialogBackdrop className="fixed inset-0 z-50 bg-[#07162e]/35" />
            <DialogPopup aria-labelledby="crm-tab-editor-title" initialFocus={tabNameInputRef} className="fixed inset-0 z-50 flex items-center justify-center p-4">
              <form onSubmit={saveTab} className="w-full max-w-sm"><div className="w-full rounded-[18px] bg-white p-4 shadow-[0_24px_64px_rgba(7,22,46,0.24)]"><h2 id="crm-tab-editor-title" className="text-[16px] font-bold">{tabEditor === "new" ? "Новая вкладка" : "Переименовать вкладку"}</h2>{error ? <div role="alert" aria-live="assertive" className="mt-3 rounded-[10px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 py-2 text-[11px] text-[#B91C1C]">{error}</div> : null}<label className="mt-4 grid gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Название</span><input ref={tabNameInputRef} value={tabName} onChange={(event) => setTabName(event.target.value)} className="h-10 rounded-[10px] border border-[var(--border-color)] px-3 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label><div className="mt-4 flex justify-end gap-2"><button type="button" onClick={() => setTabEditor(null)} className="h-9 rounded-[9px] px-3 text-[11px] font-semibold text-[var(--text-secondary)]">Отмена</button><button type="submit" disabled={isSavingTab} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSavingTab ? "Сохраняем…" : "Сохранить"}</button></div></div></form>
            </DialogPopup>
          </DialogPortal>
        </Dialog>
      ) : null}
      <AlertDialog open={tabPendingDelete !== null} onOpenChange={(open) => { if (!open) setTabPendingDelete(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Удалить вкладку</AlertDialogTitle><AlertDialogDescription>Карточки и история из вкладки «{tabPendingDelete?.name}» сохранятся. Выберите личную вкладку для переноса; по умолчанию выбрана «В работе».</AlertDialogDescription></AlertDialogHeader><label className="grid gap-1 text-[12px] font-medium"><span>Перенести карточки в</span><select value={replacementTabId ?? ""} onChange={(event) => setReplacementTabId(Number(event.target.value))} className="h-10 rounded-[9px] border border-[var(--border-color)] bg-white px-2">{tabs.filter((tab) => tab.id !== tabPendingDelete?.id).map((tab) => <option key={tab.id} value={tab.id}>{tab.name}</option>)}</select></label><AlertDialogFooter><AlertDialogCancel>Отмена</AlertDialogCancel><AlertDialogAction onClick={() => void removeTab()} disabled={isSavingTab || replacementTabId === null}>{isSavingTab ? "Удаляем…" : "Удалить вкладку"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
      {selectedClient ? <ClientDetailDialog key={selectedClient.id} responsible={getResponsible(selectedClient)} siblingNav={siblingNav} openCallResult={callReturnClientId === selectedClient.id} onCallResultOpened={() => setCallReturnClientId(null)} client={selectedClient} ownerId={ownerId} activeTab={activeTab} ownerName={ownerName} isAdmin={isAdmin} readOnly={isObserver} canEditWorkspace={canEditWorkspace} canManageReminders={canEditWorkspace} canResolveSyncConflicts={isAdmin || canEditWorkspace} pipelineCompanyId={pipelineCompanyId} onChanged={refreshAfterDetailChange} onPrimaryArchiveChanged={reloadPrimaryAfterArchiveMutation} onClose={() => setSelectedClient(null)} /> : null}
      {selectedArchivedClient && !isMobile ? <ClientDetailDialog client={selectedArchivedClient} ownerId={ownerId} activeTab="primary" ownerName={ownerName} isAdmin={isAdmin} readOnly={isObserver} canEditWorkspace={false} canManageReminders={false} canResolveSyncConflicts={false} primaryArchiveMode onChanged={() => undefined} onPrimaryArchiveChanged={reloadPrimaryAfterArchiveMutation} onClose={() => setSelectedArchivedClient(null)} /> : null}
      </div>
      {isAllocationAdmin ? <CrmAllocationDialogs action={allocationAction} queue={allocationQueue} onClose={() => setAllocationAction(null)} onChanged={refreshAfterAllocation} finalFocus={isMobile ? mobileAllocationTrigger : desktopAllocationTrigger} /> : null}
    </section>
    </CallCompanyProvider>
  );
}

function PrimaryArchiveSwitch({ label, activeCount, archivedCount, mode, disabled, onChange }: { label: string; activeCount: number; archivedCount: number; mode: PrimaryArchiveMode; disabled: boolean; onChange: (mode: PrimaryArchiveMode) => void }) {
  const item = "app-segmented__item whitespace-nowrap tabular-nums disabled:opacity-60";
  return <fieldset aria-label={`Режим списка ${label}`} className="app-segmented shrink-0">
    <button type="button" aria-pressed={mode === "active"} disabled={disabled} onClick={() => onChange("active")} className={item}>Активные {activeCount}</button>
    <button type="button" aria-pressed={mode === "archive"} disabled={disabled} onClick={() => onChange("archive")} className={item}>Архив {archivedCount}</button>
  </fieldset>;
}

function PrimaryArchiveList({ canRestore, clients, onOpenClient }: { canRestore: boolean; clients: CrmPrimaryArchiveClient[]; onOpenClient: (client: CrmPrimaryArchiveClient) => void }) {
  if (!clients.length) return <div className="py-12 text-center"><p className="text-[14px] font-semibold">Архив пуст</p><p className="mt-1 text-[12px] text-[var(--text-secondary)]">Архивированные клиенты появятся здесь.</p></div>;
  return <>
    <div className="hidden overflow-x-auto lg:block">
      <Table unstyled className="min-w-[1120px] table-fixed border-separate border-spacing-0">
        <thead><tr className="bg-[#FAFBFD] text-left text-[10px] text-[var(--text-secondary)]"><th className="w-[22%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Компания</th><th className="w-[11%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">ИНН</th><th className="w-[12%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Город</th><th className="w-[14%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Дата архивации</th><th className="w-[15%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Архивировал</th><th className="w-[18%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Причина</th><th className="w-[12%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Действия</th></tr></thead>
        <tbody>{clients.map((client) => <tr key={client.id} className="text-[10px] text-[var(--text-primary)]"><td className="border-t border-[var(--border-color)] px-3 py-2 font-semibold [overflow-wrap:anywhere]">{client.documentName || client.fullName || client.name}</td><td className="border-t border-[var(--border-color)] px-3 py-2 tabular-nums">{client.inn || "—"}</td><td className="border-t border-[var(--border-color)] px-3 py-2">{client.city || "—"}</td><td className="border-t border-[var(--border-color)] px-3 py-2"><time dateTime={client.archivedAt}>{formatDate(client.archivedAt)}</time></td><td className="border-t border-[var(--border-color)] px-3 py-2 [overflow-wrap:anywhere]">{client.archivedByFullName || "Неизвестно"}</td><td className="border-t border-[var(--border-color)] px-3 py-2 [overflow-wrap:anywhere]">{client.archiveReason || "Без причины"}</td><td className="border-t border-[var(--border-color)] px-3 py-2"><div className="flex flex-wrap gap-1"><button data-app-action="secondary" type="button" aria-label="Открыть" onClick={() => onOpenClient(client)} className="h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2 font-semibold hover:bg-[#F6F8FB]">Открыть</button>{canRestore && <button data-app-action="primary" type="button" aria-label="Восстановить" onClick={() => onOpenClient(client)} className="h-8 rounded-[8px] bg-[var(--brand-yellow)] px-2 font-semibold text-[var(--brand-dark)]">Восстановить</button>}</div></td></tr>)}</tbody>
      </Table>
    </div>
    <div className="grid gap-3 lg:hidden">{clients.map((client) => <article key={client.id} className="rounded-[14px] border border-[var(--border-color)] bg-white p-3"><h2 className="text-[13px] font-bold [overflow-wrap:anywhere]">{client.documentName || client.fullName || client.name}</h2><p className="mt-1 text-[11px] text-[var(--text-secondary)]">{client.city || "Город не указан"} · ИНН {client.inn || "не указан"}</p><dl className="mt-3 grid gap-2 text-[11px]"><div><dt className="font-semibold text-[var(--text-secondary)]">В архиве с</dt><dd>{formatDate(client.archivedAt)}</dd></div><div><dt className="font-semibold text-[var(--text-secondary)]">Архивировал</dt><dd>{client.archivedByFullName || "Неизвестно"}</dd></div><div><dt className="font-semibold text-[var(--text-secondary)]">Причина</dt><dd className="[overflow-wrap:anywhere]">{client.archiveReason || "Без причины"}</dd></div></dl><div className="mt-3 flex gap-2"><button type="button" onClick={() => onOpenClient(client)} className="h-9 rounded-[9px] border border-[var(--border-color)] px-3 text-[11px] font-semibold">Открыть</button>{canRestore && <button data-app-action="primary" type="button" onClick={() => onOpenClient(client)} className="h-9 rounded-[9px] bg-[var(--brand-yellow)] px-3 text-[11px] font-semibold text-[var(--brand-dark)]">Восстановить</button>}</div></article>)}</div>
  </>;
}

function TabButton({ active, label, onClick }: { active: boolean; label: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} aria-current={active ? "page" : undefined} title={label}
    className={`h-10 max-w-56 shrink-0 truncate rounded-t-lg border-b-2 px-3 text-left text-sm font-semibold focus-visible:outline-offset-[-2px] ${active ? "border-[var(--brand-dark)] text-[var(--text-primary)]" : "border-transparent text-[var(--text-secondary)] hover:bg-[var(--panel-muted)] hover:text-[var(--text-primary)]"}`}>
    {label}
  </button>;
}

function ClientList({ readOnly, usesAllocation, activeTab, clients, tabs, canOrganizeClient, manualOrderEnabled, onColor, onReorder, onMove, onOpenAssignment, onOpenClient, renderAllocation, ownership }: { readOnly: boolean; usesAllocation: boolean; activeTab: ActiveTab; clients: CrmWorkspaceClient[]; tabs: CrmTab[]; canOrganizeClient: (client: CrmWorkspaceClient) => boolean; manualOrderEnabled: boolean; onColor: (client: CrmWorkspaceClient, color: string | null) => void; onReorder: (clientId: number, insertionIndex: number) => void; onMove: (client: CrmWorkspaceClient, tabId: number) => void; onOpenAssignment: (tab: ActiveTab) => void; onOpenClient: (client: CrmWorkspaceClient) => void; renderAllocation?: (client: CrmWorkspaceClient) => ReactNode; ownership?: (client: CrmWorkspaceClient) => string | undefined }) {
  const [drag, setDrag] = useState<{ clientId: number; insertionIndex: number } | null>(null);
  const startDrag = (clientId: number) => setDrag({ clientId, insertionIndex: clients.findIndex((client) => client.id === clientId) });
  const cancelDrag = () => setDrag(null);
  const finishDrag = () => {
    if (!drag) return;
    const completed = drag;
    setDrag(null);
    if (completed.insertionIndex !== clients.findIndex((client) => client.id === completed.clientId)) onReorder(completed.clientId, completed.insertionIndex);
  };
  const updatePointerTarget = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-crm-row-id]");
    const clientId = Number(row?.dataset.crmRowId);
    const targetIndex = clients.findIndex((client) => client.id === clientId);
    if (targetIndex < 0 || !row) return;
    const insertionIndex = targetIndex + (event.clientY > row.getBoundingClientRect().top + row.getBoundingClientRect().height / 2 ? 1 : 0);
    setDrag((current) => current && current.insertionIndex !== insertionIndex ? { ...current, insertionIndex } : current);
  };
  const moveByKeyboard = (clientId: number, event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Escape" && drag?.clientId === clientId) { event.preventDefault(); cancelDrag(); return; }
    if (event.key === " " || event.key === "Enter") { event.preventDefault(); if (drag?.clientId === clientId) finishDrag(); else startDrag(clientId); return; }
    if ((event.key !== "ArrowUp" && event.key !== "ArrowDown") || drag?.clientId !== clientId) return;
    event.preventDefault();
    const currentOrder = moveClientInList(clients, clientId, drag.insertionIndex);
    const currentIndex = currentOrder.findIndex((client) => client.id === clientId);
    const nextIndex = Math.max(0, Math.min(currentOrder.length - 1, currentIndex + (event.key === "ArrowUp" ? -1 : 1)));
    setDrag((current) => current ? { ...current, insertionIndex: insertionIndexForPosition(clients, clientId, nextIndex) } : current);
  };
  const dragControlsFor = (client: CrmWorkspaceClient): DragControls | undefined => manualOrderEnabled ? {
    isGrabbed: drag?.clientId === client.id,
    onPointerDown: (event) => { if (!event.isPrimary || (event.pointerType === "mouse" && event.button !== 0)) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); startDrag(client.id); },
    onPointerMove: updatePointerTarget,
    onPointerUp: finishDrag,
    onPointerCancel: cancelDrag,
    onKeyDown: (event) => moveByKeyboard(client.id, event),
  } : undefined;

  if (!clients.length) return <div className="py-12 text-center"><p className="text-[14px] font-semibold">Клиентов пока нет</p><p className="mt-1 text-[12px] text-[var(--text-secondary)]">Добавьте локального клиента или выберите компанию из «Клиенты».</p></div>;
  return <div className="@container/client-list">
    {manualOrderEnabled ? <p id="crm-manual-order-help" className="sr-only" aria-live="polite">{drag ? "Перемещение активно. Стрелки меняют позицию, Enter сохраняет, Escape отменяет." : "Для перемещения используйте кнопку у строки."}</p> : null}
    <div role="presentation" onClick={openClientFromRow} className="mt-2 hidden @min-[900px]/client-list:block"><Table unstyled className="w-full min-w-0 table-fixed border-separate border-spacing-0"><thead><tr className="bg-[#FAFBFD] text-left text-[10px] text-[var(--text-secondary)]">{manualOrderEnabled ? <th className="w-10 border-b border-[var(--border-color)] px-3 py-2 font-semibold"><span className="sr-only">Порядок</span></th> : null}<th className="w-[19%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Компания</th><th className="w-[14%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Контактное лицо</th><th className="w-[11%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Должность</th><th className="w-[16%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Связь</th><th className="w-[10%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Последний контакт</th><th className="w-[10%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">{usesAllocation ? "Город / регион" : "Город"}</th><th className="w-[10%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Статус</th>{activeTab === "primary" ? <th className="w-[13%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">В работе</th> : null}<th className="w-[18%] border-b border-[var(--border-color)] px-3 py-2 font-semibold">Действия</th></tr></thead><tbody>{clients.map((client, index) => <Fragment key={client.id}>{drag?.insertionIndex === index ? <InsertionRow columns={(manualOrderEnabled ? 9 : 8) + (activeTab === "primary" ? 1 : 0)} /> : null}<ClientTableRow readOnly={readOnly} usesAllocation={usesAllocation} activeTab={activeTab} client={client} color={activeTab === "primary" ? client.primaryRowPreference?.colorKey ?? null : client.rowPreference?.colorKey ?? null} tabs={tabs} canEditWorkspace={canOrganizeClient(client)} dragControls={dragControlsFor(client)} onColor={onColor} onMove={onMove} onOpenAssignment={onOpenAssignment} onOpenClient={onOpenClient} allocation={renderAllocation?.(client)} ownerLabel={ownership?.(client)} /></Fragment>)}{drag?.insertionIndex === clients.length ? <InsertionRow columns={(manualOrderEnabled ? 9 : 8) + (activeTab === "primary" ? 1 : 0)} /> : null}</tbody></Table></div>
    <div role="presentation" onClick={openClientFromRow} className="mt-2 grid gap-2 @min-[900px]/client-list:hidden">{clients.map((client, index) => <Fragment key={client.id}>{drag?.insertionIndex === index ? <InsertionMarker /> : null}<ClientCard readOnly={readOnly} usesAllocation={usesAllocation} activeTab={activeTab} client={client} color={activeTab === "primary" ? client.primaryRowPreference?.colorKey ?? null : client.rowPreference?.colorKey ?? null} tabs={tabs} canEditWorkspace={canOrganizeClient(client)} dragControls={dragControlsFor(client)} onColor={onColor} onMove={onMove} onOpenAssignment={onOpenAssignment} onOpenClient={onOpenClient} allocation={renderAllocation?.(client)} ownerLabel={ownership?.(client)} /></Fragment>)}{drag?.insertionIndex === clients.length ? <InsertionMarker /> : null}</div>
  </div>;
}

function InsertionRow({ columns }: { columns: number }) { return <tr aria-hidden="true">{/* Decorative drag marker; the rule misreads the wrapper cell as a control. */}{/* oxlint-disable-next-line jsx-a11y/control-has-associated-label */}<td colSpan={columns} className="p-0"><div className="h-1 rounded-full bg-[var(--brand-yellow)]" /></td></tr>; }
function InsertionMarker() { return <div aria-hidden="true" className="h-1 rounded-full bg-[var(--brand-yellow)]" />; }

function ClientTableRow(props: RowProps) {
  const { client, color } = props;
  const contactSelection = useWorkspaceContactSelection(client, props.usesAllocation);
  return <tr data-crm-row-id={client.id} style={color ? { backgroundColor: colorByKey.get(color) } : undefined} className="cursor-pointer text-[10px] text-[var(--text-primary)]">{props.dragControls ? <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><DragHandle client={client} controls={props.dragControls} /></td> : null}<td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><Company client={client} onOpenClient={props.onOpenClient} onOpenAssignment={props.onOpenAssignment} /></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><ContactPerson client={client} contacts={contactSelection.options} selected={contactSelection.selected} onSelect={contactSelection.select} /></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-secondary)]"><span className="block [overflow-wrap:anywhere]">{contactSelection.selected?.position || "—"}</span></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><Contact readOnly={props.readOnly} contact={contactSelection.selected} client={props.usesAllocation ? client : undefined} clientId={client.id} /></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-secondary)]"><span className="block [overflow-wrap:anywhere]">{formatLastContact(client) || "—"}</span></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px] text-[var(--text-secondary)]"><span className={props.usesAllocation ? "block [overflow-wrap:anywhere]" : "block truncate"}>{(props.usesAllocation ? getCrmClientLocation(client) : client.city) || "—"}</span></td><td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><Status status={client.syncStatus} /></td>{props.activeTab === "primary" ? <td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]">{props.usesAllocation ? props.ownerLabel ?? "Назначен" : <WorkOwnersStatus owners={client.workOwners} variant="desktop" />}</td> : null}<td className="border-t border-[var(--border-color)] px-3 py-1.5 align-middle text-[10px]"><Actions {...props} /></td></tr>;
}

function ClientCard(props: RowProps) {
  const { client, color } = props;
  const contactSelection = useWorkspaceContactSelection(client, props.usesAllocation);
  return <article data-crm-row-id={client.id} style={color ? { backgroundColor: colorByKey.get(color) } : undefined} className="cursor-pointer rounded-[14px] border border-[var(--border-color)] px-3 py-3"><div className="flex items-start justify-between gap-3">{props.dragControls ? <DragHandle client={client} controls={props.dragControls} /> : null}<Company client={client} onOpenClient={props.onOpenClient} onOpenAssignment={props.onOpenAssignment} location={props.usesAllocation ? getCrmClientLocation(client) || "Местоположение не указано" : undefined} /><Status status={client.syncStatus} /></div><div className="mt-2 grid gap-1.5 text-[11px] text-[var(--text-secondary)]"><ContactPerson client={client} contacts={contactSelection.options} selected={contactSelection.selected} onSelect={contactSelection.select} />{contactSelection.selected?.position ? <span>{contactSelection.selected.position}</span> : null}<Contact readOnly={props.readOnly} contact={contactSelection.selected} client={props.usesAllocation ? client : undefined} clientId={client.id} />{!props.usesAllocation ? <span>{client.city || "Город не указан"}</span> : null}{formatLastContact(client) ? <span>Последний контакт: {formatLastContact(client)}</span> : null}{props.ownerLabel ?? (props.activeTab === "primary" && !props.usesAllocation ? <WorkOwnersStatus owners={client.workOwners} variant="mobile" /> : null)}</div><div className="mt-3"><Actions {...props} /></div></article>;
}

function useWorkspaceContactSelection(client: CrmWorkspaceClient, usesAllocation: boolean) {
  const options = getCrmDisplayContacts(client, usesAllocation);
  const revision = getCrmContactSelectionRevision(options);
  const [selection, setSelection] = useState<{ revision: string; key: string } | null>(null);
  const selectedKey = selection?.revision === revision ? selection.key : null;
  return {
    options,
    selected: resolveCrmDisplayContact(options, selectedKey),
    select: (key: string) => setSelection({ revision, key }),
  };
}

type DragControls = { isGrabbed: boolean; onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void; onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void; onPointerUp: () => void; onPointerCancel: () => void; onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void };
type RowProps = { readOnly: boolean; usesAllocation: boolean; allocation?: ReactNode; ownerLabel?: string; activeTab: ActiveTab; client: CrmWorkspaceClient; color: string | null; tabs: CrmTab[]; canEditWorkspace: boolean; dragControls?: DragControls; onColor: (client: CrmWorkspaceClient, color: string | null) => void; onMove: (client: CrmWorkspaceClient, tabId: number) => void; onOpenAssignment: (tab: ActiveTab) => void; onOpenClient: (client: CrmWorkspaceClient) => void };

function DragHandle({ client, controls }: { client: CrmWorkspaceClient; controls: DragControls }) { return <button type="button" aria-label={`Переместить ${client.documentName || client.name}`} aria-pressed={controls.isGrabbed} aria-describedby="crm-manual-order-help" onPointerDown={controls.onPointerDown} onPointerMove={controls.onPointerMove} onPointerUp={controls.onPointerUp} onPointerCancel={controls.onPointerCancel} onKeyDown={controls.onKeyDown} className="flex size-7 touch-none items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-white/80 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-dark)]" title="Переместить">⠿</button>; }

function moveClientInList(clients: CrmWorkspaceClient[], clientId: number, insertionIndex: number) { const sourceIndex = clients.findIndex((client) => client.id === clientId); if (sourceIndex < 0) return clients; const withoutSource = clients.filter((client) => client.id !== clientId); const targetIndex = Math.max(0, Math.min(withoutSource.length, insertionIndex - (sourceIndex < insertionIndex ? 1 : 0))); return [...withoutSource.slice(0, targetIndex), clients[sourceIndex], ...withoutSource.slice(targetIndex)]; }
function insertionIndexForPosition(clients: CrmWorkspaceClient[], clientId: number, desiredIndex: number) { for (let insertionIndex = 0; insertionIndex <= clients.length; insertionIndex += 1) if (moveClientInList(clients, clientId, insertionIndex).findIndex((client) => client.id === clientId) === desiredIndex) return insertionIndex; return 0; }

function Company({ client, onOpenClient, onOpenAssignment, location }: { client: CrmWorkspaceClient; onOpenClient: RowProps["onOpenClient"]; onOpenAssignment: (tab: ActiveTab) => void; location?: string }) { return <div className="min-w-0"><button type="button" data-open-client onClick={() => onOpenClient(client)} className="line-clamp-2 text-left text-[11px] font-medium leading-[15px] focus-visible:outline-2">{client.documentName || client.fullName || client.name}</button>{location ? <p className="mt-0.5 text-[10px] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{location}</p> : null}<div className="mt-0.5 flex min-w-0 items-center gap-1 text-[10px] text-[var(--text-secondary)]"><span className="truncate">ИНН {client.inn || "не указан"}</span>{client.linkedCounterpartyId ? <button data-app-action="secondary" type="button" onClick={() => onOpenAssignment(client.assignment?.tabId ?? "primary")} className="shrink-0 rounded-full border border-[var(--border-color)] bg-white/75 px-1.5 py-0.5 text-[9px] font-semibold text-[var(--brand-dark)] hover:bg-white">{client.assignment?.tabName || "Без вкладки"}</button> : null}</div></div>; }
function ContactPerson({ client, contacts, selected, onSelect }: { client: CrmWorkspaceClient; contacts: CrmDisplayContact[]; selected: CrmDisplayContact | null; onSelect: (key: string) => void }) {
  if (contacts.length > 1) return <select aria-label={`Контактное лицо ${client.documentName || client.name}`} value={selected?.key ?? ""} onChange={(event) => onSelect(event.target.value)} className="h-8 w-full min-w-0 rounded-[7px] border border-[var(--border-color)] bg-white/85 px-1.5 text-[10px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]">{contacts.map((contact) => <option key={contact.key} value={contact.key}>{[contact.name, contact.position].filter(Boolean).join(" — ")}</option>)}</select>;
  return <span className={`block [overflow-wrap:anywhere] ${selected ? "font-medium text-[var(--text-primary)]" : "text-[var(--text-secondary)]"}`}>{selected?.name || "—"}</span>;
}
function Contact({ readOnly, contact, client, clientId }: { readOnly: boolean; contact: CrmDisplayContact | null; client?: CrmWorkspaceClient; clientId?: number }) {
  const markCall = useMarkCallStarted();
  if (client) {
    const phones = getCrmClientPhones(client, contact);
    const email = getCrmClientEmail(client, contact?.email);
    const mailto = getSafeMailtoHref(email);
    if (!phones.length && !mailto) return <span className="text-[var(--text-secondary)]">Контакты не указаны</span>;
    return <div className="grid min-w-0 justify-items-start gap-1">
      {phones.length ? <span className="min-w-0 [overflow-wrap:anywhere]">{phones[0].number}</span> : null}
      <CrmClientPhoneActions clientId={client.id} phones={phones} readOnly={readOnly} className="flex min-h-8 max-w-full items-center gap-1 rounded-lg border border-[var(--border-color)] px-2 font-semibold text-[#174EA6]" />
      {mailto ? <a href={mailto} title={email} className="min-w-0 [overflow-wrap:anywhere] text-[#174EA6] underline underline-offset-2">{email}</a> : null}
    </div>;
  }
  if (!contact) return <div className="text-[10px] text-[var(--text-secondary)]">Контакты не указаны</div>;
  const mailtoHref = getSafeMailtoHref(contact.email);
  if (!contact.phone && !mailtoHref) return <div className="text-[10px] text-[var(--text-secondary)]">Контакты не указаны</div>;
  return <div className="grid min-w-0 gap-1 text-[10px]">{contact.phone ? <a href={`tel:${contact.phone}`} aria-label={`Позвонить: ${contact.phone}`} onClick={() => { if (clientId !== undefined) markCall(clientId); }} className="truncate text-[#174EA6] underline underline-offset-2">{contact.phone}</a> : null}{mailtoHref ? <a href={mailtoHref} aria-label={`Написать: ${contact.email}`} className="truncate text-[#174EA6] underline underline-offset-2">{contact.email}</a> : null}</div>;
}
function Status({ status }: { status: CrmWorkspaceClient["syncStatus"] }) { const labels = { synced: "1С", local: "Локальный", pending: "Ожидает отправки", blocked_capability: "Отправка заблокирована", blocked_credentials: "Нужны учётные данные 1С", conflict: "Конфликт", sync_error: "Ошибка", archived: "В архиве" }; const tone = status === "synced" ? "bg-emerald-600 text-white" : status === "pending" ? "bg-amber-500 text-[#312000]" : status === "conflict" || status === "sync_error" || status === "blocked_capability" || status === "blocked_credentials" ? "bg-red-600 text-white" : "bg-slate-700 text-white"; return <span className={`inline-flex rounded-[6px] px-1.5 py-0.5 text-[9px] font-bold ${tone}`}>{labels[status]}</span>; }
function Actions({ client, color, activeTab, usesAllocation, tabs, canEditWorkspace, onColor, onMove, allocation }: RowProps) { const tabActionLabel = client.assignment ? "Переместить…" : "Добавить во вкладку…"; return <div className={allocation ? "grid min-w-0 justify-items-start gap-1" : "flex min-w-max items-center gap-1"}>{canEditWorkspace ? <><select aria-label={`${client.assignment ? "Переместить" : "Добавить"} ${client.documentName || client.name} во вкладку`} value="" onChange={(event) => { const target = Number(event.target.value); if (target) onMove(client, target); }} className="h-7 max-w-[126px] rounded-[6px] border border-[var(--border-color)] bg-white/80 px-1.5 text-[10px] font-semibold"><option value="">{tabActionLabel}</option>{tabs.filter((tab) => tab.id !== client.assignment?.tabId).map((tab) => <option key={tab.id} value={tab.id}>{tab.name}</option>)}</select>{usesAllocation && activeTab === "primary" ? null : <details className="relative"><summary className="flex h-7 cursor-pointer list-none items-center rounded-[6px] border border-[var(--border-color)] bg-white/80 px-2 text-[10px] font-semibold">Цвет</summary><div className="absolute right-0 z-10 mt-1 grid w-[184px] grid-cols-4 gap-1 rounded-[10px] border border-[var(--border-color)] bg-white p-2 shadow-[0_12px_28px_rgba(7,22,46,0.16)]"><button type="button" onClick={() => onColor(client, null)} className={`col-span-4 rounded-[6px] px-2 py-1 text-left text-[10px] ${color === null ? "bg-[#F1F5F9] font-bold" : "hover:bg-[#F8FAFC]"}`}>Сбросить цвет</button>{ROW_COLORS.map(([key, label, swatch]) => <button key={key} type="button" onClick={() => onColor(client, key)} aria-label={`Цвет строки: ${label}`} aria-pressed={color === key} title={label} style={{ backgroundColor: swatch }} className="h-7 rounded-[6px] border border-black/5 outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-dark)]" />)}</div></details>}</> : null}{allocation}</div>; }
function LoadingRows() { return <div className="mt-4 space-y-2" aria-label="Загрузка клиентов">{[1, 2, 3, 4].map((row) => <div key={row} className="h-16 animate-pulse rounded-[12px] bg-[#F3F6FA]" />)}</div>; }
function FilteredClientEmpty({ onReset }: { onReset: () => void }) { return <div className="py-12 text-center"><p className="text-[14px] font-semibold">Клиенты не найдены</p><p className="mt-1 text-[12px] text-[var(--text-secondary)]">Измените условия или сбросьте сортировку и фильтры.</p><button data-app-action="secondary" type="button" onClick={onReset} className="mt-3 rounded-[9px] border border-[var(--border-color)] bg-white px-3 py-2 text-[11px] font-semibold text-[var(--brand-dark)] hover:bg-[#F6F8FB]">Сбросить фильтры</button></div>; }
function Message({ children, tone }: { children: string; tone: "error" | "success" }) { return <div role={tone === "error" ? "alert" : "status"} aria-live={tone === "error" ? "assertive" : "polite"} className={`mt-3 rounded-[10px] border px-3 py-2 text-[11px] ${tone === "error" ? "border-[#F9D4D4] bg-[#FEF2F2] text-[#B91C1C]" : "border-[#BBE6CA] bg-[#F0FDF4] text-[#166534]"}`}>{children}</div>; }
function ClientDialog({ form, isSaving, onChange, onClose, onSubmit }: { form: ReturnType<typeof emptyClientForm>; isSaving: boolean; onChange: (form: ReturnType<typeof emptyClientForm>) => void; onClose: () => void; onSubmit: (event: SubmitEvent<HTMLFormElement>) => void }) { const update = (key: keyof ReturnType<typeof emptyClientForm>, value: string) => onChange({ ...form, [key]: value }); const documentNameInputRef = useRef<HTMLInputElement>(null); return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} disablePointerDismissal><DialogPortal><DialogBackdrop className="fixed inset-0 z-50 bg-[#07162e]/35" /><DialogPopup aria-labelledby="crm-new-client-title" initialFocus={documentNameInputRef} className="fixed inset-0 z-50 flex items-end p-2 sm:items-center sm:justify-center sm:p-4"><form onSubmit={onSubmit} className="w-full max-w-[620px] rounded-[22px] bg-white p-4 shadow-[0_24px_64px_rgba(7,22,46,0.24)] sm:p-5"><div className="flex items-start justify-between gap-4"><div><h2 id="crm-new-client-title" className="text-[19px] font-bold tracking-[-0.03em]">Новый клиент</h2><p className="mt-1 text-[11px] text-[var(--text-secondary)]">Клиент появится во вкладке «В работе».</p></div><button type="button" onClick={onClose} className="h-8 rounded-[8px] px-2 text-[12px] font-semibold text-[var(--text-secondary)] hover:bg-[#F6F8FB]">Закрыть</button></div><div className="mt-4 grid gap-3 sm:grid-cols-2"><Field label="Наименование компании *" value={form.documentName} onChange={(value) => update("documentName", value)} inputRef={documentNameInputRef} /><Field label="Город" value={form.city} onChange={(value) => update("city", value)} /><Field label="Контактное лицо" value={form.contactPerson} onChange={(value) => update("contactPerson", value)} /><Field label="Телефон" value={form.phone} onChange={(value) => update("phone", value)} type="tel" /><Field label="Почта" value={form.email} onChange={(value) => update("email", value)} type="email" /><Field label="Telegram (username, ссылка или номер)" value={form.telegram} onChange={(value) => update("telegram", value)} /><Field label="MAX (ссылка)" value={form.maxLink} onChange={(value) => update("maxLink", value)} /><label className="flex flex-col gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Заметка о клиенте</span><textarea value={form.notes} onChange={(event) => update("notes", event.target.value)} className="min-h-10 rounded-[10px] border border-[var(--border-color)] px-3 py-2 text-[12px] font-normal text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label></div><div className="mt-5 flex justify-end gap-2"><button type="button" onClick={onClose} className="h-10 rounded-[11px] px-3 text-[12px] font-semibold text-[var(--text-secondary)] hover:bg-[#F6F8FB]">Отмена</button><button type="submit" disabled={isSaving} className="app-action-button h-10 rounded-[11px] px-4 text-[12px]">{isSaving ? "Сохраняем…" : "Добавить клиента"}</button></div></form></DialogPopup></DialogPortal></Dialog>; }

function ReadonlyCompanyRequisites({ client }: { client: CrmWorkspaceClient }) { return <dl className="grid gap-1 text-[11px] text-[var(--text-secondary)]"><div><dt className="font-semibold">Наименование</dt><dd>{client.documentName || "—"}</dd></div><div><dt className="font-semibold">Полное наименование</dt><dd>{client.fullName || "—"}</dd></div><div><dt className="font-semibold">ИНН / КПП</dt><dd>{[client.inn, client.kpp].filter(Boolean).join(" / ") || "—"}</dd></div><div><dt className="font-semibold">Город</dt><dd>{client.city || "—"}</dd></div><div><dt className="font-semibold">Телефон / почта</dt><dd>{[client.phone, client.email].filter(Boolean).join(" / ") || "—"}</dd></div><div><dt className="font-semibold">Мессенджеры</dt><dd><MessengerLinks telegram={client.telegram} maxLink={client.maxLink} className="mt-1" /></dd></div></dl>; }

const detailSections = [
  ["overview", "Обзор"], ["company", "Реквизиты и контакты"],
  ["activity", "Звонки и напоминания"], ["sales", "Продажи и заявки"],
  ["documents", "Документы"], ["more", "Ещё"],
] as const;
type DetailSectionId = (typeof detailSections)[number][0];

type ClientDetailDialogProps = CrmClientDetailControllerOptions & { onClose: () => void; initialSection?: DetailSectionId; pipelineCompanyId?: string; responsible?: ClientResponsible; siblingNav?: ClientSiblingNav; openCallResult?: boolean; onCallResultOpened?: () => void };

const UNSAVED_CALL_MESSAGE = "Итог звонка не сохранён. Закрыть форму? Черновик останется на этом устройстве.";

function ClientDetailDialog({ onClose: closeDialog, initialSection="overview", pipelineCompanyId, responsible, siblingNav, openCallResult = false, onCallResultOpened, ...controllerOptions }: ClientDetailDialogProps) {
  const [section, setSection] = useState<DetailSectionId>(initialSection);
  const callDraftDirty = useRef(false);
  const callNextIntent = useRef(false);
  const [focusCallResult, setFocusCallResult] = useState(false);
  const onClose = () => {
    if (callDraftDirty.current && !window.confirm(UNSAVED_CALL_MESSAGE)) return;
    closeDialog();
  };
  const [visited, setVisited] = useState<DetailSectionId[]>([initialSection]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const contactEditorRef = useRef<HTMLDetailsElement>(null);
  function openSection(next: DetailSectionId) {
    setSection(next);
    if (!visited.includes(next)) setVisited((previous) => [...previous, next]);
    bodyRef.current?.scrollTo?.(0, 0);
  }
  const {
    currentClient,
    contacts,
    events,
    reminders,
    audit,
    syncConflicts,
    linkCandidates,
    linkCandidate,
    isLoading,
    error,
    notice,
    isSaving,
    requisitesForm,
    contactForm,
    contactEditor,
    contactPendingDelete,
    eventForm,
    clientNote,
    reminderDueAt,
    archiveReason,
    isArchiveConfirmationOpen,
    isRemoveAssignmentConfirmationOpen,
    syncConflictResolution,
    ownerName,
    canEditWorkspace,
    canManageReminders,
    canResolveSyncConflicts,
    canManageLocalClient,
    canRemoveAssignment,
    canConfirmExistingLink,
    canArchivePrimaryClient,
    canRestorePrimaryClient,
    setRequisitesForm,
    setContactForm,
    setContactEditor,
    setContactPendingDelete,
    setEventForm,
    setReminderDueAt,
    setArchiveReason,
    setIsArchiveConfirmationOpen,
    isPrimaryRestoreConfirmationOpen,
    setIsPrimaryRestoreConfirmationOpen,
    setIsRemoveAssignmentConfirmationOpen,
    setLinkCandidate,
    setSyncConflictResolution,
    saveContact,
    editContact,
    deleteContact,
    saveEvent,
    refreshCallHistory,
    saveClientNote,
    saveReminder,
    transitionReminder,
    rescheduleReminder,
    saveCompanyRequisites,
    archiveLocalClient,
    archivePrimaryClient,
    restoreLocalClient,
    restorePrimaryClient,
    removeAssignment,
    confirmExistingLink,
    resolveSyncConflict,
  } = useCrmClientDetailController({ ...controllerOptions, localCompany: Boolean(pipelineCompanyId), reminderOwnerId: responsible?.reminderOwnerId });
  const canRecordCall = canEditWorkspace && !controllerOptions.readOnly && !controllerOptions.primaryArchiveMode;
  // Форма итога живёт в разделе звонков: открываем его и ставим фокус в первое поле.
  const showCallResult = () => {
    setSection("activity");
    setVisited((previous) => previous.includes("activity") ? previous : [...previous, "activity"]);
    setFocusCallResult(true);
  };
  useCallReturn(useCallCompanyId(), (clientId) => {
    if (clientId === currentClient.id && canRecordCall) showCallResult();
  });
  const [callResultShown, setCallResultShown] = useState(false);
  if (openCallResult && canRecordCall && !callResultShown) {
    setCallResultShown(true);
    showCallResult();
  }
  useEffect(() => {
    if (openCallResult && canRecordCall) onCallResultOpened?.();
  }, [canRecordCall, onCallResultOpened, openCallResult]);
  useEffect(() => {
    if (!focusCallResult || isLoading) return;
    const frame = window.requestAnimationFrame(() => {
      bodyRef.current?.querySelector<HTMLElement>("[data-call-focus]")?.focus();
      setFocusCallResult(false);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusCallResult, isLoading]);
  const callNext = siblingNav ? { label: siblingNav.hasNext ? "Сохранить и следующий" : "Сохранить и вернуться к списку", onNext: siblingNav.goNext } : undefined;

  if (controllerOptions.primaryArchiveMode) {
    const archivedClient = controllerOptions.client as CrmPrimaryArchiveClient;
    return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} disablePointerDismissal>
      <DialogPortal>
        <DialogBackdrop className="fixed inset-0 z-50 bg-[#07162e]/40" />
        <DialogPopup aria-labelledby="crm-client-detail-title" className={detailStyles.dialog}>
        <header className={detailStyles.header}>
          <div className={detailStyles.identity}>
            <p>Архивная карточка · Только просмотр</p>
            <h2 id="crm-client-detail-title">{currentClient.documentName || currentClient.fullName || currentClient.name}</h2>
            <p>{[currentClient.city, currentClient.inn && `ИНН ${currentClient.inn}`].filter(Boolean).join(" · ")}</p>
          </div>
          <button type="button" onClick={onClose} className={detailStyles.close} aria-label="Закрыть"><X size={18} aria-hidden="true" /></button>
        </header>
        <div className={detailStyles.body}>
        {error ? <Message tone="error">{error}</Message> : null}
        <div className={detailStyles.columns}><DetailSection title="Реквизиты компании"><ReadonlyCompanyRequisites client={currentClient} /></DetailSection><DetailSection title="Архив"><dl className="grid gap-2 text-[11px]"><div><dt className="font-semibold text-[var(--text-secondary)]">В архиве с</dt><dd><time dateTime={archivedClient.archivedAt}>{formatDate(archivedClient.archivedAt)}</time></dd></div><div><dt className="font-semibold text-[var(--text-secondary)]">Архивировал</dt><dd>{archivedClient.archivedByFullName || "Неизвестно"}</dd></div><div><dt className="font-semibold text-[var(--text-secondary)]">Причина</dt><dd className="[overflow-wrap:anywhere]">{archivedClient.archiveReason || "Без причины"}</dd></div></dl>{canRestorePrimaryClient ? <><button type="button" onClick={() => setIsPrimaryRestoreConfirmationOpen(true)} disabled={isSaving !== null} className="app-action-button h-10 rounded-[10px] px-4 text-[12px]">{isSaving === "restore" ? "Восстанавливаем…" : "Восстановить"}</button>{isPrimaryRestoreConfirmationOpen ? <div role="alert" className="grid gap-3 rounded-[12px] border border-[#F0D98A] bg-[#FFF9E8] p-3 text-[12px]"><p>Восстановить клиента в активной CRM для всех пользователей?</p><div className="flex justify-end gap-2"><button type="button" onClick={() => setIsPrimaryRestoreConfirmationOpen(false)} className="h-9 rounded-[9px] px-3 font-semibold text-[var(--text-secondary)]">Отмена</button><button type="button" onClick={() => void restorePrimaryClient()} disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "restore" ? "Восстанавливаем…" : "Подтвердить восстановление"}</button></div></div> : null}</> : null}</DetailSection></div>
      </div>
    </DialogPopup></DialogPortal></Dialog>;
  }

  const contactClient = { ...currentClient, contacts: isLoading ? currentClient.contacts : contacts };
  const primaryContact = contacts.find((contact) => contact.isPrimary);
  const email = getCrmClientEmail(contactClient, primaryContact?.email);
  const nearest = getNearestActiveReminderByClient(reminders).get(currentClient.id);
  const lastCall = events.at(-1);
  const location = getCrmClientLocation(currentClient);
  const mailto = getSafeMailtoHref(email);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }} disablePointerDismissal>
      <DialogPortal>
        <DialogBackdrop className="fixed inset-0 z-50 bg-[#07162e]/40" />
        <DialogPopup aria-labelledby="crm-client-detail-title" className={detailStyles.dialog}>
        <header className={detailStyles.header}>
          <div className={detailStyles.identity}>
            <h2 id="crm-client-detail-title" title={currentClient.documentName || currentClient.fullName || currentClient.name}>
              {currentClient.documentName || currentClient.fullName || currentClient.name}
            </h2>
            <p>{[location, currentClient.inn && `ИНН ${currentClient.inn}`, currentClient.website].filter(Boolean).join(" · ") || "Реквизиты не указаны"}</p>
            {responsible ? <ClientResponsibleLine clientId={currentClient.id} clientName={currentClient.documentName || currentClient.fullName || currentClient.name} responsible={responsible} /> : null}
          </div>
          <button type="button" onClick={onClose} className={detailStyles.close} aria-label="Закрыть"><X size={18} aria-hidden="true" /></button>
          <div className={detailStyles.actions}>
            {pipelineCompanyId ? <>
              <CrmClientPhoneActions clientId={currentClient.id} readOnly={controllerOptions.readOnly} phones={getCrmClientPhones(contactClient, contacts.find((contact) => contact.isPrimary))} className="flex min-h-9 items-center gap-2 rounded-lg border border-[var(--border-color)] px-3 text-xs font-semibold text-[var(--text-primary)]" />
              {mailto ? <a href={mailto} className="inline-flex min-h-9 min-w-0 items-center rounded-lg border border-[var(--border-color)] px-3 text-xs font-semibold text-[var(--text-primary)]" title={email}>Написать</a> : null}
            </> : null}
            {canEditWorkspace && <NewClientRequestLink clientId={currentClient.id} className="app-action-button inline-flex min-h-9 items-center rounded-lg px-3 text-xs font-semibold" />}
            <MessengerLinks telegram={currentClient.telegram} maxLink={currentClient.maxLink} />
            {siblingNav ? <div className={detailStyles.siblings}>
              <button type="button" aria-label="Предыдущий клиент" title="Предыдущий клиент в списке" disabled={!siblingNav.hasPrev} onClick={siblingNav.goPrev}><ChevronLeft size={18} aria-hidden="true" /></button>
              <button type="button" aria-label="Следующий клиент" title="Следующий клиент в списке" disabled={!siblingNav.hasNext} onClick={siblingNav.goNext}><ChevronRight size={18} aria-hidden="true" /></button>
            </div> : null}
          </div>
        </header>
        <nav className={detailStyles.navigation} aria-label="Разделы карточки клиента">
          {detailSections.map(([id, label]) => (
            <button type="button" key={id} aria-pressed={section === id} onClick={() => openSection(id)}>{label}</button>
          ))}
        </nav>
        <div ref={bodyRef} className={detailStyles.body}>
          {error ? <Message tone="error">{error}</Message> : null}
          {notice ? <Message tone="success">{notice}</Message> : null}
          {visited.includes("documents") && <div hidden={section !== "documents"}>
            <ClientDocumentsPanel key={currentClient.id} clientId={currentClient.id} isAdmin={controllerOptions.isAdmin} />
          </div>}
          {visited.includes("sales") && <div hidden={section !== "sales"}>
            <div className={detailStyles.columns}>
              <ClientSalesPanel key={currentClient.id} clientId={currentClient.id} isAdmin={controllerOptions.isAdmin || !!controllerOptions.readOnly} readOnly={controllerOptions.readOnly} />
              <div className="grid min-w-0 content-start gap-3">
                <ClientRequestsPanel key={`requests:${currentClient.id}`} clientId={currentClient.id} canCreate={canEditWorkspace} />
                {pipelineCompanyId && <ClientDealsPanel key={`${pipelineCompanyId}:${currentClient.id}`} companyId={pipelineCompanyId} clientId={currentClient.id} editable={canEditWorkspace} />}
              </div>
            </div>
          </div>}
          {section !== "sales" && section !== "documents" && isLoading && <LoadingRows />}
          {!isLoading && <>
            <div hidden={section !== "overview"}>
              <div className={detailStyles.overview}>
                <section>
                  <h3>Основной контакт</h3>
                  <strong>{primaryContact?.name || currentClient.contactPerson || "Контактное лицо не указано"}</strong>
                  {primaryContact?.position && <p>{primaryContact.position}</p>}
                  <p>{primaryContact?.phone || currentClient.phone || "Телефон не указан"}</p>
                  <p>{mailto ? <a href={mailto}>{email}</a> : "Почта не указана"}</p>
                  <button type="button" onClick={() => openSection("company")}>Все контакты</button>
                </section>
                <section>
                  <h3>Ближайшее напоминание</h3>
                  <p>{nearest ? formatMoscowDate(nearest.dueAt) + " МСК" : "Активных напоминаний нет"}</p>
                  <h3>Последний звонок</h3>
                  <p className="line-clamp-2">{lastCall ? `${formatDate(lastCall.createdAt)} · ${lastCall.body}` : "Звонков пока нет"}</p>
                  <button type="button" onClick={() => openSection("activity")}>Перейти к истории</button>
                </section>
              </div>
              <div className={detailStyles.note}>
                <h3>Заметка о клиенте</h3>
                <ClientNoteEditor note={clientNote} canEdit={canEditWorkspace} isSaving={isSaving === "note"} onSave={saveClientNote} />
                {pipelineCompanyId && currentClient.notes.trim() && <details>
                  <summary>Сведения о клиенте</summary>
                  <p className="mt-2 whitespace-pre-wrap">{currentClient.notes}</p>
                </details>}
              </div>
            </div>
            <div hidden={section !== "company"}>
              <div className={detailStyles.columns}>
                <DetailSection title="Реквизиты компании">
                  {canEditWorkspace ? <form onSubmit={saveCompanyRequisites} className={detailStyles.requisites}>
                    <Field label="Наименование компании *" value={requisitesForm.documentName} onChange={(documentName) => setRequisitesForm((form) => ({ ...form, documentName }))} />
                    <Field label="Полное наименование" value={requisitesForm.fullName} onChange={(fullName) => setRequisitesForm((form) => ({ ...form, fullName }))} />
                    <div className="grid grid-cols-2 gap-2"><Field label="ИНН" value={requisitesForm.inn} onChange={(inn) => setRequisitesForm((form) => ({ ...form, inn }))} /><Field label="КПП" value={requisitesForm.kpp} onChange={(kpp) => setRequisitesForm((form) => ({ ...form, kpp }))} /></div>
                    <Field label="Город" value={requisitesForm.city} onChange={(city) => setRequisitesForm((form) => ({ ...form, city }))} />
                    <Field label="Контактное лицо" value={requisitesForm.contactPerson} onChange={(contactPerson) => setRequisitesForm((form) => ({ ...form, contactPerson }))} />
                    <button data-app-action="danger" type="button" onClick={() => setRequisitesForm((form) => ({ ...form, contactPerson: "" }))} disabled={!requisitesForm.contactPerson || isSaving !== null} className="justify-self-start text-[10px] font-semibold text-[#B91C1C] underline underline-offset-2 disabled:cursor-not-allowed disabled:opacity-50">Очистить контактное лицо в CRM</button>
                    <Field label="Общий телефон компании" value={requisitesForm.phone} onChange={(phone) => setRequisitesForm((form) => ({ ...form, phone }))} type="tel" />
                    <Field label="Общая почта компании" value={requisitesForm.email} onChange={(email) => setRequisitesForm((form) => ({ ...form, email }))} type="email" />
                    <Field label="Telegram (username, ссылка или номер)" value={requisitesForm.telegram || ""} onChange={(telegram) => setRequisitesForm((form) => ({ ...form, telegram }))} />
                    <Field label="MAX (ссылка)" value={requisitesForm.maxLink || ""} onChange={(maxLink) => setRequisitesForm((form) => ({ ...form, maxLink }))} />
                    <button type="submit" disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "requisites" ? "Сохраняем…" : "Сохранить реквизиты"}</button>
                  </form> : <ReadonlyCompanyRequisites client={currentClient} />}
                </DetailSection>
                <DetailSection title="Контакты">
                  <DetailEmpty items={contacts} empty="Контактов пока нет." render={(contact) => <div key={contact.id} className="rounded-[9px] bg-[#F7F9FC] px-2.5 py-2 text-[11px]"><div className="font-semibold">{contact.name}{contact.isPrimary ? " · основной" : ""}</div>{contact.position ? <div className="mt-0.5 text-[var(--text-secondary)]">{contact.position}</div> : null}<div className="mt-0.5 text-[var(--text-secondary)]">{[contact.phone, contact.email].filter(Boolean).join(" · ") || "Контакты не указаны"}</div>{canEditWorkspace ? <div className="mt-2 flex gap-2"><button data-app-action="secondary" type="button" onClick={() => { editContact(contact); if (contactEditorRef.current) contactEditorRef.current.open = true; }} disabled={isSaving !== null} className="h-7 rounded-[7px] border border-[var(--border-color)] bg-white px-2 text-[10px] font-semibold">Редактировать контакт</button><button data-app-action="danger" type="button" onClick={() => setContactPendingDelete(contact)} disabled={isSaving !== null} className="h-7 rounded-[7px] border border-[#F9D4D4] bg-[#FEF2F2] px-2 text-[10px] font-semibold text-[#B91C1C]">Удалить контакт</button></div> : null}</div>} />
                  {canEditWorkspace ? <details ref={contactEditorRef} className={detailStyles.contactEditor}>
                    <summary>{contactEditor ? "Редактирование контакта" : "Новый контакт"}</summary>
                    <form onSubmit={saveContact} className="grid gap-2">
                    <Field label="Имя *" value={contactForm.name} onChange={(name) => setContactForm((form) => ({ ...form, name }))} />
                    <Field label="Должность" value={contactForm.position} onChange={(position) => setContactForm((form) => ({ ...form, position }))} />
                    <Field label="Телефон" value={contactForm.phone} onChange={(phone) => setContactForm((form) => ({ ...form, phone }))} type="tel" />
                    <Field label="Почта" value={contactForm.email} onChange={(email) => setContactForm((form) => ({ ...form, email }))} type="email" />
                    <label className="flex items-center gap-2 text-[11px] text-[var(--text-secondary)]"><input type="checkbox" checked={contactForm.isPrimary} onChange={(event) => setContactForm((form) => ({ ...form, isPrimary: event.target.checked }))} />Основной контакт</label>
                    <div className="flex gap-2"><button type="submit" disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "contact" ? "Сохраняем…" : contactEditor ? "Сохранить контакт" : "Добавить контакт"}</button>{contactEditor ? <button data-app-action="secondary" type="button" onClick={() => { setContactEditor(null); setContactForm({ name: "", position: "", phone: "", email: "", isPrimary: false }); }} disabled={isSaving !== null} className="h-9 rounded-[9px] border border-[var(--border-color)] bg-white px-3 text-[11px] font-semibold">Отмена</button> : null}</div>
                  </form></details> : <p className="text-[11px] text-[var(--text-secondary)]">Контакты доступны только для просмотра.</p>}
                  <AlertDialog open={contactPendingDelete !== null} onOpenChange={(open) => { if (!open) setContactPendingDelete(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Удалить контакт?</AlertDialogTitle><AlertDialogDescription>{contactPendingDelete ? <>Удалить «{contactPendingDelete.name}» только из CRM? В 1С этот контакт не изменится.</> : null}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Отмена</AlertDialogCancel><AlertDialogAction onClick={() => void deleteContact()} disabled={isSaving !== null}>{isSaving === "contact-delete" ? "Удаляем…" : "Удалить"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
                </DetailSection>
              </div>
            </div>
            <div hidden={section !== "activity"}>
              <div className={detailStyles.columns}>
                <DetailSection title="История звонков">
                  {canEditWorkspace ? pipelineCompanyId ? <CallResultForm key={`${pipelineCompanyId}:${currentClient.id}`} companyId={pipelineCompanyId} clientId={currentClient.id} onSaved={refreshCallHistory} next={callNext} onDirtyChange={(dirty) => { callDraftDirty.current = dirty; }} /> : <form onSubmit={async (event) => { const wantsNext = callNextIntent.current; callNextIntent.current = false; if (await saveEvent(event) && wantsNext) callNext?.onNext(); }} className="grid gap-2">
                    <textarea data-call-focus="" value={eventForm.body} onChange={(event) => { callDraftDirty.current = event.target.value.trim().length > 0; setEventForm((form) => ({ ...form, body: event.target.value })); }} placeholder="Что обсудили и о чём договорились?" className="min-h-20 rounded-[9px] border border-[var(--border-color)] px-2 py-2 text-[11px] outline-none focus:border-[var(--brand-yellow)]" />
                    <button type="submit" disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "event" ? "Сохраняем…" : "Сохранить результат звонка"}</button>
                    {callNext ? <button data-app-action="secondary" type="submit" onClick={() => { callNextIntent.current = true; }} disabled={isSaving !== null || !eventForm.body.trim()} className="h-9 rounded-[9px] border border-[var(--border-color)] bg-white px-3 text-[11px] font-semibold">{callNext.label}</button> : null}
                  </form> : <p className="text-[11px] text-[var(--text-secondary)]">История звонков доступна только для просмотра.</p>}
                  <DetailEmpty items={events} empty="Звонков пока нет." render={(item) => <div key={item.id} className="rounded-[9px] bg-[#F7F9FC] px-2.5 py-2 text-[11px]"><div className="font-semibold">Звонок · {formatDate(item.createdAt)}{item.authorName ? ` · ${item.authorName}` : ""}</div><div className="mt-0.5 text-[var(--text-secondary)]">{item.body}</div></div>} />
                </DetailSection>
                <DetailSection title="Напоминания">
                  {canManageReminders ? <form onSubmit={saveReminder} className="grid gap-2">
                    <div className="flex flex-wrap gap-1.5">{REMINDER_PRESETS.map(({ key, label }) => <button data-app-action="secondary" type="button" key={key} onClick={() => setReminderDueAt(utcToMoscowInput(reminderPresetDueAt(key, new Date())))} className="min-h-9 rounded-[9px] border border-[var(--border-color)] bg-white px-2.5 text-[11px] font-semibold">{label}</button>)}</div>
                    <label className="flex flex-col gap-1 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Дата и время (МСК)</span><input type="datetime-local" value={reminderDueAt} onChange={(event) => setReminderDueAt(event.target.value)} className="h-9 rounded-[9px] border border-[var(--border-color)] px-2 text-[11px] font-normal" /></label>
                    <button type="submit" disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "reminder" ? "Сохраняем…" : "Добавить напоминание"}</button>
                  </form> : <p className="text-[11px] text-[var(--text-secondary)]">Напоминания доступны только для просмотра.</p>}
                  <DetailEmpty items={reminders} empty="Активных напоминаний нет." render={(reminder) => <div key={reminder.id} className="rounded-[9px] bg-[#F7F9FC] px-2.5 py-2 text-[11px]"><div className="font-semibold">{formatMoscowDate(reminder.dueAt)} МСК</div><div className="mt-0.5 text-[var(--text-secondary)]">{reminder.status === "active" ? "Активно" : reminder.status}</div>{canManageReminders && reminder.status === "active" ? <div className="mt-2 flex gap-2"><button data-app-action="secondary" type="button" onClick={() => { const nextDueAt = window.prompt("Новая дата и время (МСК)", utcToMoscowInput(reminder.dueAt)); if (nextDueAt) void rescheduleReminder(reminder, nextDueAt); }} disabled={isSaving !== null} className="h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2 text-[10px] font-semibold">Перенести</button><button data-app-action="secondary" type="button" onClick={() => void transitionReminder(reminder, "complete")} disabled={isSaving !== null} className="h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2 text-[10px] font-semibold">{isSaving === "complete-reminder" ? "Отмечаем…" : "Выполнено"}</button><button type="button" onClick={() => void transitionReminder(reminder, "cancel")} disabled={isSaving !== null} className="h-8 rounded-[8px] border border-[#F0D98A] bg-[#FFF9E8] px-2 text-[10px] font-semibold text-[#92400E]">{isSaving === "cancel-reminder" ? "Отменяем…" : "Отменить"}</button></div> : null}</div>} />
                </DetailSection>
              </div>
            </div>
            <div hidden={section !== "more"}>
              <div className={detailStyles.columns}>
                {canConfirmExistingLink ? (
                  <DetailSection title="Найденные в 1С совпадения">
                    <p className="text-[11px] text-[var(--text-secondary)]">Показаны только локально импортированные точные совпадения по ИНН и КПП. Связь не создаётся без подтверждения.</p>
                    <DetailEmpty items={linkCandidates} empty="Точных совпадений пока нет." render={(candidate) => <div key={candidate.id} className="rounded-[9px] bg-[#F7F9FC] px-2.5 py-2 text-[11px]"><div className="font-semibold">{candidate.name}</div><div className="mt-0.5 text-[var(--text-secondary)]">ИНН {candidate.inn}{candidate.kpp ? " · КПП " + candidate.kpp : ""}</div><button data-app-action="secondary" type="button" onClick={() => setLinkCandidate(candidate)} disabled={isSaving !== null} className="mt-2 h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2 text-[10px] font-semibold hover:bg-[#F6F8FB]">Проверить и подтвердить</button></div>} />
                    {linkCandidate ? <div role="alertdialog" aria-label="Подтверждение связи с 1С" className="grid gap-2 rounded-[10px] border border-[#F0D98A] bg-[#FFF9E8] p-3 text-[11px]"><p>Связать «{currentClient.documentName || currentClient.name}» с контрагентом 1С «{linkCandidate.name}»?</p><dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[10px] text-[var(--text-secondary)]"><dt>ИНН</dt><dd>{linkCandidate.inn}</dd>{linkCandidate.kpp ? <><dt>КПП</dt><dd>{linkCandidate.kpp}</dd></> : null}<dt>Ключ 1С</dt><dd>{linkCandidate.onecKey}</dd></dl><div className="flex gap-2"><button type="button" onClick={() => setLinkCandidate(null)} className="h-8 rounded-[8px] px-2 font-semibold text-[var(--text-secondary)]">Отмена</button><button type="button" onClick={() => void confirmExistingLink()} disabled={isSaving !== null} className="app-action-button h-8 rounded-[8px] px-3 text-[11px]">{isSaving === "link" ? "Связываем…" : "Подтвердить связь с 1С"}</button></div></div> : null}
                  </DetailSection>
                ) : null}
                <DetailSection title="Конфликты синхронизации">
                  <DetailEmpty items={syncConflicts} empty="Открытых конфликтов синхронизации нет." render={(conflict) => <div key={conflict.id} className="rounded-[9px] bg-[#FFF9E8] px-2.5 py-2 text-[11px]"><div className="font-semibold">{syncConflictFieldLabel(conflict.fieldName)}</div><div className="mt-1 grid gap-1 text-[var(--text-secondary)]"><span><strong className="text-[var(--text-primary)]">CRM:</strong> {formatSyncConflictValue(conflict.localValue)}</span><span><strong className="text-[var(--text-primary)]">1С:</strong> {formatSyncConflictValue(conflict.remoteValue)}</span></div>{canResolveSyncConflicts ? <div className="mt-2 flex flex-wrap gap-2"><button data-app-action="secondary" type="button" onClick={() => setSyncConflictResolution({ conflict, choice: "local" })} disabled={isSaving !== null} className="h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2 text-[10px] font-semibold">Оставить локальное</button><button type="button" onClick={() => setSyncConflictResolution({ conflict, choice: "remote" })} disabled={isSaving !== null} className="app-action-button h-8 rounded-[8px] px-2 text-[10px]">Принять из 1С</button></div> : null}</div>} />
                  <AlertDialog open={syncConflictResolution !== null} onOpenChange={(open) => { if (!open) setSyncConflictResolution(null); }}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Подтверждение разрешения конфликта</AlertDialogTitle><AlertDialogDescription>{syncConflictResolution ? <>Разрешить только этот конфликт клиента «{currentClient.documentName || currentClient.name}» по полю «{syncConflictFieldLabel(syncConflictResolution.conflict.fieldName)}», выбрав значение «{formatSyncConflictValue(syncConflictResolution.choice === "local" ? syncConflictResolution.conflict.localValue : syncConflictResolution.conflict.remoteValue)}»? Выбор необратимо разрешит этот открытый конфликт для текущей карточки.</> : null}</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Отмена</AlertDialogCancel><AlertDialogAction onClick={() => void resolveSyncConflict()} disabled={isSaving !== null}>{isSaving === "resolve" ? "Разрешаем…" : "Подтвердить"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog>
                </DetailSection>
                {canArchivePrimaryClient ? <DetailSection title="Администрирование"><button data-app-action="danger" type="button" onClick={() => setIsArchiveConfirmationOpen(true)} disabled={isSaving !== null} className="h-9 rounded-[9px] border border-[#F9D4D4] bg-[#FEF2F2] px-3 text-[11px] font-semibold text-[#B91C1C]">Архивировать</button>{isArchiveConfirmationOpen ? <div role="alertdialog" aria-label={pipelineCompanyId ? "Подтверждение архивации клиента" : "Подтверждение архивации клиента 1С"} className="grid gap-3 rounded-[12px] border border-[#F9D4D4] bg-[#FEF2F2] p-3 text-[11px]"><p>Клиент будет скрыт от всех пользователей CRM. {pipelineCompanyId ? "Закрепление, сделки и документы сохранятся." : "Архивация не влияет на данные в 1С."}</p><label className="grid gap-1.5"><span className="font-semibold">Причина (необязательно)</span><textarea value={archiveReason} onChange={(event) => setArchiveReason(event.target.value)} className="min-h-20 rounded-[9px] border border-[#F4B9B9] bg-white px-2 py-2 outline-none focus:border-[#B91C1C]" /></label><div className="flex justify-end gap-2"><button type="button" onClick={() => setIsArchiveConfirmationOpen(false)} className="h-9 rounded-[9px] px-3 font-semibold text-[var(--text-secondary)]">Отмена</button><button data-app-action="danger" type="button" onClick={() => void archivePrimaryClient()} disabled={isSaving !== null} className="h-9 rounded-[9px] bg-[#B91C1C] px-3 font-semibold text-white">{isSaving === "archive" ? "Архивируем…" : "Подтвердить архивирование"}</button></div></div> : null}</DetailSection> : null}
                {canManageLocalClient ? <DetailSection title="Административные действия"><p className="text-[11px] text-[var(--text-secondary)]">CRM сотрудника: {ownerName}</p>{currentClient.syncStatus === "archived" ? <button type="button" onClick={() => void restoreLocalClient()} disabled={isSaving !== null} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving === "restore" ? "Восстанавливаем…" : "Восстановить локального клиента"}</button> : <><button data-app-action="danger" type="button" onClick={() => setIsArchiveConfirmationOpen(true)} disabled={isSaving !== null} className="h-9 rounded-[9px] border border-transparent bg-[#B91C1C] px-3 text-[11px] font-semibold text-white">Архивировать локального клиента</button>{isArchiveConfirmationOpen ? <div role="alertdialog" aria-label="Подтверждение архивации" className="grid gap-2 rounded-[10px] border border-[#F9D4D4] bg-[#FEF2F2] p-3 text-[11px]"><p>Подтвердите архивирование «{currentClient.documentName || currentClient.name}» в CRM сотрудника «{ownerName}». Активные напоминания будут отменены, история сохранится.</p><label className="grid gap-1"><span className="font-semibold">Причина</span><textarea value={archiveReason} onChange={(event) => setArchiveReason(event.target.value)} className="min-h-16 rounded-[8px] border border-[#F4B9B9] bg-white px-2 py-1.5" /></label><div className="flex gap-2"><button type="button" onClick={() => setIsArchiveConfirmationOpen(false)} className="h-8 rounded-[8px] px-2 font-semibold text-[var(--text-secondary)]">Отмена</button><button data-app-action="danger" type="button" onClick={() => void archiveLocalClient()} disabled={isSaving !== null} className="h-8 rounded-[8px] bg-[#B91C1C] px-3 font-semibold text-white">{isSaving === "archive" ? "Архивируем…" : "Подтвердить архивирование"}</button></div></div> : null}</>}</DetailSection> : null}
                {canRemoveAssignment ? <DetailSection title="Административные действия"><p className="text-[11px] text-[var(--text-secondary)]">CRM сотрудника: {ownerName}</p><button type="button" onClick={() => setIsRemoveAssignmentConfirmationOpen(true)} disabled={isSaving !== null} className="app-action-button h-9 whitespace-nowrap rounded-[9px] px-3 text-[11px]">Вернуть в Клиенты</button><AlertDialog open={isRemoveAssignmentConfirmationOpen} onOpenChange={setIsRemoveAssignmentConfirmationOpen}><AlertDialogContent><AlertDialogHeader><AlertDialogTitle>Подтверждение удаления из личной вкладки</AlertDialogTitle><AlertDialogDescription>Оставить «{currentClient.documentName || currentClient.name}» только в основной вкладке «Клиенты» CRM сотрудника «{ownerName}»? Карточка останется в основной вкладке «Клиенты», а история и напоминания сохранятся.</AlertDialogDescription></AlertDialogHeader><AlertDialogFooter><AlertDialogCancel>Отмена</AlertDialogCancel><AlertDialogAction onClick={() => void removeAssignment()} disabled={isSaving !== null}>{isSaving === "remove" ? "Удаляем…" : "Подтвердить"}</AlertDialogAction></AlertDialogFooter></AlertDialogContent></AlertDialog></DetailSection> : null}
                <DetailSection title="Журнал действий"><DetailEmpty items={audit} empty="Административных действий пока нет." render={(item) => <div key={item.id} className="rounded-[9px] bg-[#F7F9FC] px-2.5 py-2 text-[11px]"><div className="font-semibold">{auditActionLabel(item.action)} · {formatDate(item.createdAt)}</div><div className="mt-0.5 text-[var(--text-secondary)]">{item.reason || "Без комментария"}</div></div>} /></DetailSection>
              </div>
            </div>
          </>}
        </div>
        </DialogPopup>
      </DialogPortal>
    </Dialog>
  );
}

function ClientNoteEditor({ note, canEdit, isSaving, onSave }: { note: CrmClientNote | null; canEdit: boolean; isSaving: boolean; onSave: (body: string) => Promise<boolean | void> }) {
  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const startEditing = () => { setDraft(note?.body || ""); setIsEditing(true); };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.trim()) return;
    void onSave(draft).then((saved) => { if (saved) setIsEditing(false); });
  };
  if (!canEdit) return <p className="whitespace-pre-wrap break-words text-[11px] leading-5 text-[var(--text-secondary)]">{note?.body || "Заметка о клиенте пока не добавлена."}</p>;
  if (isEditing) return <form onSubmit={submit} className="grid gap-2"><label className="grid gap-1 text-[11px] font-semibold text-[var(--text-secondary)]"><span>Заметка о клиенте</span><textarea value={draft} onChange={(event) => setDraft(event.target.value)} required placeholder="Что важно помнить о клиенте?" className="min-h-24 rounded-[9px] border border-[var(--border-color)] px-2 py-2 font-normal text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label><div className="flex gap-2"><button type="submit" disabled={isSaving} className="app-action-button h-9 rounded-[9px] px-3 text-[11px]">{isSaving ? "Сохраняем…" : "Сохранить заметку"}</button><button data-app-action="secondary" type="button" onClick={() => setIsEditing(false)} disabled={isSaving} className="h-9 rounded-[9px] border border-[var(--border-color)] bg-white px-3 text-[11px] font-semibold">Отмена</button></div></form>;
  return <div className="grid gap-2"><p className="whitespace-pre-wrap break-words text-[11px] leading-5 [overflow-wrap:anywhere]">{note?.body || "Заметка о клиенте пока не добавлена."}</p><button data-app-action="secondary" type="button" onClick={startEditing} disabled={isSaving} className="justify-self-start h-8 rounded-[8px] border border-[var(--border-color)] bg-white px-2.5 text-[10px] font-semibold">{note ? "Редактировать заметку" : "Добавить заметку"}</button></div>;
}
function DetailSection({ title, children }: { title: string; children: React.ReactNode }) { return <section className="rounded-[14px] border border-[var(--border-color)] p-3"><h3 className="text-[13px] font-bold">{title}</h3><div className="mt-3 grid gap-3">{children}</div></section>; }
function DetailEmpty<T extends { id: number }>({ items, empty, render }: { items: T[]; empty: string; render: (item: T) => React.ReactNode }) { return <div className="grid gap-2">{items.length ? items.map(render) : <p className="text-[11px] text-[var(--text-secondary)]">{empty}</p>}</div>; }
function auditActionLabel(action: string) { return ({ archive_primary_client: "Клиент архивирован из CRM", restore_primary_client: "Клиент восстановлен в CRM", archive_local_client: "Локальный клиент архивирован", restore_local_client: "Локальный клиент восстановлен", archive_assignment: "Назначение архивировано", restore_assignment: "Назначение восстановлено", remove_assignment: "Оставлен только в основной вкладке" } as Record<string, string>)[action] ?? action; }
function syncConflictFieldLabel(fieldName: string) { return ({ documentName: "Наименование", email: "Почта", phone: "Телефон" } as Record<string, string>)[fieldName] ?? fieldName; }
function formatSyncConflictValue(value: unknown) { if (value === null || value === undefined || value === "") return "Не указано"; return typeof value === "string" ? value : JSON.stringify(value); }
function formatDate(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value || "Только что" : date.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" }); }
function formatMoscowDate(value: string) { const date = new Date(value); return Number.isNaN(date.valueOf()) ? value : date.toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Moscow" }); }
function utcToMoscowInput(value: string) { const date = new Date(value); return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date).replace(" ", "T"); }
function Field({ label, value, onChange, type = "text", inputRef }: { label: string; value: string; onChange: (value: string) => void; type?: string; inputRef?: RefObject<HTMLInputElement | null> }) { return <label className="flex flex-col gap-1.5 text-[11px] font-semibold text-[var(--text-secondary)]"><span>{label}</span><input ref={inputRef} type={type} value={value} onChange={(event) => onChange(event.target.value)} className="h-10 rounded-[10px] border border-[var(--border-color)] px-3 text-[12px] font-normal text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label>; }
function errorMessage(cause: unknown, fallback: string) { return cause instanceof Error && cause.message.trim() ? cause.message : fallback; }
