'use client';

import { type ReactNode, useMemo, useState } from 'react';
import { Trash2 } from 'lucide-react';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export type IncomingMailDraftReviewItem = {
  id?: string | null;
  article?: string | null;
  name?: string | null;
  quantity?: string | null;
  unitPrice?: string | null;
  comment?: string | null;
};

export type IncomingMailDraftReviewClient = {
  id: number;
  name: string;
};

export type IncomingMailDraftReviewAttachment = {
  id: string;
  filename: string;
  size?: number | null;
  reviewReason?: string | null;
};

export type IncomingMailDraftReviewDraft = {
  id: string;
  version: number;
  status: string;
  matchKind?: 'existing_tax_id' | 'suggested_address' | 'suggested_domain' | 'multiple' | 'review' | 'none' | null;
  matchReason?: string | null;
  suggestedClient?: IncomingMailDraftReviewClient | null;
  client?: IncomingMailDraftReviewClient | null;
  requisites: { inn?: string | null; kpp?: string | null; legalName?: string | null };
  items: IncomingMailDraftReviewItem[];
  reviewFields: string[];
  original: { from: string; subject: string; receivedAt: string; body: string };
  attachments: IncomingMailDraftReviewAttachment[];
};

export type IncomingMailDraftReviewProps = {
  draft: IncomingMailDraftReviewDraft;
  clientCandidates: IncomingMailDraftReviewClient[];
  onSelectClient?: (clientId: number) => void;
  onSaveChanges: (draft: IncomingMailDraftReviewDraft) => void | Promise<boolean>;
  onReject: () => void;
  onHandoff: (clientId: number | null) => void;
  onDownloadAttachment: (attachmentId: string, filename: string) => void;
  renderClientSearch?: (onChoose: (client: IncomingMailDraftReviewClient) => void) => ReactNode;
  renderWorkbook?: (editing: boolean) => ReactNode;
  busy?: boolean;
  readOnly?: boolean;
  transferPending?: boolean;
};

function valueOrMissing(value: string | null | undefined): string {
  return value?.trim() || 'Не распознано · требует проверки';
}

function isEmailSuggestion(kind: IncomingMailDraftReviewDraft['matchKind']): boolean {
  return kind === 'suggested_address' || kind === 'suggested_domain';
}

export function IncomingMailDraftReview(props: IncomingMailDraftReviewProps) {
  const { draft } = props;
  const draftIdentity = [
    draft.id,
    draft.version,
    draft.client?.id ?? '',
    draft.suggestedClient?.id ?? '',
    draft.matchKind ?? '',
  ].join(':');

  return (
    <IncomingMailDraftReviewContent
      key={draftIdentity}
      {...props}
    />
  );
}

function IncomingMailDraftReviewContent({
  draft,
  clientCandidates,
  onSelectClient,
  onSaveChanges,
  onReject,
  onHandoff,
  onDownloadAttachment,
  renderClientSearch,
  renderWorkbook,
  busy = false,
  readOnly = false,
  transferPending = false,
}: IncomingMailDraftReviewProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editedDraft, setEditedDraft] = useState(draft);
  const [selectedClientId, setSelectedClientId] = useState<number | null>(
    draft.client?.id ?? draft.suggestedClient?.id ?? null,
  );
  const [confirmedClientId, setConfirmedClientId] = useState<number | null>(
    isEmailSuggestion(draft.matchKind) || draft.matchKind === 'multiple' ? null : draft.client?.id ?? null,
  );
  const [showHandoffConfirmation, setShowHandoffConfirmation] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [manualClient, setManualClient] = useState<IncomingMailDraftReviewClient | null>(null);

  const candidates = useMemo(() => {
    const all = [...clientCandidates];
    for (const candidate of [draft.suggestedClient, draft.client, manualClient]) {
      if (candidate && !all.some((item) => item.id === candidate.id)) all.push(candidate);
    }
    return all;
  }, [clientCandidates, draft.client, draft.suggestedClient, manualClient]);

  const requiresClientConfirmation =
    isEmailSuggestion(draft.matchKind) || draft.matchKind === 'multiple' || manualClient !== null;
  const canHandoff = transferPending ||
    !requiresClientConfirmation ||
    (selectedClientId !== null && confirmedClientId === selectedClientId);
  const selectedClient = candidates.find((candidate) => candidate.id === selectedClientId) ?? null;
  const canEdit = !readOnly && !transferPending && !busy;

  function chooseClient(id: number | null) {
    setSelectedClientId(id);
    setConfirmedClientId(null);
    setShowHandoffConfirmation(false);
  }

  function setItemField(
    index: number,
    field: DraftItemField,
    value: string,
  ) {
    setEditedDraft((current) => ({
      ...current,
      items: current.items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    }));
  }

  async function saveChanges() {
    const confirmedClient = selectedClient && confirmedClientId === selectedClient.id ? selectedClient : draft.client;
    const result = await onSaveChanges({ ...editedDraft, client: confirmedClient });
    if (result !== false) setIsEditing(false);
  }

  return (
    <article
      aria-labelledby="incoming-mail-draft-title"
      className="crm-incoming-mail-draft @container/draft grid min-w-0 gap-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-color)] p-3 text-[var(--text-primary)] sm:px-4"
    >
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 id="incoming-mail-draft-title" className="text-base font-semibold">
            {draft.original.subject || 'Письмо без темы'}
          </h2>
          <p className="text-sm text-[var(--text-secondary)]">
            {draft.original.receivedAt} · {draft.original.from}
          </p>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Badge variant={draft.reviewFields.length ? 'outline' : 'secondary'}>{draft.status}</Badge>
          {!readOnly ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11 md:min-h-9"
                disabled={!canHandoff || busy || isEditing} onClick={() => setShowHandoffConfirmation(true)}>
                {transferPending ? 'Повторить передачу' : 'Отправить в снабжение'}
              </Button>
              {!transferPending ? (
                <Button type="button" className="min-h-11 md:min-h-9" variant="destructive"
                  disabled={!canEdit || isEditing} onClick={onReject}>Отклонить</Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </header>

      <section aria-labelledby="incoming-mail-client-title" className="grid min-w-0 gap-2 border-b border-[var(--border-color)] pb-2">
        <h3 id="incoming-mail-client-title" className="text-sm font-semibold">Клиент</h3>
        {draft.matchReason ? (
          <p className="text-sm text-[var(--text-secondary)]">{draft.matchReason}</p>
        ) : null}
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="grid min-w-0 max-w-full gap-1 text-sm sm:max-w-md">
            <span className="text-xs text-muted-foreground">Выбранная карточка</span>
            <select
              aria-label="Выбранная карточка"
              className="h-11 w-full min-w-0 rounded-lg border border-[var(--border-color)] bg-[var(--surface-color)] px-3 text-base md:h-9 md:text-sm"
              value={selectedClientId ?? ''}
              disabled={!canEdit}
              onChange={(event) => chooseClient(event.target.value ? Number(event.target.value) : null)}
            >
              <option value="">Не выбрана</option>
              {candidates.map((candidate) => (
                <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
              ))}
            </select>
          </label>
          {renderClientSearch && canEdit ? (
            <div className="grid justify-items-start gap-2">
              <Button type="button" className="min-h-11 md:min-h-9" variant="outline" aria-expanded={searchOpen} onClick={() => setSearchOpen((open) => !open)}>
                {searchOpen ? 'Скрыть поиск клиента' : 'Найти другого клиента'}
              </Button>
              {searchOpen ? renderClientSearch((candidate) => {
                setManualClient(candidate);
                chooseClient(candidate.id);
                setSearchOpen(false);
              }) : null}
            </div>
          ) : null}
          {requiresClientConfirmation && selectedClientId !== null && !readOnly && !transferPending ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 md:min-h-9"
                disabled={busy || confirmedClientId === selectedClientId}
                onClick={() => {
                  onSelectClient?.(selectedClientId);
                  setConfirmedClientId(selectedClientId);
                }}
              >
                {confirmedClientId === selectedClientId ? 'Клиент подтверждён' : 'Подтвердить клиента'}
              </Button>
            </div>
          ) : null}
        </div>
      </section>

      <section aria-labelledby="incoming-mail-items-title" className="grid min-w-0 gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 id="incoming-mail-items-title" className="text-sm font-semibold">Позиции <span className="font-normal tabular-nums text-muted-foreground">{(isEditing ? editedDraft : draft).items.length}</span></h3>
          {!readOnly && !transferPending ? (
            <div className="flex flex-wrap items-center gap-2">
              {isEditing ? (
                <>
                  <Button className="min-h-11 md:min-h-9" type="button" disabled={!canEdit} onClick={() => { void saveChanges(); }}>
                    Сохранить исправления
                  </Button>
                  <Button className="min-h-11 md:min-h-9" type="button" variant="outline" disabled={!canEdit}
                    onClick={() => { setEditedDraft(draft); setIsEditing(false); }}>
                    Отмена
                  </Button>
                </>
              ) : (
                <Button className="min-h-11 md:min-h-9" type="button" variant="outline" disabled={!canEdit}
                  onClick={() => { setEditedDraft(draft); setIsEditing(true); }}>
                  Исправить
                </Button>
              )}
            </div>
          ) : null}
        </div>
        {renderWorkbook?.(isEditing)}
        <DraftItems
          items={(isEditing ? editedDraft : draft).items}
          editing={isEditing}
          disabled={!canEdit}
          onChange={setItemField}
          onRemove={(index) => setEditedDraft((current) => ({ ...current, items: current.items.filter((_, position) => position !== index) }))}
        />
        {isEditing ? (
          <Button type="button" variant="outline" className="min-h-11 justify-self-start md:min-h-9" disabled={!canEdit || editedDraft.items.length >= 300}
            onClick={() => setEditedDraft((current) => ({ ...current, items: [...current.items, { id: null }] }))}>
            Добавить позицию
          </Button>
        ) : null}
      </section>

      <section aria-labelledby="incoming-mail-requisites-title" className="grid gap-2">
        <h3 id="incoming-mail-requisites-title" className="text-sm font-semibold">Реквизиты из письма</h3>
        {isEditing ? (
          <fieldset disabled={!canEdit} className="grid gap-2 sm:grid-cols-3">
            <label htmlFor="incoming-mail-edit-inn" className="grid gap-1 text-sm">ИНН
              <Input id="incoming-mail-edit-inn" value={editedDraft.requisites.inn ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, inn: event.target.value } }))} />
            </label>
            <label htmlFor="incoming-mail-edit-kpp" className="grid gap-1 text-sm">КПП
              <Input id="incoming-mail-edit-kpp" value={editedDraft.requisites.kpp ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, kpp: event.target.value } }))} />
            </label>
            <label htmlFor="incoming-mail-edit-legal-name" className="grid gap-1 text-sm">Наименование
              <Input id="incoming-mail-edit-legal-name" value={editedDraft.requisites.legalName ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, legalName: event.target.value } }))} />
            </label>
          </fieldset>
        ) : (
          <dl className="grid gap-2 sm:grid-cols-3">
            <div><dt className="text-xs text-[var(--text-secondary)]">ИНН</dt><dd>{valueOrMissing(draft.requisites.inn)}</dd></div>
            <div><dt className="text-xs text-[var(--text-secondary)]">КПП</dt><dd>{valueOrMissing(draft.requisites.kpp)}</dd></div>
            <div><dt className="text-xs text-[var(--text-secondary)]">Наименование</dt><dd>{valueOrMissing(draft.requisites.legalName)}</dd></div>
          </dl>
        )}
      </section>

      {draft.reviewFields.length ? (
        <section aria-label="Требует проверки" className="grid gap-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
          <p className="text-sm font-semibold">Требует проверки</p>
          <ul className="list-inside list-disc text-sm">
            {draft.reviewFields.map((field) => <li key={field}>{field}</li>)}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby="incoming-mail-original-title" className="grid gap-2">
        <h3 id="incoming-mail-original-title" className="text-sm font-semibold">Оригинал письма</h3>
        <dl className="grid gap-1 text-sm [overflow-wrap:anywhere]">
          <div><dt className="inline text-[var(--text-secondary)]">Тема · </dt><dd className="inline">{draft.original.subject}</dd></div>
          <div><dt className="inline text-[var(--text-secondary)]">Отправитель · </dt><dd className="inline">{draft.original.from}</dd></div>
        </dl>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-color)] bg-black/[0.02] p-3 font-sans text-sm">{draft.original.body}</pre>
        <ul aria-label="Вложения" className="grid gap-2 sm:grid-cols-2">
          {draft.attachments.map((attachment) => (
            <li key={attachment.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-color)] p-2 text-sm">
              <span className="min-w-0 break-all">{attachment.filename}</span>
              {attachment.reviewReason ? <span>{attachment.reviewReason}</span> : null}
              <Button type="button" className="min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere] md:min-h-9" variant="outline" onClick={() => onDownloadAttachment(attachment.id, attachment.filename)}>
                Скачать {attachment.filename}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <AlertDialog open={showHandoffConfirmation && !readOnly} onOpenChange={setShowHandoffConfirmation}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Подтвердите передачу в снабжение</AlertDialogTitle>
            <AlertDialogDescription>
              Проверьте клиента, позиции и реквизиты перед передачей заявки в снабжение.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11 md:min-h-9">Отмена</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 md:min-h-9" type="button" disabled={busy || !canHandoff}
              onClick={() => { setShowHandoffConfirmation(false); onHandoff(selectedClientId); }}>
              Подтвердить передачу
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </article>
  );
}

export const draftItemFields = [
  { key: 'article', label: 'Артикул', limit: 64 },
  { key: 'name', label: 'Наименование', limit: 160 },
  { key: 'quantity', label: 'Количество', limit: 30, numeric: true },
  { key: 'unitPrice', label: 'Цена за единицу', limit: 30, numeric: true },
  { key: 'comment', label: 'Комментарий', limit: 400 },
] as const;

type DraftItemField = typeof draftItemFields[number]['key'];

const itemGrid = 'grid min-w-0 grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,0.65fr)_minmax(0,0.9fr)] items-start gap-x-2 gap-y-2 @min-[720px]/draft:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(6rem,0.9fr)_minmax(0,1.1fr)_minmax(0,1.2fr)_2.25rem] @min-[720px]/draft:items-center';

function DraftItems({
  items,
  editing,
  disabled,
  onChange,
  onRemove,
}: {
  items: IncomingMailDraftReviewItem[];
  editing: boolean;
  disabled: boolean;
  onChange: (index: number, field: DraftItemField, value: string) => void;
  onRemove: (index: number) => void;
}) {
  if (!items.length) return <p className="text-sm text-muted-foreground">В черновике нет позиций.</p>;
  return (
    <div className="min-w-0 rounded-lg border border-[var(--border-color)]">
      <div aria-hidden="true" className={itemGrid + ' hidden rounded-t-lg bg-muted/50 px-2 py-2 text-xs font-medium text-muted-foreground @min-[720px]/draft:grid'}>
        {draftItemFields.map(({ key, label }) => <span key={key}>{label}</span>)}
      </div>
      <ul aria-label="Позиции черновика" className="min-w-0 divide-y divide-[var(--border-color)] @min-[720px]/draft:border-t @min-[720px]/draft:border-[var(--border-color)]">
        {items.map((item, index) => (
          <li key={item.id ?? index} className="min-w-0 px-2 py-2 @min-[720px]/draft:py-1.5">
            <fieldset aria-label={`Позиция ${index + 1}`} disabled={editing && disabled} className={itemGrid}>
              {draftItemFields.map((field) => {
                const { key, label, limit } = field;
                const numeric = 'numeric' in field;
                const span = key === 'name' || (key === 'comment' && editing) ? ' col-span-2 @min-[720px]/draft:col-span-1'
                  : key === 'comment' ? ' col-span-3 @min-[720px]/draft:col-span-1' : '';
                const labelStyle = 'block text-xs text-muted-foreground @min-[720px]/draft:sr-only';
                return editing ? (
                  <label key={key} className={'grid min-w-0 gap-1' + span}>
                    <span className={labelStyle}>{label}</span>
                    <Input className="h-11 @min-[720px]/draft:h-8" maxLength={limit} value={item[key] ?? ''}
                      inputMode={numeric ? 'decimal' : undefined}
                      onChange={(event) => onChange(index, key, event.target.value)} />
                  </label>
                ) : (
                  <div key={key} className={'min-w-0 text-sm [overflow-wrap:anywhere]' + span}>
                    <span className={labelStyle}>{label}</span>
                    <span className={numeric ? 'tabular-nums' : key === 'name' ? 'font-medium' : undefined}>{item[key]?.trim() || '—'}</span>
                  </div>
                );
              })}
              {editing ? (
                <Button type="button" variant="ghost" className="size-11 self-end justify-self-end text-muted-foreground @min-[720px]/draft:size-8 @min-[720px]/draft:self-center"
                  aria-label={`Убрать позицию ${index + 1}`} onClick={() => onRemove(index)}>
                  <Trash2 aria-hidden="true" />
                </Button>
              ) : null}
            </fieldset>
          </li>
        ))}
      </ul>
    </div>
  );
}
