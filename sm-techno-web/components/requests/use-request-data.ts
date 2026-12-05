'use client';

import { useEffect, useState } from 'react';
import { ApiRequestError, requestJsonWithInit } from '@/lib/api';

/** `errorStatus` — HTTP-статус ошибки (0 — сеть или тайм-аут): 401/403/404 означают потерю доступа. */
export type RequestData<T> = { data?: T; error?: string; errorStatus?: number; loading: boolean; stale: boolean };

type Loaded<T> = { key: string; path: string; data?: T; error?: string; errorStatus?: number };

/** Ошибка означает потерю доступа к данным, а не временный сбой сети или сервера. */
export function isAccessLoss(status: number | undefined) {
  return status === 401 || status === 403 || status === 404;
}

const POLL_INTERVAL = 15_000;

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Не удалось загрузить данные заявок.';
}

/**
 * Загрузка JSON по полному пути API (`/api/requests?…`, `/api/supply`).
 * `revision` — отдельный счётчик перезагрузки (список, карточка, этапы — разные ревизии).
 * `keepPrevious` — при смене пути показывать прежние данные с `stale: true`, пока не придут новые.
 * Перезагрузка того же пути не стирает данные: `loading: true`, данные прежние.
 */
export function useRequestData<T>(
  path: string | null,
  revision: number,
  options?: { poll?: boolean; keepPrevious?: boolean },
): RequestData<T> | undefined {
  const poll = options?.poll ?? false;
  const keepPrevious = options?.keepPrevious ?? false;
  const [loaded, setLoaded] = useState<Loaded<T>>();
  const key = `${revision}|${path}`;

  useEffect(() => {
    if (path === null) return;
    const controller = new AbortController();
    let busy = false;
    let started = false;
    function load() {
      if (busy || path === null || document.visibilityState === 'hidden') return;
      busy = true;
      started = true;
      void requestJsonWithInit<T>(path, { signal: controller.signal }, 'Не удалось загрузить данные заявок.').then(
        (data) => {
          if (!controller.signal.aborted) setLoaded({ key, path, data });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setLoaded((previous) => ({
            key, path, data: previous?.path === path ? previous.data : undefined, error: errorMessage(error),
            errorStatus: error instanceof ApiRequestError ? error.status : 0,
          }));
        },
      ).finally(() => {
        busy = false;
      });
    }
    function loadDeferred() {
      if (!started) load();
    }
    document.addEventListener('visibilitychange', loadDeferred);
    load();
    const interval = poll ? window.setInterval(load, POLL_INTERVAL) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', loadDeferred);
    };
  }, [key, path, poll]);

  if (path === null) return undefined;
  const current = loaded?.path === path;
  const data = current || keepPrevious ? loaded?.data : undefined;
  return {
    data,
    error: current ? loaded?.error : undefined,
    errorStatus: current ? loaded?.errorStatus : undefined,
    loading: loaded?.key !== key,
    stale: !current && data !== undefined,
  };
}
