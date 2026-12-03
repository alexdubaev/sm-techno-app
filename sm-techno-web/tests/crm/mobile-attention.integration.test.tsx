import { render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { MobileCrmHome } from '@/components/crm/mobile/mobile-crm-home';
import { markObservedRequest } from '@/components/supply/supply-api';
import { requestJsonWithInit } from '@/lib/api';

const companyId = '00000000000000000000000000000002';
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId, company: { role: 'observer' }, user: { id: 8 }, isObserver: true }),
}));
vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()), requestJsonWithInit: vi.fn(),
}));

it('distinguishes a locally unread message from the ready answer on the same observer request', async () => {
  markObservedRequest(companyId, 8, 41, 1);
  vi.mocked(requestJsonWithInit).mockResolvedValue({
    can_create: false,
    requests: [{ id: 41, title: 'Поставка', personal_message_count: 2, first_unread_message_id: 7, supply_status: 'answered' }],
  });
  render(<MobileCrmHome companyId={companyId} />);
  const attention = within(screen.getByRole('region', { name: 'Требуют внимания' }));
  const target = (link: HTMLElement) => new URL(link.getAttribute('href')!, window.location.href).searchParams;
  const message = target(await attention.findByRole('link', { name: /Новое сообщение/ }));
  const answer = target(attention.getByRole('link', { name: /Ответ готов/ }));
  expect(message.get('message')).toBe('unread');
  expect(answer.get('message')).toBe('answer');
  for (const params of [message, answer]) {
    expect(params.get('companyId')).toBe(companyId);
    expect(params.get('request')).toBe('41');
    expect(params.get('tab')).toBe('chat');
    expect(params.get('from')).toBe('crm');
  }
  expect(screen.queryByRole('link', { name: 'Создать заявку' })).toBeNull();
  expect(within(screen.getByRole('navigation', { name: 'Разделы CRM' })).queryByRole('link', { name: 'Снабжение' })).toBeNull();
});
