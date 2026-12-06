'use client';

import { Search, X } from 'lucide-react';
import { useId, useRef } from 'react';

export function MobileCrmSearch({ search, onSearchChange, disabled }: {
  search: string;
  onSearchChange: (value: string) => void;
  disabled?: boolean;
}) {
  const searchId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <div className="relative">
      <label htmlFor={searchId} className="sr-only">Поиск клиента</label>
      <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-[#64748B]" />
      <input
        id={searchId}
        ref={inputRef}
        type="search"
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
        disabled={disabled}
        placeholder="Поиск клиента"
        className="app-crm-control h-11 w-full rounded-xl border border-[var(--border-color)] bg-white pl-10 pr-12 text-[16px] [&::-webkit-search-cancel-button]:hidden outline-none placeholder:text-[#64748B] focus:border-[var(--brand-yellow)] focus:ring-4 focus:ring-[rgba(255,196,0,0.14)] disabled:opacity-60"
      />
      {search ? (
        <button
          type="button"
          onClick={() => {
            onSearchChange('');
            inputRef.current?.focus();
          }}
          aria-label="Очистить поиск"
          className="absolute right-0.5 top-1/2 flex size-11 -translate-y-1/2 items-center justify-center rounded-[10px] text-[#526174] outline-offset-2 hover:bg-[#F1F5F9] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
        >
          <X aria-hidden="true" className="size-5" />
        </button>
      ) : null}
    </div>
  );
}
