import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { MobileCallContext } from '@/components/crm/mobile/mobile-call-context';
import type { CrmEvent, CrmReminder } from '@/lib/types';

const NOW = Date.parse('2026-12-10T09:00:00Z');
const call = (id: number, createdAt: string, body: string): CrmEvent => ({ id, kind: 'call', body, authorUserId: 1, createdAt, updatedAt: createdAt });
const reminder = (dueAt: string): CrmReminder => ({ id: 1, clientId: 9, dueAt, status: 'active', createdAt: dueAt, updatedAt: dueAt } as CrmReminder);

describe('контекст перед звонком в шапке карточки', () => {
  afterEach(cleanup);

  it('показывает последний звонок с исходом и ближайший перезвон', () => {
    render(<MobileCallContext now={NOW} client={{ id: 9, lastContactAt: '2026-12-09T08:30:00Z', lastContactOutcome: 'no_answer' }}
      events={[call(1, '2026-12-01T08:00:00Z', 'Занято'), call(2, '2026-12-09T08:30:00Z', 'Не ответили')]}
      reminders={[reminder('2026-12-11T10:00:00Z')]} />);
    expect(screen.getByText('Последний звонок:').nextSibling).toHaveTextContent('09.12, 11:30 · Не ответили');
    const callback = screen.getByText('Перезвонить:').nextSibling as HTMLElement;
    expect(callback).toHaveTextContent('11.12, 13:00 МСК');
    expect(callback).not.toHaveClass('text-red-700');
  });

  it('просроченный перезвон выделяет красным', () => {
    render(<MobileCallContext now={NOW} client={{ id: 9 }} events={[]} reminders={[reminder('2026-12-10T05:00:00Z')]} />);
    const callback = screen.getByText('Перезвонить:').nextSibling as HTMLElement;
    expect(callback).toHaveClass('text-red-700');
    expect(callback).toHaveTextContent('просрочено');
    expect(screen.getByText('Последний звонок:').nextSibling).toHaveTextContent('не было');
  });

  it('у текстового итога без исхода показывает только дату', () => {
    render(<MobileCallContext now={NOW} client={{ id: 9 }} events={[call(3, '2026-12-08T07:00:00Z', 'Согласовали сроки')]} reminders={[]} />);
    expect(screen.getByText('Последний звонок:').nextSibling).toHaveTextContent(/^08\.12, 10:00$/);
    expect(screen.getByText('Перезвонить:').nextSibling).toHaveTextContent('не назначено');
  });
});
