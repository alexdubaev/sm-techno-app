'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/components/auth-provider';
import { useUiTheme } from '@/hooks/use-ui-theme';
import { ApiRequestError } from '@/lib/api';
import { mailRequest, notifyMailChanged, validMailLaunchUrl, type MailAccount } from '@/lib/mail';

type AccountResponse = { account: MailAccount | null };
type LaunchResponse = { ticket: string; launchUrl: string };
type FrameState = 'loading' | 'ready' | 'error';
type MailMode = 'inbox' | 'settings';
// Сессия Roundcube живёт 15 минут (session_lifetime): скрытая дольше почта запускается заново при показе.
const HIDDEN_SESSION_LIMIT_MS = 15 * 60_000;
const fieldClass = 'h-11 w-full rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]';

const MAIL_PATH = '/crm/mail';

// Живой контейнер почты принадлежит layout CRM: на других маршрутах он скрыт, а не размонтирован.
export function MailInboxHost() {
  const pathname = usePathname();
  const { companyId, user } = useAuth();
  const active = pathname === MAIL_PATH || Boolean(pathname?.startsWith(`${MAIL_PATH}/`));
  const key = companyId && user?.id ? `${companyId}:${user.id}` : '';
  const [mountedKey, setMountedKey] = useState('');
  // A company or user change while mail is hidden forgets the old frame instead of reviving it later.
  if (mountedKey !== key && (active ? key : '') !== mountedKey) setMountedKey(active ? key : '');
  if (!key || mountedKey !== key) return null;
  return <div className={active ? 'contents' : 'hidden'}><MailScreen mode="inbox" visible={active} /></div>;
}

export function MailScreen({ mode, visible = true }: { mode: MailMode; visible?: boolean }) {
  const { companies, company, companyId, selectCompany, user } = useAuth();
  if (!companyId || !company || !['admin', 'manager'].includes(company.role)) {
    return <section className="crm-panel p-5"><h1 className="text-lg font-semibold">Почта CRM</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">У вас нет доступа к почте этой компании.</p></section>;
  }
  const mailCompanies = companies.filter(({ role }) => role === 'admin' || role === 'manager');
  return <>
    {mailCompanies.length > 1 ? (
      // В CRM-оболочке на экранах от md выбор компании уже есть в меню разделов, второй селектор не нужен.
      <label className={`mb-2 flex shrink-0 items-center gap-2 text-sm font-medium ${mode === 'inbox' ? 'md:hidden' : ''}`}>
        Компания
        <select className={`${fieldClass} max-w-56`} value={companyId} onChange={(event) => selectCompany(event.target.value)}>
          {mailCompanies.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    ) : mode === 'settings' ? <p className="mb-2 text-sm">Компания · {company.name}</p> : null}
    <MailWorkspace key={`${companyId}:${user.id}`} companyId={companyId} mode={mode} visible={visible} isAdmin={company.role === 'admin'} />
  </>;
}

function isAccessFailure(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 401 || error.status === 403);
}

function MailWorkspace({ companyId, mode, isAdmin, visible }: { companyId: string; mode: MailMode; isAdmin: boolean; visible: boolean }) {
  const theme = useUiTheme();
  const [account, setAccount] = useState<MailAccount | null>(null);
  // Входящие не ждут запроса учётной записи: «ящик не подключён» приходит ответом запуска.
  const [loading, setLoading] = useState(mode === 'settings');
  const [blocked, setBlocked] = useState(false);
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [address, setAddress] = useState('');
  const [password, setPassword] = useState('');
  const [domain, setDomain] = useState('');
  const [provider, setProvider] = useState<'yandex' | 'reg_ru'>('yandex');
  const [profileMessage, setProfileMessage] = useState('');
  const [frameState, setFrameState] = useState<FrameState>('loading');
  const [frameAttempt, setFrameAttempt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const expectedOriginRef = useRef('');
  const visibleRef = useRef(visible);
  useEffect(() => { visibleRef.current = visible; }, [visible]);

  const loadAccount = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await mailRequest<AccountResponse>('/account', companyId, { signal });
      if (signal?.aborted) return;
      setAccount(result.account);
      setError('');
    } catch (cause) {
      if (!signal?.aborted) {
        if (isAccessFailure(cause)) setAccount(null);
        setError(cause instanceof Error ? cause.message : 'Не удалось загрузить подключение.');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [companyId]);
  const loadAccountEffect = useEffectEvent((signal: AbortSignal) => { void loadAccount(signal); });

  useEffect(() => {
    if (mode !== 'settings') return;
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) loadAccountEffect(controller.signal); });
    return () => controller.abort();
  }, [loadAccount, mode]);

  const runAccountAction = async (action: () => Promise<AccountResponse>) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      setAccount(result.account);
      setPassword('');
      notifyMailChanged();
    } catch (cause) {
      if (isAccessFailure(cause)) {
        setAccount(null);
        setPassword('');
      }
      setError(cause instanceof Error ? cause.message : 'Не удалось выполнить действие.');
    } finally { setBusy(false); }
  };

  const connect = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runAccountAction(() => mailRequest<AccountResponse>('/account', companyId, { method: 'POST', body: JSON.stringify({ address, password }) }));
  };
  const rotate = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runAccountAction(() => mailRequest<AccountResponse>('/account/password', companyId, { method: 'PUT', body: JSON.stringify({ password }) }));
  };
  const disconnect = () => {
    if (busy) return;
    void runAccountAction(() => mailRequest<AccountResponse>('/account', companyId, { method: 'DELETE' }));
  };

  useEffect(() => {
    if (mode !== 'inbox' || blocked || expired) return;
    let active = true;
    const controller = new AbortController();
    let launchOrigin = '';
    let form: HTMLFormElement | null = null;
    let ticketInput: HTMLInputElement | null = null;
    const clearTicket = () => {
      if (ticketInput) ticketInput.value = '';
      form?.remove();
      ticketInput = null;
      form = null;
    };
    const timer = window.setTimeout(() => fail(), 20_000);
    const fail = () => {
      if (!active) return;
      controller.abort();
      window.clearTimeout(timer);
      clearTicket();
      if (!visibleRef.current) setExpired(true);
      else setFrameState('error');
    };
    const onMessage = (event: MessageEvent) => {
      if (!active || event.origin !== launchOrigin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.type === 'sm-techno-mail' && event.data.status === 'ready') {
        window.clearTimeout(timer);
        clearTicket();
        setFrameState('ready');
      } else if (event.data?.type === 'sm-techno-mail' && event.data.status === 'denied') fail();
    };
    window.addEventListener('message', onMessage);
    void mailRequest<LaunchResponse>('/launch', companyId, { method: 'POST', signal: controller.signal }).then((grant) => {
      if (!active || !frame.current) return;
      const target = validMailLaunchUrl(grant.launchUrl);
      if (!target || !grant.ticket || grant.ticket.length > 4096) { fail(); return; }
      launchOrigin = target.origin;
      expectedOriginRef.current = target.origin;
      const launchForm = document.createElement('form');
      const ticket = document.createElement('input');
      launchForm.hidden = true;
      launchForm.method = 'POST';
      launchForm.action = target.url;
      launchForm.target = frame.current.name;
      ticket.type = 'hidden';
      ticket.name = 'crm_ticket';
      ticket.value = grant.ticket;
      launchForm.append(ticket);
      document.body.append(launchForm);
      form = launchForm;
      ticketInput = ticket;
      launchForm.submit();
    }).catch((cause) => {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiRequestError && cause.status === 404) {
        window.clearTimeout(timer);
        setBlocked(true);
        return;
      }
      if (isAccessFailure(cause)) {
        setBlocked(true);
        setError(cause.message);
      }
      fail();
    });
    return () => {
      active = false;
      controller.abort();
      window.clearTimeout(timer);
      clearTicket();
      window.removeEventListener('message', onMessage);
    };
  }, [blocked, companyId, expired, frameAttempt, mode]);

  useEffect(() => {
    if (mode !== 'inbox' || visible) return;
    const timer = window.setTimeout(() => setExpired(true), HIDDEN_SESSION_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, [mode, visible]);

  if (mode === 'inbox' && visible && expired) {
    setExpired(false);
    setBlocked(false);
    setError('');
    setFrameState('loading');
    setFrameAttempt((value) => value + 1);
  }

  useEffect(() => {
    if (frameState === 'ready' && expectedOriginRef.current) frame.current?.contentWindow?.postMessage({ type: 'sm-techno-mail-theme', theme }, expectedOriginRef.current);
  }, [frameState, theme]);

  const saveDomainProfile = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    setProfileMessage('');
    try {
      const result = await mailRequest<{ domain: string; provider: string }>(`/domain-profiles/${encodeURIComponent(domain.trim().toLowerCase())}`, companyId, { method: 'PUT', body: JSON.stringify({ provider }) });
      setProfileMessage(`Профиль для ${result.domain} сохранён.`);
      setDomain('');
    } catch (cause) {
      if (isAccessFailure(cause)) { setAccount(null); setPassword(''); }
      setProfileMessage(cause instanceof Error ? cause.message : 'Не удалось сохранить профиль.');
    }
  };

  if (loading) return <section aria-label="Почта" className="crm-panel p-5"><output>Проверяем подключение…</output></section>;
  if (mode === 'inbox') {
    if (expired) return null;
    if (blocked) return <section aria-label="Почта" className="crm-panel space-y-2 p-4">
      {error ? <p role="alert">{error}</p> : <>
        <p className="font-semibold">Почтовый ящик не подключён.</p>
        <p className="text-sm text-[var(--text-secondary)]">Подключение доступно в разделе «Настройки → Почта».</p>
      </>}
    </section>;
    return <section aria-label="Почтовый ящик" className={`${visible ? 'crm-mail-inbox ' : ''}crm-panel relative overflow-hidden`}>
      {frameState !== 'ready' && <div className="absolute inset-0 z-10 grid place-items-center bg-[var(--panel-bg)]/90 p-4 text-center">
        <div>
          <p role={frameState === 'error' ? 'alert' : 'status'}>{frameState === 'error' ? 'Не удалось открыть почту.' : 'Открываем почту…'}</p>
          {frameState === 'error' && <button type="button" className="app-action-button app-action-button--secondary app-action-button--compact mt-3" onClick={() => { setFrameState('loading'); setFrameAttempt((value) => value + 1); }}>Повторить</button>}
        </div>
      </div>}
      <iframe ref={frame} key={frameAttempt} name={`crm-mail-${companyId}`} title="Почта CRM" referrerPolicy="no-referrer" sandbox="allow-downloads allow-forms allow-popups allow-same-origin allow-scripts" className="block h-full w-full border-0" />
    </section>;
  }

  return <div className="crm-mail-settings space-y-3 text-[var(--text-primary)]">
    <section aria-label="Подключение ящика" className="app-surface space-y-4 rounded-2xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-4 sm:p-5">
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!account ? <form onSubmit={connect} className="max-w-xl space-y-3">
        <label className="block space-y-1 text-sm"><span>Адрес электронной почты</span><input required type="email" autoComplete="email" value={address} onChange={(event) => setAddress(event.target.value)} className={fieldClass} /></label>
        <label className="block space-y-1 text-sm"><span>Пароль почты</span><input required type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className={fieldClass} /></label>
        <p className="text-sm text-[var(--text-secondary)]">Для Яндекса используйте отдельный пароль приложения «Почта» для этого ящика.</p>
        <button type="submit" disabled={busy || !address.trim() || !password} className="app-action-button app-action-button--compact">{busy ? 'Проверяем…' : 'Подключить ящик'}</button>
      </form> : <>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-[var(--text-secondary)]">Подключённый ящик</p>
            <p className="font-medium [overflow-wrap:anywhere]">{account.address}</p>
          </div>
          <button type="button" disabled={busy} className="app-action-button app-action-button--secondary app-action-button--compact" onClick={disconnect}>Отключить</button>
        </div>
        <details className="border-t border-[var(--border-color)] pt-3">
          <summary className="cursor-pointer font-semibold">Сменить пароль</summary>
          <form onSubmit={rotate} className="mt-3 flex max-w-xl flex-wrap items-end gap-2">
            <label className="min-w-0 basis-56 grow space-y-1 text-sm">
              <span>Новый пароль почты</span>
              <input required type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className={fieldClass} />
            </label>
            <button type="submit" disabled={busy || !password} className="app-action-button app-action-button--secondary app-action-button--compact">Обновить пароль</button>
          </form>
        </details>
      </>}
    </section>
    {isAdmin && <details className="app-surface rounded-2xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-4 sm:p-5">
      <summary className="min-h-11 cursor-pointer py-2 font-semibold">Профили доменов почты</summary>
      <p className="mt-3 text-sm text-[var(--text-secondary)]">Укажите провайдера здесь, если CRM не смогла определить его по адресу ящика.</p>
      <form onSubmit={saveDomainProfile} className="mt-3 flex max-w-xl flex-wrap items-end gap-3">
        <label className="min-w-0 basis-48 grow space-y-1 text-sm"><span>Домен</span><input required pattern={String.raw`[A-Za-z0-9.\-]+`} value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="example.ru" className={fieldClass} /></label>
        <label className="space-y-1 text-sm"><span>Профиль</span><select value={provider} onChange={(event) => setProvider(event.target.value as 'yandex' | 'reg_ru')} className={fieldClass}><option value="yandex">Яндекс</option><option value="reg_ru">Рег.ру</option></select></label>
        <button type="submit" disabled={!domain.trim()} className="app-action-button app-action-button--secondary app-action-button--compact">Сохранить профиль</button>
      </form>
      {profileMessage && <output className="mt-3 block text-sm">{profileMessage}</output>}
    </details>}
  </div>;
}
