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
  stats: { acceptedUnchanged: number; acceptedEdited: number; rejected: number };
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
