'use client';

// Создание заявки: шторка снизу на телефоне и боковая панель на десктопе (CrmSheet), список под ней не двигается.
// Клиент ищется по вводу (задержка 300 мс); Enter в поиске только ищет и не отправляет форму.
// Для создания достаточно клиента или имени контакта: «Что нужно» необязательно.
import { type ChangeEvent, type KeyboardEvent, type SubmitEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { fetchCrmContacts } from '@/lib/api';
import type { CrmContact } from '@/lib/types';
import { requestErrorMessage, requestUi } from './request-api';
import type { Client, RequestRecord } from './request-board';
import {
  forgetPendingRequestCreation, getPendingRequestCreation, rememberPendingRequestCreation,
  requestCreationWasRejected, sendPendingRequestCreation, type PendingRequestCreation,
} from './request-create-attempt';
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

type CreateRequestProps = {
  prefilled: Client | null; onCreated: (record: RequestRecord, options: CreatedOptions) => void; onClose: () => void;
};

export function CreateRequestForm(props: CreateRequestProps) {
  const { companyId, user } = useAuth();
  const scope = JSON.stringify([companyId, user?.id, props.prefilled?.id]);
  return <RequestCreation key={scope} {...props} scope={scope} companyId={companyId ?? undefined} actorId={user?.id} />;
}

function RequestCreation({ prefilled, onCreated, onClose, scope, companyId, actorId }: CreateRequestProps & {
  scope: string; companyId?: string; actorId?: number;
}) {
  const formId = useId();
  const [pending, setPending] = useState(() => getPendingRequestCreation(scope));
  const [client, setClient] = useState(pending ? pending.client : prefilled);
  const [contact, setContact] = useState(pending?.payload.contact_name || undefined);
  const [phone, setPhone] = useState(pending?.payload.contact_phone);
  const [title, setTitle] = useState(pending?.payload.title ?? '');
  const [contactLookup, setContactLookup] = useState<{ clientId: number; primary?: CrmContact }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  const sending = useRef(false);
  const clientId = client?.id;
  const primaryContact = contactLookup?.clientId === clientId ? contactLookup?.primary : undefined;
  const loadingContact = clientId !== undefined && contactLookup?.clientId !== clientId;
  const contactName = contact ?? (primaryContact?.name || client?.contact_person || client?.name || '');
  const contactPhone = phone ?? (primaryContact?.phone || client?.phone || '');

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (clientId === undefined) return;
    let active = true;
    void fetchCrmContacts(clientId, actorId).then(
      (contacts) => {
        if (active) setContactLookup({ clientId, primary: contacts.find((item) => item.isPrimary) });
      },
      () => {
        if (active) setContactLookup({ clientId });
      },
    );
    return () => { active = false; };
  }, [clientId, actorId]);

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (sending.current || pending || loadingContact) return;
    const submitter = (event.nativeEvent as { submitter?: HTMLElement | null }).submitter;
    const handoff = submitter instanceof HTMLButtonElement && submitter.name === 'handoff';
    const attempt = getPendingRequestCreation(scope) ?? rememberPendingRequestCreation(scope, {
      client,
      handoff,
      payload: {
        client_id: client?.id ?? null,
        contact_name: contact ?? (primaryContact?.name || ''),
        contact_phone: phone ?? (primaryContact?.phone || undefined),
        title: title.trim(),
        operation_key: Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join(''),
      },
    });
    void send(attempt);
  }

  async function send(attempt: PendingRequestCreation) {
    if (sending.current || getPendingRequestCreation(scope) !== attempt) return;
    sending.current = true;
    setPending(attempt);
    setBusy(true);
    setError('');
    try {
      const request = await sendPendingRequestCreation(attempt, companyId);
      if (mounted.current && forgetPendingRequestCreation(scope, attempt)) {
        setPending(undefined);
        onCreated(request, { handoff: attempt.handoff });
      }
    } catch (error) {
      if (mounted.current && getPendingRequestCreation(scope) === attempt) {
        setError(requestErrorMessage(error));
        if (requestCreationWasRejected(error)) {
          forgetPendingRequestCreation(scope, attempt);
          setPending(undefined);
        }
      }
    } finally {
      sending.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  function close() {
    if (!sending.current) onClose();
  }

  const footer = <div className="grid w-full gap-2 sm:flex sm:flex-wrap sm:justify-end">
    {pending ? <button className={`${primary} w-full sm:w-auto`} type="button" disabled={busy} onClick={() => void send(pending)}>
      {busy ? 'Сохраняем заявку…' : 'Повторить отправку'}
    </button> : <>
      <button className={`${primary} w-full sm:w-auto`} type="submit" form={formId} disabled={loadingContact}>Создать заявку</button>
      <button className={`${button} w-full sm:w-auto`} type="submit" form={formId} name="handoff" disabled={loadingContact}>Создать и передать в снабжение</button>
    </>}
    <button className={`${button} w-full sm:w-auto`} type="button" disabled={busy} onClick={close}>Отмена</button>
  </div>;
  return <CrmSheet open onClose={close} closeDisabled={busy} title="Новая заявка" footer={footer}>
    <form id={formId} onSubmit={submit}>
      <fieldset className="grid min-w-0 gap-3" disabled={Boolean(pending)}>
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
          <textarea className={field} name="title" rows={3} maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        {/* Кнопка по умолчанию для Enter в полях формы: это обычное «Создать заявку», не передача. */}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} disabled={loadingContact} />
      </fieldset>
      {pending && !busy && <p className="mt-3 text-sm">Повторите отправку, чтобы получить результат предыдущей попытки.</p>}
      {error && <p role="alert" className="mt-3 text-sm text-red-600">{error}</p>}
    </form>
  </CrmSheet>;
}
