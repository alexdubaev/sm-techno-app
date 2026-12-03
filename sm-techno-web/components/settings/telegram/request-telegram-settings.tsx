'use client';

import { useEffect, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { requestJsonWithInit } from '@/lib/api';

type Status = { configured: boolean; enabled: boolean; linked: boolean };
type LinkResult = { url: string; expiresIn: number };

const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-[var(--border-color)] px-3 text-sm font-medium disabled:opacity-50';
const fallback = 'Не удалось обновить настройки Telegram.';

export function RequestTelegramSettings() {
  const { company } = useAuth();
  if (!company || company.role === 'observer') return null;
  return <CompanyTelegramSettings key={company.id} companyId={company.id} canConfigure={company.role === 'admin'} />;
}

function CompanyTelegramSettings({ companyId, canConfigure }: { companyId: string; canConfigure: boolean }) {
  const [status, setStatus] = useState<Status>();
  const [link, setLink] = useState<LinkResult>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const headers = { 'X-Company-Id': companyId };
  const path = '/api/requests/telegram';

  useEffect(() => {
    const controller = new AbortController();
    async function refresh() {
      try {
        const next = await requestJsonWithInit<Status>(path + '/status', {
          headers: { 'X-Company-Id': companyId }, signal: controller.signal,
        }, fallback);
        if (!controller.signal.aborted) {
          setStatus(next);
          setError('');
          if (next.linked || !next.enabled || !next.configured) setLink(undefined);
        }
      } catch {
        if (!controller.signal.aborted) setError(fallback);
      }
    }
    void refresh();
    const timer = link ? window.setInterval(() => void refresh(), 4000) : undefined;
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [companyId, link]);

  useEffect(() => {
    if (!link) return;
    const timer = window.setTimeout(() => setLink(undefined), link.expiresIn * 1000);
    return () => window.clearTimeout(timer);
  }, [link]);

  async function change(action: 'toggle' | 'connect' | 'disconnect') {
    if (!status || busy) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'connect') {
        setLink(await requestJsonWithInit<LinkResult>(path + '/link', { method: 'POST', headers }, fallback));
        return;
      }
      const updated = action === 'disconnect'
        ? await requestJsonWithInit<Status>(path + '/link', { method: 'DELETE', headers }, fallback)
        : await requestJsonWithInit<Status>(path + '/settings', {
          method: 'PUT',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: !status.enabled }),
        }, fallback);
      setStatus(updated);
      setLink(undefined);
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  return <details className="rounded-lg border border-[var(--border-color)] px-3 text-sm">
    <summary className="cursor-pointer py-3 font-medium">Оповещения в Telegram</summary>
    <div className="grid gap-3 pb-3">
      {!status && !error && <output>Проверяем настройки…</output>}
      {status && <output className="text-[var(--text-secondary)]">
        {!status.configured ? 'Telegram ещё не настроен на сервере.'
          : !status.enabled ? 'Оповещения выключены для этой компании.'
            : status.linked ? 'Личный Telegram подключён.' : 'Личный Telegram не подключён.'}
      </output>}
      <div className="flex flex-wrap gap-2">
        {canConfigure && status && <button className={button} type="button"
          disabled={busy || (!status.configured && !status.enabled)}
          onClick={() => void change('toggle')}>
          {status.enabled ? 'Выключить для компании' : 'Включить для компании'}
        </button>}
        {(status?.linked || link) && <button className={button} type="button" disabled={busy}
          onClick={() => void change('disconnect')}>Отключить личный Telegram</button>}
        {status?.configured && status.enabled && !status.linked && !link &&
          <button className={button} type="button" disabled={busy}
            onClick={() => void change('connect')}>Подключить личный Telegram</button>}
        {link && <a className={button} href={link.url} rel="noreferrer" target="_blank">Открыть бота в Telegram</a>}
      </div>
      {link && <p className="text-[var(--text-secondary)]">Нажмите «Старт» в личном чате с ботом. Ссылка действует 10 минут.</p>}
      {error && <p className="text-red-600" role="alert">{error}</p>}
    </div>
  </details>;
}
