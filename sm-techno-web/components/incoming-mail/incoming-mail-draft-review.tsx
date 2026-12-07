'use client';

import { useMemo, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

export type IncomingMailDraftReviewItem = {
  article?: string | null;
  name?: string | null;
  quantity?: string | null;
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
  onSelectClient: (clientId: number) => void;
  onSaveChanges: (draft: IncomingMailDraftReviewDraft) => void;
  onReject: () => void;
  onHandoff: (clientId: number | null) => void;
  onDownloadAttachment: (attachmentId: string, filename: string) => void;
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

  const candidates = useMemo(() => {
    const all = [...clientCandidates];
    if (draft.suggestedClient && !all.some((item) => item.id === draft.suggestedClient?.id)) {
      all.push(draft.suggestedClient);
    }
    if (draft.client && !all.some((item) => item.id === draft.client?.id)) {
      all.push(draft.client);
    }
    return all;
  }, [clientCandidates, draft.client, draft.suggestedClient]);

  const requiresClientConfirmation =
    isEmailSuggestion(draft.matchKind) || draft.matchKind === 'multiple';
  const canHandoff =
    !requiresClientConfirmation ||
    (selectedClientId !== null && confirmedClientId === selectedClientId);
  const selectedClient = candidates.find((candidate) => candidate.id === selectedClientId) ?? null;

  function setItemField(
    index: number,
    field: keyof IncomingMailDraftReviewItem,
    value: string,
  ) {
    setEditedDraft((current) => ({
      ...current,
      items: current.items.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    }));
  }

  return (
    <article
      aria-labelledby="incoming-mail-draft-title"
      className="grid gap-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-color)] p-4 text-[var(--text-primary)]"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="incoming-mail-draft-title" className="text-base font-semibold">
            Проверка входящего письма
          </h2>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            {draft.original.receivedAt} · {draft.original.from}
          </p>
        </div>
        <Badge variant={draft.reviewFields.length ? 'outline' : 'secondary'}>{draft.status}</Badge>
      </header>

      <section aria-labelledby="incoming-mail-client-title" className="grid gap-2">
        <h3 id="incoming-mail-client-title" className="text-sm font-semibold">Клиент</h3>
        {draft.matchReason ? (
          <p className="text-sm text-[var(--text-secondary)]">{draft.matchReason}</p>
        ) : null}
        <label className="grid max-w-xl gap-1 text-sm">
          <span>Выбранная карточка</span>
          <select
            aria-label="Выбранная карточка"
            className="h-10 rounded-[9px] border border-[var(--border-color)] bg-[var(--surface-color)] px-3 text-sm"
            value={selectedClientId ?? ''}
            onChange={(event) => {
              const nextId = event.target.value ? Number(event.target.value) : null;
              setSelectedClientId(nextId);
              setConfirmedClientId(null);
              setShowHandoffConfirmation(false);
            }}
          >
            <option value="">Не выбрана</option>
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>{candidate.name}</option>
            ))}
          </select>
        </label>
        {requiresClientConfirmation && selectedClientId !== null ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={confirmedClientId === selectedClientId}
              onClick={() => {
                onSelectClient(selectedClientId);
                setConfirmedClientId(selectedClientId);
              }}
            >
              {confirmedClientId === selectedClientId ? 'Клиент подтверждён' : 'Подтвердить клиента'}
            </Button>
            {selectedClient ? <span className="text-sm">{selectedClient.name}</span> : null}
          </div>
        ) : selectedClient ? (
          <p className="text-sm">{selectedClient.name}</p>
        ) : (
          <p className="text-sm text-[var(--text-secondary)]">Карточка клиента не выбрана</p>
        )}
      </section>

      <section aria-labelledby="incoming-mail-requisites-title" className="grid gap-2">
        <h3 id="incoming-mail-requisites-title" className="text-sm font-semibold">Реквизиты из письма</h3>
        {isEditing ? (
          <div className="grid gap-2 sm:grid-cols-3">
            <label htmlFor="incoming-mail-edit-inn" className="grid gap-1 text-sm">ИНН
              <Input id="incoming-mail-edit-inn" value={editedDraft.requisites.inn ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, inn: event.target.value } }))} />
            </label>
            <label htmlFor="incoming-mail-edit-kpp" className="grid gap-1 text-sm">КПП
              <Input id="incoming-mail-edit-kpp" value={editedDraft.requisites.kpp ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, kpp: event.target.value } }))} />
            </label>
            <label htmlFor="incoming-mail-edit-legal-name" className="grid gap-1 text-sm">Наименование
              <Input id="incoming-mail-edit-legal-name" value={editedDraft.requisites.legalName ?? ''} onChange={(event) => setEditedDraft((current) => ({ ...current, requisites: { ...current.requisites, legalName: event.target.value } }))} />
            </label>
          </div>
        ) : (
          <dl className="grid gap-2 sm:grid-cols-3">
            <div><dt className="text-xs text-[var(--text-secondary)]">ИНН</dt><dd>{valueOrMissing(draft.requisites.inn)}</dd></div>
            <div><dt className="text-xs text-[var(--text-secondary)]">КПП</dt><dd>{valueOrMissing(draft.requisites.kpp)}</dd></div>
            <div><dt className="text-xs text-[var(--text-secondary)]">Наименование</dt><dd>{valueOrMissing(draft.requisites.legalName)}</dd></div>
          </dl>
        )}
      </section>

      <section aria-labelledby="incoming-mail-items-title" className="grid gap-2">
        <h3 id="incoming-mail-items-title" className="text-sm font-semibold">Распознанные позиции</h3>
        <div className="grid gap-2">
          {editedDraft.items.map((item, index) => (
            <div key={String(index) + '-' + (item.article ?? '')} className="grid gap-2 rounded-lg border border-[var(--border-color)] p-3 sm:grid-cols-[1fr_2fr_1fr]">
              {isEditing ? (
                <>
                  <label htmlFor={'incoming-mail-edit-article-' + index} className="grid gap-1 text-xs">Артикул
                    <Input id={'incoming-mail-edit-article-' + index} value={item.article ?? ''} onChange={(event) => setItemField(index, 'article', event.target.value)} />
                  </label>
                  <label htmlFor={'incoming-mail-edit-name-' + index} className="grid gap-1 text-xs">Наименование
                    <Input id={'incoming-mail-edit-name-' + index} value={item.name ?? ''} onChange={(event) => setItemField(index, 'name', event.target.value)} />
                  </label>
                  <label htmlFor={'incoming-mail-edit-quantity-' + index} className="grid gap-1 text-xs">Количество
                    <Input id={'incoming-mail-edit-quantity-' + index} aria-label="Количество" value={item.quantity ?? ''} onChange={(event) => setItemField(index, 'quantity', event.target.value)} />
                  </label>
                </>
              ) : (
                <>
                  <div><p className="text-xs text-[var(--text-secondary)]">Артикул</p><p>{valueOrMissing(item.article)}</p></div>
                  <div><p className="text-xs text-[var(--text-secondary)]">Наименование</p><p>{valueOrMissing(item.name)}</p></div>
                  <div><p className="text-xs text-[var(--text-secondary)]">Количество</p><p>{valueOrMissing(item.quantity)}</p></div>
                </>
              )}
            </div>
          ))}
        </div>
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
        <dl className="grid gap-1 text-sm">
          <div><dt className="inline text-[var(--text-secondary)]">Тема · </dt><dd className="inline">{draft.original.subject}</dd></div>
          <div><dt className="inline text-[var(--text-secondary)]">Отправитель · </dt><dd className="inline">{draft.original.from}</dd></div>
        </dl>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--border-color)] bg-black/[0.02] p-3 font-sans text-sm">{draft.original.body}</pre>
        <ul aria-label="Вложения" className="grid gap-2 sm:grid-cols-2">
          {draft.attachments.map((attachment) => (
            <li key={attachment.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-color)] p-2 text-sm">
              <span className="min-w-0 break-all">{attachment.filename}</span>
              {attachment.reviewReason ? <span>{attachment.reviewReason}</span> : null}
              <Button type="button" variant="outline" onClick={() => onDownloadAttachment(attachment.id, attachment.filename)}>
                Скачать {attachment.filename}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      {isEditing ? (
        <label htmlFor="incoming-mail-edit-subject" className="grid gap-1 text-sm">Тема заявки
          <Textarea
            id="incoming-mail-edit-subject"
            value={editedDraft.original.subject}
            onChange={(event) => setEditedDraft((current) => ({ ...current, original: { ...current.original, subject: event.target.value } }))}
          />
        </label>
      ) : null}

      <footer className="flex flex-wrap gap-2 border-t border-[var(--border-color)] pt-3">
        {isEditing ? (
          <>
            <Button type="button" onClick={() => { onSaveChanges(editedDraft); setIsEditing(false); }}>
              Сохранить исправления
            </Button>
            <Button type="button" variant="outline" onClick={() => { setEditedDraft(draft); setIsEditing(false); }}>
              Отмена
            </Button>
          </>
        ) : (
          <Button type="button" variant="outline" onClick={() => { setEditedDraft(draft); setIsEditing(true); }}>
            Исправить
          </Button>
        )}
        <Button type="button" variant="destructive" onClick={onReject}>Отклонить</Button>
        <Button
          type="button"
          disabled={!canHandoff}
          onClick={() => setShowHandoffConfirmation(true)}
        >
          Отправить в снабжение
        </Button>
      </footer>

      {showHandoffConfirmation ? (
        <section
          aria-labelledby="incoming-mail-handoff-title"
          aria-describedby="incoming-mail-handoff-description"
          aria-modal="true"
          className="grid gap-3 rounded-lg border border-[var(--border-color)] bg-[var(--surface-color)] p-4"
          role="alertdialog"
        >
          <h3 id="incoming-mail-handoff-title" className="font-semibold">Подтвердите передачу в снабжение</h3>
          <p id="incoming-mail-handoff-description" className="text-sm text-[var(--text-secondary)]">
            Заявка будет передана выбранному клиенту. Проверьте позиции и реквизиты перед продолжением.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setShowHandoffConfirmation(false)}>Отмена</Button>
            <Button type="button" onClick={() => { setShowHandoffConfirmation(false); onHandoff(selectedClientId); }}>
              Подтвердить передачу
            </Button>
          </div>
        </section>
      ) : null}
    </article>
  );
}
