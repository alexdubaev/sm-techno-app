'use client';

import { useCallback, useState } from 'react';
import Link from 'next/link';

import { ClientPicker } from '@/components/requests/request-create-sheet';
import { parseServerDate } from '@/components/requests/request-status';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ApiRequestError } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import {
  incomingMailApi,
  isPilotAccessDenied,
  pilotErrorMessage,
  type PilotDraft,
  type PilotDraftList,
  type PilotDraftStatus,
} from '@/lib/incoming-mail-api';
import { preparedNotice, usePilotMutation, usePilotRead, usePilotScope } from './incoming-mail-data';
import { IncomingMailDraftReview, type IncomingMailDraftReviewDraft } from './incoming-mail-draft-review';

const statusNames: Record<PilotDraftStatus, string> = {
  review: 'На проверке',
  transferring: 'Передача начата',
  sent: 'Передан в снабжение',
  rejected: 'Отклонён',
};

const dateFormat = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });

function displayDate(value: string) {
  const date = parseServerDate(value);
  return date ? dateFormat.format(date) : value;
}

export function IncomingMailDrafts() {
  const scope = usePilotScope();
  return scope
    ? <CompanyDrafts key={scope.key} companyId={scope.companyId} />
    : <output>Почтовые черновики недоступны.</output>;
}

function CompanyDrafts({ companyId }: { companyId: string }) {
  const list = usePilotRead(companyId, incomingMailApi.list, { poll: true });
  const [selectedId, setSelectedId] = useState<string>();

  if (list.accessDenied) return <output>Почтовые черновики недоступны.</output>;
  return (
    <section className="grid gap-4 py-3 text-[var(--text-primary)]">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div className="grid gap-1">
          <Link className="justify-self-start text-sm underline" href={withCompanyContext('/requests', companyId)}>К заявкам</Link>
          <h1 className="text-xl font-semibold">Почтовые черновики</h1>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link className="text-sm underline" href={withCompanyContext('/settings/incoming-mail', companyId)}>Настройки обработки</Link>
          <Button type="button" className="min-h-11" variant="outline" onClick={list.refresh}>Обновить список</Button>
        </div>
      </header>
      {list.error ? <p role="alert" className="text-sm text-destructive">{list.error}</p> : null}
      {!list.data && !list.error ? <output>Загружаем черновики…</output> : null}
      {list.data ? (
        <>
          <DraftStats stats={list.data.stats} />
          {list.data.drafts.length ? (
            <div className="grid min-w-0 items-start gap-4 md:grid-cols-[minmax(13rem,1fr)_minmax(0,2fr)]">
              <ul aria-label="Черновики из писем" className="grid min-w-0 gap-2">
                {list.data.drafts.map((draft) => (
                  <li key={draft.id} className="min-w-0">
                    <button
                      type="button"
                      aria-pressed={selectedId === draft.id}
                      className="grid min-h-12 w-full min-w-0 gap-1 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-3 text-left hover:border-[var(--text-secondary)] aria-pressed:border-primary"
                      onClick={() => setSelectedId(draft.id)}
                    >
                      <span className="break-words text-sm font-medium">{draft.subject || 'Письмо без темы'}</span>
                      <span className="text-xs text-[var(--text-secondary)]">
                        {draft.status === 'review' ? preparedNotice(draft.newClient) : statusNames[draft.status]}
                      </span>
                      <span className="text-xs text-[var(--text-secondary)]">{displayDate(draft.receivedAt)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {selectedId ? (
                <DraftDetails key={selectedId} companyId={companyId} id={selectedId} refreshList={list.refresh} />
              ) : null}
            </div>
          ) : <p>Черновиков пока нет.</p>}
        </>
      ) : null}
    </section>
  );
}

function DraftStats({ stats }: { stats: PilotDraftList['stats'] }) {
  return (
    <dl aria-label="Итоги проверки черновиков" className="grid grid-cols-3 gap-3 rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-3 text-sm sm:p-4">
      <div><dt>Принято без правок</dt><dd className="font-semibold tabular-nums">{stats.acceptedUnchanged}</dd></div>
      <div><dt>Исправлено</dt><dd className="font-semibold tabular-nums">{stats.acceptedEdited}</dd></div>
      <div><dt>Отклонено</dt><dd className="font-semibold tabular-nums">{stats.rejected}</dd></div>
    </dl>
  );
}

function DraftDetails({ companyId, id, refreshList }: { companyId: string; id: string; refreshList: () => void }) {
  const read = useCallback((scope: string, signal: AbortSignal) => incomingMailApi.draft(scope, id, signal), [id]);
  const resource = usePilotRead(companyId, read);
  const { mutate, mutating } = usePilotMutation(companyId);
  const [error, setError] = useState<string>();
  const [accessDenied, setAccessDenied] = useState(false);
  const draft = resource.data;

  function showError(failure: unknown) {
    if (isPilotAccessDenied(failure)) {
      setAccessDenied(true);
      refreshList();
      return;
    }
    if (failure instanceof ApiRequestError && failure.status === 409) {
      resource.refresh();
      refreshList();
    }
    setError(pilotErrorMessage(failure));
  }

  function run(perform: (signal: AbortSignal) => Promise<PilotDraft>) {
    setError(undefined);
    return mutate(perform, (updated) => {
      resource.setData(updated);
      refreshList();
    }, showError);
  }

  function download(attachmentId: string, filename: string) {
    setError(undefined);
    void mutate((signal) => incomingMailApi.download(companyId, id, attachmentId, filename, signal), () => {}, showError);
  }

  if (accessDenied || resource.accessDenied) return <output>Черновик недоступен.</output>;
  if (!draft) return resource.error
    ? <p role="alert">{resource.error}</p>
    : <output>Загружаем письмо…</output>;

  function save(current: IncomingMailDraftReviewDraft) {
    if (!draft) return Promise.resolve(false);
    const changedClient = current.client?.id !== draft.client?.id;
    return run((signal) => incomingMailApi.edit(companyId, id, {
      version: draft.version,
      items: current.items.map(({ article, name, quantity }) => ({ article, name, quantity })),
      requisites: current.requisites,
      ...(changedClient ? { clientId: current.client?.id ?? null } : {}),
    }, signal));
  }

  return (
    <div className="grid min-w-0 gap-3" aria-busy={mutating}>
      {error || resource.error ? <p role="alert" className="text-sm text-destructive">{error || resource.error}</p> : null}
      {draft.newClient ? <p className="text-sm font-semibold">Новый, проверить</p> : null}
      {draft.requestId && draft.status === 'sent' ? (
        <Link className="justify-self-start text-sm underline" href={withCompanyContext('/requests?request=' + draft.requestId, companyId)}>
          Открыть заявку
        </Link>
      ) : null}
      <IncomingMailDraftReview
        draft={{
          ...draft,
          status: statusNames[draft.status],
          original: { ...draft.original, receivedAt: displayDate(draft.original.receivedAt) },
          attachments: draft.sources?.[0]?.attachments ?? draft.attachments,
        }}
        clientCandidates={draft.clientCandidates}
        renderClientSearch={(choose) => <ClientPicker value={null} onChange={(client) => { if (client) choose(client); }} />}
        onSaveChanges={save}
        onReject={() => { void run((signal) => incomingMailApi.reject(companyId, id, draft.version, signal)); }}
        onHandoff={(clientId) => { void run((signal) => incomingMailApi.handoff(companyId, id, draft.version, clientId, signal)); }}
        onDownloadAttachment={download}
        busy={mutating}
        readOnly={draft.status === 'sent' || draft.status === 'rejected'}
        transferPending={draft.status === 'transferring'}
      />
      {draft.sources?.slice(1).map((source) => (
        <details key={source.id} className="rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-3">
          <summary className="cursor-pointer break-words text-sm font-medium">Уточнение · {source.subject || 'Письмо без темы'}</summary>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{displayDate(source.receivedAt)} · {source.from}</p>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-sm">{source.body}</pre>
          <div className="mt-2 flex flex-wrap gap-2">
            {source.attachments.map((file) => (
              <Button key={file.id} type="button" variant="outline" disabled={mutating} onClick={() => download(file.id, file.filename)}>
                Скачать {file.filename}
              </Button>
            ))}
          </div>
        </details>
      ))}
      {draft.status === 'rejected' && draft.replySuggestion ? (
        <div className="grid gap-1 text-sm">
          <label htmlFor="incoming-mail-reply-suggestion">Черновик ответа для почты</label>
          <Textarea id="incoming-mail-reply-suggestion" key={draft.version} defaultValue={draft.replySuggestion} />
        </div>
      ) : null}
    </div>
  );
}
