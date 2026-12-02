import { requestJsonWithInit } from '@/lib/api';

export const callOutcomes = {
  reached: 'Дозвонился',
  no_answer: 'Не ответили',
  busy: 'Занято',
  wrong_number: 'Неверный номер',
  refused: 'Отказ',
};
export const dealStages = {
  contacted: 'Связались',
  requested: 'Запрос получен',
  offer_sent: 'КП отправлено',
  invoiced: 'Счёт выставлен',
  won: 'Клиент подтвердил заказ',
  lost: 'Сделка закрыта с отказом',
};
export type DealStage = keyof typeof dealStages;
export type Deal = {
  id: number;
  title: string;
  stage: DealStage;
  amount: number;
  version: number;
  offerId: number | null;
  invoiceAssetId: number | null;
  invoiceNumber: string;
};
export type Deals = {
  items: Deal[];
  offers: { id: number; number: string }[];
  invoices: { id: number; name: string }[];
  payments: { id: number; date: string; amount: number; dealId: number | null }[];
};
export type Activity = {
  id: number;
  kind: 'call' | 'task' | 'deal' | 'offer';
  clientId: number;
  clientName: string;
  managerId: number;
  at: string;
  outcome: keyof typeof callOutcomes | DealStage | 'active' | 'completed' | 'overdue';
  reason: string;
  comment: string;
  promisedOffer: number;
  dueAt: string | null;
  dealId: number | null;
  title: string | null;
};
export type ManagerMetrics = {
  assigned: number;
  attempts: number;
  conversations: number;
  contacts: number;
  callbacks: number;
  promisedOffers: number;
  refusals: number;
  tasks: number;
  completed: number;
  overdue: number;
  deals: number;
  won: number;
  wonAmount: number;
  conversion: number | null;
  stages: Record<DealStage, number>;
};
export type ManagerActivity = {
  start: string;
  end: string;
  today: string;
  timezone: string;
  managers: { id: number; name: string; metrics: ManagerMetrics }[];
  totals: ManagerMetrics;
  items: Activity[];
  page: { number: number; size: number; hasNext: boolean };
};

export function pipelineRequest<T>(companyId: string, url: string, init?: RequestInit) {
  return requestJsonWithInit<T>(url, {
    ...init,
    headers: { 'X-Company-Id': companyId, ...(init?.body ? { 'Content-Type': 'application/json' } : {}) },
  }, 'Не удалось получить данные CRM.');
}

export function moneyFromKopecks(amount: number) {
  return new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB' }).format(amount / 100);
}
