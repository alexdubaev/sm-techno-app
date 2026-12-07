'use client';

import { useState } from 'react';
import Link from 'next/link';

import { Button } from '@/components/ui/button';
import { incomingMailApi, isPilotAccessDenied, pilotErrorMessage, type PilotSettings } from '@/lib/incoming-mail-api';
import { withCompanyContext } from '@/lib/company-context';
import { usePilotMutation, usePilotRead, usePilotScope } from './incoming-mail-data';

const mailboxStatus = {
  active: 'Проверяется',
  paused: 'Проверка приостановлена',
  disabled: 'Выключен',
};

export function IncomingMailPilotSettings() {
  const scope = usePilotScope();
  return scope
    ? <CompanyPilotSettings key={scope.key} companyId={scope.companyId} />
    : <output>Настройки почтового пилота недоступны.</output>;
}

function CompanyPilotSettings({ companyId }: { companyId: string }) {
  const { data, error, accessDenied, refresh } = usePilotRead(companyId, incomingMailApi.settings);
  if (accessDenied) return <output>Настройки почтового пилота недоступны.</output>;
  if (error) return (
    <div className="grid justify-items-start gap-2">
      <p role="alert">{error}</p>
      <Button type="button" variant="outline" onClick={refresh}>Повторить</Button>
    </div>
  );
  if (!data) return <output>Загружаем настройки…</output>;
  return <PilotSettingsForm companyId={companyId} initial={data} />;
}

function selectedIds(settings: PilotSettings) {
  return settings.mailboxes.filter((item) => item.selected).map((item) => item.id);
}

function PilotSettingsForm({ companyId, initial }: { companyId: string; initial: PilotSettings }) {
  const [settings, setSettings] = useState(initial);
  const [selection, setSelection] = useState(() => selectedIds(initial));
  const [error, setError] = useState<string>();
  const [accessDenied, setAccessDenied] = useState(false);
  const { mutate, mutating } = usePilotMutation(companyId);
  const saved = selectedIds(settings);
  const changed = selection.length !== saved.length || selection.some((id) => !saved.includes(id));

  function choose(id: string, checked: boolean) {
    setSelection((ids) => checked ? [...ids, id] : ids.filter((item) => item !== id));
  }

  function configure(enabled: boolean, mailboxIds: string[]) {
    setError(undefined);
    void mutate(
      (signal) => incomingMailApi.configure(companyId, enabled, mailboxIds, signal),
      (value) => {
        setSettings(value);
        setSelection(selectedIds(value));
      },
      (failure) => {
        if (isPilotAccessDenied(failure)) setAccessDenied(true);
        else setError(pilotErrorMessage(failure));
      },
    );
  }

  if (accessDenied) return <output>Настройки почтового пилота недоступны.</output>;

  return (
    <section className="grid gap-4 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-4 text-[var(--text-primary)] sm:p-5" aria-busy={mutating}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">Обработка новых писем</h2>
        <Button
          type="button"
          role="switch"
          aria-label="Обработка новых писем"
          aria-checked={settings.enabled}
          variant={settings.enabled ? 'default' : 'outline'}
          className="min-h-11"
          disabled={mutating || (!settings.enabled && !selection.length)}
          onClick={() => configure(!settings.enabled, settings.enabled ? saved : selection)}
        >
          {settings.enabled ? 'Включена' : 'Выключена'}
        </Button>
      </div>
      <p className="text-sm text-[var(--text-secondary)]">
        После включения CRM проверяет новые письма только в выбранных ящиках. Переключатель останавливает проверку и сохраняет черновики.
      </p>
      {settings.mailboxes.length ? (
        <fieldset className="grid gap-2" disabled={mutating}>
          <legend className="mb-1 text-sm font-medium">Подключённые ящики</legend>
          {settings.mailboxes.map((item) => (
            <label key={item.id} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-[var(--border-color)] px-3 py-2">
              <input type="checkbox" checked={selection.includes(item.id)} onChange={(event) => choose(item.id, event.currentTarget.checked)} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="break-all text-sm font-medium">{item.address}</span>
                <span className="text-xs text-[var(--text-secondary)]">{item.companyName}</span>
              </span>
              <span className="shrink-0 text-xs text-[var(--text-secondary)]">{mailboxStatus[item.status]}</span>
            </label>
          ))}
        </fieldset>
      ) : <p className="text-sm">Подключите ящик в <Link className="underline" href={withCompanyContext('/settings/mail', companyId)}>настройках почты</Link>.</p>}
      {settings.enabled && changed ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="outline" disabled={!selection.length || mutating} onClick={() => configure(true, selection)}>
            Сохранить выбор ящиков
          </Button>
          {!selection.length ? <span className="text-sm">Чтобы остановить обработку, выключите её переключателем.</span> : null}
        </div>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Link className="justify-self-start text-sm underline" href={withCompanyContext('/requests/incoming-mail', companyId)}>Открыть черновики</Link>
    </section>
  );
}
