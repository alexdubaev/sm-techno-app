'use client';

import { useEffect, useState, type SubmitEvent } from 'react';
import { SettingsFeedback } from '@/components/settings/shared/settings-feedback';
import { CompanyManagerForm } from '@/components/settings/users/company-manager-form';
import { IncomingMailUserSettings } from '@/components/settings/users/incoming-mail-user-settings';
import { requestJsonWithInit } from '@/lib/api';
import type { Company, CompanyRole } from '@/lib/company-context';
import { fieldClass } from './company-fields';

type Account = { userId: number; username: string; fullName: string; role: CompanyRole | null; isOwner: boolean; platformRole?: CompanyRole; canViewColleagueRequests?: boolean };
type Accounts = { items: Account[] };

const roleLabels = { admin: 'Администратор', manager: 'Менеджер', observer: 'Наблюдатель', supplier: 'Снабженец' };
const accountsError = 'Не удалось загрузить список сотрудников.';

export function CompanyMembers({ company, isOwner, activeCompanyId, canCreateManager = false }: {
  company: Company; isOwner: boolean; activeCompanyId?: string | null; canCreateManager?: boolean;
}) {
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
  const [mailUserId, setMailUserId] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);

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
      const available = company.isLegacy && !isOwner ? items.filter((item) => item.platformRole !== 'admin') : items;
      setCandidates(available);
      setExactUsername(username);
      setCandidateId(available[0] ? String(available[0].userId) : '');
      setRole(company.isLegacy && available[0]?.platformRole === 'admin' && isOwner ? 'admin' : 'manager');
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

  const setColleaguePermission = async (member: Account, enabled: boolean) => {
    setPending(true);
    setError('');
    setNotice('');
    const message = 'Не удалось изменить просмотр заявок коллег.';
    try {
      await requestJsonWithInit(`${url}/members/${member.userId}/requests-permissions`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ canViewColleagueRequests: enabled }),
      }, message);
      setMembers((current) => current?.map((row) =>
        row.userId === member.userId ? { ...row, canViewColleagueRequests: enabled } : row) ?? null);
      setNotice('Разрешение обновлено.');
    } catch (error) {
      setError(error instanceof Error ? error.message : message);
    } finally {
      setPending(false);
    }
  };

  const selectedCandidate = candidates.find(({ userId }) => String(userId) === candidateId);
  const fixedCandidateRole = selectedCandidate?.platformRole === 'observer' || selectedCandidate?.platformRole === 'supplier'
    ? selectedCandidate.platformRole : undefined;
  const visibleCandidates = canListCandidates && search.trim()
    ? candidates.filter(({ fullName, username }) =>
      `${fullName} ${username}`.toLowerCase().includes(search.trim().toLowerCase()))
    : candidates;

  return (
    <section aria-labelledby="team-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="team-heading" className="text-xl font-semibold">Сотрудники</h2>
        {canCreateManager && company.role === 'admin' && !creating && (
          <button type="button" className="app-action-button min-h-11" onClick={() => setCreating(true)}>
            Новый пользователь
          </button>
        )}
      </div>
      <SettingsFeedback tone="error" message={error} />
      <SettingsFeedback tone="success" message={notice} />
      {canCreateManager && company.role === 'admin' && creating && (
        <CompanyManagerForm company={company} onCancel={() => setCreating(false)} onCreated={() => {
          setCreating(false);
          setError('');
          setNotice('Пользователь создан.');
          setRevision((value) => value + 1);
        }} />
      )}
      {members === null && !error && <SettingsFeedback message="Загружаем сотрудников…" />}
      {members?.length === 0 && <p className="text-sm text-[var(--text-secondary)]">В компании пока нет сотрудников.</p>}
      {members && members.length > 0 && (
        <ul className="divide-y divide-[var(--border-color)] border-y border-[var(--border-color)]">
          {members.map((member) => {
            const canManageMember = !readOnly && !member.isOwner && (isOwner || (
              member.role !== 'admin' && (!company.isLegacy || member.platformRole !== 'admin')
            ));
            const canRevoke = canManageMember && (member.role === 'supplier' || member.role === 'observer' || member.role === 'manager' || !company.isLegacy);
            const canChangeRole = canManageMember && (member.role === 'manager' || member.role === 'admin'
              || (member.role === 'supplier' && member.platformRole !== 'supplier'));
            const canManageMail = activeCompanyId && company.role === 'admin'
              && (member.role === 'manager' || member.role === 'admin');
            const mailOpen = member.userId === mailUserId;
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
                      {(!company.isLegacy || member.role === 'manager' || member.platformRole === 'manager')
                        && <option value="manager">Менеджер</option>}
                      {isOwner && (!company.isLegacy || member.role === 'admin' || member.platformRole === 'admin')
                        && <option value="admin">Администратор</option>}
                      <option value="supplier">Снабженец</option>
                    </select>
                  ) : <span className="text-sm">{member.isOwner ? 'Владелец' : member.role && roleLabels[member.role]}</span>}
                  {!readOnly && member.role === 'manager' && (
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={member.canViewColleagueRequests ?? true} disabled={pending}
                        onChange={(event) => void setColleaguePermission(member, event.target.checked)} />
                      Просмотр заявок коллег
                    </label>
                  )}
                  {canManageMail && (
                    <button className="app-action-button app-action-button--secondary min-h-11" type="button"
                      aria-expanded={mailOpen} aria-label={`Обработка входящих писем · ${member.username}`}
                      onClick={() => setMailUserId(mailOpen ? null : member.userId)}>
                      Обработка входящих писем
                    </button>
                  )}
                  {canRevoke && (
                    <button className="app-action-button app-action-button--secondary min-h-11" type="button" disabled={pending}
                      aria-label={`Закрыть доступ: ${member.username}`}
                      onClick={() => {
                        const warning = company.isLegacy
                          ? ' Подключённые iPhone будут отключены. Их потребуется привязать заново.'
                          : '';
                        if (window.confirm(`Закрыть доступ к компании для ${member.username}?${warning}`)) {
                          void change(member.userId, null);
                        }
                      }}>
                      Закрыть доступ
                    </button>
                  )}
                </div>
                {canManageMail && mailOpen && (
                  <div className="min-w-0 basis-full border-t border-[var(--border-color)] pt-3">
                    <IncomingMailUserSettings userId={member.userId} activeCompanyId={activeCompanyId}
                      companies={[company]} disabled={pending} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {!readOnly && (
        <div className="space-y-3">
          <h3 className="text-base font-semibold">Добавить сотрудника</h3>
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
                  const nextRole = fixedCandidateRole ?? role;
                  void change(selectedCandidate.userId, nextRole, canListCandidates ? undefined : exactUsername);
                }
              }}>
              <label className="grid min-w-0 flex-1 gap-1 text-sm">
                Сотрудник
                <select className={fieldClass} value={candidateId} disabled={pending} onChange={(event) => {
                    const value = event.target.value;
                    setCandidateId(value);
                    setRole(company.isLegacy && candidates.find((candidate) => String(candidate.userId) === value)?.platformRole === 'admin'
                      ? 'admin' : 'manager');
                  }}>
                  <option value="">Выберите сотрудника</option>
                  {visibleCandidates.map(({ userId, username, fullName }) => (
                    <option key={userId} value={userId}>{fullName ? `${fullName} (${username})` : username}</option>
                  ))}
                </select>
              </label>
              {selectedCandidate && !fixedCandidateRole && (
                <label className="grid gap-1 text-sm">
                  Роль
                  <select className={fieldClass} value={role} disabled={pending} onChange={(event) => setRole(event.target.value as CompanyRole)}>
                    {(!company.isLegacy || selectedCandidate.platformRole === 'manager')
                      && <option value="manager">Менеджер</option>}
                    {isOwner && (!company.isLegacy || selectedCandidate.platformRole === 'admin')
                      && <option value="admin">Администратор</option>}
                    {(!company.isLegacy || selectedCandidate.platformRole !== 'admin' || isOwner)
                      && <option value="supplier">Снабженец</option>}
                  </select>
                </label>
              )}
              <button className="app-action-button min-h-11" type="submit" disabled={!candidateId || pending}>
                {fixedCandidateRole === 'observer' ? 'Добавить наблюдателя' : 'Добавить сотрудника'}
              </button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
