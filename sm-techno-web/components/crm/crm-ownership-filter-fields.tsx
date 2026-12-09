'use client';

import type { CrmOwnershipFilters } from '@/components/crm/crm-client-list-controls';

export type CrmOwnershipFilterOptions = {
  showAssignment: boolean;
  managers: ReadonlyMap<number, string>;
  locations: ReadonlyMap<string, string>;
};

const fieldClass = 'min-h-11 w-full min-w-0 text-ellipsis rounded-xl border border-[var(--border-color)] bg-white px-3 text-sm font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--brand-dark)] disabled:opacity-50';
const labelClass = 'grid min-w-0 gap-1 text-sm font-semibold';

export function CrmOwnershipFilterFields({ values, options, onChange, disabled }: {
  values: CrmOwnershipFilters;
  options: CrmOwnershipFilterOptions;
  onChange: (values: CrmOwnershipFilters) => void;
  disabled?: boolean;
}) {
  return (
    <>
      {options.showAssignment && (
        <label className={labelClass}>
          Закрепление
          <select className={fieldClass} value={values.assignment} onChange={(event) => {
            const assignment = event.target.value as CrmOwnershipFilters['assignment'];
            onChange({ ...values, assignment, managerId: assignment === 'free' ? '' : values.managerId });
          }}>
            <option value="all">Все клиенты</option>
            <option value="free">Свободные</option>
            <option value="assigned">Закреплённые</option>
          </select>
        </label>
      )}
      <label className={labelClass}>
        Менеджер
        <select className={fieldClass} value={values.managerId} disabled={disabled} onChange={(event) => {
          const managerId = event.target.value;
          onChange({ ...values, managerId, assignment: options.showAssignment && managerId ? 'assigned' : values.assignment });
        }}>
          <option value="">Все менеджеры</option>
          {Array.from(options.managers, ([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
      <label className={labelClass}>
        Город или регион
        <select className={fieldClass} value={values.location} disabled={disabled} onChange={(event) => {
          onChange({ ...values, location: event.target.value });
        }}>
          <option value="">Все города и регионы</option>
          {Array.from(options.locations, ([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
      </label>
    </>
  );
}
