// Единственное место подписей стадий КП, причин закрытия и групп очереди «Требует действия».
// Журнал, карточка КП, блок КП заявки и очередь берут подписи отсюда, копий в экранах не заводим.
import { parseServerDate, type DueView, type StatusTone } from '@/components/requests/request-status';
import type { ActionBucket, CloseReason, OfferStage } from '@/lib/types';

export type { ActionBucket, CloseReason, OfferStage };

export const CLOSE_REASON_LABELS: Record<CloseReason, string> = {
  price: 'Цена',
  deadline: 'Срок',
  no_part: 'Нет детали',
  no_answer: 'Нет ответа',
  not_fit: 'Не подошло',
  won: 'Выиграно / счёт выставлен',
};

export const CLOSE_REASONS = Object.keys(CLOSE_REASON_LABELS) as CloseReason[];

/** Причины закрытия для шторки: «Выиграно» — только у согласованного КП (сервер проверяет то же самое). */
export function closeReasonsFor(stage: OfferStage | undefined): CloseReason[] {
  return CLOSE_REASONS.filter((reason) => reason !== 'won' || stage === 'accepted');
}

/** Причины потери: «Выиграно» потерей не считается. */
export const LOSS_REASONS = CLOSE_REASONS.filter((reason) => reason !== 'won');

export const BUCKET_LABELS: Record<ActionBucket, string> = {
  answer_no_offer: 'Ответ есть, КП нет',
  offer_not_sent: 'КП готово, не отправлено',
  contact_due: 'Отправлено, пора связаться',
  accepted_no_invoice: 'Клиент согласился, счёта нет',
};

export const BUCKETS = Object.keys(BUCKET_LABELS) as ActionBucket[];

export function countActionQueue(counts: Record<ActionBucket, number>) {
  return BUCKETS.reduce((total, bucket) => total + (counts[bucket] ?? 0), 0);
}

export type OfferStageInput = {
  stage?: OfferStage;
  sentAt?: string | null;
  closure?: { reason: string } | null;
  callback?: { dueAt: string } | null;
};

/** Короткие подписи стадий (фильтр журнала и бейджи без причины закрытия). */
export const OFFER_STAGE_LABELS: Record<OfferStage, string> = {
  draft: 'Черновик',
  sent: 'Отправлено',
  accepted: 'Согласовано',
  closed: 'Закрыто',
};

const stageTone: Record<Exclude<OfferStage, 'closed'>, StatusTone> = {
  draft: 'muted',
  sent: 'progress',
  accepted: 'ready',
};

function reasonLabel(reason: string) {
  return CLOSE_REASON_LABELS[reason as CloseReason] ?? reason;
}

export function offerStageView(offer: OfferStageInput): { stage: OfferStage; label: string; tone: StatusTone } {
  // Сервер присылает стадию. Для ответов, где её нет (блок КП заявки), выводим по закрытию и отметке отправки.
  const stage: OfferStage = offer.stage ?? (offer.closure ? 'closed' : offer.sentAt ? 'sent' : 'draft');
  if (stage === 'closed') {
    const label = OFFER_STAGE_LABELS.closed;
    return { stage, label: offer.closure ? `${label}: ${reasonLabel(offer.closure.reason)}` : label, tone: 'muted' };
  }
  return { stage, label: OFFER_STAGE_LABELS[stage], tone: stageTone[stage] };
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

/** Подпись перезвона по КП: «Перезвон дд.мм чч:мм» (МСК). Общая для журнала, карточки КП и очереди. */
export function callbackLabel(dueAt: string): string {
  return `Перезвон ${formatMoscowDateTime(dueAt)}`;
}

/** Заголовки истории перезвонов на карточке КП. */
export const LAST_CALLBACK_TITLE = 'Прошлый перезвон';
export const CALLBACK_MOVES_TITLE = 'Переносы перезвона';

/** «Выполнен дд.мм.гггг чч:мм · исполнитель Имя» (МСК). Кто нажал «Выполнено», сервер не хранит — показываем исполнителя. */
export function completedCallbackLabel(callback: { completedAt?: string | null; updatedAt: string; assigneeName: string }): string {
  const when = formatMoscowDateTime(callback.completedAt ?? callback.updatedAt, { year: true });
  return `Выполнен ${when} · исполнитель ${callback.assigneeName || 'не указан'}`;
}

/** Результат выполненного перезвона; пустой (старые данные) — явная подпись. */
export function callbackResultLabel(result: string | null | undefined): string {
  return result?.trim() ? `Результат: ${result.trim()}` : 'Результат не записан';
}

/** «С дд.мм чч:мм на дд.мм чч:мм · перенесён дд.мм чч:мм» (МСК). */
export function callbackMoveLabel(move: { oldDueAt: string; newDueAt: string; createdAt: string }): string {
  return `С ${formatMoscowDateTime(move.oldDueAt)} на ${formatMoscowDateTime(move.newDueAt)} · перенесён ${formatMoscowDateTime(move.createdAt)}`;
}

/** Отправленное КП без активного перезвона. */
export const NO_CALLBACK_LABEL = 'Дата не назначена';

/** Срок перезвона карточки очереди: «Дата не назначена», «Просрочено · дд.мм чч:мм» или «Перезвон дд.мм чч:мм». */
export function callbackDueView(due: { dueAt: string | null; overdue: boolean; urgent: boolean }): DueView {
  if (!due.dueAt) return { tone: 'soon', label: NO_CALLBACK_LABEL, title: 'Перезвон по КП не назначен' };
  const when = formatMoscowDateTime(due.dueAt);
  return {
    tone: due.overdue ? 'overdue' : due.urgent ? 'soon' : 'normal',
    label: due.overdue ? `Просрочено · ${when}` : callbackLabel(due.dueAt),
    title: `${callbackLabel(due.dueAt)} (МСК)`,
  };
}

/** Срок перезвона наступил (или прошёл). Серверная дата разбирается через parseServerDate. */
export function callbackIsDue(dueAt: string | null | undefined, now: Date = new Date()): boolean {
  const date = parseServerDate(dueAt);
  return date !== null && date.getTime() <= now.getTime();
}

/** Что менеджеру делать с КП дальше. */
export function offerNextStep(offer: OfferStageInput): string {
  const { stage } = offerStageView(offer);
  if (stage === 'draft') return 'Отметить отправку';
  if (stage === 'sent') return offer.callback ? callbackLabel(offer.callback.dueAt) : 'Назначить перезвон';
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
