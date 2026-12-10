// Напоминания, уже показанные тостом в этой вкладке. Хранятся вне AppShell:
// каждая страница оборачивается в свой AppShell, и при переходе его состояние теряется.
const MAX_STORED = 200;
const memory = new Map<string, Set<string>>();

function storageKey(companyId: string, userId: number) {
  return `crm-seen-reminders:${companyId}:${userId}`;
}

function load(companyId: string, userId: number): Set<string> {
  const key = storageKey(companyId, userId);
  let seen = memory.get(key);
  if (!seen) {
    seen = new Set<string>();
    try {
      const raw = window.sessionStorage.getItem(key);
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) parsed.forEach((value) => typeof value === 'string' && seen!.add(value));
    } catch { /* Хранилище вкладки необязательно. */ }
    memory.set(key, seen);
  }
  return seen;
}

/** Возвращает true, если напоминание этой ревизии ещё не показывали, и запоминает его. */
export function markReminderSeen(companyId: string, userId: number, revision: string): boolean {
  const seen = load(companyId, userId);
  if (seen.has(revision)) return false;
  seen.add(revision);
  while (seen.size > MAX_STORED) seen.delete(seen.values().next().value as string);
  try {
    window.sessionStorage.setItem(storageKey(companyId, userId), JSON.stringify([...seen]));
  } catch { /* Хранилище вкладки необязательно. */ }
  return true;
}

export function resetSeenRemindersForTests() {
  memory.clear();
}
