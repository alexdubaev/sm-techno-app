'use client';

import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { useAuth } from '@/components/auth-provider';
import { useUiTheme } from '@/hooks/use-ui-theme';
import { ApiRequestError } from '@/lib/api';
import { mailRequest, notifyMailChanged, validMailLaunchUrl, type MailAccount } from '@/lib/mail';

type AccountResponse = { account: MailAccount | null };
type LaunchResponse = { ticket: string; launchUrl: string };
type FrameState = 'loading' | 'ready' | 'error';

export default function CrmMailPage() {
  const { company, companyId, user } = useAuth();
  if (!companyId || !company || !['admin', 'manager'].includes(company.role)) {
    return <section className="crm-panel p-5"><h1 className="text-lg font-semibold">Почта CRM</h1><p className="mt-2 text-sm text-[var(--text-secondary)]">У вас нет доступа к почте этой компании.</p></section>;
  }
  return <MailWorkspace key={`${companyId}:${user.id}`} companyId={companyId} userId={user.id} isAdmin={company.role === 'admin'} />;
}

function isAccessFailure(error: unknown) {
  return error instanceof ApiRequestError && (error.status === 401 || error.status === 403);
}

function MailWorkspace({ companyId, userId, isAdmin }: { companyId: string; userId: number; isAdmin: boolean }) {
  const theme = useUiTheme();
  const [account, setAccount] = useState<MailAccount | null>(null);
  const [loading, setLoading] = useState(true);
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
    const controller = new AbortController();
    void Promise.resolve().then(() => { if (!controller.signal.aborted) loadAccountEffect(controller.signal); });
    return () => controller.abort();
  }, [loadAccount]);

  const runAccountAction = async (action: () => Promise<AccountResponse>) => {
    setBusy(true);
    setError('');
    try {
      const result = await action();
      setAccount(result.account);
      setPassword('');
      setFrameState('loading');
      setFrameAttempt((value) => value + 1);
      notifyMailChanged();
    } catch (cause) {
      if (isAccessFailure(cause)) {
        setAccount(null);
        setPassword('');
        setFrameState('error');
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
    if (!account || loading) return;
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
      setFrameState('error');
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
    localStorage.setItem(`sm-techno-mail-grant:${userId}`, '1');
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
      if (isAccessFailure(cause)) {
        setAccount(null);
        setPassword('');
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
  }, [account, companyId, frameAttempt, loading, userId]);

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
  return <div className="space-y-3 text-[var(--text-primary)]">
    <section className="crm-panel space-y-4 p-4 sm:p-5">
      <div><h1 className="text-xl font-semibold">Почта CRM</h1><p className="mt-1 text-sm text-[var(--text-secondary)]">Личный рабочий ящик в текущей компании.</p></div>
      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {!account ? <form onSubmit={connect} className="max-w-xl space-y-3">
        <h2 className="text-base font-semibold">Подключить ящик</h2>
        <label className="block space-y-1 text-sm"><span>Адрес электронной почты</span><input required type="email" autoComplete="email" value={address} onChange={(event) => setAddress(event.target.value)} className="h-11 w-full rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label>
        <label className="block space-y-1 text-sm"><span>Пароль почты</span><input required type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="h-11 w-full rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label>
        <p className="text-sm text-[var(--text-secondary)]">Для Яндекса используйте отдельный пароль приложения «Почта» для этого ящика.</p>
        <button type="submit" disabled={busy || !address.trim() || !password} className="app-action-button">{busy ? 'Проверяем…' : 'Подключить ящик'}</button>
      </form> : <div className="flex flex-wrap items-center justify-between gap-3">
        <div><p className="text-sm text-[var(--text-secondary)]">Подключённый ящик</p><p className="font-medium">{account.address}</p></div>
        <div className="flex flex-wrap gap-2"><button type="button" className="app-action-button app-action-button--secondary" onClick={() => document.getElementById('mail-password')?.focus()}>Сменить пароль</button><button type="button" disabled={busy} className="app-action-button app-action-button--secondary" onClick={disconnect}>Отключить</button></div>
        <form onSubmit={rotate} className="flex w-full max-w-xl flex-wrap items-end gap-2"><label className="min-w-60 flex-1 space-y-1 text-sm"><span>Новый пароль почты</span><input id="mail-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} className="h-11 w-full rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label><button type="submit" disabled={busy || !password} className="app-action-button app-action-button--secondary">Обновить пароль</button></form>
      </div>}
    </section>
    {isAdmin && <details className="crm-panel p-4 sm:p-5"><summary className="cursor-pointer font-semibold">Профили доменов почты</summary><form onSubmit={saveDomainProfile} className="mt-4 flex flex-wrap items-end gap-3">
      <label className="min-w-48 flex-1 space-y-1 text-sm"><span>Домен</span><input required pattern="[A-Za-z0-9.-]+" value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="example.ru" className="h-11 w-full rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)] outline-none focus:border-[var(--brand-yellow)]" /></label>
      <label className="space-y-1 text-sm"><span>Профиль</span><select value={provider} onChange={(event) => setProvider(event.target.value as 'yandex' | 'reg_ru')} className="h-11 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] px-3 text-[var(--text-primary)]"><option value="yandex">Яндекс</option><option value="reg_ru">Рег.ру</option></select></label>
      <button type="submit" disabled={!domain.trim()} className="app-action-button app-action-button--secondary">Сохранить профиль</button>
    </form>{profileMessage && <output className="mt-3 block text-sm">{profileMessage}</output>}</details>}
    {account && <section aria-label="Почтовый ящик" className="crm-panel relative overflow-hidden">
      {frameState !== 'ready' && <div className="absolute inset-0 z-10 grid place-items-center bg-[var(--panel-bg)]/90 p-4 text-center"><div><p role={frameState === 'error' ? 'alert' : 'status'}>{frameState === 'error' ? 'Не удалось открыть почту.' : 'Открываем почту…'}</p>{frameState === 'error' && <button type="button" className="app-action-button app-action-button--secondary mt-3" onClick={() => { setFrameState('loading'); setFrameAttempt((value) => value + 1); }}>Повторить</button>}</div></div>}
      <iframe ref={frame} key={frameAttempt} name={`crm-mail-${companyId}`} title="Почта CRM" referrerPolicy="no-referrer" sandbox="allow-downloads allow-forms allow-popups allow-same-origin allow-scripts" className="block h-[72dvh] min-h-80 w-full border-0" />
    </section>}
  </div>;
}
