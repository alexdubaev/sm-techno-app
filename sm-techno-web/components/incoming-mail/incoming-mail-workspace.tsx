'use client';

import { useCallback, useRef, useState } from 'react';
import { ChevronDown, Ellipsis } from 'lucide-react';
import Link from 'next/link';

import { ClientPicker } from '@/components/requests/request-create-sheet';
import { parseServerDate } from '@/components/requests/request-status';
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
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Textarea } from '@/components/ui/textarea';
import { ApiRequestError } from '@/lib/api';
import { withCompanyContext } from '@/lib/company-context';
import {
  incomingMailApi,
  isPilotAccessDenied,
  pilotErrorMessage,
  type PilotDraft,
  type PilotDraftList,
  type PilotDraftSummary,
  type PilotWorkbookPreview,
  type PilotDraftStatus,
} from '@/lib/incoming-mail-api';
import { preparedNotice, usePilotMutation, usePilotRead, usePilotScope } from './incoming-mail-data';
import { IncomingMailDraftReview, type IncomingMailDraftReviewDraft } from './incoming-mail-draft-review';
import { IncomingMailDraftWorkbook } from './incoming-mail-draft-workbook';
import { PendingDraftCount } from './incoming-mail-pilot-link';
import { IncomingMailToolbar } from './incoming-mail-toolbar';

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
  const { mutate, mutating } = usePilotMutation(companyId);
  const [selectedId, setSelectedId] = useState<string>();
  const [queueOpen, setQueueOpen] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<PilotDraftSummary>();
  const [deleteError, setDeleteError] = useState<string>();
  const queueButton = useRef<HTMLButtonElement>(null);

  function remove(draft: PilotDraftSummary) {
    setDeleteError(undefined);
    void mutate(
      (signal) => incomingMailApi.delete(companyId, draft.id, draft.version, signal),
      () => {
        if (selectedId === draft.id) setSelectedId(undefined);
        setDeleteTarget(undefined);
        list.refresh();
      },
      (failure) => {
        setDeleteTarget(undefined);
        setDeleteError(pilotErrorMessage(failure));
        list.refresh();
      },
    );
  }

  if (list.accessDenied) return <output>Почтовые черновики недоступны.</output>;
  return (
    <section className="grid min-w-0 gap-3 pb-3 text-[var(--text-primary)]">
      <header className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-[var(--border-color)] pb-2">
        <h1 className="min-w-0 text-lg font-semibold">Почтовые черновики</h1>
        <IncomingMailToolbar>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <PendingDraftCount count={list.data?.stats.pending} />
            <Button ref={queueButton} className="min-h-11 md:min-h-9" type="button" variant="outline" aria-expanded={queueOpen}
              aria-controls="incoming-mail-queue" onClick={() => setQueueOpen((open) => !open)}>
              Очередь
              <ChevronDown className={queueOpen ? 'rotate-180' : undefined} aria-hidden="true" />
            </Button>
            <Button className="min-h-11 md:min-h-9" type="button" variant="ghost" onClick={list.refresh}>Обновить список</Button>
          </div>
        </IncomingMailToolbar>
      </header>
      {list.error || deleteError ? <p role="alert" className="text-sm text-destructive">{list.error || deleteError}</p> : null}
      {!list.data && !list.error ? <output>Загружаем черновики…</output> : null}
      {list.data ? (
        <>
          <DraftStats stats={list.data.stats} />
          <div id="incoming-mail-queue" hidden={!queueOpen} className="min-w-0">
            {list.data.drafts.length ? (
              <ul aria-label="Черновики из писем" className="max-h-60 min-w-0 divide-y divide-[var(--border-color)] overflow-auto rounded-lg border border-[var(--border-color)] bg-[var(--surface-color)]">
                {list.data.drafts.map((draft) => (
                  <li key={draft.id} className="flex min-w-0 items-center gap-1 px-2">
                    <button type="button" aria-pressed={selectedId === draft.id}
                      className="grid min-h-11 min-w-0 flex-1 items-center gap-x-3 rounded-sm px-1 py-1.5 text-left text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-muted sm:grid-cols-[minmax(0,1.8fr)_minmax(9rem,1fr)_auto] md:min-h-9"
                      onClick={() => {
                        setSelectedId(draft.id);
                        setQueueOpen(false);
                        queueButton.current?.focus();
                      }}>
                      <span className="font-medium [overflow-wrap:anywhere]">{draft.subject || 'Письмо без темы'}</span>
                      <span className="text-xs text-muted-foreground">
                        {draft.status === 'review' ? preparedNotice(draft.newClient) : statusNames[draft.status]}
                      </span>
                      <span className="text-xs tabular-nums text-muted-foreground">{displayDate(draft.receivedAt)}</span>
                    </button>
                    {!draft.requestId && (draft.status === 'review' || draft.status === 'rejected') ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger render={<Button type="button" variant="ghost" className="size-11 md:size-9" />}
                          aria-label={'Действия черновика ' + draft.subject} disabled={mutating}>
                          <Ellipsis aria-hidden="true" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem variant="destructive" className="min-h-11 md:min-h-9" onClick={() => setDeleteTarget(draft)}>Удалить</DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-muted-foreground">Черновиков пока нет.</p>}
          </div>
          {selectedId ? <DraftDetails key={selectedId} companyId={companyId} id={selectedId} refreshList={list.refresh} /> : null}
        </>
      ) : null}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => { if (!open && !mutating) setDeleteTarget(undefined); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Удалить черновик?</AlertDialogTitle>
            <AlertDialogDescription className="min-w-0 [overflow-wrap:anywhere]">
              Черновик «{deleteTarget?.subject}» исчезнет из CRM. Исходное письмо останется в почте.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11 md:min-h-9" disabled={mutating}>Отмена</AlertDialogCancel>
            <AlertDialogAction className="min-h-11 md:min-h-9" type="button" variant="destructive" disabled={mutating || !deleteTarget}
              onClick={() => { if (deleteTarget) remove(deleteTarget); }}>
              Удалить черновик
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}

function DraftStats({ stats }: { stats: PilotDraftList['stats'] }) {
  return (
    <dl aria-label="Итоги проверки черновиков" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      <div className="flex items-center gap-1.5"><dt>Принято без правок</dt><dd className="font-medium tabular-nums text-foreground">{stats.acceptedUnchanged}</dd></div>
      <div className="flex items-center gap-1.5"><dt>Исправлено</dt><dd className="font-medium tabular-nums text-foreground">{stats.acceptedEdited}</dd></div>
      <div className="flex items-center gap-1.5"><dt>Отклонено</dt><dd className="font-medium tabular-nums text-foreground">{stats.rejected}</dd></div>
    </dl>
  );
}

export function DraftDetails({ companyId, id, refreshList, embedded = false, archived = false }: {
  companyId: string; id: string; refreshList: () => void; embedded?: boolean; archived?: boolean;
}) {
  const read = useCallback((scope: string, signal: AbortSignal) => incomingMailApi.draft(scope, id, signal), [id]);
  const resource = usePilotRead(companyId, read);
  const { mutate, mutating } = usePilotMutation(companyId);
  const [error, setError] = useState<string>();
  const [accessDenied, setAccessDenied] = useState(false);
  const [appliedWorkbookVersion, setAppliedWorkbookVersion] = useState<number>();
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
      items: current.items.map(({ id, article, name, quantity, unitPrice, comment }) => ({
        id: id ?? null, article, name, quantity, unitPrice, comment,
      })),
      requisites: current.requisites,
      ...(changedClient ? { clientId: current.client?.id ?? null } : {}),
    }, signal));
  }

  function downloadExcel() {
    setError(undefined);
    void mutate((signal) => incomingMailApi.downloadExcel(companyId, id, signal), () => {}, showError);
  }

  function previewExcel(file: File, show: (preview: PilotWorkbookPreview) => void) {
    setAppliedWorkbookVersion(undefined);
    setError(undefined);
    void mutate((signal) => incomingMailApi.previewExcel(companyId, id, file, signal), show, showError);
  }

  async function applyExcel(file: File, token: string) {
    setError(undefined);
    let stale = false;
    const applied = await mutate(
      (signal) => incomingMailApi.applyExcel(companyId, id, file, token, signal),
      (updated) => {
        setAppliedWorkbookVersion(updated.version);
        resource.setData(updated);
        refreshList();
      },
      (failure) => {
        stale = failure instanceof ApiRequestError && failure.status === 409;
        showError(failure);
      },
    );
    return applied ? 'applied' : stale ? 'stale' : 'retry';
  }

  return (
    <div className="grid min-w-0 gap-3" aria-busy={mutating}>
      {error || resource.error ? <p role="alert" className="text-sm text-destructive">{error || resource.error}</p> : null}
      {draft.newClient ? <p className="text-sm font-semibold">Новый, проверить</p> : null}
      {draft.requestId && !embedded ? (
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
        renderWorkbook={(editing) => (
          <IncomingMailDraftWorkbook
            version={draft.version}
            applied={appliedWorkbookVersion === draft.version}
            editing={editing}
            busy={mutating}
            readOnly={archived || draft.status !== 'review'}
            onDownload={downloadExcel}
            onPreview={previewExcel}
            onApply={applyExcel}
          />
        )}
        onSaveChanges={save}
        onReject={() => { void run((signal) => incomingMailApi.reject(companyId, id, draft.version, signal)); }}
        onHandoff={(clientId) => { void run((signal) => incomingMailApi.handoff(companyId, id, draft.version, clientId, signal)); }}
        onDownloadAttachment={download}
        busy={mutating}
        readOnly={archived || draft.status === 'sent' || draft.status === 'rejected'}
        transferPending={draft.status === 'transferring'}
      />
      {draft.sources?.slice(1).map((source) => (
        <details key={source.id} className="rounded-xl border border-[var(--border-color)] bg-[var(--panel-bg)] p-3">
          <summary className="cursor-pointer break-words text-sm font-medium">Уточнение · {source.subject || 'Письмо без темы'}</summary>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">{displayDate(source.receivedAt)} · {source.from}</p>
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words font-sans text-sm">{source.body}</pre>
          <div className="mt-2 flex flex-wrap gap-2">
            {source.attachments.map((file) => (
              <Button key={file.id} type="button" className="min-h-11 max-w-full whitespace-normal text-left [overflow-wrap:anywhere] md:min-h-9" variant="outline" disabled={mutating} onClick={() => download(file.id, file.filename)}>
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
