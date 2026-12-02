'use client';

import { useEffect, useState, type SubmitEvent } from 'react';
import { SettingsFeedback } from '@/components/settings/shared/settings-feedback';
import { requestJsonWithInit } from '@/lib/api';
import type { Company, CompanyRole } from '@/lib/company-context';
import { fieldClass } from './company-fields';

type Account = { userId: number; username: string; fullName: string; role: CompanyRole | null; isOwner: boolean; platformRole?: CompanyRole };
type Accounts = { items: Account[] };

const roleLabels = { admin: 'Администратор', manager: 'Менеджер', observer: 'Наблюдатель' };
const accountsError = 'Не удалось загрузить список сотрудников.';

export function CompanyMembers({ company, isOwner }: { company: Company; isOwner: boolean }) {
  const readOnly = company.role === 'observer';
  const canListCandidates = isOwner && !company.isLegacy && !readOnly;
  const url = `/api/companies/${company.id}`;
  const [members, setMembers] = useState<Account[] | null>(null);
  const [candidates, setCandidates] = useState<Account[]>([]);
  const [search, setSearch] = useState('');
  const [exactUsername, setExactUsername] = useState('');
  const [candidateId, setCandidateId] = useState('');
  const [role, setRole] = useState<CompanyRole>('manager');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const getAccounts = (path: string) => requestJsonWithInit<Accounts>(path, { signal: controller.signal }, accountsError);
    void Promise.all([
      getAccounts(`${url}/members`),
      canListCandidates ? getAccounts(`${url}/candidates`) : null,
    ]).then(([team, available]) => {
      if (controller.signal.aborted) return;
      setMembers(team.items);
      if (available) setCandidates(available.items);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : accountsError);
    });
    return () => controller.abort();
  }, [canListCandidates, revision, url]);

  const findCandidate = async (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const username = search.trim();
    if (readOnly || !username || pending) return;
    setPending(true);
    setError('');
    setNotice('');
    setCandidates([]);
    setCandidateId('');
    try {
      const { items } = await requestJsonWithInit<Accounts>(
        `${url}/candidates?${new URLSearchParams({ username })}`, {}, accountsError,
      );
      const available = company.isLegacy ? items.filter((item) => item.platformRole === 'observer') : items;
      setCandidates(available);
      setExactUsername(username);
      setCandidateId(available[0] ? String(available[0].userId) : '');
      if (!available.length) setNotice('Сотрудник с таким логином не найден среди доступных для добавления.');
    } catch (error) {
      setError(error instanceof Error ? error.message : accountsError);
    } finally {
      setPending(false);
    }
  };

  const change = async (userId: number, nextRole: CompanyRole | null, username?: string) => {
    if (readOnly) return;
    setPending(true);
    setError('');
    setNotice('');
    const removed = nextRole === null;
    const message = 'Не удалось изменить доступ сотрудника.';
    try {
      await requestJsonWithInit(`${url}/members/${userId}`, removed ? { method: 'DELETE' } : {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role: nextRole, username }),
      }, message);
      setNotice(removed ? 'Доступ сотрудника закрыт.' : 'Доступ сотрудника обновлён.');
      setCandidateId('');
      if (!canListCandidates) {
        setCandidates([]);
        setSearch('');
      }
      setRevision((value) => value + 1);
    } catch (error) {
      setError(error instanceof Error ? error.message : message);
    } finally {
      setPending(false);
    }
  };

  const selectedCandidate = candidates.find(({ userId }) => String(userId) === candidateId);
  const isObserverCandidate = selectedCandidate?.platformRole === 'observer';
  const visibleCandidates = canListCandidates && search.trim()
    ? candidates.filter(({ fullName, username }) =>
      `${fullName} ${username}`.toLowerCase().includes(search.trim().toLowerCase()))
    : candidates;

  return (
    <section aria-labelledby="team-heading" className="space-y-4">
      <h2 id="team-heading" className="text-xl font-semibold">Сотрудники</h2>
      <SettingsFeedback tone="error" message={error} />
      <SettingsFeedback tone="success" message={notice} />
      {members === null && !error && <SettingsFeedback message="Загружаем сотрудников…" />}
      {members?.length === 0 && <p className="text-sm text-[var(--text-secondary)]">В компании пока нет сотрудников.</p>}
      {members && members.length > 0 && (
        <ul className="divide-y divide-[var(--border-color)] border-y border-[var(--border-color)]">
          {members.map((member) => {
            const canRevoke = !readOnly && !member.isOwner && (member.role === 'observer' || !company.isLegacy && (isOwner || member.role === 'manager'));
            const canChangeRole = canRevoke && isOwner && member.role !== 'observer';
            return (
              <li key={member.userId} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 flex-1 break-words">
                  <p className="font-medium">{member.fullName || member.username}</p>
                  {member.fullName && <p className="text-sm text-[var(--text-secondary)]">{member.username}</p>}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canChangeRole ? (
                    <select className={`${fieldClass} w-auto`} value={member.role ?? ''} disabled={pending}
                      aria-label={`Роль: ${member.username}`}
                      onChange={(event) => void change(member.userId, event.target.value as CompanyRole)}>
                      <option value="manager">Менеджер</option>
                      <option value="admin">Администратор</option>
                    </select>
                  ) : <span className="text-sm">{member.isOwner ? 'Владелец' : member.role && roleLabels[member.role]}</span>}
                  {canRevoke && (
                    <button className="app-action-button app-action-button--secondary min-h-11" type="button" disabled={pending}
                      aria-label={`Закрыть доступ: ${member.username}`}
                      onClick={() => {
                        if (window.confirm(`Закрыть доступ к компании для ${member.username}?`)) void change(member.userId, null);
                      }}>
                      Закрыть доступ
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
        <div className="space-y-3">
          <h3 className="text-base font-semibold">{company.isLegacy ? 'Добавить наблюдателя' : 'Добавить сотрудника'}</h3>
          {canListCandidates ? (
            <label className="grid gap-1 text-sm">
              Имя или логин
              <input className={fieldClass} value={search} disabled={pending}
                onChange={(event) => { setSearch(event.target.value); setCandidateId(''); }} />
            </label>
          ) : (
            <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => void findCandidate(event)}>
              <label className="grid min-w-0 flex-1 basis-48 gap-1 text-sm">
                Точный логин
                <input className={fieldClass} value={search} disabled={pending} autoComplete="off" maxLength={128}
                  onChange={(event) => { setSearch(event.target.value); setCandidates([]); setCandidateId(''); }} />
              </label>
              <button className="app-action-button app-action-button--secondary min-h-11" type="submit" disabled={pending || !search.trim()}>
                Найти
              </button>
            </form>
          )}
          {canListCandidates && visibleCandidates.length === 0 && members !== null && <p className="text-sm text-[var(--text-secondary)]">Сотрудники для добавления не найдены.</p>}
          {visibleCandidates.length > 0 && (
            <form className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end lg:flex lg:items-end"
              onSubmit={(event) => {
                event.preventDefault();
                if (selectedCandidate && !pending) {
                  const nextRole = isObserverCandidate ? 'observer' : canListCandidates ? role : 'manager';
                  void change(selectedCandidate.userId, nextRole, canListCandidates ? undefined : exactUsername);
                }
              }}>
              <label className="grid min-w-0 flex-1 gap-1 text-sm">
                Сотрудник
                <select className={fieldClass} value={candidateId} disabled={pending} onChange={(event) => setCandidateId(event.target.value)}>
                  <option value="">Выберите сотрудника</option>
                  {visibleCandidates.map(({ userId, username, fullName }) => (
                    <option key={userId} value={userId}>{fullName ? `${fullName} (${username})` : username}</option>
                  ))}
                </select>
              </label>
              {canListCandidates && !isObserverCandidate && (
                <label className="grid gap-1 text-sm">
                  Роль
                  <select className={fieldClass} value={role} disabled={pending} onChange={(event) => setRole(event.target.value as CompanyRole)}>
                    <option value="manager">Менеджер</option>
                    <option value="admin">Администратор</option>
                  </select>
                </label>
              )}
              <button className="app-action-button min-h-11" type="submit" disabled={!candidateId || pending}>
                {isObserverCandidate || company.isLegacy ? 'Добавить наблюдателя' : isOwner ? 'Добавить сотрудника' : 'Добавить менеджера'}
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
