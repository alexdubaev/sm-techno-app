'use client';

import { useEffect, useState } from 'react';
import { requestJsonWithInit } from '@/lib/api';

export type RequestData<T> = { data?: T; error?: string; loading: boolean; stale: boolean };

type Loaded<T> = { key: string; path: string; data?: T; error?: string };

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
    function load() {
      if (busy || path === null || document.visibilityState === 'hidden') return;
      busy = true;
      void requestJsonWithInit<T>(path, { signal: controller.signal }, 'Не удалось загрузить данные заявок.').then(
        (data) => {
          if (!controller.signal.aborted) setLoaded({ key, path, data });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          setLoaded((previous) => ({
            key, path, data: previous?.path === path ? previous.data : undefined, error: errorMessage(error),
          }));
        },
      ).finally(() => {
        busy = false;
      });
    }
    load();
    const interval = poll ? window.setInterval(load, POLL_INTERVAL) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(interval);
    };
  }, [key, path, poll]);

  if (path === null) return undefined;
  const current = loaded?.path === path;
  const data = current || keepPrevious ? loaded?.data : undefined;
  return {
    data,
    error: current ? loaded?.error : undefined,
    loading: loaded?.key !== key,
    stale: !current && data !== undefined,
  };
}
