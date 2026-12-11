'use client';

import { useId, useMemo, useState, type RefObject } from 'react';
import {
  defaultCrmOwnershipFilters,
  filterAndSortCrmClients,
  type CrmClientListOptions,
  type CrmOwnershipFilters,
  type CrmSortMode,
  type PresenceFilter,
} from '@/components/crm/crm-client-list-controls';
import { CrmOwnershipFilterFields, type CrmOwnershipFilterOptions } from '@/components/crm/crm-ownership-filter-fields';
import {
  MobileSheet,
  mobileButton,
} from '@/components/crm/mobile/mobile-sheets';
import type { MobileSyncFilter } from '@/components/crm/mobile/mobile-crm-header';
import type { CrmWorkspaceClient } from '@/lib/types';

export type CrmListControlValues = {
  sortMode: CrmSortMode;
  phoneFilter: PresenceFilter;
  emailFilter: PresenceFilter;
};

export const defaultCrmListControls: CrmListControlValues = { sortMode: 'manual', phoneFilter: 'all', emailFilter: 'all' };

export function countCrmListControls(values: CrmListControlValues) {
  return Number(values.sortMode !== 'manual') + Number(values.phoneFilter !== 'all') + Number(values.emailFilter !== 'all');
}

export type CrmOwnershipFilterConfig = {
  values: CrmOwnershipFilters;
  options: CrmOwnershipFilterOptions;
  defaults?: CrmOwnershipFilters;
  getManagerIds?: CrmClientListOptions['getManagerIds'];
  onApply: (values: CrmOwnershipFilters) => void;
};

const sortChoices: { value: CrmSortMode; label: string }[] = [
  { value: 'manual', label: 'Ручной порядок' },
  { value: 'name_asc', label: 'По названию: А–Я' },
  { value: 'name_desc', label: 'По названию: Я–А' },
  { value: 'newest', label: 'Сначала новые' },
  { value: 'oldest', label: 'Сначала старые' },
  { value: 'free_first', label: 'Сначала свободные' },
  { value: 'busy_first', label: 'Сначала занятые' },
  { value: 'contact_oldest', label: 'Давно без звонка' },
  { value: 'contact_newest', label: 'Недавно звонили' },
];
const presenceChoices: { value: PresenceFilter; label: string }[] = [
  { value: 'all', label: 'Все' },
  { value: 'present', label: 'Есть' },
  { value: 'missing', label: 'Нет' },
];

export function MobileCrmFilterSheet({
  values,
  clients,
  search,
  syncFilter,
  ownership,
  finalFocus,
  onApply,
  onClose,
}: {
  values: CrmListControlValues;
  clients: CrmWorkspaceClient[];
  search: string;
  syncFilter: MobileSyncFilter;
  ownership?: CrmOwnershipFilterConfig;
  finalFocus?: RefObject<HTMLElement | null>;
  onApply: (values: CrmListControlValues) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(values);
  const [draftOwnership, setDraftOwnership] = useState(ownership?.values ?? defaultCrmOwnershipFilters);
  const getManagerIds = ownership?.getManagerIds;
  const id = useId();
  const count = useMemo(
    () =>
      filterAndSortCrmClients(clients, { ...draft, search, syncFilter, ownership: draftOwnership, getManagerIds }).length,
    [clients, draft, search, syncFilter, draftOwnership, getManagerIds],
  );
  const countLabel =
    count % 10 === 1 && count % 100 !== 11 ? 'клиента' : 'клиентов';

  return (
    <MobileSheet
      title="Фильтры и сортировка"
      description="Настройте список клиентов текущей вкладки."
      onClose={onClose}
      finalFocus={finalFocus}
    >
      {ownership ? (
        <div className="mb-4 grid gap-3">
          <CrmOwnershipFilterFields values={draftOwnership} options={ownership.options} onChange={setDraftOwnership} />
        </div>
      ) : null}
      <fieldset className="grid gap-1">
        <legend className="mb-2 text-sm font-bold">Сортировка</legend>
        {sortChoices.map(({ value, label }) => (
          <label
            key={value}
            className="flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm has-[:checked]:bg-white has-[:checked]:font-semibold"
          >
            <input
              type="radio"
              name={`${id}-sort`}
              value={value}
              checked={draft.sortMode === value}
              onChange={() =>
                setDraft((current) => ({ ...current, sortMode: value }))
              }
              className="size-4 accent-[var(--brand-dark)]"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {(
        [
          { key: 'phoneFilter', label: 'Телефон' },
          { key: 'emailFilter', label: 'Почта' },
        ] as const
      ).map(({ key, label }) => (
        <fieldset key={key} className="mt-4">
          <legend className="mb-2 text-sm font-bold">{label}</legend>
          <div className="grid grid-cols-3 gap-2">
            {presenceChoices.map(({ value, label: choiceLabel }) => (
              <label
                key={value}
                className="flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-xl border border-[var(--border-color)] bg-white px-2 text-sm has-[:checked]:border-[var(--brand-dark)] has-[:checked]:bg-[var(--brand-dark)] has-[:checked]:text-white has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2"
              >
                <input
                  type="radio"
                  name={`${id}-${key}`}
                  value={value}
                  checked={draft[key] === value}
                  onChange={() =>
                    setDraft((current) => ({ ...current, [key]: value }))
                  }
                  className="sr-only"
                />
                {choiceLabel}
              </label>
            ))}
          </div>
        </fieldset>
      ))}
      <div className="sticky bottom-0 mt-5 grid gap-2 bg-[#F7F9FC] pt-3">
        <button data-app-action="secondary"
          type="button"
          className={mobileButton}
          onClick={() => {
            setDraft(defaultCrmListControls);
            setDraftOwnership(ownership?.defaults ?? defaultCrmOwnershipFilters);
          }}
        >
          Сбросить фильтры
        </button>
        <button data-app-action="primary"
          type="button"
          className={`${mobileButton} border-transparent bg-[var(--brand-yellow)]`}
          onClick={() => {
            onApply(draft);
            ownership?.onApply(draftOwnership);
            onClose();
          }}
        >
          <span aria-live="polite">
            Показать {count} {countLabel}
          </span>
        </button>
      </div>
    </MobileSheet>
  );
}
