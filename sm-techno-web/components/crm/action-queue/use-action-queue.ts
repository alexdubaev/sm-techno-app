'use client';

import { useCallback, useEffect, useState } from 'react';

import { fetchActionQueue } from '@/lib/api';
import type { ActionBucket, ActionQueue } from '@/lib/types';

const POLL_MS = 30_000;

export type ActionQueueOptions = {
  companyId: string;
  bucket?: ActionBucket | null;
  responsibleId?: number | null;
  onlyStuck?: boolean;
};

/** Очередь «Требует действия»: опрос раз в 30 с только в видимой вкладке и ручной reload после каждого действия. */
export function useActionQueue({ companyId, bucket, responsibleId, onlyStuck }: ActionQueueOptions) {
  const [queue, setQueue] = useState<ActionQueue | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    fetchActionQueue(companyId, { bucket, responsibleId, onlyStuck }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setQueue(result);
      setLoadedAt(Date.now());
      setError('');
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить очередь действий.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [companyId, bucket, responsibleId, onlyStuck, revision]);

  useEffect(() => {
    // Скрытая вкладка не опрашивает; пропущенный тик догоняется одним запросом при возврате.
    let missed = false;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') missed = true;
      else reload();
    }, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === 'visible' && missed) {
        missed = false;
        reload();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [reload]);

  return { data: queue, loading, error, reload, loadedAt };
}
