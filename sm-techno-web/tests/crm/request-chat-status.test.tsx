import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Thread } from '@/components/supply/supply-api';

// Десктопная переписка подписывает статус снабжения только словарём request-status.ts.
const auth = vi.hoisted(() => ({ role: 'manager' as 'manager' | 'supplier' | 'admin', userId: 1 }));
const thread = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: auth.role }, user: { id: auth.userId } }),
}));
vi.mock('@/components/supply/supply-api', async (original) => ({
  ...(await original<typeof import('@/components/supply/supply-api')>()),
  supplyRequest: vi.fn(async () => thread.value),
}));

import { RequestChat } from '@/components/supply/request-chat';

const date = '2026-12-03T08:30:00Z';

function makeThread(supply: Thread['supply'], overrides: Partial<Thread> = {}): Thread {
  return {
    messages: [], before: null, personal_message_count: null, supply,
    can_chat: false, can_read_mark: false, can_answer: false, can_claim: false, can_handoff: false,
    ...overrides,
  };
}

beforeEach(() => {
  // Десктоп: ширина ≥ 48rem.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  auth.role = 'manager';
  auth.userId = 1;
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test('manager sees the dictionary label for a request waiting for supply', async () => {
  thread.value = makeThread({ sent_at: date, claimed_at: null, answered_at: null, due_at: null, assignee_name: null });
  render(<RequestChat companyId="company" requestId={7} scope="requests" reload={() => undefined} />);
  expect(await screen.findByText('Ждёт снабжения')).toBeInTheDocument();
  expect(screen.queryByText('Ждёт принятия')).toBeNull();
});

test('manager sees «Ответ получен» instead of the old «Ответ отправлен»', async () => {
  thread.value = makeThread({ sent_at: date, claimed_at: date, answered_at: date, due_at: null, assignee_name: 'Пётр' });
  render(<RequestChat companyId="company" requestId={7} scope="requests" reload={() => undefined} />);
  expect(await screen.findByText('Ответ получен')).toBeInTheDocument();
  expect(screen.queryByText('Ответ отправлен')).toBeNull();
});

test('supplier who owns the request sees «В работе · у меня»', async () => {
  auth.role = 'supplier';
  auth.userId = 2;
  thread.value = makeThread(
    { sent_at: date, claimed_at: date, answered_at: null, due_at: null, assignee_name: 'Пётр' },
    { can_chat: true, can_answer: true },
  );
  render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
  expect(await screen.findByText('В работе · у меня')).toBeInTheDocument();
});

test('admin in someone else\'s supply request sees the assignee name, not «у меня»', async () => {
  auth.role = 'admin';
  auth.userId = 9;
  thread.value = makeThread(
    { sent_at: date, claimed_at: date, answered_at: null, due_at: null, assignee_name: 'Пётр' },
    { can_chat: true, can_answer: true },
  );
  render(<RequestChat companyId="company" requestId={7} scope="supply" reload={() => undefined} />);
  expect(await screen.findByText('В работе · Пётр')).toBeInTheDocument();
  expect(screen.queryByText('В работе · у меня')).toBeNull();
});
