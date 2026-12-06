// Единственное место подписей стадий КП, причин закрытия и групп очереди «Требует действия».
// Журнал, карточка КП, блок КП заявки и очередь берут подписи отсюда, копий в экранах не заводим.
import { parseServerDate, type StatusTone } from '@/components/requests/request-status';
import type { ActionBucket, CloseReason, OfferStage } from '@/lib/types';

export type { ActionBucket, CloseReason, OfferStage };

export const CLOSE_REASON_LABELS: Record<CloseReason, string> = {
  price: 'Цена',
  deadline: 'Срок',
  no_part: 'Нет детали',
  no_answer: 'Нет ответа',
  not_fit: 'Не подошло',
};

export const CLOSE_REASONS = Object.keys(CLOSE_REASON_LABELS) as CloseReason[];

export const BUCKET_LABELS: Record<ActionBucket, string> = {
  answer_no_offer: 'Ответ есть, КП нет',
  offer_not_sent: 'КП готово, не отправлено',
  contact_due: 'Отправлено, пора связаться',
  accepted_no_invoice: 'Клиент согласился, счёта нет',
};

export const BUCKETS = Object.keys(BUCKET_LABELS) as ActionBucket[];

export type OfferStageInput = {
  stage?: OfferStage;
  sentAt?: string | null;
  closure?: { reason: string } | null;
  callback?: { dueAt: string } | null;
};

const stageText: Record<Exclude<OfferStage, 'closed'>, { label: string; tone: StatusTone }> = {
  draft: { label: 'Черновик', tone: 'muted' },
  sent: { label: 'Отправлено', tone: 'progress' },
  accepted: { label: 'Согласовано', tone: 'ready' },
};

function reasonLabel(reason: string) {
  return CLOSE_REASON_LABELS[reason as CloseReason] ?? reason;
}

export function offerStageView(offer: OfferStageInput): { stage: OfferStage; label: string; tone: StatusTone } {
  // Сервер присылает стадию. Для ответов, где её нет (блок КП заявки), выводим по закрытию и отметке отправки.
  const stage: OfferStage = offer.stage ?? (offer.closure ? 'closed' : offer.sentAt ? 'sent' : 'draft');
  if (stage === 'closed') {
    return { stage, label: offer.closure ? `Закрыто: ${reasonLabel(offer.closure.reason)}` : 'Закрыто', tone: 'muted' };
  }
  return { stage, ...stageText[stage] };
}

const moscow = { timeZone: 'Europe/Moscow', hourCycle: 'h23' } as const;

/** «дд.мм чч:мм» по Москве; с `year` — «дд.мм.гггг чч:мм». Серверные даты читаются через parseServerDate. */
export function formatMoscowDateTime(value: string | null | undefined, options: { year?: boolean } = {}): string {
  const date = parseServerDate(value);
  if (!date) return '—';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('ru-RU', {
    ...moscow, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const day = `${parts.day}.${parts.month}${options.year ? `.${parts.year}` : ''}`;
  return `${day} ${parts.hour}:${parts.minute}`;
}

/** Что менеджеру делать с КП дальше. */
export function offerNextStep(offer: OfferStageInput): string {
  const { stage } = offerStageView(offer);
  if (stage === 'draft') return 'Отметить отправку';
  if (stage === 'sent') return offer.callback ? `Перезвон ${formatMoscowDateTime(offer.callback.dueAt)}` : 'Назначить перезвон';
  if (stage === 'accepted') return 'Проверить перед счётом';
  return '—';
}

const SINCE_PREFIX: Record<ActionBucket, string> = {
  answer_no_offer: 'ответ',
  offer_not_sent: 'создано',
  contact_due: 'отправлено',
  accepted_no_invoice: 'согласие',
};

/** «ответ 2 ч назад», «отправлено 3 дн назад»: давность записи в группе очереди. */
export function sinceLabel(bucket: ActionBucket, since: string | null | undefined, now: Date = new Date()): string {
  const date = parseServerDate(since);
  if (!date) return '';
  const minutes = Math.max(0, Math.floor((now.getTime() - date.getTime()) / 60_000));
  const age = minutes < 1 ? 'только что'
    : minutes < 60 ? `${minutes} мин назад`
      : minutes < 1440 ? `${Math.floor(minutes / 60)} ч назад` : `${Math.floor(minutes / 1440)} дн назад`;
  return `${SINCE_PREFIX[bucket]} ${age}`;
}
