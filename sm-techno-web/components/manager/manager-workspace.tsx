'use client';
import dynamic from 'next/dynamic';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  UserRound,
  Plus,
  LockKeyhole,
  History,
} from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { CompanySwitcher } from '@/components/settings/company-switcher';
import { fetchCachedManagerDashboard, fetchCachedManagers, fetchManagerDashboard, getApiCacheGeneration, subscribeApiCacheInvalidation } from '@/lib/api';
import { clearSalesSnapshot, isSalesSnapshotUsable, readManagerSelection, readSalesSnapshot, writeManagerSelection, writeSalesSnapshot } from '@/lib/sales-memory';
import type {
  ManagerChoice,
  ManagerDashboard,
  ManagerSale,
} from '@/lib/manager-types';
import { ManagerAvatar } from './manager-avatar';
import { ManagerEditor, type EditorKind } from './manager-editor';
import { ManagerHistory } from './manager-history';
import { ManagerSales } from './manager-sales';
import { errorMessage, money, monthLabel, shiftMonth } from './format';
import styles from './manager.module.css';
const ManagerChart = dynamic(() => import('./manager-chart'), {
  ssr: false,
  loading: () => <output className={`${styles.panel} app-surface`}>Загрузка графика…</output>,
});
export function ManagerWorkspace({ initialManagerId, initialMonth }: {
  initialManagerId?: number; initialMonth?: string;
} = {}) {
  const { user, isAdmin, isObserver, canViewAdminData = isAdmin || isObserver, companyId } = useAuth();
  const scope = companyId ? `${companyId}:${user.id}:${user.role}` : `${user.id}:${user.role}`;
  const [rememberedSelection] = useState(() => readManagerSelection(scope));
  const [month, setMonth] = useState(() =>
    initialMonth ?? rememberedSelection?.month ?? new Date()
      .toLocaleDateString('sv-SE', { timeZone: 'Europe/Moscow' })
      .slice(0, 7),
  );
  const [managerId, setManagerId] = useState<number | undefined>(initialManagerId ?? rememberedSelection?.managerId);
  const [managers, setManagers] = useState<ManagerChoice[]>([]);
  const activeManagerId = isObserver && !managers.some((manager) => manager.id === managerId) ? managers[0]?.id : managerId;
  const [managerError, setManagerError] = useState('');
  const [managerRetry, setManagerRetry] = useState(0);
  const [revision, setRevision] = useState(0);
  const [sessionRevision, setSessionRevision] = useState(0);
  const refreshDashboard = useCallback(() => setRevision((value) => value + 1), []);
  useEffect(() => subscribeApiCacheInvalidation(reason => {
    if (reason === 'session') {
      setSessionRevision(value => value + 1);
      setMonth(initialMonth ?? new Date().toLocaleDateString('sv-SE',{timeZone:'Europe/Moscow'}).slice(0,7));
      setManagerId(initialManagerId);
    }
  }), [initialMonth,initialManagerId]);
  useEffect(() => writeManagerSelection(scope,{month,managerId}),[scope,month,managerId]);
  useEffect(() => {
    if (!canViewAdminData) return;
    let active = true;
    fetchCachedManagers()
      .then((items) => {
        if (active) setManagers(items);
      })
      .catch((e) => {
        if (active) setManagerError(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [canViewAdminData, user.id, managerRetry]);
  return (
    <div className={styles.workspace}>
      <CompanySwitcher className={styles.companySwitcher} />
      <header className={`${styles.cabinetHeader} app-surface`}>
        <h1>{isObserver ? 'Продажи сотрудников' : 'Мои продажи'}</h1>
        <fieldset className={styles.toolbar} aria-label="Управление кабинетом">
          <div className={styles.period}>
            <button data-app-action="secondary"
              aria-label="Предыдущий месяц"
              className={styles.iconButton}
              disabled={month === '1900-01'}
              onClick={() => setMonth(shiftMonth(month, -1))}
            >
              <ChevronLeft size={18} />
            </button>
            <label>
              <span className={styles.srOnly}>Месяц</span>
              <input
                type="month"
                min="1900-01"
                max="2199-12"
                value={month}
                onChange={(e) => {
                  if (/^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/.test(e.target.value))
                    setMonth(e.target.value);
                }}
              />
            </label>
            <button data-app-action="secondary"
              aria-label="Следующий месяц"
              className={styles.iconButton}
              disabled={month === '2199-12'}
              onClick={() => setMonth(shiftMonth(month, 1))}
            >
              <ChevronRight size={18} />
            </button>
          </div>
          {canViewAdminData && (
            <div className={styles.employeeFilter}>
              <label title="Выбрать сотрудника">
                <span className={styles.employeeIcon} aria-hidden="true">
                  <UserRound size={18} />
                </span>
                <select
                  aria-label="Кабинет сотрудника"
                  title="Выбрать сотрудника"
                  value={managers.some((m) => m.id === activeManagerId && m.userId === user.id) ? '' : activeManagerId ?? ''}
                  onChange={(e) =>
                    setManagerId(
                      e.target.value ? Number(e.target.value) : undefined,
                    )
                  }
                >
                  {!isObserver ? <option value="">Мой кабинет</option> : !managers.length ? <option value="">Нет сотрудников</option> : null}
                  {managers
                    .filter((m) => m.userId !== user.id)
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                        {m.archived ? ' · архив' : !m.active ? ' · неактивен' : ''}
                      </option>
                    ))}
                </select>
              </label>
              {managerError && (
                <p role="alert" className={styles.error}>
                  {managerError}
                  <button data-app-action="secondary"
                    className={styles.secondary}
                    onClick={() => {
                      setManagerError('');
                      setManagerRetry((r) => r + 1);
                    }}
                  >
                    Повторить загрузку сотрудников
                  </button>
                </p>
              )}
            </div>
          )}
        </fieldset>
      </header>
      {(!isObserver || activeManagerId !== undefined) && <CabinetLoader
        key={`${sessionRevision}:${scope}:${activeManagerId ?? 'self'}:${month}`}
        month={month}
        managerId={canViewAdminData ? activeManagerId : undefined}
        admin={isAdmin}
        canViewHistory={canViewAdminData}
        onRefresh={refreshDashboard}
        reloadKey={revision}
        scope={scope}
      />}
    </div>
  );
}
function CabinetLoader({
  month,
  managerId,
  admin,
  canViewHistory,
  onRefresh,
  reloadKey,
  scope,
}: {
  month: string;
  managerId?: number;
  admin: boolean;
  canViewHistory: boolean;
  onRefresh: () => void;
  reloadKey: number;
  scope: string;
}) {
  const key = `${scope}:manager:${managerId ?? 'self'}:${month}`;
  const [initialSnapshot] = useState(() => readSalesSnapshot<ManagerDashboard>(key));
  const [data, setDataState] = useState<ManagerDashboard | null>(() => initialSnapshot?.data ?? null);
  const dataRef = useRef(data);
  const dataSavedAtRef = useRef<number | null>(initialSnapshot?.savedAt ?? null);
  const setData = (next: ManagerDashboard | null, savedAt: number | null = next ? Date.now() : null) => { dataRef.current = next; dataSavedAtRef.current = savedAt; setDataState(next); };
  const acceptSavedDashboard = (next: ManagerDashboard) => {
    const current = dataRef.current;
    if (!current || next.account.id !== current.account.id || next.month !== month || current.month !== month) return;
    setData(next);
  };
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const generation = getApiCacheGeneration();
    fetchCachedManagerDashboard(month, managerId)
      .then((result) => {
        if (active && generation === getApiCacheGeneration()) { writeSalesSnapshot(key,result,generation); setData(result,Date.now()); setError(''); }
      })
      .catch((e) => {
        if (active) {
          if (e?.status === 401 || e?.status === 403) { clearSalesSnapshot(key); setData(null); setError(errorMessage(e)); }
          else if (!dataRef.current || dataSavedAtRef.current === null || !isSalesSnapshotUsable(dataSavedAtRef.current)) setError(errorMessage(e));
        }
      });
    return () => {
      active = false;
    };
  }, [month, managerId, reloadKey, key, onRefresh]);
  if (error)
    return (
      <section className={`${styles.panel} app-surface`}>
        <p role="alert" className={styles.error}>
          {error}
        </p>
        <button data-app-action="secondary" className={styles.secondary} onClick={onRefresh}>
          Повторить
        </button>
      </section>
    );
  const visibleData = data;
  if (!visibleData)
    return <output className={`${styles.panel} app-surface`}>Загрузка кабинета…</output>;
  return <Cabinet data={visibleData} admin={admin} canViewHistory={canViewHistory} onRefresh={onRefresh} onSaved={acceptSavedDashboard} />;
}
function Cabinet({
  data,
  admin,
  canViewHistory,
  onRefresh,
  onSaved,
}: {
  data: ManagerDashboard;
  admin: boolean;
  canViewHistory: boolean;
  onRefresh: () => void;
  onSaved: (dashboard: ManagerDashboard) => void;
}) {
  const [editor, setEditor] = useState<{
    kind: EditorKind;
    sale?: ManagerSale;
  } | null>(null);
  const [history, setHistory] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const summary = data.summary,
    terms = data.terms;
  const noPlan = terms !== null && terms.plan === 0;
  const achieved = terms !== null && !noPlan && summary.salesTotal >= terms.plan;
  const progress =
    terms === null
      ? null
      : terms.plan === 0
        ? null
        : (summary.salesTotal / terms.plan) * 100;
  return (
    <>
      <section className={`${styles.profile} app-surface`}>
        <ManagerAvatar
          key={data.account.avatarVersion}
          account={data.account}
          editable={admin}
          onSaved={onRefresh}
        />
        <div className={styles.person}>
          <h2>{data.account.name}</h2>
          <p>
            {data.account.archived
              ? 'Архив сотрудника'
              : 'Менеджер по продажам'}{' '}
            · {monthLabel(data.month)}
          </p>
        </div>
        <div className={styles.profileActions}>
          <span
            className={achieved ? styles.statusGreen : styles.statusNeutral}
          >
            {data.closed
              ? 'Месяц закрыт'
              : !terms
                ? 'Условия не заданы'
                : noPlan
                  ? terms?.mode === 'minimum' ? 'Минимальная зарплата' : 'Без плана'
                : achieved
                  ? 'План выполнен'
                  : 'План в работе'}
          </span>
          {admin && !data.closed && (
            <button data-app-action="secondary"
              className={styles.secondary}
              onClick={() => setEditor({ kind: 'terms' })}
            >
              Настроить условия
            </button>
          )}
        </div>
      </section>
      {!terms && (
        <p className={styles.notice}>
          {admin
            ? 'Задайте условия начисления. Продажи можно вносить уже сейчас.'
            : 'Администратор ещё не установил условия этого месяца. Начисления появятся после настройки.'}
        </p>
      )}
      <section className={styles.metrics} aria-label="Результаты месяца">
        {[
          [
            'Продажи за месяц',
            money(summary.salesTotal),
            `${summary.count} продаж за месяц`,
          ],
          [
            terms?.mode === 'minimum' ? 'Минимальная зарплата' : 'Фиксированная часть',
            money(summary.fixed),
            terms
              ? noPlan
                ? terms.mode === 'minimum'
                  ? 'Гарантированный минимум'
                  : terms.fixed > 0
                  ? 'Независимо от плана'
                  : 'Фиксированная часть не задана'
                : terms.mode === 'always'
                ? 'Независимо от плана'
                : achieved
                  ? 'Начислено за выполнение плана'
                  : `При выполнении: ${money(terms.fixed)}`
              : 'Условия не заданы',
          ],
          [
            noPlan ? 'Комиссия с продаж' : 'Комиссия сверх плана',
            money(summary.commission),
            `База: ${money(noPlan ? summary.salesTotal : summary.above)}`,
          ],
          [
            'Итого начислено',
            money(summary.income),
            terms?.mode === 'minimum'
              ? 'Не меньше минимальной зарплаты · до налогов'
              : 'Фикс + комиссия · до налогов',
          ],
        ].map(([title, value, hint], i) => (
          <article
            className={`${styles.metric} app-surface${i === 3 ? ` ${styles.total}` : ''}`}
            data-long-amount={value.length > 14 || undefined}
            key={title}
          >
            <h2>{title}</h2>
            <p>{value}</p>
            <small>{hint}</small>
          </article>
        ))}
      </section>
      <div className={styles.dashboardGrid}>
        <ManagerChart data={data} />
        {noPlan ? (
          <section className={`${styles.panel} app-surface`}>
            <div className={styles.panelHeading}><h2>Вознаграждение без плана</h2><span className={styles.hint}>{monthLabel(data.month)}</span></div>
            <p className={styles.hint}>{terms.mode === 'minimum'
              ? 'Начисляется большая сумма: минимальная зарплата или проценты с продаж. Процент рассчитывается по ставке каждой продажи.'
              : 'Процент начисляется со всей суммы продаж, по ставке каждой продажи.'}</p>
            <details className={styles.conditions}>
              <summary>Условия начисления</summary>
              <p>{terms.mode === 'minimum' ? 'Гарантированная минимальная зарплата' : 'Фиксированная часть'}: {money(terms.fixed)}. Процент с продаж: {terms.rate / 100}%.</p>
              <p>Ставки уже внесённых продаж сохраняются. Начисления не подтверждают выплату денег.</p>
            </details>
          </section>
        ) : <section className={`${styles.panel} app-surface`}>
          <div className={styles.panelHeading}>
            <h2>План на месяц</h2>
            <span className={styles.hint}>{monthLabel(data.month)}</span>
          </div>
          {progress === null ? (
            <p className={styles.hint}>План на этот месяц ещё не задан.</p>
          ) : (
            <>
              <div className={styles.planNumber}>
                {`${new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 }).format(progress)}%`}
                <small>выполнено</small>
              </div>
              <progress
                className={styles.progress}
                aria-label="Выполнение плана"
                max={100}
                value={Math.min(progress, 100)}
                aria-valuetext={`${progress.toFixed(1)} процентов`}
              />
              <div className={styles.planValues}>
                <span>
                  План <b>{money(terms?.plan ?? null)}</b>
                </span>
                <span>
                  {achieved
                    ? `+${money(summary.above)}`
                    : `Осталось ${money(summary.remaining)}`}
                </span>
              </div>
              <details className={styles.conditions}>
                <summary>Условия начисления</summary>
                <p>
                  План: {money(terms?.plan ?? null)}. Фикс:{' '}
                  {money(terms?.fixed ?? null)}
                  {terms?.mode === 'always'
                    ? ' независимо от выполнения плана.'
                    : ' при выполнении плана.'}
                </p>
                <p>
                  Комиссия начисляется с суммы сверх плана по ставке каждой продажи.
                  Порядок: дата, затем номер продажи. Начисления не подтверждают выплату денег.
                </p>
              </details>
            </>
          )}
        </section>}
      </div>
      <section className={`${styles.panel} ${styles.salesPanel} app-surface`}>
        <div className={styles.salesHeading}>
          <div>
            <h2>Продажи</h2>
            <p className={styles.hint}>Расшифровка комиссии по каждой сделке</p>
          </div>
          <div className={styles.salesTools}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSearch(query);
                setPage(1);
              }}
              className={styles.search}
            >
              <input
                aria-label="Поиск по клиенту или номеру"
                placeholder="Клиент или № продажи"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                maxLength={300}
              />
              <button data-app-action="secondary" type="submit" className={styles.secondary}>
                Найти
              </button>
            </form>
            {admin && !data.closed && (
              <button data-app-action="primary"
                className={styles.primary}
                onClick={() => setEditor({ kind: 'sale' })}
              >
                <Plus size={16} />
                Добавить продажу
              </button>
            )}
          </div>
        </div>
        <SalesPage
          key={`${search}:${page}`}
          data={data}
          page={page}
          query={search}
          admin={admin}
          onPage={setPage}
          onEdit={(s) => setEditor({ kind: s.source === 'bank_statement' || s.bankOperationId ? 'sale_rate' : 'sale', sale: s })}
          onCancel={(s) => setEditor({ kind: 'cancel', sale: s })}
        />
      </section>
      {canViewHistory && (
        <div className={styles.bottomActions}>
          <button data-app-action="secondary" className={styles.secondary} onClick={() => setHistory(true)}>
            <History size={16} />
            История изменений
          </button>
          {admin && <button data-app-action="secondary"
            className={styles.secondary}
            disabled={!terms && !data.closed}
            onClick={() =>
              setEditor({ kind: data.closed ? 'reopen' : 'close' })
            }
          >
            <LockKeyhole size={16} />
            {data.closed ? 'Открыть месяц' : 'Закрыть месяц'}
          </button>}
        </div>
      )}
      {editor && (
        <ManagerEditor
          data={data}
          kind={editor.kind}
          sale={editor.sale}
          onClose={() => setEditor(null)}
          onSaved={(savedDashboard) => { onSaved(savedDashboard); setEditor(null); onRefresh(); }}
        />
      )}
      {history && (
        <ManagerHistory data={data} onClose={() => setHistory(false)} />
      )}
    </>
  );
}
function SalesPage({
  data,
  page,
  query,
  admin,
  onPage,
  onEdit,
  onCancel,
}: {
  data: ManagerDashboard;
  page: number;
  query: string;
  admin: boolean;
  onPage: (p: number) => void;
  onEdit: (s: ManagerSale) => void;
  onCancel: (s: ManagerSale) => void;
}) {
  const initial = page === 1 && !query;
  const [retry, setRetry] = useState(0);
  const [request, setRequest] = useState<{ source: ManagerDashboard; retry: number; result: ManagerDashboard | null; error: string } | null>(null);
  const currentRequest = request?.source === data && request.retry === retry ? request : null;
  const result = initial ? data : currentRequest?.result ?? null;
  const error = initial ? '' : currentRequest?.error ?? '';
  useEffect(() => {
    if (initial) return;
    let active = true;
    fetchManagerDashboard(data.month, data.account.id, query, page)
      .then((d) => {
        if (active) setRequest({ source: data, retry, result: d, error: '' });
      })
      .catch((e) => {
        if (active) setRequest({ source: data, retry, result: null, error: errorMessage(e) });
      });
    return () => {
      active = false;
    };
  }, [data, initial, page, query, retry]);
  if (error)
    return (
      <div className={styles.empty}>
        <p role="alert" className={styles.error}>
          {error}
        </p>
        <button data-app-action="secondary"
          className={styles.secondary}
          onClick={() => {
            setRetry((r) => r + 1);
          }}
        >
          Повторить поиск
        </button>
      </div>
    );
  if (!result)
    return <output className={styles.empty}>Загрузка продаж…</output>;
  return (
    <>
      <div className={`${styles.tableHead} app-table-grid-header`} aria-hidden="true">
        <span>Дата</span>
        <span>Клиент / документ</span>
        <span>Сумма</span>
        <span>Ставка</span>
        <span>Начислено</span>
        <span />
      </div>
      <ManagerSales
        sales={result.sales}
        onEdit={admin && !data.closed ? onEdit : undefined}
        onCancel={admin && !data.closed ? onCancel : undefined}
      />
      <div className={styles.pagination}>
        <span>Найдено: {result.total}</span>
        <button data-app-action="secondary"
          className={styles.secondary}
          disabled={result.page <= 1}
          onClick={() => onPage(result.page - 1)}
        >
          Назад
        </button>
        <span>
          {result.page} / {result.pages}
        </span>
        <button data-app-action="secondary"
          className={styles.secondary}
          disabled={result.page >= result.pages}
          onClick={() => onPage(result.page + 1)}
        >
          Далее
        </button>
      </div>
    </>
  );
}
