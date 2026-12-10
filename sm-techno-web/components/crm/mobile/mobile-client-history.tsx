'use client';

import { useCallback, useRef, type SubmitEvent } from 'react';
import type { DetailController } from '@/components/crm/use-crm-client-detail';
import { CallResultForm } from '@/components/crm/call-result-form';
import {
  MobileSheet,
  MobileSubmit,
  mobileButton,
  mobileInput,
  mobilePanel,
} from '@/components/crm/mobile/mobile-sheets';

const eventLabels: Record<string, string> = {
  call: 'Звонок',
};
const dateFormat = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  dateStyle: 'medium',
  timeStyle: 'short',
});

export function MobileClientHistory({
  controller,
  onAddEvent,
}: {
  controller: DetailController;
  onAddEvent: () => void;
}) {
  const { events, canEditWorkspace, isSaving, isLoading } = controller;
  const sorted = [...events].sort(
    (left, right) =>
      Date.parse(right.createdAt) - Date.parse(left.createdAt) ||
      right.id - left.id,
  );
  return (
    <section className={mobilePanel}>
      <h2 className="text-base font-bold">История звонков</h2>
      {canEditWorkspace ? (
        <button data-app-action="secondary"
          type="button"
          onClick={onAddEvent}
          disabled={isLoading || isSaving !== null}
          className={`${mobileButton} mt-3 w-full`}
        >
          + Результат звонка
        </button>
      ) : null}
      {sorted.length ? (
        <ol className="mt-5 space-y-5 border-l-2 border-[#DCE4EE] pl-4">
          {sorted.map((event) => (
            <li key={event.id} className="relative">
              <span
                aria-hidden="true"
                className="absolute -left-[23px] top-1 size-3 rounded-full border-2 border-white bg-[#64748B]"
              />
              <p className="text-sm font-semibold">
                {eventLabels[event.kind] || event.kind}
              </p>
              <time
                dateTime={event.createdAt}
                className="mt-1 block text-xs text-[var(--text-secondary)]"
              >
                {Number.isFinite(Date.parse(event.createdAt))
                  ? `${dateFormat.format(new Date(event.createdAt))} · МСК`
                  : 'Дата не указана'}
                {event.authorName ? ` · ${event.authorName}` : ''}
              </time>
              <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-6 [overflow-wrap:anywhere]">
                {event.body}
              </p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="mt-4 text-sm text-[var(--text-secondary)]">
          История пока пуста. Здесь появятся сохранённые результаты звонков.
        </p>
      )}
    </section>
  );
}

export type CallResultNext = { label: string; onNext: () => void };

export const unsavedCallMessage = 'Итог звонка не сохранён. Закрыть форму? Черновик останется на этом устройстве.';

export function MobileEventSheet({
  controller,
  onClose,
  companyId,
  next,
}: {
  controller: DetailController;
  onClose: () => void;
  companyId?: string;
  next?: CallResultNext;
}) {
  const { eventForm, setEventForm, isSaving, error, saveEvent } = controller;
  const dirty = useRef(false);
  const goNext = useRef(false);
  // Курсор в поле сразу при открытии листа: ссылка с постоянным адресом срабатывает один раз.
  const focusOnMount = useCallback((node: HTMLTextAreaElement | null) => node?.focus(), []);
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    const wantsNext = goNext.current;
    goNext.current = false;
    if (await saveEvent(event)) {
      onClose();
      if (wantsNext) next?.onNext();
    }
  };
  const guardedClose = () => {
    if (dirty.current && !window.confirm(unsavedCallMessage)) return;
    onClose();
  };
  return (
    <MobileSheet
      title="Результат звонка"
      description="Зафиксируйте итог звонка."
      error={error}
      busy={isSaving !== null}
      onClose={guardedClose}
    >
      {companyId ? <CallResultForm companyId={companyId} clientId={controller.currentClient.id} next={next}
        onDirtyChange={(value) => { dirty.current = value; }}
        onSaved={() => {
          controller.refreshCallHistory();
          onClose();
        }} /> : <form onSubmit={submit} className="grid gap-4">
        <label className="grid gap-1.5 text-sm font-medium">
          <span>Описание</span>
          <textarea
            required
            rows={5}
            ref={focusOnMount}
            placeholder="Что обсудили и о чём договорились?"
            data-call-focus=""
            value={eventForm.body}
            onChange={(event) => {
              dirty.current = event.target.value.trim().length > 0;
              setEventForm((form) => ({ ...form, body: event.target.value }));
            }}
            className={mobileInput}
          />
        </label>
        <MobileSubmit
          busy={isSaving !== null}
          disabled={!eventForm.body.trim()}
        >
          Сохранить результат
        </MobileSubmit>
        {next ? <button data-app-action="secondary" type="submit" onClick={() => { goNext.current = true; }}
          disabled={isSaving !== null || !eventForm.body.trim()} className={`${mobileButton} w-full`}>
          {next.label}
        </button> : null}
      </form>}
    </MobileSheet>
  );
}
