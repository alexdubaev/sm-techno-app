'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { Switch } from '@/components/ui/switch';
import { ApiRequestError } from '@/lib/api';
import type { Company } from '@/lib/company-context';
import {
  incomingMailAdminError,
  requestIncomingMailSettings,
  type IncomingMailAdminSettings,
} from '@/lib/incoming-mail-admin-api';

type MailCompany = Pick<Company, 'id' | 'name'>;

export function IncomingMailUserSettings({
  userId, activeCompanyId, companies, disabled = false,
}: {
  userId: number;
  activeCompanyId: string;
  companies: readonly MailCompany[];
  disabled?: boolean;
}) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className="space-y-2 text-[var(--text-primary)]">
      <h3 id={titleId} className="text-sm font-semibold">Обработка входящих писем</h3>
      <p className="text-sm text-[var(--text-secondary)]">
        CRM готовит черновики из новых писем. Переключатели сохраняются сразу.
      </p>
      <ul className="divide-y divide-[var(--border-color)]">
        {companies.map((company) => (
          <CompanyMailSetting key={`${activeCompanyId}:${userId}:${company.id}`}
            userId={userId} activeCompanyId={activeCompanyId} company={company} disabled={disabled} />
        ))}
      </ul>
    </section>
  );
}

function CompanyMailSetting({
  userId, activeCompanyId, company, disabled,
}: {
  userId: number;
  activeCompanyId: string;
  company: MailCompany;
  disabled: boolean;
}) {
  const [settings, setSettings] = useState<IncomingMailAdminSettings>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [denied, setDenied] = useState(false);
  const [pending, setPending] = useState(false);
  const lifetime = useRef<AbortController | null>(null);
  const descriptionId = useId();
  const box = settings?.mailboxes[0];

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    void requestIncomingMailSettings(userId, activeCompanyId, company.id, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setSettings(result);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (failure instanceof ApiRequestError && failure.status === 403) setDenied(true);
        else setError('Не удалось загрузить настройку обработки писем.');
      });
    return () => controller.abort();
  }, [activeCompanyId, company.id, revision, userId]);

  async function configure(enabled: boolean) {
    const signal = lifetime.current?.signal;
    if (!box || disabled || pending || !signal || signal.aborted) return;
    setPending(true);
    setError('');
    try {
      const saved = await requestIncomingMailSettings(userId, activeCompanyId, company.id, signal, {
        enabled, mailboxIds: enabled ? [box.id] : [],
      });
      if (!signal.aborted) setSettings(saved);
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure instanceof ApiRequestError ? failure.message : incomingMailAdminError);
        if (failure instanceof ApiRequestError && [401, 403, 409].includes(failure.status)) setSettings(undefined);
      }
    } finally {
      if (!signal.aborted) setPending(false);
    }
  }

  if (denied) return null;

  const status = pending ? 'Сохраняем…' : box?.status === 'paused' ? 'Проверка приостановлена'
    : settings ? box ? settings.enabled ? 'Включена' : 'Выключена' : 'Ящик не подключён'
      : error ? '' : 'Загружаем настройку…';

  return (
    <li className="py-2" aria-busy={pending}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">{company.name}</p>
          {box && <p className="break-all text-sm text-[var(--text-secondary)]">{box.address}</p>}
        </div>
        <div className="flex items-center gap-3">
          <output id={descriptionId} className="text-sm text-[var(--text-secondary)]">{status}</output>
          {settings && (
            <div className="flex min-h-11 min-w-11 items-center justify-center">
              <Switch
                className="after:-inset-y-3.5"
                aria-label={`Обработка входящих писем · ${company.name}`}
                aria-describedby={descriptionId}
                checked={settings.enabled}
                disabled={!box || pending || disabled}
                onCheckedChange={(enabled) => void configure(enabled)}
              />
            </div>
          )}
        </div>
      </div>
      {box?.status === 'paused' && (
        <button type="button" className="app-action-button app-action-button--secondary mt-1 min-h-11"
          disabled={pending || disabled} onClick={() => void configure(true)}>
          Возобновить обработку
        </button>
      )}
      {error && (
        <div className="mt-1 flex flex-wrap items-center gap-x-3">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          {!settings && (
            <button type="button" className="app-action-button app-action-button--secondary min-h-11"
              onClick={() => { setError(''); setRevision((value) => value + 1); }}>
              Обновить
            </button>
          )}
        </div>
      )}
    </li>
  );
}
