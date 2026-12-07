import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock('@/lib/crm-pipeline-api', () => ({
  callOutcomes: {}, dealStages: { contacted: 'Связались', requested: 'Запрос получен', offer_sent: 'КП отправлено', invoiced: 'Счёт выставлен', won: 'Заказ подтверждён', lost: 'Отказ' }, moneyFromKopecks: (amount: number) => `${(amount / 100).toLocaleString('ru-RU')} ₽`,
  pipelineRequest: api.request,
}));
vi.mock('@/components/crm/call-result-form', () => ({ pipelineButton: 'button', pipelineInput: 'input' }));
vi.mock('@/lib/company-context', () => ({ LEGACY_COMPANY_ID: '00000000000000000000000000000001', withCompanyContext: (path: string) => path }));

import { ManagerActivityPanel } from '@/components/admin-dashboard/manager-activity';

beforeEach(() => {
  api.request.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
});

it('shows flat team metrics and the labeled funnel immediately when expanded', async () => {
  const metrics = {
    assigned: 3, attempts: 1, conversations: 1, contacts: 1, callbacks: 0, promisedOffers: 0, refusals: 0,
    tasks: 0, completed: 0, overdue: 0, deals: 2, won: 1, wonAmount: 125000, conversion: 50,
    stages: { contacted: 2, requested: 1, offer_sent: 0, invoiced: 0, won: 1, lost: 0 },
  };
  api.request.mockResolvedValue({
    start: '2026-12-08', end: '2026-12-08', today: '2026-12-08', timezone: 'Europe/Moscow',
    managers: [{ id: 5, name: 'Ирина Орлова', metrics }], totals: metrics, items: [], page: { number: 1, size: 25, hasNext: false },
  });
  render(<ManagerActivityPanel companyId="sirnice-test" />);

  await userEvent.click(screen.getByText('Работа менеджеров'));
  expect(await screen.findByText('Текущая воронка')).toBeVisible();
  expect(screen.getByText('Связались')).toBeVisible();
  expect(screen.getByText(/Сотрудники: 1/)).toBeVisible();
  expect(screen.getAllByRole('button', { name: /Звонки/ }).length).toBeGreaterThan(0);
});

it('keeps the legacy summary visible when the sales request fails', () => {
  render(<ManagerActivityPanel companyId="00000000000000000000000000000001" salesFailed />);

  const summary = screen.getByText('Работа менеджеров').closest('details');
  expect(summary).not.toHaveAttribute('open');
  expect(screen.getByText('Не удалось загрузить продажи за выбранный период')).toBeVisible();
  expect(api.request).not.toHaveBeenCalled();
});

it('keeps the common manager activity section collapsed and explains unavailable CRM data without zeroes', async () => {
  render(<ManagerActivityPanel companyId="00000000000000000000000000000001" sales={{
    period: { kind: 'month', anchorDate: '2026-12-01', start: '2026-12-01', end: '2026-12-08' },
    totals: { salesTotal: 125000, count: 2 }, series: [],
    managers: [{ id: 5, userId: 5, name: 'Ирина Орлова', active: true, archived: false, salesTotal: 125000, count: 2 }],
    monthlyPlans: { month: '2026-12', managers: [] }, sources: { manualCount: 2, onecCount: 0, odataConnected: false },
  }} />);

  const disclosure = screen.getByText('Работа менеджеров').closest('details');
  expect(disclosure).not.toHaveAttribute('open');
  expect(screen.getByText(/Продажи за период · 2026-12-01 — 2026-12-08/)).toBeVisible();
  expect(api.request).not.toHaveBeenCalled();
  await userEvent.click(screen.getByText('Работа менеджеров'));

  expect(await screen.findByText('Продажи за период')).toBeVisible();
  expect(screen.getByText('1 250 ₽')).toBeVisible();
  expect(screen.getByText(/Воронка CRM, звонки и задачи: нет источника данных/)).toBeVisible();
  expect(api.request).not.toHaveBeenCalled();
});
