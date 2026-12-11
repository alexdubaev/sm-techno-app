'use client';

import Image from 'next/image';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import {
  ApiRequestError,
  COMPANY_ACCESS_LOST_EVENT,
  fetchCompanyAccess,
  fetchCurrentUser,
  invalidateApiCache,
  loginAppUser,
  logoutAppUser,
} from '@/lib/api';
import { bootstrapAuthSession } from '@/lib/auth-session';
import { clearPendingRequestCreations } from '@/components/requests/request-create-attempt';
import { clearRequestDrafts } from '@/components/supply/request-drafts';
import {
  COMPANY_SWITCH_REQUEST,
  companyHome,
  getActiveCompanyId,
  rememberTabCompany,
  resolveTabCompany,
  setActiveCompanyId,
  withCompanyContext,
  type Company,
  type CompanyAccess,
} from '@/lib/company-context';
import type { AppUser } from '@/lib/types';
import {
  AUTH_SESSION_STORAGE_KEY,
  clearAuthSessionFromStorage,
  clearCurrentUserSessionData,
  loadAuthSessionFromStorage,
  saveAuthSessionToStorage,
  type StoredAuthSession,
} from '@/lib/storage';

type AuthContextValue = {
  user: AppUser;
  isAdmin: boolean;
  isObserver: boolean;
  canViewAdminData?: boolean;
  company: Company | null;
  companyId: string | null;
  companies: Company[];
  isOwner: boolean;
  selectCompany: (companyId: string) => void;
  refreshCompanies: () => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function storedToken(value: string | null) {
  try {
    return value ? (JSON.parse(value) as Partial<StoredAuthSession> | null)?.token : undefined;
  } catch {
    return undefined;
  }
}

async function revokeMailBeforeSwitch(companyId: string, role?: Company['role']) {
  if (role === 'observer' || role === 'supplier') return;
  try {
    const token = loadAuthSessionFromStorage()?.token;
    if (!token) return;
    await fetch('/api/mail/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'X-Company-Id': companyId },
      cache: 'no-store', keepalive: true, signal: AbortSignal.timeout(800),
    });
  } catch {
    // The next authenticated request in the new company also invalidates the previous grant.
  }
}

function rememberCompany(userId: number, companyId: string) {
  try { rememberTabCompany(userId, companyId); } catch { /* The URL also carries the selected company. */ }
}

function clearCrmSessionData() {
  clearRequestDrafts();
  clearPendingRequestCreations();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const [session, setSession] = useState<StoredAuthSession | null>(null);
  const [isBooting, setIsBooting] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [access, setAccess] = useState<CompanyAccess | null>(null);
  const [company, setCompany] = useState<Company | null>(null);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const sessionRevisionRef = useRef(0);
  const companyReloadRevisionRef = useRef(0);

  const loadCompanies = useCallback(async (userId: number, isCurrentSession: () => boolean) => {
    const revision = ++companyReloadRevisionRef.current;
    const isCurrent = () => isCurrentSession() && companyReloadRevisionRef.current === revision;
    try {
      const nextAccess = await fetchCompanyAccess();
      if (!isCurrent()) return;
      let nextCompany: Company | null;
      let previousCompany = getActiveCompanyId();
      try {
        nextCompany = resolveTabCompany(nextAccess.items, userId);
      } catch {
        // resolveTabCompany reads storage only after resolving explicit links and legacy records.
        nextCompany = nextAccess.items[0] ?? null;
      }
      try {
        previousCompany ??= window.sessionStorage.getItem(`sm-techno-active-company:${userId}`);
      } catch { /* Browser storage is optional. */ }
      if (previousCompany && previousCompany !== nextCompany?.id) {
        const previousRole = nextAccess.items.find(({ id }) => id === previousCompany)?.role;
        await revokeMailBeforeSwitch(previousCompany, previousRole);
        if (!isCurrent()) return;
        invalidateApiCache();
      }
      setActiveCompanyId(nextCompany?.id ?? null);
      if (nextCompany) rememberCompany(userId, nextCompany.id);
      setAccess(nextAccess);
      setCompany(nextCompany);
      setCompanyError(null);
    } catch (error) {
      if (!isCurrent()) return;
      setActiveCompanyId(null);
      setAccess(null);
      setCompany(null);
      setCompanyError(error instanceof Error ? error.message : 'Не удалось загрузить список компаний.');
    }
  }, []);

  const resetSession = useCallback((message?: string) => {
    sessionRevisionRef.current += 1;
    invalidateApiCache();
    clearCurrentUserSessionData();
    clearCrmSessionData();
    clearAuthSessionFromStorage();
    setActiveCompanyId(null);
    setAccess(null);
    setCompany(null);
    setCompanyError(null);
    setSession(null);
    setIsBooting(false);
    setLoginError(message ?? null);
  }, []);

  useEffect(() => {
    let isActive = true;
    const revision = sessionRevisionRef.current + 1;
    sessionRevisionRef.current = revision;

    async function bootstrapSession() {
      const savedSession = loadAuthSessionFromStorage();
      if (!savedSession) {
        if (isActive) {
          setIsBooting(false);
        }
        return;
      }

      try {
        const isCurrent = () => isActive && sessionRevisionRef.current === revision;
        // Список компаний зависит только от сохранённого пользователя: запрашиваем вместе с проверкой сессии.
        // Если проверка завершит сессию, ревизия изменится и результат списка будет отброшен.
        await Promise.all([
          bootstrapAuthSession({
            fetchCurrentUser,
            isActive: isCurrent,
            resetSession,
            savedSession,
            saveAuthSession: saveAuthSessionToStorage,
            setSession,
          }),
          loadCompanies(savedSession.user.id, isCurrent),
        ]);
      } finally {
        if (isActive && sessionRevisionRef.current === revision) {
          setIsBooting(false);
        }
      }
    }

    void bootstrapSession();
    return () => {
      isActive = false;
    };
  }, [loadCompanies, resetSession]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    let isActive = true;
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== AUTH_SESSION_STORAGE_KEY) {
        return;
      }

      const revision = sessionRevisionRef.current + 1;
      sessionRevisionRef.current = revision;
      invalidateApiCache();
      const savedSession = loadAuthSessionFromStorage();

      if (!savedSession || storedToken(event.oldValue) !== savedSession.token) clearCrmSessionData();
      if (!savedSession) {
        clearCurrentUserSessionData();
        setActiveCompanyId(null);
        setAccess(null);
        setCompany(null);
        setCompanyError(null);
        setSession(null);
        setLoginError(null);
        setIsBooting(false);
        return;
      }

      setIsBooting(true);
      setLoginError(null);
      const isCurrent = () => isActive && sessionRevisionRef.current === revision;
      void Promise.all([
        bootstrapAuthSession({
          fetchCurrentUser,
          isActive: isCurrent,
          resetSession,
          savedSession,
          saveAuthSession: saveAuthSessionToStorage,
          setSession,
        }),
        loadCompanies(savedSession.user.id, isCurrent),
      ]).finally(() => {
        if (isActive && sessionRevisionRef.current === revision) {
          setIsBooting(false);
        }
      });
    };

    window.addEventListener('storage', handleStorage);
    return () => {
      isActive = false;
      window.removeEventListener('storage', handleStorage);
    };
  }, [loadCompanies, resetSession]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    const handleExpired = () => {
      resetSession('Сессия завершилась. Войдите заново.');
    };

    window.addEventListener(
      'sm-techno-auth-expired',
      handleExpired as EventListener,
    );
    const handlePageRestore = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', handlePageRestore);
    return () => {
      window.removeEventListener(
        'sm-techno-auth-expired',
        handleExpired as EventListener,
      );
      window.removeEventListener('pageshow', handlePageRestore);
    };
  }, [resetSession]);

  const selectedCompanyId = company?.id;
  const hasRestrictedCompanyRole = company?.role === 'observer' || company?.role === 'supplier';
  const sessionUserId = session?.user.id;

  useEffect(() => {
    if (!selectedCompanyId || sessionUserId === undefined) return;

    const handleCompanyAccessLost = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== selectedCompanyId || getActiveCompanyId() !== selectedCompanyId) return;

      const revision = sessionRevisionRef.current;
      invalidateApiCache();
      if (hasRestrictedCompanyRole) {
        setActiveCompanyId(null);
        setCompany(null);
        setAccess(null);
      }
      void loadCompanies(sessionUserId, () => sessionRevisionRef.current === revision);
    };
    window.addEventListener(COMPANY_ACCESS_LOST_EVENT, handleCompanyAccessLost);
    return () => window.removeEventListener(COMPANY_ACCESS_LOST_EVENT, handleCompanyAccessLost);
  }, [hasRestrictedCompanyRole, loadCompanies, selectedCompanyId, sessionUserId]);

  const handleLogin = useCallback(
    async (username: string, password: string) => {
      const revision = sessionRevisionRef.current;
      let completedCurrentLogin = false;
      setIsSubmitting(true);
      setLoginError(null);
      try {
        const nextSession = await loginAppUser({ username, password });
        if (sessionRevisionRef.current !== revision) {
          return;
        }
        completedCurrentLogin = true;
        sessionRevisionRef.current += 1;
        clearCrmSessionData();
        saveAuthSessionToStorage(nextSession);
        setSession(nextSession);
        setIsBooting(true);
        const loginRevision = sessionRevisionRef.current;
        await loadCompanies(nextSession.user.id, () => sessionRevisionRef.current === loginRevision);
      } catch (error: unknown) {
        if (
          sessionRevisionRef.current === revision ||
          loadAuthSessionFromStorage() === null
        ) {
          setLoginError(
            error instanceof ApiRequestError
              ? error.message
              : 'Сервис временно недоступен. Проверьте, что компьютер включён и приложение запущено, затем повторите вход.',
          );
        }
        throw error;
      } finally {
        setIsSubmitting(false);
        if (completedCurrentLogin || sessionRevisionRef.current === revision) {
          setIsBooting(false);
        }
      }
    },
    [loadCompanies],
  );

  const handleLogout = async () => {
    const revision = sessionRevisionRef.current;
    try {
      await logoutAppUser();
    } catch {
      // Even if the server session is already gone, we still clear the local state.
    } finally {
      if (sessionRevisionRef.current === revision) {
        resetSession();
      }
    }
  };

  const refreshUser = async () => {
    const current = loadAuthSessionFromStorage();
    if (!current) {
      resetSession();
      return;
    }

    const revision = sessionRevisionRef.current;
    const user = await fetchCurrentUser();
    if (
      sessionRevisionRef.current !== revision ||
      loadAuthSessionFromStorage()?.token !== current.token
    ) {
      return;
    }
    const nextSession: StoredAuthSession = {
      ...current,
      user,
    };
    saveAuthSessionToStorage(nextSession);
    setSession(nextSession);
    await loadCompanies(user.id, () => sessionRevisionRef.current === revision);
  };

  const refreshCompanies = async () => {
    const revision = sessionRevisionRef.current;
    if (session) await loadCompanies(session.user.id, () => sessionRevisionRef.current === revision);
  };

  const selectCompany = (companyId: string) => {
    const target = access?.items.find((item) => item.id === companyId);
    if (!session || !target || companyId === company?.id) return;
    const navigate = async () => {
      const current = sessionRevisionRef.current;
      if (company) await revokeMailBeforeSwitch(company.id, company.role);
      if (current !== sessionRevisionRef.current) return;
      rememberCompany(session.user.id, companyId);
      const keepMailPage = (pathname === '/crm/mail' || pathname === '/settings/mail')
        && (target.role === 'admin' || target.role === 'manager');
      // A fresh document cancels in-flight page work and resets data held outside React.
      window.location.assign(withCompanyContext(keepMailPage ? pathname : companyHome(target), companyId));
    };
    const accepted = window.dispatchEvent(new CustomEvent(COMPANY_SWITCH_REQUEST, {
      cancelable: true,
      detail: navigate,
    }));
    if (accepted) void navigate();
  };

  if (isBooting) {
    return <BootScreen />;
  }

  if (!session?.user) {
    return (
      <LoginScreen
        isSubmitting={isSubmitting}
        error={loginError}
        onLogin={handleLogin}
      />
    );
  }

  if (!company) {
    return (
      <main className="mx-auto max-w-lg space-y-4 p-6 text-[var(--text-primary)]">
        <h1 className="text-xl font-semibold">Доступ к компании</h1>
        <output className="block">{companyError ?? 'Компания недоступна. Выберите доступную компанию или обратитесь к администратору.'}</output>
        {access?.items.map((item) => (
          <a className="app-action-button app-action-button--secondary mr-2" key={item.id} href={withCompanyContext(companyHome(item), item.id)}>
            {item.name}
          </a>
        ))}
        <div className="flex flex-wrap gap-2">
          {companyError && <button className="app-action-button" type="button" onClick={() => void refreshCompanies()}>Повторить</button>}
          <button className="app-action-button app-action-button--secondary" type="button" onClick={() => void handleLogout()}>Выйти</button>
        </div>
      </main>
    );
  }

  const isSupplyRoute = pathname === '/supply' || pathname.startsWith('/supply/');
  if (company.role === 'supplier' && !isSupplyRoute) {
    return <SupplierHomeRedirect company={company} />;
  }
  if (isSupplyRoute && company.role !== 'admin' && company.role !== 'supplier') {
    return (
      <main className="mx-auto max-w-lg space-y-4 p-6 text-[var(--text-primary)]">
        <h1 className="text-xl font-semibold">Доска снабжения недоступна</h1>
        <a className="app-action-button app-action-button--secondary min-h-11" href={withCompanyContext('/requests', company.id)}>
          К заявкам
        </a>
      </main>
    );
  }
  const isAdmin = company.role === 'admin';
  const isObserver = company.role === 'observer';
  const value: AuthContextValue = {
    user: { ...session.user, role: company.role === 'manager' ? 'user' : company.role },
    isAdmin,
    isObserver,
    canViewAdminData: isAdmin || isObserver,
    company,
    companyId: company.id,
    companies: access?.items ?? [],
    isOwner: access?.isOwner ?? false,
    selectCompany,
    refreshCompanies,
    logout: handleLogout,
    refreshUser,
  };

  return <AuthContext.Provider key={`${session.user.id}:${company.id}:${company.role}`} value={value}>{children}</AuthContext.Provider>;
}

function SupplierHomeRedirect({ company }: { company: Company }) {
  const router = useRouter();
  const href = withCompanyContext(companyHome(company), company.id);
  useEffect(() => {
    router.replace(href);
  }, [href, router]);
  return (
    <main className="p-6">
      <a className="app-action-button" href={href}>Открыть снабжение</a>
    </main>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return context;
}

function BootScreen() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#07162E] px-5">
      <div className="flex flex-col items-center">
        <Image
          src="/logo.png"
          alt="СМ Техно"
          width={196}
          height={131}
          priority
        />
        <div className="mt-7 h-8 w-8 animate-spin rounded-full border-2 border-white/25 border-t-[var(--brand-yellow)]" />
      </div>
    </div>
  );
}

function LoginScreen({
  isSubmitting,
  error,
  onLogin,
}: {
  isSubmitting: boolean;
  error: string | null;
  onLogin: (username: string, password: string) => Promise<void>;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const submit = async (event: React.SyntheticEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!username.trim() || !password) {
      setLocalError('Введите логин и пароль.');
      return;
    }

    setLocalError(null);
    try {
      await onLogin(username.trim(), password);
    } catch {
      // The main error is already shown above the form.
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#07162E] px-5 py-8">
      <div className="flex w-full max-w-[360px] flex-col items-center">
        <Image
          src="/logo.png"
          alt="СМ Техно"
          width={214}
          height={143}
          priority
        />
        <section className="mt-7 w-full rounded-[24px] bg-white px-5 py-6 shadow-[0_24px_60px_rgba(0,0,0,0.22)] sm:px-6">
          {error || localError ? (
            <div className="mt-5 rounded-[14px] border border-[#F9D4D4] bg-[#FEF2F2] px-4 py-3 text-[12px] leading-5 text-[var(--stock-empty)]">
              {error || localError}
            </div>
          ) : null}

          <form className="flex flex-col gap-4" onSubmit={submit}>
            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                Логин
              </span>
              <input
                type="text"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="Введите логин"
                className="h-[48px] rounded-[16px] border border-[var(--border-color)] bg-white px-4 text-[14px] text-[var(--text-primary)] outline-none transition-all duration-200 placeholder:text-[#94A3B8] focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_4px_rgba(255,196,0,0.12)]"
              />
            </label>

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">
                Пароль
              </span>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="Введите пароль"
                  className="h-[48px] w-full rounded-[16px] border border-[var(--border-color)] bg-white px-4 pr-16 text-[14px] text-[var(--text-primary)] outline-none transition-all duration-200 placeholder:text-[#94A3B8] focus:border-[var(--brand-yellow)] focus:shadow-[0_0_0_4px_rgba(255,196,0,0.12)]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((current) => !current)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-[10px] px-2 py-1 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:bg-[#F8FAFD] hover:text-[var(--text-primary)]"
                >
                  {showPassword ? 'Скрыть' : 'Показать'}
                </button>
              </div>
            </label>

            <button
              type="submit"
              disabled={isSubmitting}
              className="app-action-button mt-1 h-[50px] rounded-[16px] px-5 text-[14px]"
            >
              {isSubmitting ? 'Входим...' : 'Войти'}
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
