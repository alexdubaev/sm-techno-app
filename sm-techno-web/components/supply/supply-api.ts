import { buildApiUrl, requestJsonWithInit } from '@/lib/api';
import { loadAuthTokenFromStorage } from '@/lib/storage';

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
  request_number?: string | null;
  title: string;
  contact_name: string;
  client_name: string | null;
  creator_name: string;
  due_at: string | null;
  assignee_name: string | null;
  supply_status: 'pending' | 'claimed' | 'answered';
  unread_count: number;
  // Поля очереди снабжения для мастер-детали и сортировки.
  assignee_user_id: number | null;
  contact_phone: string;
  stage_name: string;
  activity_at: string;
  sent_at?: string;
  answered_at?: string | null;
  updated_at?: string;
  first_unread_message_id?: number | null;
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
  // Сервер отдаёт всегда; необязательны, чтобы не ломать прежние моки Thread.
  can_release?: boolean;
  can_reopen?: boolean;
  can_change_due?: boolean;
  last_answer_id?: number | null;
  claim_event_id?: number | null;
  personal_message_count: number | null;
};

/** Ответ действий снабжения: release, supply/reopen, supply/due. */
export type SupplyStateResponse = { supply: SupplyState };

export function supplyRequest<T>(companyId: string, url: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set('X-Company-Id', companyId);
  return requestJsonWithInit<T>(url, { ...init, headers }, 'Не удалось получить данные снабжения.', { timeoutMs: 60_000 });
}

export function lookupRequestOperation(
  companyId: string, url: string, kind: ChatMessage['kind'], key: string, signal?: AbortSignal,
) {
  const query = new URLSearchParams({ kind, operation_key: key });
  return supplyRequest<{ message_id: number | null }>(companyId, `${url}/messages/operation?${query}`, { signal });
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

const previewTypes: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', heic: 'image/heic', heif: 'image/heif',
};

export function supplyPhotoType(filename: string) {
  const extension = filename.split('.').at(-1)?.toLowerCase();
  return extension && Object.hasOwn(previewTypes, extension) ? previewTypes[extension] : undefined;
}

export async function fetchSupplyPhoto(companyId: string, url: string, type: string, signal: AbortSignal) {
  const headers = new Headers({ 'X-Company-Id': companyId });
  const token = loadAuthTokenFromStorage();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  const response = await fetch(buildApiUrl(url), { cache: 'no-store', headers, redirect: 'error', signal });
  if (!response.ok) throw new Error('Не удалось открыть фото.');
  const bytes = await response.arrayBuffer();
  return URL.createObjectURL(new Blob([bytes], { type }));
}
