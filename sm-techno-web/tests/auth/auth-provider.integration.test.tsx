import { http, HttpResponse } from 'msw';
import { useState } from 'react';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, test } from 'vitest';

import { CompanySwitcher } from '@/components/settings/company-switcher';
import { useSettingsDirtyState } from '@/components/settings/users/use-settings-dirty-state';
import { AuthProvider, useAuth } from '@/components/auth-provider';
import { readRequestDraft, requestDraftKey, writeRequestDraft } from '@/components/supply/request-drafts';
import { fetchOrderDetails, fetchOrders, requestJsonWithInit } from '@/lib/api';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';
import {
  AUTH_SESSION_STORAGE_KEY,
  loadAuthSessionFromStorage,
  saveAuthSessionToStorage,
  type StoredAuthSession,
} from '@/lib/storage';
import type { AppUser } from '@/lib/types';
import { server } from './server';

function account(
  id: number,
  username: string,
  role: AppUser['role'] = 'user',
): AppUser {
  return {
    id,
    username,
    role,
    fullName: username,
    onecUsername: '',
    hasOnecPassword: false,
    hasRecoverableAppPassword: false,
    isActive: true,
    createdAt: '',
    updatedAt: '',
  };
}

function session(token: string, user: AppUser): StoredAuthSession {
  return { token, user };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

function Identity({ onActionDone }: { onActionDone?: () => void } = {}) {
  const { logout, refreshUser, user } = useAuth();
  const [forbiddenSeen, setForbiddenSeen] = useState(false);

  return (
    <div>
      <span>{`${user.username}:${user.role}`}</span>
      <button
        type="button"
        onClick={() => void logout().finally(() => onActionDone?.())}
      >
        Выйти
      </button>
      <button
        type="button"
        onClick={() => void refreshUser().finally(() => onActionDone?.())}
      >
        Обновить пользователя
      </button>
      <button
        type="button"
        onClick={() => {
          void fetchOrders().catch((error: unknown) => {
            if (
              typeof error === 'object' &&
              error &&
              'status' in error &&
              error.status === 403
            ) {
              setForbiddenSeen(true);
            }
          });
        }}
      >
        Запросить заказы
      </button>
      {forbiddenSeen ? (
        <span>Доступ запрещён без завершения сессии</span>
      ) : null}
    </div>
  );
}

describe('AuthProvider', () => {
  function seedCompanyAccess() {
    const operator = account(7, 'operator');
    const tenantId = 'c'.repeat(32);
    window.sessionStorage.setItem('sm-techno-active-company:7', tenantId);
    saveAuthSessionToStorage(session('test-company-session', operator));
    const orderScopes: { header: string | null; query: string | null }[] = [];
    server.use(
      http.get('/api/auth/me', () => HttpResponse.json({ user: operator })),
      http.get('/api/companies', () => HttpResponse.json({
        isOwner: false,
        items: [
          { id: LEGACY_COMPANY_ID, name: 'СМ ТЕХНО', role: 'manager', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } },
          { id: tenantId, name: 'SIRNICE', role: 'admin', isLegacy: false, timezone: 'Europe/Moscow', capabilities: { onec: false } },
        ],
      })),
      http.get('/api/orders', ({ request }) => {
        orderScopes.push({
          header: request.headers.get('x-company-id'),
          query: new URL(request.url).searchParams.get('companyId'),
        });
        return HttpResponse.json({ detail: 'Forbidden' }, { status: 403 });
      }),
    );
    return { tenantId, orderScopes };
  }

  test('a failed mail revocation does not block the selected CRM company', async () => {
    seedCompanyAccess();
    const attempts: string[] = [];
    server.use(http.post('/api/mail/revoke', ({request}) => {
      attempts.push(request.headers.get('x-company-id') ?? '');
      return HttpResponse.json({detail: 'Unavailable'}, {status: 503});
    }));
    window.history.replaceState(null, '', '/orders/1');
    render(<AuthProvider><Identity /></AuthProvider>);
    expect(await screen.findByText('operator:user')).toBeVisible();
    expect(attempts).toEqual(['c'.repeat(32)]);
  });

  test.each(['/orders/1', '/orders/%31', '/commercial-offers/1', '/crm?documents=1', '/documents?clientId=1', '/manager?managerId=1'])(
    'legacy detail %s uses legacy even after SIRNICE was selected',
    async (href) => {
      const { orderScopes } = seedCompanyAccess();
      window.history.replaceState(null, '', href);
      render(<AuthProvider><Identity /></AuthProvider>);
      expect(await screen.findByText('operator:user')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Запросить заказы' }));
      expect(await screen.findByText('Доступ запрещён без завершения сессии')).toBeVisible();
      expect(orderScopes).toEqual([{ header: LEGACY_COMPANY_ID, query: null }]);
    },
  );

  test.each(['/orders', '/commercial-offers/new', '/orders/1?companyId=EXPLICIT'])(
    '%s can use the remembered or explicit SIRNICE context without a business query selector',
    async (href) => {
      const { tenantId, orderScopes } = seedCompanyAccess();
      window.history.replaceState(null, '', href.replace('EXPLICIT', tenantId));
      if (href.includes('EXPLICIT')) window.sessionStorage.setItem('sm-techno-active-company:7', LEGACY_COMPANY_ID);
      render(<AuthProvider><Identity /></AuthProvider>);
      expect(await screen.findByText('operator:admin')).toBeVisible();
      await userEvent.click(screen.getByRole('button', { name: 'Запросить заказы' }));
      expect(await screen.findByText('Доступ запрещён без завершения сессии')).toBeVisible();
      expect(orderScopes).toEqual([{ header: tenantId, query: null }]);
      expect(loadAuthSessionFromStorage()?.user.role).toBe('user');
    },
  );

  test.each([false, true])('colliding order IDs resolve by the link selector (explicit: %s)', async (explicit) => {
    const { tenantId } = seedCompanyAccess();
    const context = explicit ? tenantId : LEGACY_COMPANY_ID;
    window.history.replaceState(null, '', explicit ? `/orders/1?companyId=${tenantId}` : '/orders/1');
    server.use(http.get('/api/orders/1', ({ request }) => {
      const companyId = request.headers.get('x-company-id');
      if (companyId !== tenantId && companyId !== LEGACY_COMPANY_ID) return HttpResponse.json({}, { status: 403 });
      return HttpResponse.json({ order: { id: 1, comment: companyId === tenantId ? 'Заказ SIRNICE' : 'Заказ СМ ТЕХНО' }, lines: [] });
    }));
    function OrderDetails() {
      const { companyId } = useAuth();
      const [result, setResult] = useState('');
      return (
        <div>
          <span>{companyId}</span>
          <button onClick={() => void fetchOrderDetails(1).then(({ order }) => setResult(order.comment))}>Прочитать заказ</button>
          <output>{result}</output>
        </div>
      );
    }
    render(<AuthProvider><OrderDetails /></AuthProvider>);
    expect(await screen.findByText(context)).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Прочитать заказ' }));
    expect(await screen.findByText(explicit ? 'Заказ SIRNICE' : 'Заказ СМ ТЕХНО')).toBeVisible();
  });

  test('a revoked observer loses mounted company records after an explicit current-company denial', async () => {
    const observer = account(23, 'investor', 'observer');
    const companyId = 'c'.repeat(32);
    const refresh = deferred<void>();
    const legacy = { id: LEGACY_COMPANY_ID, name: 'СМ ТЕХНО', role: 'observer', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } };
    let accessRevoked = false;
    let unrelatedDenied = false;
    saveAuthSessionToStorage(session('observer-session', observer));
    window.history.replaceState(null, '', '/crm');
    server.use(
      http.get('/api/auth/me', () => HttpResponse.json({ user: observer })),
      http.get('/api/companies', async () => {
        if (accessRevoked) {
          await refresh.promise;
          return HttpResponse.json({ items: [legacy], isOwner: false });
        }
        return HttpResponse.json({ isOwner: false, items: [
          { id: companyId, name: 'SIRNICE', role: 'observer', isLegacy: false, timezone: 'Europe/Moscow', capabilities: { onec: false } },
          legacy,
        ] });
      }),
      http.get('/api/crm/clients', ({ request }) => {
        if (request.headers.get('x-company-id') !== companyId
            || request.headers.get('authorization') !== 'Bearer observer-session' || accessRevoked) {
          return HttpResponse.json({ detail: 'Компания недоступна.' }, { status: 403 });
        }
        if (unrelatedDenied) return HttpResponse.json({ detail: 'Недостаточно прав.' }, { status: 403 });
        return HttpResponse.json({ items: ['Доступная карточка клиента'] });
      }),
    );

    function ClientRecords() {
      const [items, setItems] = useState<string[]>([]);
      const [failed, setFailed] = useState(0);
      const load = (headers?: HeadersInit) => {
        void requestJsonWithInit<{ items: string[] }>('/api/crm/clients', { headers }, 'Ошибка CRM')
          .then((result) => setItems(result.items), () => setFailed((count) => count + 1));
      };
      return (
        <div>
          <button type="button" onClick={() => load()}>Обновить CRM</button>
          <button type="button" onClick={() => load({ 'X-Company-Id': LEGACY_COMPANY_ID })}>Проверить другую компанию</button>
          <button type="button" onClick={() => load({ Authorization: 'Bearer old-observer-session' })}>Проверить другую сессию</button>
          {items.map((item) => <p key={item}>{item}</p>)}
          <output>{failed}</output>
        </div>
      );
    }

    render(<AuthProvider><ClientRecords /></AuthProvider>);
    const update = await screen.findByRole('button', { name: 'Обновить CRM' });
    await userEvent.click(update);
    expect(await screen.findByText('Доступная карточка клиента')).toBeVisible();

    await userEvent.click(screen.getByRole('button', { name: 'Проверить другую компанию' }));
    expect(await screen.findByText('1')).toBeVisible();
    await userEvent.click(screen.getByRole('button', { name: 'Проверить другую сессию' }));
    expect(await screen.findByText('2')).toBeVisible();
    unrelatedDenied = true;
    await userEvent.click(update);
    expect(await screen.findByText('3')).toBeVisible();
    expect(screen.getByText('Доступная карточка клиента')).toBeVisible();

    accessRevoked = true;
    await userEvent.click(update);
    expect(await screen.findByRole('heading', { name: 'Доступ к компании' })).toBeVisible();
    expect(screen.queryByText('Доступная карточка клиента')).not.toBeInTheDocument();
    await act(async () => refresh.resolve());
    expect(await screen.findByRole('link', { name: 'СМ ТЕХНО' })).toBeVisible();
    expect(loadAuthSessionFromStorage()?.token).toBe('observer-session');
  });

  test('canceling a switch with unsaved edits keeps the tab and its requests in the original company', async () => {
    const { tenantId, orderScopes } = seedCompanyAccess();
    function UnsavedEditor() {
      const guard = useSettingsDirtyState(true);
      return <><CompanySwitcher /><Identity />{guard.confirming && <button onClick={guard.cancel}>Отменить переход</button>}</>;
    }
    render(<AuthProvider><UnsavedEditor /></AuthProvider>);
    const switcher = await screen.findByRole('combobox', { name: 'Компания' });
    await userEvent.selectOptions(switcher, LEGACY_COMPANY_ID);
    await userEvent.click(await screen.findByRole('button', { name: 'Отменить переход' }));
    expect(switcher).toHaveValue(tenantId);
    expect(window.sessionStorage.getItem('sm-techno-active-company:7')).toBe(tenantId);
    expect(window.location.pathname).toBe('/');
    await userEvent.click(screen.getByRole('button', { name: 'Запросить заказы' }));
    expect(await screen.findByText('Доступ запрещён без завершения сессии')).toBeVisible();
    expect(orderScopes).toEqual([{ header: tenantId, query: null }]);
  });

  test('renders a compact login without marketing copy', async () => {
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );

    expect(
      await screen.findByRole('button', { name: /^Войти$/ }),
    ).toBeVisible();
    expect(
      screen.queryByText('Локальный прайс и заказы'),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Добро пожаловать')).not.toBeInTheDocument();
    expect(
      screen.queryByText('Подключаем рабочее место'),
    ).not.toBeInTheDocument();
  });

  test('shows an invalid-login error, then stores a successful session', async () => {
    const admin = account(1, 'admin', 'admin');
    server.use(
      http.post('/api/auth/login', async ({ request }) => {
        const body = (await request.json()) as { password: string };
        if (body.password !== 'correct-password') {
          return HttpResponse.json(
            { detail: 'Неверный логин или пароль.' },
            { status: 401 },
          );
        }
        return HttpResponse.json(session('admin-token', admin));
      }),
    );
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );

    await user.type(screen.getByLabelText('Логин'), ' admin ');
    await user.type(screen.getByLabelText('Пароль'), 'wrong-password');
    await user.click(screen.getByRole('button', { name: /^Войти$/ }));
    expect(await screen.findByText('Неверный логин или пароль.')).toBeVisible();

    await user.clear(screen.getByLabelText('Пароль'));
    await user.type(screen.getByLabelText('Пароль'), 'correct-password');
    await user.click(screen.getByRole('button', { name: /^Войти$/ }));

    expect(await screen.findByText('admin:admin')).toBeVisible();
    expect(loadAuthSessionFromStorage()).toEqual(session('admin-token', admin));
  });

  test("verifies a saved session and uses the server's current role", async () => {
    const stored = account(1, 'operator', 'user');
    const current = account(1, 'operator', 'admin');
    saveAuthSessionToStorage(session('operator-token', stored));
    server.use(
      http.get('/api/auth/me', ({ request }) => {
        expect(request.headers.get('authorization')).toBe(
          'Bearer operator-token',
        );
        return HttpResponse.json({ user: current });
      }),
      // The default fixture derives the company role from the stored session, which is stale while both requests run together.
      http.get('/api/companies', () => HttpResponse.json({
        isOwner: false,
        items: [{ id: LEGACY_COMPANY_ID, name: 'СМ ТЕХНО', role: 'admin', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } }],
      })),
    );

    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );

    expect(screen.getByAltText('СМ Техно')).toBeVisible();
    expect(await screen.findByText('operator:admin')).toBeVisible();
    expect(screen.queryByText('operator:user')).not.toBeInTheDocument();
    expect(loadAuthSessionFromStorage()?.user.role).toBe('admin');
  });

  test('the saved-session check and the company list are requested in parallel', async () => {
    const operator = account(1, 'operator', 'user');
    saveAuthSessionToStorage(session('operator-token', operator));
    const companiesRequested = deferred<void>();
    let companiesSeenWhileMePending = false;
    server.use(
      http.get('/api/auth/me', async () => {
        companiesSeenWhileMePending = await Promise.race([
          companiesRequested.promise.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 400)),
        ]);
        return HttpResponse.json({ user: operator });
      }),
      http.get('/api/companies', () => {
        companiesRequested.resolve();
        return HttpResponse.json({
          isOwner: false,
          items: [{ id: LEGACY_COMPANY_ID, name: 'СМ ТЕХНО', role: 'manager', isLegacy: true, timezone: 'Europe/Moscow', capabilities: { onec: true } }],
        });
      }),
    );

    render(<AuthProvider><Identity /></AuthProvider>);

    expect(await screen.findByText('operator:user')).toBeVisible();
    expect(companiesSeenWhileMePending).toBe(true);
  });

  test('a current 401 logs out, while a 403 keeps the session', async () => {
    const operator = account(2, 'operator');
    saveAuthSessionToStorage(session('operator-token', operator));
    let orderStatus = 403;
    server.use(
      http.get('/api/auth/me', () => HttpResponse.json({ user: operator })),
      http.get('/api/orders', () =>
        HttpResponse.json(
          {
            detail:
              orderStatus === 401
                ? 'Сессия недействительна.'
                : 'Доступ запрещён.',
          },
          { status: orderStatus },
        ),
      ),
    );
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );
    await screen.findByText('operator:user');

    await user.click(screen.getByRole('button', { name: 'Запросить заказы' }));
    expect(
      await screen.findByText('Доступ запрещён без завершения сессии'),
    ).toBeVisible();
    expect(screen.getByText('operator:user')).toBeVisible();

    orderStatus = 401;
    await user.click(screen.getByRole('button', { name: 'Запросить заказы' }));
    expect(
      await screen.findByRole('button', { name: /^Войти$/ }),
    ).toBeVisible();
    expect(loadAuthSessionFromStorage()).toBeNull();
  });

  test('logout clears local auth even when the server request fails', async () => {
    const operator = account(2, 'operator');
    saveAuthSessionToStorage(session('operator-token', operator));
    server.use(
      http.get('/api/auth/me', () => HttpResponse.json({ user: operator })),
      http.post('/api/auth/logout', () => HttpResponse.error()),
    );
    const user = userEvent.setup();
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );
    await screen.findByText('operator:user');
    const draftKey = requestDraftKey(operator.id, LEGACY_COMPANY_ID, '/api/requests/7', 'messages');
    writeRequestDraft(draftKey, {
      text: 'Частный черновик', due: { preset: 'none', value: '' },
      files: [new File(['private'], 'private.txt')],
    });

    await user.click(screen.getByRole('button', { name: 'Выйти' }));

    expect(
      await screen.findByRole('button', { name: /^Войти$/ }),
    ).toBeVisible();
    expect(loadAuthSessionFromStorage()).toBeNull();
    expect(window.sessionStorage.getItem(draftKey)).toBeNull();
    expect(readRequestDraft(draftKey)).toMatchObject({ text: '', files: [] });
  });

  test('an external-tab logout immediately clears the rendered session', async () => {
    const operatorSession = session('operator-token', account(2, 'operator'));
    saveAuthSessionToStorage(operatorSession);
    server.use(
      http.get('/api/auth/me', () =>
        HttpResponse.json({ user: operatorSession.user }),
      ),
    );
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );
    await screen.findByText('operator:user');

    const oldValue = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    window.localStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: AUTH_SESSION_STORAGE_KEY,
        oldValue,
        newValue: null,
      }),
    );

    expect(
      await screen.findByRole('button', { name: /^Войти$/ }),
    ).toBeVisible();
  });

  test('a delayed verification from account A cannot overwrite an external switch to B', async () => {
    const accountA = session('token-a', account(1, 'account-a'));
    const accountB = session('token-b', account(2, 'account-b', 'admin'));
    const aStarted = deferred<void>();
    const releaseA = deferred<void>();
    saveAuthSessionToStorage(accountA);
    server.use(
      http.get('/api/auth/me', async ({ request }) => {
        if (request.headers.get('authorization') === 'Bearer token-a') {
          aStarted.resolve();
          await releaseA.promise;
          return HttpResponse.json({ user: accountA.user });
        }
        return HttpResponse.json({ user: accountB.user });
      }),
    );
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );
    await aStarted.promise;

    const oldValue = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    const newValue = JSON.stringify(accountB);
    window.localStorage.setItem(AUTH_SESSION_STORAGE_KEY, newValue);
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: AUTH_SESSION_STORAGE_KEY,
        oldValue,
        newValue,
      }),
    );
    releaseA.resolve();

    expect(await screen.findByText('account-b:admin')).toBeVisible();
    expect(screen.queryByText('account-a:user')).not.toBeInTheDocument();
    expect(loadAuthSessionFromStorage()).toEqual(accountB);
  });

  test('a delayed login for A cannot overwrite an external switch to B', async () => {
    const accountA = session('token-a', account(1, 'account-a'));
    const accountB = session('token-b', account(2, 'account-b', 'admin'));
    const loginStarted = deferred<void>();
    const releaseLogin = deferred<void>();
    const loginResponded = deferred<void>();
    server.use(
      http.post('/api/auth/login', async () => {
        loginStarted.resolve();
        await releaseLogin.promise;
        loginResponded.resolve();
        return HttpResponse.json(accountA);
      }),
      http.get('/api/auth/me', ({ request }) => {
        expect(request.headers.get('authorization')).toBe('Bearer token-b');
        return HttpResponse.json({ user: accountB.user });
      }),
    );
    render(
      <AuthProvider>
        <Identity />
      </AuthProvider>,
    );

    await userEvent.type(screen.getByLabelText('Логин'), 'account-a');
    await userEvent.type(screen.getByLabelText('Пароль'), 'account-a-password');
    await userEvent.click(screen.getByRole('button', { name: /^Войти$/ }));
    await loginStarted.promise;

    await act(async () => {
      const oldValue = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
      saveAuthSessionToStorage(accountB);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_SESSION_STORAGE_KEY,
          oldValue,
          newValue: JSON.stringify(accountB),
        }),
      );
    });
    expect(await screen.findByText('account-b:admin')).toBeVisible();

    await act(async () => {
      releaseLogin.resolve();
      await loginResponded.promise;
    });
    expect(screen.getByText('account-b:admin')).toBeVisible();
    expect(screen.queryByText('account-a:user')).not.toBeInTheDocument();
    expect(loadAuthSessionFromStorage()).toEqual(accountB);
  });

  test('a delayed manual refresh from A cannot restore A after an external switch to B', async () => {
    const accountA = session('token-a', account(1, 'account-a', 'admin'));
    const accountB = session('token-b', account(2, 'account-b'));
    const refreshStarted = deferred<void>();
    const releaseRefresh = deferred<void>();
    const refreshDone = deferred<void>();
    let accountACalls = 0;
    saveAuthSessionToStorage(accountA);
    server.use(
      http.get('/api/auth/me', async ({ request }) => {
        if (request.headers.get('authorization') === 'Bearer token-a') {
          accountACalls += 1;
          if (accountACalls === 2) {
            refreshStarted.resolve();
            await releaseRefresh.promise;
          }
          return HttpResponse.json({ user: accountA.user });
        }
        return HttpResponse.json({ user: accountB.user });
      }),
    );
    render(
      <AuthProvider>
        <Identity onActionDone={refreshDone.resolve} />
      </AuthProvider>,
    );
    await screen.findByText('account-a:admin');

    await userEvent.click(
      screen.getByRole('button', { name: 'Обновить пользователя' }),
    );
    await refreshStarted.promise;
    await act(async () => {
      const oldValue = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
      saveAuthSessionToStorage(accountB);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_SESSION_STORAGE_KEY,
          oldValue,
          newValue: JSON.stringify(accountB),
        }),
      );
    });
    await screen.findByText('account-b:user');

    await act(async () => {
      releaseRefresh.resolve();
      await refreshDone.promise;
    });
    expect(loadAuthSessionFromStorage()).toEqual(accountB);
    expect(screen.getByText('account-b:user')).toBeVisible();
  });

  test('a delayed logout from A cannot delete an externally established B session', async () => {
    const accountA = session('token-a', account(1, 'account-a', 'admin'));
    const accountB = session('token-b', account(2, 'account-b'));
    const logoutStarted = deferred<void>();
    const releaseLogout = deferred<void>();
    const logoutDone = deferred<void>();
    saveAuthSessionToStorage(accountA);
    server.use(
      http.get('/api/auth/me', ({ request }) =>
        HttpResponse.json({
          user:
            request.headers.get('authorization') === 'Bearer token-a'
              ? accountA.user
              : accountB.user,
        }),
      ),
      http.post('/api/auth/logout', async () => {
        logoutStarted.resolve();
        await releaseLogout.promise;
        return HttpResponse.json({ ok: true });
      }),
    );
    render(
      <AuthProvider>
        <Identity onActionDone={logoutDone.resolve} />
      </AuthProvider>,
    );
    await screen.findByText('account-a:admin');

    await userEvent.click(screen.getByRole('button', { name: 'Выйти' }));
    await logoutStarted.promise;
    await act(async () => {
      const oldValue = window.localStorage.getItem(AUTH_SESSION_STORAGE_KEY);
      saveAuthSessionToStorage(accountB);
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: AUTH_SESSION_STORAGE_KEY,
          oldValue,
          newValue: JSON.stringify(accountB),
        }),
      );
    });
    await screen.findByText('account-b:user');

    await act(async () => {
      releaseLogout.resolve();
      await logoutDone.promise;
    });
    expect(loadAuthSessionFromStorage()).toEqual(accountB);
    expect(screen.getByText('account-b:user')).toBeVisible();
  });
});
