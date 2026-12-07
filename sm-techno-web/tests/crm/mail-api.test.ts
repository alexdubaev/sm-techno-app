import { afterEach, expect, it, vi } from 'vitest';
import { mailRequest } from '@/lib/mail';
import { saveAuthSessionToStorage } from '@/lib/storage';
import type { AppUser } from '@/lib/types';

const user: AppUser = {
  id: 17, username: 'mail-operator', role: 'user', fullName: 'Mail Operator', onecUsername: '',
  hasOnecPassword: false, hasRecoverableAppPassword: false, isActive: true, createdAt: '', updatedAt: '',
};

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('sends mail requests with the CRM bearer and explicit current-company header', async () => {
  saveAuthSessionToStorage({ token: 'synthetic-mail-session', user });
  const fetchMock = vi.fn(async () => Response.json({ status: 'ok', accountId: 'account-a', count: 2 }));
  vi.stubGlobal('fetch', fetchMock);
  const controller = new AbortController();

  await expect(mailRequest('/unread', 'company-current', { signal: controller.signal }))
    .resolves.toEqual({ status: 'ok', accountId: 'account-a', count: 2 });

  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  const headers = new Headers(init.headers);
  expect(url).toBe('/api/mail/unread');
  expect(headers.get('Authorization')).toBe('Bearer synthetic-mail-session');
  expect(headers.get('X-Company-Id')).toBe('company-current');
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(init.cache).toBe('no-store');
  controller.abort();
  expect(init.signal?.aborted).toBe(true);
});
