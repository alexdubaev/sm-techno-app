'use client';

import { useEffect, useRef, useState } from 'react';

import { useAuth } from '@/components/auth-provider';
import { getActiveCompanyId } from '@/lib/company-context';
import { isPilotAccessDenied, pilotErrorMessage } from '@/lib/incoming-mail-api';

const refreshIntervalMs = 20_000;

export function preparedNotice(newClient: boolean) {
  return newClient ? 'Подготовлена заявка · новый клиент' : 'Подготовлена заявка';
}

export function usePilotScope() {
  const { company, companyId, user } = useAuth();
  return (company?.role === 'admin' || company?.role === 'manager') && companyId && user?.id
    ? { companyId, key: companyId + ':' + user.id }
    : null;
}

type PilotRead<T> = {
  data?: T;
  error?: string;
  accessDenied?: boolean;
};

export function usePilotRead<T>(
  companyId: string,
  read: (companyId: string, signal: AbortSignal) => Promise<T>,
  { poll = false, active = true } = {},
) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<PilotRead<T>>({});
  const refresh = () => setRevision((value) => value + 1);
  const setData = (data: T) => setResult({ data });

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    let running = false;
    let denied = false;
    const activeScope = () => !controller.signal.aborted && getActiveCompanyId() === companyId;
    function load() {
      if (running || denied || !activeScope() || document.visibilityState === 'hidden') return;
      running = true;
      void read(companyId, controller.signal).then(
        (data) => {
          if (activeScope()) setResult({ data });
        },
        (error: unknown) => {
          if (!activeScope()) return;
          denied = isPilotAccessDenied(error);
          setResult((previous) => ({
            data: denied ? undefined : previous.data,
            error: pilotErrorMessage(error),
            accessDenied: denied,
          }));
        },
      ).finally(() => { running = false; });
    }

    load();
    const interval = poll ? window.setInterval(load, refreshIntervalMs) : undefined;
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', load);
    };
  }, [active, companyId, poll, read, revision]);

  return { ...result, refresh, setData };
}

export function usePilotMutation(companyId: string) {
  const pending = useRef<AbortController | null>(null);
  const [mutating, setMutating] = useState(false);

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  async function mutate<T>(
    perform: (signal: AbortSignal) => Promise<T>,
    onSuccess: (value: T) => void,
    onError: (error: unknown) => void,
  ): Promise<boolean> {
    if (pending.current || getActiveCompanyId() !== companyId) return false;
    const controller = new AbortController();
    pending.current = controller;
    setMutating(true);
    try {
      const value = await perform(controller.signal);
      if (controller.signal.aborted || getActiveCompanyId() !== companyId) return false;
      onSuccess(value);
      return true;
    } catch (error) {
      if (!controller.signal.aborted && getActiveCompanyId() === companyId) onError(error);
      return false;
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setMutating(false);
      }
    }
  }

  return { mutate, mutating };
}
