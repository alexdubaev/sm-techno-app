'use client';

import { useCallback, useEffect, useState } from 'react';

const POLL_MS = 30_000;

type State<T> = { data: T | null; error: string; loadedAt: number | null };

/**
 * Данные главной: загрузка, опрос раз в 30 с только в видимой вкладке и обновление при возврате фокуса.
 * При ошибке прежние данные остаются на экране, ошибка отдаётся отдельно.
 * `fetcher` должен быть стабильным (useCallback), иначе запросы пойдут по кругу.
 */
export function usePolledResource<T>(fetcher: (signal: AbortSignal) => Promise<T>, fallbackError: string) {
  const [state, setState] = useState<State<T>>({ data: null, error: '', loadedAt: null });
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    fetcher(controller.signal).then((data) => {
      if (!controller.signal.aborted) setState({ data, error: '', loadedAt: Date.now() });
    }, (failure: unknown) => {
      if (controller.signal.aborted) return;
      const error = failure instanceof Error && failure.message ? failure.message : fallbackError;
      setState((previous) => ({ ...previous, error, loadedAt: previous.loadedAt ?? 0 }));
    });
    return () => controller.abort();
  }, [fetcher, fallbackError, revision]);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible';
    const timer = window.setInterval(() => { if (visible()) reload(); }, POLL_MS);
    const onFocus = () => { if (visible()) reload(); };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [reload]);

  // loadedAt === 0 — первая попытка закончилась ошибкой: данных нет, но «загрузка» уже не идёт.
  return {
    data: state.data, error: state.error, reload,
    loading: state.loadedAt === null,
    loadedAt: state.data ? state.loadedAt : null,
  };
}
