// Общий запрос к API доски заявок и общие классы оформления экранов заявок.
// Типы записей — в request-board.tsx (единое место для тасков 03/04).
import { requestJsonWithInit } from '@/lib/api';

export const requestFallbackMessage = 'Не удалось выполнить операцию с заявкой.';

export function requestsApi<T>(path = '', method = 'GET', body?: object, signal?: AbortSignal, companyId?: string) {
  const headers = new Headers();
  if (body) headers.set('Content-Type', 'application/json');
  if (companyId) headers.set('X-Company-Id', companyId);
  return requestJsonWithInit<T>(`/api/requests${path}`, {
    method, signal, headers, body: body ? JSON.stringify(body) : undefined,
  }, requestFallbackMessage);
}

export function requestErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : requestFallbackMessage;
}

export const requestUi = {
  field: 'crm-field w-full min-h-11 rounded-[var(--app-control-radius)] border px-3 py-2 text-base md:text-sm',
  button: 'app-action-button app-action-button--wrap min-h-11 px-3 py-2 app-action-button--secondary',
  primary: 'app-action-button app-action-button--wrap min-h-11 px-3 py-2',
  danger: 'app-action-button app-action-button--wrap min-h-11 px-3 py-2 app-action-button--danger',
  panel: 'crm-panel p-4',
  link: 'font-semibold text-blue-700 underline decoration-transparent hover:decoration-current',
} as const;
