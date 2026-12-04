'use client';

// Создание заявки: шторка снизу на телефоне и боковая панель на десктопе (CrmSheet), список под ней не двигается.
// Клиент ищется по вводу (задержка 300 мс); Enter в поиске только ищет и не отправляет форму.
// Для создания достаточно клиента или имени контакта: «Что нужно» необязательно.
import { type ChangeEvent, type KeyboardEvent, SubmitEvent, useEffect, useId, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { fetchCrmContacts } from '@/lib/api';
import type { CrmContact } from '@/lib/types';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { Client, RequestRecord } from './request-board';
import { useRequestData } from './use-request-data';

const { field, button, primary } = requestUi;
const SEARCH_DELAY = 300;

export function ClientPicker({ value, onChange }: { value: Client | null; onChange: (client: Client | null) => void }) {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(null);
  const clients = useRequestData<{ clients: Client[] }>(
    submitted === null || value ? null : `/api/requests/clients?q=${encodeURIComponent(submitted)}`, 0,
  );
  // Подсказки по вводу: пустой запрос прячет список, непустой ищет через 300 мс после последней буквы.
  function edit(event: ChangeEvent<HTMLInputElement>) {
    setQuery(event.target.value);
    if (!event.target.value.trim()) setSubmitted(null);
  }
  useEffect(() => {
    const term = query.trim();
    if (!term) return;
    const timer = window.setTimeout(() => setSubmitted(term), SEARCH_DELAY);
    return () => window.clearTimeout(timer);
  }, [query]);
  // Enter и «Перейти» на телефоне запускают поиск сразу и не доходят до отправки формы.
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    setSubmitted(query.trim());
  }
  if (value) return <div className="crm-control flex items-center justify-between gap-2 p-3 text-sm">
    <span><strong>Клиент</strong> {value.name}</span>
    <button className={button} type="button" onClick={() => onChange(null)}>Сбросить выбор</button>
  </div>;
  return <div className="grid gap-2">
    <label className="grid gap-1 text-sm font-medium">
      Клиент CRM
      <input className={field} type="search" enterKeyHint="search" autoComplete="off" placeholder="Название, телефон или контакт"
        value={query} maxLength={160} onChange={edit} onKeyDown={onKeyDown} />
    </label>
    {clients?.error && <p role="alert">{clients.error}</p>}
    {clients?.data && (clients.data.clients.length ? <ul className="crm-panel grid max-h-48 gap-1 overflow-auto p-1">
      {clients.data.clients.map((client) => <li key={client.id}>
        <button className="crm-control min-h-11 w-full px-2 text-left text-sm" type="button"
          onClick={() => onChange(client)}>{client.name}{client.phone ? ` · ${client.phone}` : ''}</button>
      </li>)}
    </ul> : <p className="text-sm">Клиенты не найдены.</p>)}
  </div>;
}

export type CreatedOptions = { handoff: boolean };

export function CreateRequestForm({ prefilled, onCreated, onClose }: {
  prefilled: Client | null; onCreated: (record: RequestRecord, options: CreatedOptions) => void; onClose: () => void;
}) {
  const { user } = useAuth();
  const formId = useId();
  const [client, setClient] = useState(prefilled);
  const [contact, setContact] = useState<string>();
  const [phone, setPhone] = useState<string>();
  const [contactLookup, setContactLookup] = useState<{ clientId: number; primary?: CrmContact }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const operationKey = useRef<string>(null);
  const clientId = client?.id;
  const primaryContact = contactLookup?.clientId === clientId ? contactLookup?.primary : undefined;
  const loadingContact = clientId !== undefined && contactLookup?.clientId !== clientId;
  const contactName = contact ?? (primaryContact?.name || client?.contact_person || client?.name || '');
  const contactPhone = phone ?? (primaryContact?.phone || client?.phone || '');

  useEffect(() => {
    if (clientId === undefined) return;
    let active = true;
    void fetchCrmContacts(clientId, user?.id).then(
      (contacts) => {
        if (active) setContactLookup({ clientId, primary: contacts.find((item) => item.isPrimary) });
      },
      () => {
        if (active) setContactLookup({ clientId });
      },
    );
    return () => { active = false; };
  }, [clientId, user?.id]);

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loadingContact) return;
    const rawTitle = new FormData(event.currentTarget).get('title');
    const submitter = (event.nativeEvent as { submitter?: HTMLElement | null }).submitter;
    const handoff = submitter instanceof HTMLButtonElement && submitter.name === 'handoff';
    operationKey.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    setBusy(true);
    setError('');
    try {
      const result = await requestsApi<{ request: RequestRecord }>('', 'POST', {
        client_id: client?.id ?? null,
        contact_name: contact ?? (primaryContact?.name || ''),
        contact_phone: phone ?? (primaryContact?.phone || undefined),
        title: typeof rawTitle === 'string' ? rawTitle.trim() : '',
        operation_key: operationKey.current,
      });
      onCreated(result.request, { handoff });
    } catch (error) {
      setError(requestErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const footer = <div className="grid w-full gap-2 sm:flex sm:flex-wrap sm:justify-end">
    <button className={`${primary} w-full sm:w-auto`} type="submit" form={formId} disabled={busy || loadingContact}>Создать заявку</button>
    <button className={`${button} w-full sm:w-auto`} type="submit" form={formId} name="handoff" disabled={busy || loadingContact}>Создать и передать в снабжение</button>
    <button className={`${button} w-full sm:w-auto`} type="button" onClick={onClose}>Отмена</button>
  </div>;
  return <CrmSheet open onClose={onClose} title="Новая заявка" footer={footer}>
    <form id={formId} className="grid gap-3" onSubmit={(event) => void submit(event)}>
      <ClientPicker value={client} onChange={(selected) => {
        setClient(selected);
        setContact(undefined);
        setPhone(undefined);
        setContactLookup(undefined);
      }} />
      <label className="grid gap-1 text-sm font-medium">Имя контакта
        <input className={field} value={contactName} onChange={(event) => setContact(event.target.value)} required={!client} maxLength={160} />
      </label>
      <label className="grid gap-1 text-sm font-medium">Телефон
        <input className={field} type="tel" value={contactPhone} onChange={(event) => setPhone(event.target.value)} maxLength={60} />
      </label>
      <label className="grid gap-1 text-sm font-medium">Что нужно (необязательно)
        <textarea className={field} name="title" rows={3} maxLength={200} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      {/* Кнопка по умолчанию для Enter в полях формы: это обычное «Создать заявку», не передача. */}
      <button type="submit" hidden aria-hidden="true" tabIndex={-1} disabled={busy || loadingContact} />
    </form>
  </CrmSheet>;
}
