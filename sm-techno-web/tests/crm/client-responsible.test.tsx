import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClientResponsibleLine, QueueClient } from '@/components/crm/crm-allocation-actions';

const request = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  requestJsonWithInit: request,
}));

const managers = [{ id: 7, name: 'Анна' }, { id: 8, name: 'Борис' }];

describe('ответственный в карточке клиента', () => {
  afterEach(() => {
    cleanup();
    request.mockReset();
  });

  it('показывает имя администратора и не добавляет его в список назначения', async () => {
    request.mockResolvedValue({ items: [{ managerId: 1, actorId: 1, assignedAt: '2026-12-19T10:00:00Z', endedAt: null }] });
    render(<QueueClient client={{ id: 5, name: 'ООО Север', city: null, region: null, managerId: 3, released: 0 }}
      managers={managers} names={new Map([[1, 'Александр Дыбаев'], [3, 'Максим Сомов']])} onChanged={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(screen.getByText('Закрепление'));
    expect(screen.getByRole('option', { name: 'Максим Сомов' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Александр Дыбаев' })).not.toBeInTheDocument();
    await user.click(screen.getByText('История закреплений'));
    expect(await screen.findByText(/Александр Дыбаев/)).toBeInTheDocument();
  });

  it('менеджеру показывает имя без кнопки передачи', () => {
    render(<ClientResponsibleLine clientId={5} clientName="ООО Север" responsible={{ name: 'Анна' }} />);
    expect(screen.getByText('Анна')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Передать' })).not.toBeInTheDocument();
  });

  it('передаёт клиента только после подтверждения и сообщает об изменении', async () => {
    request.mockResolvedValue({});
    const onChanged = vi.fn().mockResolvedValue(undefined);
    render(<ClientResponsibleLine clientId={5} clientName="ООО Север" responsible={{ name: 'Анна', transfer: { managerId: 7, managers, onChanged } }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Передать' }));
    // Текущий ответственный в списке не предлагается.
    expect(screen.queryByRole('option', { name: 'Анна' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Новый ответственный за «ООО Север»'), '8');
    await user.click(screen.getByRole('button', { name: 'Передать клиента' }));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Передать «ООО Север» менеджеру Борис?');
    await user.click(screen.getByRole('button', { name: 'Подтвердить передачу' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    const [path, init] = request.mock.calls[0];
    expect(path).toBe('/api/crm/clients/5/allocation');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body)).toEqual({ managerId: 8, expectedManagerId: 7 });
  });

  it('показывает ошибку сервера и не считает передачу выполненной', async () => {
    request.mockRejectedValue(new Error('Клиент уже передан'));
    const onChanged = vi.fn();
    render(<ClientResponsibleLine clientId={5} clientName="ООО Север" responsible={{ name: 'Не назначен', transfer: { managerId: null, managers, onChanged } }} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Передать' }));
    await user.selectOptions(screen.getByLabelText('Новый ответственный за «ООО Север»'), '7');
    await user.click(screen.getByRole('button', { name: 'Передать клиента' }));
    await user.click(screen.getByRole('button', { name: 'Подтвердить передачу' }));
    expect(await screen.findByText('Клиент уже передан')).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });
});
