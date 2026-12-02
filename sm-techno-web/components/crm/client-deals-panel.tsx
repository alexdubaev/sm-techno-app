'use client';

import Link from 'next/link';
import { useEffect, useState, type SubmitEvent } from 'react';
import { dealStages, moneyFromKopecks, pipelineRequest, type Deal, type Deals, type DealStage } from '@/lib/crm-pipeline-api';
import { withCompanyContext } from '@/lib/company-context';
import { pipelineButton, pipelineInput } from './call-result-form';

type Props = { companyId: string; clientId: number; editable: boolean };
type Result = { data: Deals } | { error: string };

export function ClientDealsPanel(props: Props) {
  const { companyId, clientId, editable } = props;
  const [request, setRequest] = useState(0);
  const [result, setResult] = useState<{ request: number; value: Result }>();
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const path = `/api/crm/clients/${clientId}/deals`;
  useEffect(() => {
    const control = new AbortController();
    void pipelineRequest<Deals>(companyId, path, { signal: control.signal }).then(
      (data) => { if (!control.signal.aborted) setResult({ request, value: { data } }); },
      (error: Error) => { if (!control.signal.aborted) setResult({ request, value: { error: error.message } }); },
    );
    return () => control.abort();
  }, [companyId, path, request]);
  const refresh = () => setRequest((value) => value + 1);
  const response = result?.request === request ? result.value : undefined;
  const data = response && 'data' in response ? response.data : null;
  const deal = data?.items.find((item) => item.id === editing);
  return (
    <details className="app-surface mt-3 min-w-0 rounded-xl border border-[var(--border-color)] p-3">
      <summary className="cursor-pointer rounded-sm py-2 font-semibold focus-visible:outline-2">Сделки клиента{data ? ` · ${data.items.length}` : ''}</summary>
      <div className="grid gap-3 pt-2 text-sm [overflow-wrap:anywhere]">
        {!response && <output>Загружаем сделки…</output>}
        {response && 'error' in response && <p role="alert">{response.error} <button type="button" className={pipelineButton} onClick={refresh}>Повторить</button></p>}
        {data && <>
          {data.items.length === 0 && <p>Сделок пока нет.</p>}
          {editable && <button className={`${pipelineButton} justify-self-start`} type="button" onClick={() => setEditing(editing === 'new' ? null : 'new')} aria-expanded={editing === 'new'}>Новая сделка</button>}
          {editing === 'new' && <DealEditor key="new" companyId={companyId} path={path} data={data} onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
          {data.items.map((item) => (
            <article key={item.id} className="grid min-w-0 gap-2 rounded-lg border border-[var(--border-color)] p-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="font-semibold">{item.title}</h3>
                <span>{moneyFromKopecks(item.amount)}</span>
              </div>
              <p>{dealStages[item.stage]}</p>
              {item.offerId && <Link className="underline" href={withCompanyContext(`/commercial-offers/${item.offerId}`, companyId)}>Открыть КП</Link>}
              {item.invoiceNumber && <p>Счёт № {item.invoiceNumber}</p>}
              {deal?.id === item.id && <DealEditor key={item.id} deal={item} companyId={companyId} path={path} data={data}
                onCancel={() => setEditing(null)} onSaved={() => { setEditing(null); refresh(); }} />}
              {editable && deal?.id !== item.id && <button type="button" className={`${pipelineButton} justify-self-start`} onClick={() => setEditing(item.id)}>Изменить сделку</button>}
            </article>
          ))}
          <div className="grid gap-2">
            <h3 className="font-semibold">Банковские поступления</h3>
            {data.payments.length ? <ul className="grid gap-1">{data.payments.map((entry) => (
              <li key={entry.id}>{entry.date} · {moneyFromKopecks(entry.amount)} · {data.items.find((item) => item.id === entry.dealId)?.title || 'Без связи со сделкой'}</li>
            ))}</ul> : <p>Поступлений по клиенту пока нет.</p>}
          </div>
        </>}
      </div>
    </details>
  );
}

function DealEditor({ deal, path, companyId, data, onSaved, onCancel }: {
  deal?: Deal; path: string; companyId: string; data: Deals; onSaved: () => void; onCancel: () => void;
}) {
  const [stage, setStage] = useState<DealStage>(deal?.stage ?? 'contacted');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving) return;
    const form = new FormData(event.currentTarget);
    setSaving(true);
    setError('');
    try {
      await pipelineRequest(companyId, deal ? `${path}/${deal.id}` : path, {
        method: deal ? 'PUT' : 'POST',
        body: JSON.stringify({
          stage,
          title: form.get('title'),
          amount: Math.round(Number(form.get('amount')) * 100),
          offerId: Number(form.get('offer')) || null,
          invoiceAssetId: Number(form.get('invoice')) || null,
          invoiceNumber: form.get('invoiceNumber'),
          reason: form.get('reason') ?? '',
          comment: form.get('comment'),
          expectedVersion: deal?.version,
        }),
      });
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Не удалось сохранить сделку.');
    } finally {
      setSaving(false);
    }
  };
  return (
    <form className="grid min-w-0 gap-3 rounded-lg border border-[var(--border-color)] p-3" onSubmit={submit} aria-busy={saving}>
      <label className="grid gap-1">Название<input className={pipelineInput} name="title" required maxLength={250} defaultValue={deal?.title} /></label>
      <label className="grid gap-1">Сумма, ₽<input className={pipelineInput} name="amount" type="number" step="0.01" min="0" max="100000000000" defaultValue={deal ? deal.amount / 100 : ''} /></label>
      <label className="grid gap-1">Этап<select className={pipelineInput} value={stage} onChange={(event) => setStage(event.target.value as DealStage)}>
        {Object.entries(dealStages).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select></label>
      <label className="grid gap-1">Коммерческое предложение<select className={pipelineInput} name="offer" defaultValue={deal?.offerId ?? ''}>
        <option value="">Не выбрано</option>
        {data.offers.map(({ id, number }) => <option value={id} key={id}>{number}</option>)}
      </select></label>
      {data.invoices.length > 0 && <label className="grid gap-1">Файл счёта<select className={pipelineInput} name="invoice" defaultValue={deal?.invoiceAssetId ?? ''}>
        <option value="">Не выбран</option>
        {data.invoices.map(({ id, name }) => <option value={id} key={id}>{name}</option>)}
      </select></label>}
      <label className="grid gap-1">Номер счёта<input className={pipelineInput} name="invoiceNumber" maxLength={100} defaultValue={deal?.invoiceNumber} /></label>
      {stage === 'lost' && <label className="grid gap-1">Причина отказа<input className={pipelineInput} name="reason" maxLength={500} required={deal?.stage !== 'lost'} /></label>}
      <label className="grid gap-1">Комментарий<textarea className={pipelineInput} name="comment" rows={2} maxLength={4000} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button data-app-action="primary" type="submit" className={`app-action-button ${pipelineButton}`} disabled={saving}>{saving ? 'Сохраняем…' : 'Сохранить сделку'}</button>
        <button type="button" className={pipelineButton} onClick={onCancel} disabled={saving}>Отмена</button>
      </div>
    </form>
  );
}
