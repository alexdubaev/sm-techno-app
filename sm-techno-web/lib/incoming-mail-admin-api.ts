import { requestJsonWithInit } from '@/lib/api';

type Mailbox = {
  id: string;
  address: string;
  status: 'active' | 'paused' | 'disabled';
};

export type IncomingMailAdminSettings = { enabled: boolean; mailboxes: Mailbox[] };

export const incomingMailAdminError = 'Не удалось сохранить настройку обработки писем.';

export function requestIncomingMailSettings(
  userId: number,
  activeCompanyId: string,
  targetCompanyId: string,
  signal: AbortSignal,
  change?: { enabled: boolean; mailboxIds: string[] },
) {
  const headers = new Headers({ 'X-Company-Id': activeCompanyId });
  if (change) headers.set('Content-Type', 'application/json');
  const query = new URLSearchParams({ targetCompanyId });
  return requestJsonWithInit<IncomingMailAdminSettings>(
    `/api/incoming-mail/admin/users/${userId}/settings?${query}`,
    {
      headers,
      signal,
      cache: 'no-store',
      method: change ? 'PUT' : 'GET',
      body: change ? JSON.stringify(change) : undefined,
    },
    change ? incomingMailAdminError : 'Не удалось загрузить настройку обработки писем.',
  );
}
