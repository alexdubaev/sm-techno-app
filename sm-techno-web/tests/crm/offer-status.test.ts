import { describe, expect, it } from 'vitest';

import {
  BUCKET_LABELS, CLOSE_REASON_LABELS, NO_CALLBACK_LABEL, OFFER_STAGE_LABELS, callbackDueView, callbackIsDue,
  callbackMoveLabel, callbackResultLabel, completedCallbackLabel, formatMoscowDateTime, sinceLabel, offerNextStep,
  offerStageView, closeReasonsFor,
} from '@/components/offers/offer-status';

describe('offerStageView', () => {
  it('подписывает стадии одинаково везде', () => {
    expect(offerStageView({ stage: 'draft' }).label).toBe('Черновик');
    expect(offerStageView({ stage: 'sent' }).label).toBe('Отправлено');
    expect(offerStageView({ stage: 'accepted' }).label).toBe('Согласовано');
    expect(offerStageView({ stage: 'closed', closure: { reason: 'price' } }).label).toBe('Закрыто: Цена');
  });

  it('без стадии от сервера выводит её по отметке отправки и закрытию', () => {
    expect(offerStageView({ sentAt: '' }).stage).toBe('draft');
    expect(offerStageView({ sentAt: '2026-12-05T09:00:00' }).stage).toBe('sent');
    expect(offerStageView({ sentAt: '2026-12-05T09:00:00', closure: { reason: 'deadline' } })).toMatchObject({
      stage: 'closed', label: 'Закрыто: Срок',
    });
  });

  it('даёт тон для чипа', () => {
    expect(offerStageView({ stage: 'accepted' }).tone).toBe('ready');
    expect(offerStageView({ stage: 'draft' }).tone).toBe('muted');
  });
});

describe('formatMoscowDateTime', () => {
  it('читает наивную серверную строку как UTC и показывает московское время', () => {
    expect(formatMoscowDateTime('2026-12-05T09:30:00')).toBe('05.12 12:30');
  });

  it('понимает UTC с Z и не показывает год без запроса', () => {
    expect(formatMoscowDateTime('2026-12-31T21:30:00Z')).toBe('01.01 00:30');
    expect(formatMoscowDateTime('2026-12-31T21:30:00Z', { year: true })).toBe('01.01.2027 00:30');
  });

  it('пустое значение — прочерк', () => {
    expect(formatMoscowDateTime(null)).toBe('—');
    expect(formatMoscowDateTime('не дата')).toBe('—');
  });
});

describe('offerNextStep', () => {
  it('назначает шаг по стадии', () => {
    expect(offerNextStep({ stage: 'draft' })).toBe('Отметить отправку');
    expect(offerNextStep({ stage: 'sent', callback: null })).toBe('Назначить перезвон');
    expect(offerNextStep({ stage: 'sent', callback: { dueAt: '2026-12-08T06:00:00Z' } })).toBe('Перезвон 08.12 09:00');
    expect(offerNextStep({ stage: 'accepted' })).toBe('Проверить перед счётом');
    expect(offerNextStep({ stage: 'closed', closure: { reason: 'price' } })).toBe('—');
  });
});

describe('подписи', () => {
  it('причины закрытия и группы очереди', () => {
    expect(CLOSE_REASON_LABELS).toEqual({
      price: 'Цена', deadline: 'Срок', no_part: 'Нет детали', no_answer: 'Нет ответа', not_fit: 'Не подошло',
      won: 'Выиграно / счёт выставлен',
    });
    expect(BUCKET_LABELS).toEqual({
      answer_no_offer: 'Ответ есть, КП нет', offer_not_sent: 'КП готово, не отправлено',
      contact_due: 'Отправлено, пора связаться', accepted_no_invoice: 'Клиент согласился, счёта нет',
    });
  });
});

describe('sinceLabel', () => {
  const now = new Date('2026-12-06T12:00:00Z');

  it('считает давность от наивной серверной даты', () => {
    expect(sinceLabel('answer_no_offer', '2026-12-06T10:00:00', now)).toBe('ответ 2 ч назад');
    expect(sinceLabel('contact_due', '2026-12-03T12:00:00', now)).toBe('отправлено 3 дн назад');
    expect(sinceLabel('offer_not_sent', '2026-12-06T11:20:00', now)).toBe('создано 40 мин назад');
    expect(sinceLabel('accepted_no_invoice', '2026-12-06T11:59:30', now)).toBe('согласие только что');
  });

  it('без даты ничего не придумывает', () => {
    expect(sinceLabel('contact_due', '', now)).toBe('');
  });
});

describe('срок перезвона', () => {
  it('очередь и следующий шаг КП берут подпись перезвона из одного места', () => {
    const dueAt = '2026-12-08T06:00:00Z';
    expect(callbackDueView({ dueAt, overdue: false, urgent: false })).toEqual({
      tone: 'normal', label: offerNextStep({ stage: 'sent', callback: { dueAt } }), title: 'Перезвон 08.12 09:00 (МСК)',
    });
    expect(callbackDueView({ dueAt, overdue: false, urgent: true })?.tone).toBe('soon');
    expect(callbackDueView({ dueAt: '2026-12-06T07:00:00Z', overdue: true, urgent: true })).toMatchObject({
      tone: 'overdue', label: 'Просрочено · 06.12 10:00',
    });
    expect(callbackDueView({ dueAt: null, overdue: false, urgent: true })).toMatchObject({ tone: 'soon', label: 'Дата не назначена' });
    expect(NO_CALLBACK_LABEL).toBe('Дата не назначена');
  });

  it('наступление срока считает по серверной дате (наивная строка — UTC)', () => {
    const now = new Date('2026-12-06T09:30:00Z');
    expect(callbackIsDue('2026-12-06T10:00:00', now)).toBe(false);
    expect(callbackIsDue('2026-12-06T09:00:00', now)).toBe(true);
    expect(callbackIsDue('2026-12-06T09:30:00Z', now)).toBe(true);
    expect(callbackIsDue(null, now)).toBe(false);
  });

  it('короткие подписи стадий, включая «Закрыто», — в модуле подписей', () => {
    expect(OFFER_STAGE_LABELS).toEqual({ draft: 'Черновик', sent: 'Отправлено', accepted: 'Согласовано', closed: 'Закрыто' });
    expect(offerStageView({ stage: 'closed' }).label).toBe('Закрыто');
  });
});

describe('история перезвона', () => {
  it('выполненный перезвон: дата завершения по Москве, исполнитель и результат', () => {
    expect(completedCallbackLabel({ completedAt: '2026-12-04T12:15:00.123456', updatedAt: '2026-12-04T12:15:00', assigneeName: 'Иванов' }))
      .toBe('Выполнен 04.12.2026 15:15 · исполнитель Иванов');
    expect(completedCallbackLabel({ completedAt: null, updatedAt: '2026-12-04T21:30:00', assigneeName: '' }))
      .toBe('Выполнен 05.12.2026 00:30 · исполнитель не указан');
    expect(callbackResultLabel('  Клиент думает ')).toBe('Результат: Клиент думает');
    expect(callbackResultLabel('')).toBe('Результат не записан');
  });

  it('перенос: с какого срока на какой и когда', () => {
    expect(callbackMoveLabel({ oldDueAt: '2026-12-18T07:00:00Z', newDueAt: '2026-12-20T07:00:00Z', createdAt: '2026-12-06T08:30:00' }))
      .toBe('С 18.12 10:00 на 20.12 10:00 · перенесён 06.12 11:30');
  });
});

describe('closeReasonsFor', () => {
  it('«Выиграно» предлагается только для согласованного КП и стоит последним', () => {
    expect(closeReasonsFor('accepted')).toEqual(['price', 'deadline', 'no_part', 'no_answer', 'not_fit', 'won']);
    for (const stage of ['draft', 'sent', undefined] as const) {
      expect(closeReasonsFor(stage)).toEqual(['price', 'deadline', 'no_part', 'no_answer', 'not_fit']);
    }
  });

  it('подпись закрытого выигрышем КП', () => {
    expect(offerStageView({ stage: 'closed', closure: { reason: 'won' } }).label).toBe('Закрыто: Выиграно / счёт выставлен');
  });
});
