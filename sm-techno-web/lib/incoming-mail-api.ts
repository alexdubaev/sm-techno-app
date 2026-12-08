import type {
  IncomingMailDraftReviewAttachment,
  IncomingMailDraftReviewClient,
  IncomingMailDraftReviewDraft,
  IncomingMailDraftReviewItem,
} from '@/components/incoming-mail/incoming-mail-draft-review';
import { ApiRequestError, downloadApiFile, requestJsonWithInit } from '@/lib/api';

export type PilotMailbox = {
  id: string;
  companyId: string;
  companyName: string;
  address: string;
  selected: boolean;
  status: 'active' | 'paused' | 'disabled';
};

export type PilotSettings = { enabled: boolean; mailboxes: PilotMailbox[] };
export type PilotDraftStatus = 'review' | 'transferring' | 'sent' | 'rejected';

export type PilotDraftSummary = {
  id: string;
  version: number;
  status: PilotDraftStatus;
  subject: string;
  receivedAt: string;
  newClient: boolean;
  notification?: string;
  requestId?: number | null;
};

export type PilotDraftSource = IncomingMailDraftReviewDraft['original'] & {
  id: string;
  attachments: IncomingMailDraftReviewAttachment[];
};

export type PilotDraft = IncomingMailDraftReviewDraft & {
  status: PilotDraftStatus;
  clientCandidates: IncomingMailDraftReviewClient[];
  sources: PilotDraftSource[];
  newClient: boolean;
  requestId?: number | null;
  replySuggestion?: string | null;
};

export type PilotDraftList = {
  drafts: PilotDraftSummary[];
  stats: { pending: number; acceptedUnchanged: number; acceptedEdited: number; rejected: number };
};

export type PilotWorkbookPreview = {
  version: number;
  token: string | null;
  changes: { row: number; before: IncomingMailDraftReviewItem; after: IncomingMailDraftReviewItem }[];
  errors: { row: number; message: string }[];
  omitted: IncomingMailDraftReviewItem[];
};

type DraftEdit = {
  version: number;
  items: IncomingMailDraftReviewItem[];
  requisites?: IncomingMailDraftReviewDraft['requisites'];
  clientId?: number | null;
};

const prefix = '/api/incoming-mail';
const serviceError = 'Не удалось получить данные почтовых черновиков.';

function request<T>(
  companyId: string,
  path: string,
  signal: AbortSignal,
  method?: 'PUT' | 'PATCH' | 'POST',
  body?: unknown,
) {
  const headers = new Headers({ 'X-Company-Id': companyId });
  if (method) headers.set('Content-Type', 'application/json');
  return requestJsonWithInit<T>(
    prefix + path,
    { headers, signal, method, body: method ? JSON.stringify(body) : undefined, cache: 'no-store' },
    serviceError,
  );
}

function draftPath(id: string) {
  return '/drafts/' + encodeURIComponent(id);
}

function workbookRequest<T>(companyId: string, id: string, file: File, signal: AbortSignal, token?: string) {
  const headers = new Headers({
    'X-Company-Id': companyId,
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  if (token) headers.set('X-Draft-Preview-Token', token);
  return requestJsonWithInit<T>(
    prefix + draftPath(id) + (token ? '/excel/apply' : '/excel/preview'),
    { headers, signal, method: 'POST', body: file, cache: 'no-store' },
    'Не удалось обработать файл Excel.',
  );
}

export function isPilotAccessDenied(error: unknown) {
  return error instanceof ApiRequestError && [401, 403, 404].includes(error.status);
}

export function pilotErrorMessage(error: unknown) {
  return error instanceof ApiRequestError ? error.message : serviceError;
}

export const incomingMailApi = {
  settings: (companyId: string, signal: AbortSignal) =>
    request<PilotSettings>(companyId, '/settings', signal),
  configure: (companyId: string, enabled: boolean, mailboxIds: string[], signal: AbortSignal) =>
    request<PilotSettings>(companyId, '/settings', signal, 'PUT', { enabled, mailboxIds }),
  list: (companyId: string, signal: AbortSignal) =>
    request<PilotDraftList>(companyId, '/drafts', signal),
  draft: (companyId: string, id: string, signal: AbortSignal) =>
    request<PilotDraft>(companyId, draftPath(id), signal),
  edit: (companyId: string, id: string, edit: DraftEdit, signal: AbortSignal) =>
    request<PilotDraft>(companyId, draftPath(id), signal, 'PATCH', edit),
  reject: (companyId: string, id: string, version: number, signal: AbortSignal) =>
    request<PilotDraft>(companyId, draftPath(id) + '/reject', signal, 'POST', { version }),
  delete: (companyId: string, id: string, version: number, signal: AbortSignal) =>
    request<{ deleted: true }>(companyId, draftPath(id) + '/delete', signal, 'POST', { version }),
  downloadExcel: (companyId: string, id: string, signal: AbortSignal) =>
    downloadApiFile(
      prefix + draftPath(id) + '/excel',
      'Не удалось скачать Excel.',
      'draft-items.xlsx',
      { headers: { 'X-Company-Id': companyId }, signal, cache: 'no-store' },
    ),
  previewExcel: (companyId: string, id: string, file: File, signal: AbortSignal) =>
    workbookRequest<PilotWorkbookPreview>(companyId, id, file, signal),
  applyExcel: (companyId: string, id: string, file: File, token: string, signal: AbortSignal) =>
    workbookRequest<PilotDraft>(companyId, id, file, signal, token),
  handoff: (companyId: string, id: string, version: number, clientId: number | null, signal: AbortSignal) =>
    request<PilotDraft>(companyId, draftPath(id) + '/handoff', signal, 'POST', { version, clientId, confirmed: true }),
  download: (companyId: string, id: string, attachmentId: string, filename: string, signal: AbortSignal) =>
    downloadApiFile(
      prefix + draftPath(id) + '/attachments/' + encodeURIComponent(attachmentId),
      'Не удалось скачать вложение.',
      filename,
      { headers: { 'X-Company-Id': companyId }, signal, cache: 'no-store' },
    ),
};
