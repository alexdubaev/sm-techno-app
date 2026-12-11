'use client';

import { useEffect, useRef, useState, type SubmitEvent } from 'react';
import { callOutcomes, pipelineRequest } from '@/lib/crm-pipeline-api';
import { moscowInputToUtc, utcToMoscowInput } from '@/components/crm/mobile/mobile-crm-utils';
import { REMINDER_PRESETS, reminderPresetDueAt, type ReminderPresetKey } from '@/components/crm/reminder-presets';

export const pipelineInput = 'w-full min-w-0 min-h-11 rounded-lg border border-[var(--border-color)] bg-[var(--card-bg)] px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2';
export const pipelineButton = 'min-h-11 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50';
const chip = 'min-h-11 rounded-lg border px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50';
const chipOn = 'border-[var(--brand-dark)] bg-[var(--brand-yellow)] text-[var(--brand-dark)]';
const chipOff = 'border-[var(--border-color)] bg-[var(--card-bg)]';

type Draft = {
  outcome: string;
  comment: string;
  reason: string;
  due: string;
  preset: ReminderPresetKey | 'custom' | '';
  promised: boolean;
};
const emptyDraft: Draft = { outcome: '', comment: '', reason: '', due: '', preset: '', promised: false };

const draftKey = (companyId: string, clientId: number) => `crm-call-draft:${companyId}:${clientId}`;

function readDraft(companyId: string, clientId: number): Draft {
  try {
    const raw = window.sessionStorage.getItem(draftKey(companyId, clientId));
    return raw ? { ...emptyDraft, ...(JSON.parse(raw) as Partial<Draft>) } : emptyDraft;
  } catch {
    return emptyDraft;
  }
}

const isEmptyDraft = (draft: Draft) => !draft.outcome && !draft.comment.trim() && !draft.reason.trim() && !draft.due && !draft.promised;

export function CallResultForm({ companyId, clientId, onSaved, next, onDirtyChange }: {
  companyId: string;
  clientId: number;
  onSaved: () => void;
  /** «Сохранить и следующий»: после сохранения вызывается onNext. Без этого свойства кнопки нет. */
  next?: { label: string; onNext: () => void };
  /** Сообщает контейнеру, есть ли несохранённый итог (контейнер спрашивает подтверждение при закрытии). */
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => readDraft(companyId, clientId));
  const { outcome, comment, reason, due, preset, promised } = draft;
  const patch = (values: Partial<Draft>) => setDraft((current) => ({ ...current, ...values }));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const intent = useRef<'save' | 'next'>('save');
  const dirtyCallback = useRef(onDirtyChange);
  useEffect(() => {
    dirtyCallback.current = onDirtyChange;
  });
  useEffect(() => {
    try {
      if (isEmptyDraft(draft)) window.sessionStorage.removeItem(draftKey(companyId, clientId));
      else window.sessionStorage.setItem(draftKey(companyId, clientId), JSON.stringify(draft));
    } catch {
      // Черновик нужен только для удобства.
    }
    dirtyCallback.current?.(!isEmptyDraft(draft));
  }, [clientId, companyId, draft]);
  const choosePreset = (key: ReminderPresetKey) => {
    if (preset === key) patch({ preset: '', due: '' });
    else patch({ preset: key, due: utcToMoscowInput(reminderPresetDueAt(key, new Date())) });
  };
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !outcome) return;
    const goNext = intent.current === 'next' && next;
    setSaving(true);
    setError('');
    try {
      await pipelineRequest(companyId, `/api/crm/clients/${clientId}/calls`, {
        method: 'POST',
        body: JSON.stringify({
          outcome,
          comment,
          reason: outcome === 'refused' ? reason : '',
          followUpAt: due ? moscowInputToUtc(due) : null,
          promisedOffer: promised && outcome === 'reached',
        }),
      });
      window.sessionStorage.removeItem(draftKey(companyId, clientId));
      dirtyCallback.current?.(false);
      setDraft(emptyDraft);
      onSaved();
      if (goNext) next.onNext();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить результат звонка.');
    } finally {
      intent.current = 'save';
      setSaving(false);
    }
  };
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-3 text-sm" aria-busy={saving}>
      <fieldset className="grid min-w-0 gap-1">
        <legend className="mb-1">Исход звонка</legend>
        <div className="flex flex-wrap gap-2">
          {Object.entries(callOutcomes).map(([value, name], index) => (
            <button key={value} type="button" data-call-focus={index === 0 ? '' : undefined} aria-pressed={outcome === value} onClick={() => patch({ outcome: value })} className={`${chip} ${outcome === value ? chipOn : chipOff}`}>{name}</button>
          ))}
        </div>
      </fieldset>
      {outcome === 'refused' && <label className="grid gap-1">
        Причина отказа
        <input required maxLength={500} value={reason} onChange={(event) => patch({ reason: event.target.value })} className={pipelineInput} />
      </label>}
      <label className="grid gap-1">
        Комментарий
        <textarea required={outcome === 'reached'} rows={3} maxLength={4000} value={comment} onChange={(event) => patch({ comment: event.target.value })} className={pipelineInput} />
      </label>
      <fieldset className="grid min-w-0 gap-1">
        <legend className="mb-1">Перезвонить (МСК)</legend>
        <div className="flex flex-wrap gap-2">
          {REMINDER_PRESETS.map(({ key, label }) => (
            <button key={key} type="button" aria-pressed={preset === key} onClick={() => choosePreset(key)} className={`${chip} ${preset === key ? chipOn : chipOff}`}>{label}</button>
          ))}
          <button type="button" aria-pressed={preset === 'custom'} onClick={() => patch(preset === 'custom' ? { preset: '', due: '' } : { preset: 'custom' })} className={`${chip} ${preset === 'custom' ? chipOn : chipOff}`}>Своё время</button>
        </div>
        {preset === 'custom' && <input aria-label="Дата и время перезвона (МСК)" type="datetime-local" value={due} onChange={(event) => patch({ due: event.target.value })} className={pipelineInput} />}
        {preset && preset !== 'custom' && due && <p className="text-xs text-[var(--text-secondary)]">Перезвон: {due.replace('T', ' ')} МСК</p>}
      </fieldset>
      {outcome === 'reached' && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={promised} onChange={(event) => patch({ promised: event.target.checked })} />
        Обещали отправить КП
      </label>}
      {error && <p role="alert" className="break-words">{error}</p>}
      <div className="grid gap-2">
        {next && <button data-app-action="primary" type="submit" onClick={() => { intent.current = 'next'; }} className={`app-action-button ${pipelineButton}`} disabled={saving || !outcome}>
          {saving ? 'Сохраняем…' : next.label}
        </button>}
        <button data-app-action={next ? 'secondary' : 'primary'} type="submit" onClick={() => { intent.current = 'save'; }} className={`${next ? '' : 'app-action-button '}${pipelineButton}`} disabled={saving || !outcome}>
          {saving ? 'Сохраняем…' : 'Сохранить результат'}
        </button>
      </div>
    </form>
  );
}
