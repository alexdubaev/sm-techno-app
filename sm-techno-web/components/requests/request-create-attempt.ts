import { ApiRequestError } from '@/lib/api';
import { requestsApi } from './request-api';
import type { Client, RequestRecord } from './request-board';

export type PendingRequestCreation = {
  client: Client | null;
  payload: {
    client_id: number | null;
    contact_name: string;
    contact_phone?: string;
    title: string;
    operation_key: string;
  };
  handoff: boolean;
  result?: Promise<RequestRecord>;
};

// Держим исходную попытку только в памяти вкладки до подтверждения или выхода из сессии.
const pendingCreations = new Map<string, PendingRequestCreation>();

export function getPendingRequestCreation(scope: string) {
  return pendingCreations.get(scope);
}

export function rememberPendingRequestCreation(scope: string, attempt: PendingRequestCreation) {
  pendingCreations.set(scope, attempt);
  return attempt;
}

export function forgetPendingRequestCreation(scope: string, attempt: PendingRequestCreation) {
  if (pendingCreations.get(scope) !== attempt) return false;
  return pendingCreations.delete(scope);
}

export function clearPendingRequestCreations() {
  pendingCreations.clear();
}

export function requestCreationWasRejected(error: unknown) {
  return error instanceof ApiRequestError && error.status >= 400 && error.status < 500
    && error.status !== 408 && error.status !== 429;
}

export function sendPendingRequestCreation(attempt: PendingRequestCreation, companyId?: string) {
  // Новая шторка может дождаться уже начатого POST или забрать подтверждённый результат.
  attempt.result ??= requestsApi<{ request: RequestRecord }>('', 'POST', attempt.payload, undefined, companyId).then(
    ({ request }) => request,
    (error: unknown) => {
      if (!requestCreationWasRejected(error)) attempt.result = undefined;
      throw error;
    },
  );
  return attempt.result;
}
