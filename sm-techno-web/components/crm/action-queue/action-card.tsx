'use client';

import { CircleX, Download } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { useAuth } from '@/components/auth-provider';
import {
  AcceptOfferSheet, CallbackSheet, CloseOfferSheet, CompleteCallbackSheet, MarkSentSheet, type NextStep,
} from '@/components/crm/action-queue/offer-action-sheets';
import { BUCKET_LABELS, callbackDueView, sinceLabel } from '@/components/offers/offer-status';
import { requestErrorMessage, requestUi } from '@/components/requests/request-api';
import type { DueView } from '@/components/requests/request-status';
import { DueBadge } from '@/components/requests/request-status-chip';
import { downloadCommercialOfferFile } from '@/lib/api';
import { withCompanyNavigation } from '@/lib/company-context';
import type { ActionItem, OfferCallback } from '@/lib/types';

// `nextCallback` — новый перезвон после «Выполнено» (не перенос выполненного).
type SheetName = 'mark' | 'callback' | 'nextCallback' | 'complete' | 'accept' | 'close';

// На телефоне широкое только основное действие; вторичные — компактные, с касанием не меньше 44 px.
const primary = `${requestUi.primary} min-w-0 flex-1 sm:flex-none`;
const compact = `${requestUi.button} inline-flex min-w-11 shrink-0 items-center justify-center gap-1.5`;

export function recordHref(item: ActionItem, companyId: string) {
  // `from=crm` ведёт обратно в очередь: в КП появляется «К очереди», а возврат к заявке сохраняет метку.
  const path = item.offer ? `/commercial-offers/${item.offer.id}?from=crm` : `/requests?request=${item.request?.id}&from=crm`;
  return withCompanyNavigation(path, companyId);
}

function dueView(item: ActionItem): DueView {
  if (item.bucket !== 'contact_due') return null;
  return callbackDueView({ dueAt: item.due_at, overdue: item.overdue, urgent: item.urgent });
}

/** Карточка очереди: что делать, по какой записи, кто отвечает и к какому сроку, плюс одно основное действие. */
export function ActionCard({ item, companyId, onDone, compact: compactCard = false }: {
  item: ActionItem;
  companyId: string;
  onDone: () => void;
  compact?: boolean;
}) {
  const { company, user, isObserver } = useAuth();
  const [sheet, setSheet] = useState<SheetName | null>(null);
  // Перезвон, который завершают: после «Выполнено» очередь перезагружается и активного перезвона уже нет,
  // а шторка со следующими шагами должна остаться открытой.
  const [completing, setCompleting] = useState<OfferCallback | null>(null);
  const [error, setError] = useState('');
  const { offer, request, callback } = item;
  // Исполнитель перезвона, назначенный администратором, переносит и завершает его, даже если КП писал не он.
  const ownCallback = Boolean(callback && !isObserver && user?.id === callback.assigneeId);
  const canAct = item.can_write || (ownCallback && item.primary_action === 'callback');
  const chooseAssignee = company?.role === 'admin';
  const numbers = [request ? `Заявка ${request.number}` : '', offer ? `КП ${offer.number}` : ''].filter(Boolean).join(' · ');
  const since = sinceLabel(item.bucket, item.since);
  const close = () => setSheet(null);
  const done = () => { setError(''); onDone(); };
  const next = (step: NextStep) => setSheet(step === 'callback' ? 'nextCallback' : step === 'accept' ? 'accept' : 'close');

  async function download() {
    if (!offer) return;
    setError('');
    try {
      await downloadCommercialOfferFile(offer.id, 'output');
    } catch (failure) {
      setError(requestErrorMessage(failure));
    }
  }

  function action() {
    switch (item.primary_action) {
      case 'create_offer':
        return request
          ? <Link className={primary} href={withCompanyNavigation(`/commercial-offers/new?request=${request.id}`, companyId)}>Создать КП</Link>
          : null;
      case 'mark_sent':
        return <>
          <button type="button" className={primary} onClick={() => setSheet('mark')}>Отметить отправку</button>
          <button type="button" className={compact} onClick={() => void download()}>
            <Download className="size-4 shrink-0" aria-hidden="true" /><span className="max-sm:sr-only">Скачать Excel</span>
          </button>
        </>;
      case 'schedule_callback':
        return <button type="button" className={primary} onClick={() => setSheet('callback')}>Назначить перезвон</button>;
      case 'callback':
        // Срок сегодня или прошёл: «Перезвон» с результатом. Срок позже: только перенос.
        return item.urgent && callback
          ? <button type="button" className={primary} onClick={() => { setCompleting(callback); setSheet('complete'); }}>Перезвон</button>
          : <button type="button" className={primary} onClick={() => setSheet('callback')}>Перенести перезвон</button>;
      case 'check_invoice':
        return offer
          ? <Link className={primary} href={withCompanyNavigation(`/commercial-offers/${offer.id}?check=1&from=crm`, companyId)}>Проверить перед счётом</Link>
          : null;
    }
  }

  // Закрыть можно черновик, отправленное и согласованное КП (причина потери записывается при закрытии).
  const canClose = item.can_write && offer && item.bucket !== 'answer_no_offer';
  // «Клиент согласился» — из группы «пора связаться»; в группе «согласился» согласие уже записано.
  const canAccept = item.can_write && offer && item.bucket === 'contact_due';

  return <article className={`crm-panel crm-card grid min-w-0 gap-2 ${compactCard ? 'p-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center' : 'p-3'}`} aria-label={`${BUCKET_LABELS[item.bucket]}: ${numbers}`}
    data-bucket={item.bucket} data-overdue={item.overdue || undefined}>
    <Link href={recordHref(item, companyId)} className="grid min-w-0 gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        <span className="crm-badge crm-badge--neutral inline-flex min-h-6 items-center rounded-full px-2 py-0.5 text-xs font-semibold">
          {BUCKET_LABELS[item.bucket]}
        </span>
        <DueBadge view={dueView(item)} />
      </span>
      <strong className="min-w-0 break-words text-sm">{numbers}</strong>
      <span className="min-w-0 break-words text-sm">{item.client.name || 'Клиент не указан'}</span>
      <span className={`min-w-0 break-words text-xs text-[var(--text-secondary)] ${compactCard ? 'max-sm:hidden' : ''}`}>
        Отвечает: {item.responsible.name || 'не назначен'}{since ? ` · ${since}` : ''}
      </span>
    </Link>
    {error && <p role="alert" className="text-sm font-medium text-[var(--crm-overdue-text)]">{error}</p>}
    {canAct && <div data-action-row className={`flex flex-wrap items-stretch gap-2 ${compactCard ? 'sm:justify-end' : ''}`}>
      {action()}
      {canAccept && <button type="button" className={compact} onClick={() => setSheet('accept')}>Клиент согласился</button>}
      {canClose && <button type="button" className={compact} onClick={() => setSheet('close')}>
        <CircleX className="size-4 shrink-0" aria-hidden="true" /><span className="max-sm:sr-only">Закрыть КП</span>
      </button>}
    </div>}
    {offer && sheet === 'mark' && <MarkSentSheet open onClose={close} offerId={offer.id} offerNumber={offer.number}
      companyId={companyId} onDone={done} />}
    {offer && sheet === 'callback' && <CallbackSheet open onClose={close} offerId={offer.id} offerNumber={offer.number}
      companyId={companyId} current={callback} chooseAssignee={chooseAssignee} onDone={done} />}
    {offer && sheet === 'nextCallback' && <CallbackSheet open onClose={close} offerId={offer.id} offerNumber={offer.number}
      companyId={companyId} current={null} chooseAssignee={chooseAssignee} onDone={done} />}
    {offer && completing && sheet === 'complete' && <CompleteCallbackSheet open onClose={close} offerId={offer.id}
      offerNumber={offer.number} companyId={companyId} callback={completing} onDone={done} onNext={next}
      onReschedule={() => setSheet('callback')} />}
    {offer && sheet === 'accept' && <AcceptOfferSheet open onClose={close} offerId={offer.id} offerNumber={offer.number}
      companyId={companyId} onDone={done} />}
    {offer && sheet === 'close' && <CloseOfferSheet open onClose={close} offerId={offer.id} offerNumber={offer.number}
      companyId={companyId} stage={offer.stage} onDone={done} />}
  </article>;
}
