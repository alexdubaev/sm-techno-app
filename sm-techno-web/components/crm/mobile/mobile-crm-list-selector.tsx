'use client';

import { Select } from '@base-ui/react/select';
import { ChevronDown } from 'lucide-react';
import { useRef } from 'react';

import { SelectContent, SelectItem } from '@/components/ui/select';
import type { CrmTab } from '@/lib/types';

type ActiveTab = 'primary' | number;

export type MobileCrmArchiveOptions = {
  activeCount: number;
  archivedCount: number;
  isArchive: boolean;
  loading: boolean;
  onChange: (mode: 'active' | 'archive') => void;
};

export function MobileCrmListSelector({
  activeTab,
  primaryLabel,
  ownerName,
  tabs,
  archive,
  reorderMode,
  onTabChange,
  onOpen,
}: {
  activeTab: ActiveTab;
  primaryLabel: string;
  ownerName?: string;
  tabs: CrmTab[];
  archive?: MobileCrmArchiveOptions;
  reorderMode: boolean;
  onTabChange: (tab: ActiveTab) => void;
  onOpen: () => void;
}) {
  const value = archive?.isArchive ? 'archive' : String(activeTab);
  const name = activeTab === 'primary' ? primaryLabel : tabs.find((tab) => tab.id === activeTab)?.name ?? primaryLabel;
  const showArchiveCounts = activeTab === 'primary';
  const status = showArchiveCounts && archive ? (archive.isArchive ? 'Архив' : 'Активные') : null;
  const closing = useRef(false);

  return (
    <Select.Root
      value={value}
      disabled={reorderMode && !archive}
      onOpenChange={(open) => {
        closing.current = !open;
        if (open) onOpen();
      }}
      onOpenChangeComplete={() => { closing.current = false; }}
      onValueChange={(next, details) => {
        // A pending typeahead match must not replace the chosen tab during dismissal.
        if (closing.current && details.reason === 'none' && details.event.type === 'base-ui') {
          details.cancel();
          return;
        }
        if (next === 'archive') {
          if (activeTab !== 'primary') onTabChange('primary');
          archive?.onChange('archive');
        } else if (next === 'primary') {
          if (activeTab !== 'primary') onTabChange('primary');
          else archive?.onChange('active');
        } else if (next !== null) {
          onTabChange(Number(next));
        }
      }}
    >
      <Select.Trigger
        aria-label="Список клиентов"
        aria-description={[name, status, ownerName].filter(Boolean).join(' · ')}
        className="flex h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded-xl border border-[var(--brand-dark)] bg-[var(--brand-dark)] px-2 text-[12px] font-semibold text-white outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:opacity-60"
      >
        <span className="min-w-0 text-left">
          <span className="flex items-center gap-1">
            <span className="truncate">{name}</span>
            {status ? <span className={status === 'Архив' ? 'shrink-0' : 'shrink-0 max-[374px]:sr-only'}>{' · '}{status}</span> : null}
          </span>
          {ownerName ? <span className="block truncate text-[10px] font-normal leading-3 text-white/85">{ownerName}</span> : null}
        </span>
        <Select.Icon className="shrink-0">
          <ChevronDown aria-hidden="true" className="size-4" />
        </Select.Icon>
      </Select.Trigger>
      <SelectContent align="start" alignItemWithTrigger={false} className="app-dense-surface w-[min(18rem,calc(100vw-2rem))] p-1">
        <SelectItem value="primary" disabled={reorderMode || (archive?.isArchive && archive.loading)} className="min-h-11 px-2">
          {archive && showArchiveCounts ? `${primaryLabel} · Активные ${archive.activeCount}` : primaryLabel}
        </SelectItem>
        {archive ? (
          <SelectItem value="archive" disabled={archive.loading} className="min-h-11 px-2">
            {showArchiveCounts ? `Архив ${archive.archivedCount}` : 'Архив'}
          </SelectItem>
        ) : null}
        {tabs.map((tab) => (
          <SelectItem key={tab.id} value={String(tab.id)} disabled={reorderMode} className="min-h-11 pl-2">
            <span className="whitespace-normal [overflow-wrap:anywhere]">{tab.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select.Root>
  );
}
