'use client';

import { useEffect, useState } from 'react';
import { Phone } from 'lucide-react';

import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import { requestJsonWithInit } from '@/lib/api';
import type { CrmPhone } from '@/components/crm/crm-client-phones';
import { useMarkCallStarted } from '@/components/crm/use-call-return';

const choices = [
  ['unmarked', 'Без отметки', 'bg-slate-100 text-slate-700'],
  ['reached', 'Дозвонились', 'bg-emerald-100 text-emerald-900'],
  ['unreachable', 'Не дозвонились', 'bg-red-100 text-red-900'],
] as const;
type PhoneStatus = (typeof choices)[number][0];
type PhoneStatuses = Record<string, Exclude<PhoneStatus, 'unmarked'>>;
const errorMessage = 'Не удалось сохранить отметку. Попробуйте ещё раз.';

export function CrmClientPhoneActions({ clientId, phones, className, readOnly = false, onCall }: {
  clientId: number;
  phones: CrmPhone[];
  className: string;
  readOnly?: boolean;
  onCall?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const markCall = useMarkCallStarted();
  if (!phones.length) return null;
  // Один номер звонит сразу; выбор номера и отметки нужны, только когда номеров несколько.
  if (phones.length === 1 && !readOnly) {
    return (
      <a href={phones[0].href} className={className} title={phones[0].number} onClick={() => {
        markCall(clientId);
        onCall?.();
      }}>
        <Phone aria-hidden="true" className="size-4 shrink-0" />
        <span>Позвонить</span>
      </a>
    );
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger className={className} title={phones[0].number}>
        <Phone aria-hidden="true" className="size-4 shrink-0" />
        <span>{readOnly ? 'Телефоны' : 'Позвонить'}{phones.length > 1 ? ' · ' + phones.length : ''}</span>
      </DialogTrigger>
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] gap-3 overflow-y-auto bg-white text-[var(--text-primary)] sm:max-w-md"
      >
        <div className="flex items-center justify-between gap-2">
          <DialogTitle className="min-w-0 text-base font-bold">Телефоны клиента</DialogTitle>
          <DialogClose className="h-11 shrink-0 rounded-lg border border-[var(--border-color)] px-3 text-xs font-semibold">Закрыть</DialogClose>
        </div>
        <DialogDescription className="sr-only">{readOnly ? 'Номера телефонов и их отметки.' : 'Выберите номер для звонка или измените его отметку.'}</DialogDescription>
        {open ? (
          <CrmPhoneList key={clientId} clientId={clientId} phones={phones} readOnly={readOnly} onCall={() => {
            markCall(clientId);
            setOpen(false);
            onCall?.();
          }} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CrmPhoneList({ clientId, phones, readOnly, onCall }: {
  readOnly: boolean;
  clientId: number;
  phones: CrmPhone[];
  onCall?: () => void;
}) {
  const path = '/api/crm/clients/' + clientId + '/phone-statuses';
  const [statuses, setStatuses] = useState<PhoneStatuses | null>(null);
  const [savingPhone, setSavingPhone] = useState<string | null>(null);
  const [tryCount, setTryCount] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void requestJsonWithInit<{ statuses: PhoneStatuses }>(path, { signal: controller.signal }, 'Не удалось загрузить отметки.')
      .then(({ statuses }) => {
        if (!controller.signal.aborted) setStatuses(statuses);
      }, () => {
        if (!controller.signal.aborted) setError('Не удалось загрузить отметки.');
      });
    return () => controller.abort();
  }, [path, tryCount]);

  async function save(phone: CrmPhone, status: PhoneStatus) {
    setSavingPhone(phone.key);
    setError('');
    try {
      const result = await requestJsonWithInit<{ statuses: PhoneStatuses }>(path, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: phone.number, status }),
      }, errorMessage);
      setStatuses(result.statuses);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : errorMessage);
    } finally {
      setSavingPhone(null);
    }
  }

  return (
    <>
      {error ? <div role="alert" className="text-sm text-red-800">
        {error}
        {!statuses ? <button type="button" className="ml-2 min-h-11 font-semibold underline" onClick={() => {
          setError('');
          setTryCount((count) => count + 1);
        }}>Повторить</button> : null}
      </div> : null}
      {!statuses && !error ? <output className="text-xs text-[var(--text-secondary)]">Загружаем отметки…</output> : null}
      <ul className="grid gap-2">
        {phones.map((phone) => {
          const status = statuses?.[phone.key] ?? 'unmarked';
          const tone = choices.find(([value]) => value === status)?.[2];
          return (
            <li key={phone.key} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-1 rounded-xl border border-[var(--border-color)] px-3 py-2">
              <div className="col-span-2 min-w-0 break-words text-xs text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                {phone.name || 'Телефон компании'}
              </div>
              {readOnly ? <span className="min-w-0 [overflow-wrap:anywhere]">{phone.number}</span> : <a href={phone.href} onClick={onCall} className="flex min-h-11 min-w-0 items-center gap-2 font-semibold text-[#174EA6] underline underline-offset-2">
                <Phone aria-hidden="true" className="size-4 shrink-0" />
                <span className="min-w-0 [overflow-wrap:anywhere]">{phone.number}</span>
              </a>}
              {statuses && readOnly ? <span className={'rounded-lg px-2 py-1 text-xs ' + tone}>{choices.find(([value]) => value === status)?.[1]}</span> : null}
              {statuses && !readOnly ? (
                <select
                  aria-label={'Отметка телефона ' + phone.number}
                  value={status}
                  disabled={savingPhone !== null}
                  onChange={(event) => void save(phone, event.target.value as PhoneStatus)}
                  className={'min-h-11 max-w-[42vw] rounded-lg border border-transparent px-2 text-xs font-semibold disabled:opacity-70 ' + tone}
                >
                  {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              ) : null}
              {savingPhone === phone.key ? <output className="col-span-2 text-xs">Сохраняем отметку…</output> : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}
