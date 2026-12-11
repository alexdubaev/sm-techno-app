import { useState } from 'react';
import { callOutcomes } from '@/lib/crm-pipeline-api';
import { getNearestActiveReminderByClient } from '@/components/crm/mobile/mobile-crm-utils';
import type { CrmEvent, CrmReminder, CrmWorkspaceClient } from '@/lib/types';

const dateTime = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});
const outcomeLabels = new Set<string>(Object.values(callOutcomes));

function outcomeLabel(event: CrmEvent, client: Pick<CrmWorkspaceClient, 'lastContactAt' | 'lastContactOutcome'>, isLatest: boolean) {
  const byKey = isLatest && client.lastContactOutcome ? callOutcomes[client.lastContactOutcome as keyof typeof callOutcomes] : undefined;
  if (byKey) return byKey;
  // Итог звонка начинается с подписи исхода: «Дозвонился · комментарий».
  const first = event.body.split(' · ')[0]?.trim() ?? '';
  return outcomeLabels.has(first) ? first : '';
}

/** Две строки шапки карточки перед звонком: когда звонили в последний раз и когда перезвонить. */
export function MobileCallContext({ client, events, reminders, now }: {
  client: Pick<CrmWorkspaceClient, 'id' | 'lastContactAt' | 'lastContactOutcome'>;
  events: CrmEvent[];
  reminders: CrmReminder[];
  now?: number;
}) {
  const [mountedAt] = useState(() => Date.now());
  const currentTime = now ?? mountedAt;
  const lastCall = events
    .filter((event) => event.kind === 'call' && Number.isFinite(Date.parse(event.createdAt)))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id - left.id)[0];
  const nearest = getNearestActiveReminderByClient(reminders).get(client.id);
  const dueTime = nearest ? Date.parse(nearest.dueAt) : Number.NaN;
  const outcome = lastCall ? outcomeLabel(lastCall, client, true) : '';
  return (
    <dl className="mt-1 grid gap-0.5 text-xs">
      <div className="flex gap-1">
        <dt className="text-[var(--text-secondary)]">Последний звонок:</dt>
        <dd className="min-w-0 font-medium">
          {lastCall ? [dateTime.format(new Date(lastCall.createdAt)), outcome].filter(Boolean).join(' · ') : 'не было'}
        </dd>
      </div>
      <div className="flex gap-1">
        <dt className="text-[var(--text-secondary)]">Перезвонить:</dt>
        <dd className={`min-w-0 font-medium ${dueTime < currentTime ? 'text-red-700' : ''}`}>
          {nearest && Number.isFinite(dueTime) ? `${dateTime.format(new Date(dueTime))} МСК${dueTime < currentTime ? ' · просрочено' : ''}` : 'не назначено'}
        </dd>
      </div>
    </dl>
  );
}

/** «Последний контакт» для списка клиентов: дата и исход звонка; пустая строка, если звонков не было. */
export function formatLastContact(client: Pick<CrmWorkspaceClient, 'lastContactAt' | 'lastContactOutcome'>): string {
  const at = client.lastContactAt ? Date.parse(client.lastContactAt) : Number.NaN;
  if (!Number.isFinite(at)) return '';
  const outcome = client.lastContactOutcome ? callOutcomes[client.lastContactOutcome as keyof typeof callOutcomes] : undefined;
  return [dateTime.format(new Date(at)), outcome].filter(Boolean).join(' · ');
}
