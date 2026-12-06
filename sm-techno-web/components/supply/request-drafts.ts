import type { DueChoice } from './request-chat';
import { quotesSignature, type QuotesDraft } from './supply-line-quotes';

const prefix = 'request-draft:';
const memory = new Map<string, RequestDraft>();
let session = 0;

export type RequestAttempt = { key: string; text: string; dueValue: string; hasFiles: boolean; files?: File[]; quotesValue?: string };
export type RequestDraft = { text: string; due: DueChoice; files: File[]; attempt?: RequestAttempt; quotes?: QuotesDraft };

export function emptyRequestDraft(): RequestDraft {
  return { text: '', due: { preset: 'none', value: '' }, files: [] };
}

export function requestDraftKey(actorId: number, companyId: string, url: string, mode: string) {
  return `${prefix}v2:${actorId}:${companyId}:${url}:${mode}`;
}

export function requestDraftSession() {
  return session;
}

export function readRequestDraft(key: string): RequestDraft {
  const cached = memory.get(key);
  if (cached) return cached;
  const empty = emptyRequestDraft();
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return empty;
    const saved = JSON.parse(raw) as Omit<RequestDraft, 'files'> | null;
    if (typeof saved?.text !== 'string' || typeof saved.due?.value !== 'string') return empty;
    return { ...saved, files: [] };
  } catch {
    return empty;
  }
}

export function writeRequestDraft(key: string, draft: RequestDraft) {
  memory.set(key, draft);
  try {
    if (!draft.text && !draft.due.value && !draft.attempt && !quotesSignature(draft.quotes)) window.sessionStorage.removeItem(key);
    else {
      const { attempt, text, due, quotes } = draft;
      window.sessionStorage.setItem(key, JSON.stringify({
        text, due, quotes, attempt: attempt && { ...attempt, files: undefined },
      }));
    }
  } catch {
    // Keep using the tab's in-memory draft if browser storage is unavailable.
  }
}

export function matchesRequestAttempt(draft: RequestDraft, attempt: RequestAttempt) {
  return draft.text === attempt.text && draft.due.value === attempt.dueValue
    && quotesSignature(draft.quotes) === (attempt.quotesValue ?? '')
    && (attempt.hasFiles
      ? draft.files.length === attempt.files?.length && draft.files.every((file, index) => file === attempt.files?.[index])
      : draft.files.length === 0);
}

export function clearRequestDraft(key: string) {
  memory.delete(key);
  try {
    window.sessionStorage.removeItem(key);
  } catch {
    // Browser storage is unavailable.
  }
}

export function clearRequestDrafts() {
  session += 1;
  memory.clear();
  try {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key.startsWith(prefix)) window.sessionStorage.removeItem(key);
    }
  } catch {
    // Browser storage is unavailable.
  }
}
