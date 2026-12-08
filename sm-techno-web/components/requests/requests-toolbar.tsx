'use client';

import { SubmitEvent, useEffect, useState, type ReactNode } from 'react';
import { Ellipsis, LayoutList, Columns3, RefreshCw, Search, SlidersHorizontal, X } from 'lucide-react';
import { CrmSheet } from '@/components/crm/crm-sheet';
import { requestErrorMessage, requestsApi, requestUi } from './request-api';
import type { Stage } from './request-board';
import { requestsCountLabel } from './request-list';
import type { RequestFilters, RequestPreset } from './use-request-filters';

const { field, button } = requestUi;

export const presetLabels: Record<RequestPreset, string> = {
  active: 'Активные',
  answers: 'Ответы снабжения',
  waiting: 'Ждёт снабжения',
  not_sent: 'Не переданы',
  overdue: 'Просрочено',
  archived: 'Архив',
};

const presetOrder: RequestPreset[] = ['active', 'answers', 'waiting', 'not_sent', 'overdue', 'archived'];

// Выбранный сегмент/чип. `!` нужен: оформление .crm-control (в стекле — градиент) лежит вне слоя utilities.
const pressed = 'aria-pressed:border-transparent! aria-pressed:[background:var(--crm-nav-background)]! aria-pressed:text-white';
// На телефоне цели касания 44 px, на десктопе строка чипов компактнее.
const chip = `crm-control inline-flex min-h-11 max-w-full items-center gap-1.5 px-3 py-1 text-left text-sm font-semibold md:min-h-9 ${pressed}`;
const iconButton = 'crm-control relative grid size-11 shrink-0 place-items-center';

export type RequestsToolbarProps = {
  mobile: boolean;
  filters: RequestFilters;
  setFilters: (patch: Partial<RequestFilters>) => void;
  activeCount: number;
  reset: () => void;
  showMine: boolean;
  /** Числа подборок по загруженному списку; нет — для архива, где активные не загружены. */
  presetCounts?: Partial<Record<RequestPreset, number>>;
  stages: Stage[];
  stageCounts: Map<number, number>;
  visibleCount: number;
  stale: boolean;
  onRefresh: () => void;
  stageSettings?: ReactNode;
  headerSettings?: ReactNode;
  draftsAction?: ReactNode;
  create?: ReactNode;
};

export function RequestsToolbar(props: RequestsToolbarProps) {
  return props.mobile ? <PhoneToolbar {...props} /> : <DesktopToolbar {...props} />;
}

function PhoneToolbar(props: RequestsToolbarProps) {
  const { filters, setFilters, showMine, stages, stale } = props;
  // На телефонной доске этап выбран вкладкой и фильтром не считается.
  const activeCount = props.activeCount - Number(filters.layout === 'board' && filters.stage !== null);
  const [open, setOpen] = useState(false);
  const stage = stages.find(({ id }) => id === filters.stage);
  const chips: { label: string; clear: Partial<RequestFilters> }[] = [];
  if (filters.preset !== 'active') chips.push({ label: presetLabels[filters.preset], clear: { preset: 'active' } });
  if (stage && filters.layout === 'list') chips.push({ label: `Этап: ${stage.name}`, clear: { stage: null } });
  return <header className="grid min-w-0 gap-2">
    <h1 id="requests-heading" className="sr-only">Заявки</h1>
    <div className="flex min-w-0 items-center gap-2">
      <fieldset className="flex min-w-0 flex-1 items-center gap-1.5" aria-label="Отбор заявок">
        {showMine && <MineToggle mine={filters.mine} onChange={(mine) => setFilters({ mine })} compact />}
        <SearchField value={filters.q} onCommit={(q) => setFilters({ q })} placeholder="Поиск заявок" />
        <button type="button" className={iconButton} onClick={() => setOpen(true)}
          aria-label={activeCount ? `Фильтры: ${activeCount}` : 'Фильтры'}>
          <SlidersHorizontal size={19} aria-hidden="true" />
          {activeCount > 0 && <span aria-hidden="true"
            className="absolute -right-1 -top-1 grid min-w-5 place-items-center rounded-full bg-[var(--brand-yellow)] px-1 text-[11px] font-bold leading-5 text-[var(--brand-dark)]">{activeCount}</span>}
        </button>
      </fieldset>
      <fieldset className="shrink-0" aria-label="Действия с заявками">
        <SettingsMenu {...props} />
      </fieldset>
    </div>
    <div className="min-w-0 empty:hidden">{props.draftsAction}</div>
    {chips.length > 0 && <fieldset className="flex min-w-0 flex-wrap gap-1.5" aria-label="Активные фильтры">
      {chips.map(({ label, clear }) => <button key={label} type="button" className={chip}
        aria-label={`Убрать фильтр «${label}»`} onClick={() => setFilters(clear)}>
        <span className="min-w-0 wrap-anywhere">{label}</span> <X size={14} className="shrink-0" aria-hidden="true" />
      </button>)}
    </fieldset>}
    {stale && <output className="sr-only">Обновляем список…</output>}
    <CrmSheet open={open} onClose={() => setOpen(false)} title="Фильтры" footer={<>
      <button type="button" className={button} disabled={!activeCount} onClick={props.reset}>Сбросить</button>
      <button type="button" className={`${requestUi.primary} flex-1`} onClick={() => setOpen(false)}>
        Показать {requestsCountLabel(props.visibleCount)}
      </button>
    </>}>
      <div className="grid gap-5">
        <section className="grid gap-2">
          <h3 className="text-sm font-semibold">Подборка</h3>
          <PresetChips {...props} />
        </section>
        {stages.length > 0 && <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 text-sm font-semibold">Этап</legend>
          <div className="flex flex-wrap gap-1.5">
            <button type="button" className={chip} aria-pressed={filters.stage === null}
              onClick={() => setFilters({ stage: null })}>Все этапы</button>
            {stages.map((item) => <button key={item.id} type="button" className={chip} aria-pressed={filters.stage === item.id}
              onClick={() => setFilters({ stage: item.id })}>
              <span className="min-w-0 wrap-anywhere">{item.name}</span> <span className="shrink-0 tabular-nums opacity-75">{props.stageCounts.get(item.id) ?? 0}</span>
            </button>)}
          </div>
        </fieldset>}
        <section className="grid justify-items-start gap-2 border-t border-[var(--border-color)] pt-4">
          <h3 className="text-sm font-semibold">Вид заявок</h3>
          <LayoutToggle layout={filters.layout} onChange={(layout) => setFilters({ layout })} />
        </section>
      </div>
    </CrmSheet>
  </header>;
}

function DesktopToolbar(props: RequestsToolbarProps) {
  const { filters, setFilters, activeCount, showMine, stages, stale, create } = props;
  return <header className="grid min-w-0 gap-2">
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <h1 id="requests-heading" className="text-2xl font-bold">Заявки</h1>
      <fieldset className="flex min-w-0 flex-1 basis-64 flex-wrap items-center gap-2" aria-label="Отбор заявок">
        {showMine && <MineToggle mine={filters.mine} onChange={(mine) => setFilters({ mine })} />}
        <SearchField value={filters.q} onCommit={(q) => setFilters({ q })} className="max-w-sm basis-40" />
        {stale && <output className="text-xs text-[var(--text-secondary)]">Обновляем…</output>}
      </fieldset>
      <fieldset className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-2" aria-label="Действия с заявками">
        {props.draftsAction}
        <SettingsMenu {...props} />
        {create}
      </fieldset>
    </div>
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 basis-[24rem] flex-wrap items-center gap-1.5">
          <PresetChips {...props} />
          {stages.length > 0 && <select aria-label="Этап" className="crm-field min-h-9 max-w-56 rounded-[var(--app-control-radius)] border px-3 py-1 text-sm" value={filters.stage ?? ''}
            onChange={(event) => setFilters({ stage: event.target.value ? Number(event.target.value) : null })}>
            <option value="">Все этапы</option>
            {stages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
          {activeCount > 0 && <button type="button" className="min-h-9 px-2 text-sm font-semibold text-[var(--text-secondary)] underline-offset-2 hover:underline"
            onClick={props.reset}>Сбросить фильтры</button>}
        </div>
      {filters.preset !== 'archived' && <LayoutToggle layout={filters.layout} onChange={(layout) => setFilters({ layout })} />}
    </div>
  </header>;
}

function MineToggle({ mine, onChange, compact }: { mine: boolean; onChange: (mine: boolean) => void; compact?: boolean }) {
  const item = `crm-control min-h-11 px-3 text-sm font-semibold ${compact ? 'px-2.5' : ''} ${pressed}`;
  return <fieldset aria-label="Чьи заявки" className="flex shrink-0 gap-1">
    <button type="button" className={item} aria-pressed={mine} onClick={() => onChange(true)}>Мои</button>
    <button type="button" className={item} aria-pressed={!mine} onClick={() => onChange(false)}>Все</button>
  </fieldset>;
}

function LayoutToggle({ layout, onChange }: { layout: RequestFilters['layout']; onChange: (layout: RequestFilters['layout']) => void }) {
  const item = 'app-segmented__item gap-1.5 px-2.5! max-md:min-h-11!';
  return <fieldset aria-label="Вид заявок" className="app-segmented w-auto! shrink-0">
    <button type="button" className={item} aria-pressed={layout === 'list'} onClick={() => onChange('list')}>
      <LayoutList size={17} aria-hidden="true" /> Список
    </button>
    <button type="button" className={item} aria-pressed={layout === 'board'} onClick={() => onChange('board')}>
      <Columns3 size={17} aria-hidden="true" /> Доска
    </button>
  </fieldset>;
}

function PresetChips({ filters, setFilters, presetCounts }: RequestsToolbarProps) {
  return <fieldset aria-label="Подборки" className="flex min-w-0 flex-wrap gap-1.5">
    {presetOrder.map((preset) => {
      const count = presetCounts?.[preset];
      return <button key={preset} type="button" className={chip} aria-pressed={filters.preset === preset}
        onClick={() => setFilters({ preset })}>
        {presetLabels[preset]}
        {count !== undefined && <span className={`tabular-nums ${preset === 'overdue' && count > 0 && filters.preset !== preset ? 'text-[var(--crm-overdue-text)]' : 'opacity-75'}`}>{count}</span>}
      </button>;
    })}
  </fieldset>;
}

/** Поиск при вводе (300 мс) по всем этапам; Enter применяет сразу. */
function SearchField({ value, onCommit, className = '', placeholder = 'Номер, тема, клиент, телефон' }: {
  value: string; onCommit: (q: string) => void; className?: string; placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const [synced, setSynced] = useState(value);
  const [committed, setCommitted] = useState<string | null>(null);
  if (value !== synced) {
    setSynced(value);
    // Внешнее изменение (сброс, «Назад») переписывает поле; собственный отложенный ввод — нет.
    if (value !== committed) setDraft(value);
  }
  function commit(next: string) {
    setCommitted(next);
    onCommit(next);
  }
  useEffect(() => {
    if (draft === value) return;
    const timer = window.setTimeout(() => {
      setCommitted(draft);
      onCommit(draft);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [draft, value, onCommit]);
  return <form className={`relative min-w-0 flex-1 ${className}`} onSubmit={(event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (draft !== value) commit(draft);
  }}>
    <Search size={17} aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-secondary)]" />
    <input type="search" aria-label="Поиск заявок" placeholder={placeholder} enterKeyHint="search"
      className={`${field} pl-9`} value={draft} maxLength={200} onChange={(event) => setDraft(event.target.value)} />
  </form>;
}

function SettingsMenu({ onRefresh, stageSettings, headerSettings }: RequestsToolbarProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={iconButton} aria-label="Настройки заявок" onClick={() => setOpen(true)}>
      <Ellipsis size={20} aria-hidden="true" />
    </button>
    <CrmSheet open={open} onClose={() => setOpen(false)} title="Настройки заявок">
      <div className="grid gap-3">
        <button type="button" className={`${button} justify-self-start gap-2`} onClick={() => { onRefresh(); setOpen(false); }}>
          <RefreshCw size={17} aria-hidden="true" /> Обновить
        </button>
        {stageSettings}
        {headerSettings}
      </div>
    </CrmSheet>
  </>;
}

export function StageSettings({ stages, reload }: { stages: Stage[]; reload: () => void }) {
  const [editing, setEditing] = useState<Stage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const name = new FormData(form).get('name');
    setBusy(true);
    setError('');
    try {
      await requestsApi(editing ? `/stages/${editing.id}` : '/stages', editing ? 'PATCH' : 'POST', { name });
      form.reset();
      setEditing(null);
      reload();
    } catch (error) {
      setError(requestErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return <details className="crm-panel px-3 text-sm">
    <summary className="cursor-pointer py-3 font-semibold">Настроить этапы</summary>
    <ul className="mt-2 grid max-w-xl gap-1">
      {stages.map((stage) => <li key={stage.id} className="flex items-center justify-between gap-2 text-sm">
        {stage.name}
        <button className={button} type="button" onClick={() => setEditing(stage)}>Переименовать</button>
      </li>)}
    </ul>
    <form className="mt-3 grid max-w-xl gap-2 pb-3" onSubmit={(event) => void submit(event)}>
      <label className="grid gap-1 text-sm font-medium">{editing ? 'Новое название этапа' : 'Название нового этапа'}
        <input key={editing?.id ?? 'new'} className={field} name="name" defaultValue={editing?.name} required maxLength={160} />
      </label>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={button} type="submit" disabled={busy}>{editing ? 'Сохранить название' : 'Добавить этап'}</button>
        {editing && <button className={button} type="button" onClick={() => setEditing(null)}>Отмена</button>}
      </div>
    </form>
  </details>;
}
