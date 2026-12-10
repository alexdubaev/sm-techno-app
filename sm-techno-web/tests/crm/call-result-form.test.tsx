import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CallResultForm } from '@/components/crm/call-result-form';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/lib/crm-pipeline-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/crm-pipeline-api')>()),
  pipelineRequest: request,
}));

const DRAFT_KEY = 'crm-call-draft:company-a:42';

describe('форма итога звонка', () => {
  beforeEach(() => {
    sessionStorage.clear();
    request.mockReset().mockResolvedValue({ id: 1 });
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-30T20:30:00Z') });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });
  const user = () => userEvent.setup({ advanceTimers: () => undefined });

  it('исход и время перезвона выбираются кнопками и уходят на сервер в UTC', async () => {
    const onSaved = vi.fn();
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={onSaved} />);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Не ответили' }));
    await actor.click(screen.getByRole('button', { name: 'Завтра утром' }));
    await actor.click(screen.getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const [, url, init] = request.mock.calls[0];
    expect(url).toBe('/api/crm/clients/42/calls');
    expect(JSON.parse(init.body)).toEqual({
      outcome: 'no_answer', comment: '', reason: '', followUpAt: '2026-10-01T06:00:00.000Z', promisedOffer: false,
    });
  });

  it('без исхода сохранить нельзя', async () => {
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Сохранить результат' })).toBeDisabled();
  });

  it('«Своё время» открывает ввод даты и времени по Москве', async () => {
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} />);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Занято' }));
    await actor.click(screen.getByRole('button', { name: 'Своё время' }));
    await actor.type(screen.getByLabelText('Дата и время перезвона (МСК)'), '2026-10-05T11:15');
    await actor.click(screen.getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(JSON.parse(request.mock.calls[0][2].body).followUpAt).toBe('2026-10-05T08:15:00.000Z');
  });

  it('сохраняет черновик, восстанавливает его и очищает после сохранения', async () => {
    const first = render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} />);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Дозвонился' }));
    await actor.type(screen.getByLabelText('Комментарий'), 'Просили счёт');
    expect(JSON.parse(sessionStorage.getItem(DRAFT_KEY) ?? '{}')).toMatchObject({ outcome: 'reached', comment: 'Просили счёт' });
    first.unmount();

    const onSaved = vi.fn();
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={onSaved} />);
    expect(screen.getByLabelText('Комментарий')).toHaveValue('Просили счёт');
    expect(screen.getByRole('button', { name: 'Дозвонился' })).toHaveAttribute('aria-pressed', 'true');
    await actor.click(screen.getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sessionStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it('черновик другого клиента не подставляется', () => {
    sessionStorage.setItem('crm-call-draft:company-a:7', JSON.stringify({ outcome: 'busy' }));
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Занято' })).toHaveAttribute('aria-pressed', 'false');
  });

  it('сообщает, что форма непустая, и снова пустая после сохранения', async () => {
    const onDirtyChange = vi.fn();
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} onDirtyChange={onDirtyChange} />);
    expect(onDirtyChange).toHaveBeenLastCalledWith(false);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Занято' }));
    expect(onDirtyChange).toHaveBeenLastCalledWith(true);
    await actor.click(screen.getByRole('button', { name: 'Сохранить результат' }));
    await waitFor(() => expect(onDirtyChange).toHaveBeenLastCalledWith(false));
  });

  it('«Сохранить и следующий» сохраняет итог и переходит дальше', async () => {
    const onNext = vi.fn();
    const onSaved = vi.fn();
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={onSaved} next={{ label: 'Сохранить и следующий', onNext }} />);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Занято' }));
    await actor.click(screen.getByRole('button', { name: 'Сохранить и следующий' }));
    await waitFor(() => expect(onNext).toHaveBeenCalledTimes(1));
    expect(request).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('ошибка сервера оставляет форму и черновик', async () => {
    request.mockRejectedValueOnce(new Error('Сервер недоступен'));
    render(<CallResultForm companyId="company-a" clientId={42} onSaved={vi.fn()} />);
    const actor = user();
    await actor.click(screen.getByRole('button', { name: 'Занято' }));
    await actor.click(screen.getByRole('button', { name: 'Сохранить результат' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Сервер недоступен');
    expect(sessionStorage.getItem(DRAFT_KEY)).not.toBeNull();
  });
});
