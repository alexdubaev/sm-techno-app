import { requestJsonWithInit } from '@/lib/api';

export type Scope = 'requests' | 'supply';

export type SupplyState = {
  sent_at: string;
  due_at: string | null;
  assignee_name: string | null;
  claimed_at: string | null;
  answered_at: string | null;
};

export type SupplyCard = {
  id: number;
  title: string;
  contact_name: string;
  client_name: string | null;
  creator_name: string;
  due_at: string | null;
  assignee_name: string | null;
  supply_status: 'pending' | 'claimed' | 'answered';
  unread_count: number;
};

export type ChatFile = { id: number; filename: string; size: number };
export type ChatMessage = {
  id: number;
  kind: 'handoff' | 'message' | 'answer';
  body: string;
  actor_user_id: number;
  actor_name: string;
  created_at: string;
  files: ChatFile[];
};
export type Thread = {
  messages: ChatMessage[];
  before: number | null;
  supply: SupplyState | null;
  can_handoff: boolean;
  can_chat: boolean;
  can_claim: boolean;
  can_answer: boolean;
  can_read_mark: boolean;
  personal_message_count: number | null;
};

export const supplyLabels = {
  pending: 'Ждёт принятия',
  claimed: 'В работе',
  answered: 'Ответ отправлен',
};

export function supplyRequest<T>(companyId: string, url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set('X-Company-Id', companyId);
  return requestJsonWithInit<T>(url, { ...init, headers }, 'Не удалось получить данные снабжения.', { timeoutMs: 60_000 });
}

export function supplyDate(value: string) {
  const date = new Date(/Z$|[+-]\d\d:\d\d$/.test(value) ? value : `${value}Z`);
  return date.toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' });
}

function readKey(companyId: string, actorId: number, requestId: number) {
  return `observed-request-count:${companyId}:${actorId}:${requestId}`;
}

export function readObservedRequest(companyId: string, actorId: number, requestId: number) {
  try {
    return Number(window.localStorage.getItem(readKey(companyId, actorId, requestId))) || 0;
  } catch {
    return 0;
  }
}

export function markObservedRequest(companyId: string, actorId: number, requestId: number, messageCount: number) {
  try {
    window.localStorage.setItem(readKey(companyId, actorId, requestId), String(messageCount));
  } catch {
    // The browser may prevent local storage for this tab.
  }
}
