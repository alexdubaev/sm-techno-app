'use client';

import type { CrmExportScope } from '@/lib/types';
import {
  ArrowLeft,
  Download,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useRef, type ReactNode, type RefObject } from 'react';

import type { CrmAllocationAction } from '@/components/crm/crm-allocation-actions';
import { MobileCrmListSelector, type MobileCrmArchiveOptions } from '@/components/crm/mobile/mobile-crm-list-selector';
import type { AppUser, CrmTab } from '@/lib/types';

export type MobileSyncFilter =
  | 'all'
  | 'synced'
  | 'local'
  | 'pending'
  | 'blocked_capability'
  | 'blocked_credentials'
  | 'conflict'
  | 'sync_error';

type ActiveTab = 'primary' | number;

type MobileCrmHeaderProps = {
  activeTab: ActiveTab;
  archive?: MobileCrmArchiveOptions;
  attentionHref?: string;
  primaryLabel: string;
  searchControl: ReactNode;
  onTabChange: (tab: ActiveTab) => void;
  usesAllocation?: boolean;
  canEditWorkspace: boolean;
  isAdmin: boolean;
  readOnly?: boolean;
  isExporting: boolean;
  exportDisabled?: boolean;
  isRefreshing: boolean;
  ownerId: number;
  ownerName: string;
  owners: AppUser[];
  activeControlCount: number;
  onOpenFilters: () => void;
  reorderActionLabel: string;
  reorderMode: boolean;
  reorderUnavailableReason: string | null;
  syncFilter: MobileSyncFilter;
  syncStatusText: string | null;
  tabs: CrmTab[];
  onAddClient: () => void;
  onCreateTab: () => void;
  onDeleteTab: (tab: CrmTab) => void;
  onExport: (scope: CrmExportScope) => void;
  onImport: () => void;
  onAllocationAction?: (action: CrmAllocationAction) => void;
  allocationReady?: boolean;
  allocationActionTrigger?: RefObject<HTMLElement | null>;
  onOwnerChange: (ownerId: number) => void;
  onRefresh: () => void;
  onRenameTab: (tab: CrmTab) => void;
  onSyncFilterChange: (filter: MobileSyncFilter) => void;
  onToggleReorder: () => void;
};

export function MobileCrmHeader({
  activeTab,
  archive,
  attentionHref,
  primaryLabel,
  searchControl,
  onTabChange,
  usesAllocation = false,
  canEditWorkspace,
  isAdmin,
  readOnly = false,
  isExporting,
  exportDisabled,
  isRefreshing,
  ownerId,
  ownerName,
  owners,
  activeControlCount,
  onOpenFilters,
  reorderActionLabel,
  reorderMode,
  reorderUnavailableReason,
  syncFilter,
  syncStatusText,
  tabs,
  onAddClient,
  onCreateTab,
  onDeleteTab,
  onExport,
  onImport,
  onAllocationAction,
  allocationReady,
  allocationActionTrigger,
  onOwnerChange,
  onRefresh,
  onRenameTab,
  onSyncFilterChange,
  onToggleReorder,
}: MobileCrmHeaderProps) {
  const menuRef = useRef<HTMLDetailsElement>(null);
  const archiveMode = archive?.isArchive ?? false;
  const canEditList = canEditWorkspace && !archiveMode;
  const closeActions = () => {
    if (menuRef.current) menuRef.current.open = false;
  };
  const openAllocationAction = (action: CrmAllocationAction) => {
    closeActions();
    onAllocationAction?.(action);
  };
  return (
    <header className="app-surface sticky top-0 z-30 flex flex-col gap-1.5 rounded-2xl border border-[var(--border-color)] bg-white/95 p-1.5 shadow-[0_8px_24px_rgba(7,22,46,0.05)] backdrop-blur">
      <h1 className="sr-only">
        {archiveMode ? 'CRM · Архив' : canEditWorkspace ? 'CRM' : `CRM: ${ownerName}`}
      </h1>
      <div className="flex items-center gap-1">
        {attentionHref ? (
          <Link
            href={attentionHref}
            data-app-action="secondary"
            aria-label="Требуют внимания"
            className={toolbarIconClass}
          >
            <ArrowLeft aria-hidden="true" className="size-5" />
          </Link>
        ) : null}
        <MobileCrmListSelector
          activeTab={activeTab}
          primaryLabel={primaryLabel}
          ownerName={canEditWorkspace ? undefined : ownerName}
          tabs={tabs}
          archive={archive}
          reorderMode={reorderMode}
          onTabChange={onTabChange}
          onOpen={closeActions}
        />
        {!archiveMode ? (
          <button
            data-app-action="secondary"
            type="button"
            onClick={() => {
              closeActions();
              onOpenFilters();
            }}
            disabled={reorderMode}
            aria-label={activeControlCount ? `Фильтры и сортировка: ${activeControlCount}` : 'Фильтры и сортировка'}
            aria-haspopup="dialog"
            className={`relative ${toolbarIconClass}`}
          >
            <SlidersHorizontal aria-hidden="true" className="size-5" />
            {activeControlCount > 0 ? (
              <span aria-hidden="true" className="absolute -right-0.5 -top-0.5 grid min-h-4 min-w-4 place-items-center rounded-full bg-[var(--brand-yellow)] px-0.5 text-[10px] font-bold text-[var(--brand-dark)]">
                {activeControlCount}
              </span>
            ) : null}
          </button>
        ) : null}
        {reorderMode ? (
          <button
            type="button"
            onClick={onToggleReorder}
            className="h-11 rounded-[12px] bg-[var(--brand-dark)] px-4 text-[13px] font-bold text-white outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
          >
            {reorderActionLabel}
          </button>
        ) : (
          <>
            {canEditList && (!usesAllocation || isAdmin) ? (
              <button data-app-action="primary"
                type="button"
                onClick={() => {
                  closeActions();
                  onAddClient();
                }}
                aria-label="Добавить клиента"
                className="app-icon-button size-11 shrink-0 rounded-[12px] bg-[var(--brand-yellow)] text-[var(--brand-dark)] outline-offset-2 transition-colors hover:bg-[#FFD447] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-dark)]"
              >
                <Plus aria-hidden="true" className="size-5" strokeWidth={2.5} />
              </button>
            ) : null}
            <MobileCrmActionsMenu menuRef={menuRef} triggerRef={allocationActionTrigger}>
                {!archiveMode ? (
                  <div className="mb-3 grid gap-1">
                    <MobileCrmRefresh
                      usesAllocation={usesAllocation || readOnly}
                      isRefreshing={isRefreshing}
                      onRefresh={() => {
                        closeActions();
                        allocationActionTrigger?.current?.focus();
                        onRefresh();
                      }}
                    />
                    {syncStatusText ? <p className="px-2 text-xs text-[var(--text-secondary)]">{syncStatusText}</p> : null}
                  </div>
                ) : null}
                {isAdmin || readOnly ? (
                  <label className="grid gap-1.5 text-[11px] font-bold text-[var(--text-secondary)]">
                    <span>CRM сотрудника</span>
                    <select
                      value={ownerId}
                      onChange={(event) =>
                        onOwnerChange(Number(event.target.value))
                      }
                      className="h-11 rounded-[11px] border border-[var(--border-color)] bg-white px-3 text-[13px] font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]"
                    >
                      {owners.map((owner) => (
                        <option key={owner.id} value={owner.id}>
                          {owner.fullName || owner.username}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {!archiveMode ? (
                  <div className="mt-3 grid gap-3 border-t border-[var(--border-color)] pt-3">
                  {!usesAllocation ? <label className="grid gap-1.5 text-[11px] font-bold text-[var(--text-secondary)]">
                    <span>Синхронизация</span>
                    <select
                      value={syncFilter}
                      onChange={(event) =>
                        onSyncFilterChange(
                          event.target.value as MobileSyncFilter,
                        )
                      }
                      className="h-11 rounded-[11px] border border-[var(--border-color)] bg-white px-3 text-[13px] font-semibold text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]"
                    >
                      <option value="all">Все</option>
                      <option value="synced">Связанные с 1С</option>
                      <option value="local">Локальные</option>
                      <option value="pending">Ожидают отправки</option>
                      <option value="blocked_capability">
                        Отправка заблокирована
                      </option>
                      <option value="blocked_credentials">
                        Нужны учётные данные 1С
                      </option>
                      <option value="conflict">Конфликт</option>
                      <option value="sync_error">С ошибкой</option>
                    </select>
                  </label> : null}
                  {canEditList ? (
                    <div>
                      <button
                        type="button"
                        onClick={onToggleReorder}
                        disabled={reorderUnavailableReason !== null}
                        className="h-11 w-full rounded-[11px] border border-[var(--border-color)] bg-[#F8FAFC] px-3 text-left text-[13px] font-bold text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {reorderActionLabel}
                      </button>
                      {reorderUnavailableReason ? (
                        <p className="mt-1.5 text-[10px] leading-4 text-[var(--text-secondary)]">
                          {reorderUnavailableReason}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  </div>
                ) : null}

                {!archiveMode ? (
                  <div className="mt-3 border-t border-[var(--border-color)] pt-3">
                  <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                    Выгрузка Excel
                  </p>
                  <div className="mt-1.5 grid gap-2">
                    <button
                      type="button"
                      disabled={isExporting || exportDisabled}
                      onClick={() => onExport('view')}
                      className="flex min-h-11 items-center gap-2 rounded-[11px] border border-[var(--border-color)] px-3 text-[12px] font-semibold disabled:opacity-50"
                    >
                      <Download aria-hidden="true" className="size-4" />
                      Текущий срез
                    </button>
                    {activeTab !== 'primary' ? (
                      <button
                        type="button"
                        disabled={isExporting || exportDisabled}
                        onClick={() => onExport('tab')}
                        className="flex min-h-11 items-center gap-2 rounded-[11px] border border-[var(--border-color)] px-3 text-[12px] font-semibold disabled:opacity-50"
                      >
                        <Download aria-hidden="true" className="size-4" />
                        Вся личная вкладка
                      </button>
                    ) : null}
                    <button
                      type="button"
                      disabled={isExporting || exportDisabled}
                      onClick={() => onExport('all')}
                      className="flex min-h-11 items-center gap-2 rounded-[11px] border border-[var(--border-color)] px-3 text-[12px] font-semibold disabled:opacity-50"
                    >
                      <Download aria-hidden="true" className="size-4" />
                      Все доступные клиенты
                    </button>
                  </div>
                  </div>
                ) : null}

                {canEditList && !usesAllocation ? (
                  <div className="mt-3 border-t border-[var(--border-color)] pt-3">
                    <MobileCrmMenuAction onClick={onImport}>
                      Загрузить клиентов
                    </MobileCrmMenuAction>
                  </div>
                ) : null}
                {!archiveMode && onAllocationAction ? (
                  <div className="mt-3 border-t border-[var(--border-color)] pt-3">
                    <CrmAllocationMenuActions ready={allocationReady} onOpen={openAllocationAction} />
                  </div>
                ) : null}

                {canEditList && tabs.some((tab) => tab.systemKind === 'custom') ? (
                  <div className="mt-3 border-t border-[var(--border-color)] pt-3">
                    <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                      Личные вкладки
                    </p>
                    <div className="mt-1 grid gap-1">
                      {tabs
                        .filter((tab) => tab.systemKind === 'custom')
                        .map((tab) => (
                          <div
                            key={tab.id}
                            className="flex min-h-12 items-center gap-1 rounded-[10px] bg-[#F7F9FC] pl-3"
                          >
                            <span className="min-w-0 flex-1 truncate text-[12px] font-semibold">
                              {tab.name}
                            </span>
                            <button
                              type="button"
                              onClick={() => onRenameTab(tab)}
                              aria-label={`Переименовать вкладку ${tab.name}`}
                              className="app-icon-button size-11 rounded-[9px] text-[var(--text-secondary)] hover:bg-white"
                            >
                              <Pencil aria-hidden="true" className="size-4" />
                            </button>
                            <button data-app-action="danger"
                              type="button"
                              onClick={() => onDeleteTab(tab)}
                              aria-label={`Удалить вкладку ${tab.name}`}
                              className="app-icon-button size-11 rounded-[9px] text-[#B42318] hover:bg-white"
                            >
                              <Trash2 aria-hidden="true" className="size-4" />
                            </button>
                          </div>
                        ))}
                    </div>
                  </div>
                ) : null}
            </MobileCrmActionsMenu>
          </>
        )}
      </div>
      {!archiveMode ? (
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">{searchControl}</div>
          {canEditList && !reorderMode ? (
            <button
              data-app-action="secondary"
              type="button"
              onClick={() => {
                closeActions();
                onCreateTab();
              }}
              aria-label="+ Новая вкладка"
              className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl border border-[var(--border-color)] bg-white px-2.5 text-xs font-semibold text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
            >
              <FolderPlus aria-hidden="true" className="size-4" />
              Новая вкладка
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

const toolbarIconClass =
  "app-icon-button size-11 shrink-0 rounded-xl border border-[var(--border-color)] bg-white text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:opacity-50";

function MobileCrmRefresh({ isRefreshing, usesAllocation, onRefresh }: {
  isRefreshing: boolean;
  usesAllocation: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onRefresh}
      disabled={isRefreshing}
      className="flex min-h-11 items-center gap-2 rounded-xl border border-[var(--border-color)] bg-white px-3 text-left text-[13px] font-semibold text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:opacity-55"
    >
      <RefreshCw aria-hidden="true" className={`size-4 ${isRefreshing ? 'animate-spin' : ''}`} />
      {isRefreshing ? 'CRM обновляется' : usesAllocation ? 'Обновить CRM' : 'Обновить CRM из 1С'}
    </button>
  );
}

export function MobileCrmActionsMenu({ children, menuRef, triggerRef }: {
  children: ReactNode;
  menuRef?: RefObject<HTMLDetailsElement | null>;
  triggerRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <details className="group relative" ref={menuRef}>
      <summary data-app-action="secondary"
        ref={triggerRef}
        className="app-icon-button size-11 cursor-pointer rounded-[12px] border border-[var(--border-color)] bg-white text-[var(--brand-dark)] outline-offset-2 transition-colors hover:bg-[#F6F8FB] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
        aria-label="Ещё действия CRM"
      >
        <MoreHorizontal aria-hidden="true" className="size-5" />
      </summary>
      <div className="app-dense-surface absolute right-0 z-40 mt-2 max-h-[min(70dvh,34rem)] w-[min(calc(100vw-2.75rem),22rem)] overflow-y-auto overscroll-contain rounded-[18px] border border-[var(--border-color)] bg-white p-3 shadow-[0_20px_48px_rgba(7,22,46,0.2)]">
        {children}
      </div>
    </details>
  );
}

export function MobileCrmMenuAction({ children, onClick, disabled }: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button data-app-action="primary"
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="min-h-11 w-full rounded-[11px] bg-[var(--brand-yellow)] px-3 text-left text-[13px] font-bold text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-dark)] disabled:opacity-50"
    >
      {children}
    </button>
  );
}

export function CrmAllocationMenuActions({ ready, onOpen }: {
  ready?: boolean;
  onOpen: (action: CrmAllocationAction) => void;
}) {
  return (
    <div className="grid gap-2">
      <MobileCrmMenuAction onClick={() => onOpen('import')}>Загрузить клиентов</MobileCrmMenuAction>
      <MobileCrmMenuAction disabled={!ready} onClick={() => onOpen('distribution')}>Распределить клиентов</MobileCrmMenuAction>
    </div>
  );
}
