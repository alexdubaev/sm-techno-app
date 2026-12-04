import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { MobileSupplySummary } from '@/components/supply/mobile-request-chat';
import type { ChatMessage, Thread } from '@/components/supply/supply-api';

test('keeps a participant whose display name matches the assigned supplier', async () => {
  const date = '2026-12-03T08:30:00Z';
  const sharedName = 'Алексей Иванов';
  const messages: ChatMessage[] = [
    { id: 1, actor_user_id: 1, actor_name: sharedName, kind: 'handoff', body: 'Уточните наличие', created_at: date, files: [] },
    { id: 2, actor_user_id: 2, actor_name: sharedName, kind: 'message', body: 'Проверяю', created_at: date, files: [] },
    { id: 3, actor_user_id: 3, actor_name: sharedName, kind: 'message', body: 'Есть на складе', created_at: date, files: [] },
  ];
  const thread: Thread = {
    messages, before: null, personal_message_count: null,
    can_chat: true, can_read_mark: true, can_answer: true, can_claim: false, can_handoff: false,
    supply: { sent_at: date, claimed_at: date, answered_at: null, due_at: null, assignee_name: sharedName },
  };
  render(<MobileSupplySummary thread={thread} messages={messages} creatorUserId={1}
    creatorName={sharedName} assigneeUserId={2} loading={false} />);
  // Блок «Участники» свёрнут по умолчанию (аудит F08): раскрываем и проверяем состав.
  expect(screen.getByText('Участник переписки')).not.toBeVisible();
  await userEvent.click(screen.getByText('Участники'));
  expect(screen.getAllByText(sharedName)).toHaveLength(3);
  expect(screen.getByText('Участник переписки')).toBeVisible();
});
