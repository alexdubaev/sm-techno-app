'use client';

import { createContext, createElement, useCallback, useContext, useEffect, useRef, type ReactNode } from 'react';

const PENDING_TTL_MS = 30 * 60_000;
const RETURNED_EVENT = 'crm-call-returned';
const pendingKey = (companyId: string) => `crm-call-pending:${companyId}`;

type Pending = { clientId: number; at: number };
type Returned = { companyId: string; clientId: number };

function readPending(companyId: string): Pending | null {
  try {
    const raw = window.sessionStorage.getItem(pendingKey(companyId));
    const value = raw ? (JSON.parse(raw) as Partial<Pending>) : null;
    return value && Number.isInteger(value.clientId) && typeof value.at === 'number'
      ? { clientId: value.clientId as number, at: value.at }
      : null;
  } catch {
    return null;
  }
}

/** Запоминает, что менеджер ушёл звонить клиенту: по возвращении откроется итог звонка. */
export function markCallStarted(companyId: string, clientId: number): void {
  try {
    window.sessionStorage.setItem(pendingKey(companyId), JSON.stringify({ clientId, at: Date.now() } satisfies Pending));
  } catch {
    // Без sessionStorage итог просто не откроется сам.
  }
}

function consumePending(companyId: string) {
  const pending = readPending(companyId);
  if (!pending) return;
  window.sessionStorage.removeItem(pendingKey(companyId));
  if (Date.now() - pending.at > PENDING_TTL_MS) return;
  window.dispatchEvent(new CustomEvent<Returned>(RETURNED_EVENT, { detail: { companyId, clientId: pending.clientId } }));
}

/**
 * Вызывает onReturn(clientId) один раз после звонка: на телефоне при возврате на страницу,
 * на десктопе при возврате фокуса окну. Ожидание расходуется сразу, но узнают о нём все подписчики.
 */
export function useCallReturn(companyId: string, onReturn: (clientId: number) => void): void {
  const handler = useRef(onReturn);
  useEffect(() => {
    handler.current = onReturn;
  });
  useEffect(() => {
    const onDocument = () => {
      if (document.visibilityState === 'visible') consumePending(companyId);
    };
    const onReturned = (event: Event) => {
      const detail = (event as CustomEvent<Returned>).detail;
      if (detail.companyId === companyId) handler.current(detail.clientId);
    };
    document.addEventListener('visibilitychange', onDocument);
    window.addEventListener('focus', onDocument);
    window.addEventListener(RETURNED_EVENT, onReturned);
    return () => {
      document.removeEventListener('visibilitychange', onDocument);
      window.removeEventListener('focus', onDocument);
      window.removeEventListener(RETURNED_EVENT, onReturned);
    };
  }, [companyId]);
}

// Вне провайдера ожидание хранится под общим именем: на странице всё равно одна компания.
const UNSCOPED_COMPANY = 'unscoped';
const CallCompanyContext = createContext<string>(UNSCOPED_COMPANY);

/** Ключ компании для ожидания звонка: общий для провайдера и экрана, который его слушает. */
export function resolveCallCompany(companyId: string | undefined): string {
  return companyId ?? UNSCOPED_COMPANY;
}

/** Сообщает кнопкам «Позвонить» внутри экрана CRM, в какой компании ставить ожидание звонка. */
export function CallCompanyProvider({ companyId, children }: { companyId: string | undefined; children: ReactNode }) {
  return createElement(CallCompanyContext.Provider, { value: resolveCallCompany(companyId) }, children);
}

/** Возвращает функцию для кнопки «Позвонить». */
export function useMarkCallStarted(): (clientId: number) => void {
  const companyId = useContext(CallCompanyContext);
  return useCallback((clientId: number) => markCallStarted(companyId, clientId), [companyId]);
}

/** Компания, для которой экран CRM ждёт возврата из звонка. */
export function useCallCompanyId(): string {
  return useContext(CallCompanyContext);
}
