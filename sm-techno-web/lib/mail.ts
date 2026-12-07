import { requestJsonWithInit } from '@/lib/api';

export type MailAccount = { id: string; address: string; provider: 'yandex' | 'reg_ru'; revision: number };
export type MailUnread = { status: 'unconfigured' | 'ok' | 'unavailable'; accountId: string | null; count: number | null };
export const MAIL_CHANGED_EVENT = 'sm-techno-mail-account-changed';

export async function mailRequest<T>(path: string, companyId: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('X-Company-Id', companyId);
  if (init.body && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  return requestJsonWithInit<T>(`/api/mail${path}`, { ...init, headers, cache: 'no-store' }, 'Почтовый сервис временно недоступен.');
}

export function notifyMailChanged() {
  window.dispatchEvent(new Event(MAIL_CHANGED_EVENT));
}

export function validMailLaunchUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password || url.search || url.hash) return null;
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    if (url.origin === window.location.origin) return null;
    return { url: url.href, origin: url.origin };
  } catch {
    return null;
  }
}
