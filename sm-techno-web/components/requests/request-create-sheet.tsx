'use client';

// Создание заявки. Вынесено из request-board.tsx без изменения поведения; переделывает таск 04.
import { SubmitEvent, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { fetchCrmContacts } from '@/lib/api';
import type { CrmContact } from '@/lib/types';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { Client, RequestRecord } from './request-board';
import { useRequestData } from './use-request-data';

const { field, button, primary, panel } = requestUi;

export function ClientPicker({ value, onChange }: { value: Client | null; onChange: (client: Client | null) => void }) {
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState<string | null>(null);
  const clients = useRequestData<{ clients: Client[] }>(
    submitted === null || value ? null : `/api/requests/clients?q=${encodeURIComponent(submitted)}`, 0,
  );
  if (value) return <div className="crm-control flex items-center justify-between gap-2 p-3 text-sm">
    <span><strong>Клиент</strong> {value.name}</span>
    <button className={button} type="button" onClick={() => onChange(null)}>Сбросить выбор</button>
  </div>;
  return <div className="grid gap-2">
    <label className="grid gap-1 text-sm font-medium">
      Клиент CRM
      <input className={field} value={query} maxLength={160} onChange={(event) => setQuery(event.target.value)} />
    </label>
    <button className={`${button} justify-self-start`} type="button" onClick={() => setSubmitted(query.trim())}>Найти клиента</button>
    {clients?.error && <p role="alert">{clients.error}</p>}
    {clients?.data && (clients.data.clients.length ? <ul className="crm-panel grid max-h-48 gap-1 overflow-auto p-1">
      {clients.data.clients.map((client) => <li key={client.id}>
        <button className="crm-control min-h-11 w-full px-2 text-left text-sm" type="button"
          onClick={() => onChange(client)}>{client.name}{client.phone ? ` · ${client.phone}` : ''}</button>
      </li>)}
    </ul> : <p className="text-sm">Клиенты не найдены.</p>)}
  </div>;
}

export function CreateRequestForm({ prefilled, onCreated, onClose }: {
  prefilled: Client | null; onCreated: (record: RequestRecord) => void; onClose: () => void;
}) {
  const { user } = useAuth();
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
    const data = new FormData(event.currentTarget);
    operationKey.current ??= Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
    setBusy(true);
    setError('');
    try {
      const result = await requestsApi<{ request: RequestRecord }>('', 'POST', {
        client_id: client?.id ?? null,
        contact_name: contact ?? (primaryContact?.name || ''),
        contact_phone: phone ?? (primaryContact?.phone || undefined),
        title: data.get('title'),
        operation_key: operationKey.current,
      });
      onCreated(result.request);
    } catch (error) {
      setError(requestErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return <form className={`${panel} grid max-w-2xl gap-3`} onSubmit={(event) => void submit(event)}>
    <h2 className="font-semibold">Новая заявка</h2>
    <label className="grid gap-1 text-sm font-medium">Тема
      <input className={field} name="title" maxLength={200} />
    </label>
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
    {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    <div className="flex flex-wrap gap-2">
      <button className={primary} type="submit" disabled={busy || loadingContact}>Создать заявку</button>
      <button className={button} type="button" onClick={onClose}>Отмена</button>
    </div>
  </form>;
}
