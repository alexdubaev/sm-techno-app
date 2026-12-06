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
  /** Сколько карточек отдать. Счётчики всегда полные. */
  limit?: number;
};

/** Очередь «Требует действия»: опрос раз в 30 с и ручной reload после каждого действия. */
export function useActionQueue({ companyId, bucket, responsibleId, onlyStuck, limit }: ActionQueueOptions) {
  const [queue, setQueue] = useState<ActionQueue | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    fetchActionQueue(companyId, { bucket, responsibleId, onlyStuck }, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setQueue(result);
      setError('');
    }, (failure: unknown) => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Не удалось загрузить очередь действий.');
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [companyId, bucket, responsibleId, onlyStuck, revision]);

  useEffect(() => {
    const timer = window.setInterval(reload, POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);

  const data = queue && limit !== undefined ? { ...queue, items: queue.items.slice(0, limit) } : queue;
  return { data, loading, error, reload };
}
