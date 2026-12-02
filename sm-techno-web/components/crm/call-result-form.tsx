'use client';

import { useState, type SubmitEvent } from 'react';
import { callOutcomes, pipelineRequest } from '@/lib/crm-pipeline-api';
import { moscowInputToUtc } from '@/components/crm/mobile/mobile-crm-utils';

export const pipelineInput = 'w-full min-w-0 min-h-11 rounded-lg border border-[var(--border-color)] bg-[var(--card-bg)] px-3 py-2 text-base focus-visible:outline-2 focus-visible:outline-offset-2';
export const pipelineButton = 'min-h-11 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50';

export function CallResultForm({ companyId, clientId, onSaved }: {
  companyId: string;
  clientId: number;
  onSaved: () => void;
}) {
  const [outcome, setOutcome] = useState('');
  const [comment, setComment] = useState('');
  const [reason, setReason] = useState('');
  const [due, setDue] = useState('');
  const [promised, setPromised] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || !outcome) return;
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
      setOutcome('');
      setComment('');
      setReason('');
      setDue('');
      setPromised(false);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить результат звонка.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <form onSubmit={submit} className="grid min-w-0 gap-3 text-sm" aria-busy={saving}>
      <label className="grid gap-1">
        Исход звонка
        <select required value={outcome} onChange={(event) => setOutcome(event.target.value)} className={pipelineInput}>
          <option value="">Выберите исход</option>
          {Object.entries(callOutcomes).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
        </select>
      </label>
      {outcome === 'refused' && <label className="grid gap-1">
        Причина отказа
        <input required maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} className={pipelineInput} />
      </label>}
      <label className="grid gap-1">
        Комментарий
        <textarea required={outcome === 'reached'} rows={3} maxLength={4000} value={comment} onChange={(event) => setComment(event.target.value)} className={pipelineInput} />
      </label>
      <label className="grid min-w-0 gap-1">
        Перезвон (МСК)
        <input type="datetime-local" value={due} onChange={(event) => setDue(event.target.value)} className={pipelineInput} />
      </label>
      {outcome === 'reached' && <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={promised} onChange={(event) => setPromised(event.target.checked)} />
        Обещали отправить КП
      </label>}
      {error && <p role="alert" className="break-words">{error}</p>}
      <button data-app-action="primary" type="submit" className={`app-action-button ${pipelineButton}`} disabled={saving || !outcome}>
        {saving ? 'Сохраняем…' : 'Сохранить результат'}
      </button>
    </form>
  );
}
