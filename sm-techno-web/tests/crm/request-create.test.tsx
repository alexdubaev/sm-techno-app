import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearPendingRequestCreations } from '@/components/requests/request-create-attempt';
import { CreateRequestForm } from '@/components/requests/request-create-sheet';
import { server } from '../auth/server';

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'company', company: { id: 'company', role: 'manager' }, user: { id: 2 } }),
}));

const created = { id: 77, title: '', client_id: 12, client_name: 'Клиент из CRM' };
const client = { id: 12, name: 'Клиент из CRM', phone: '555-0123', contact_person: null };

type Posted = Record<string, unknown>;

function mockApi() {
  const searches: string[] = [];
  const posted: Posted[] = [];
  server.use(
    http.get('/api/requests/clients', ({ request }) => {
      const url = new URL(request.url);
      searches.push(url.searchParams.get('q') ?? '');
      return HttpResponse.json({ clients: [client] });
    }),
    http.get('/api/crm/clients/12/contacts', () => HttpResponse.json({ items: [] })),
    http.post('/api/requests', async ({ request }) => {
      posted.push(await request.json() as Posted);
      return HttpResponse.json({ request: created });
    }),
  );
  return { searches, posted };
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  clearPendingRequestCreations();
  vi.unstubAllGlobals();
});

describe('создание заявки в шторке', () => {
  it('Enter в поиске клиента ищет клиента и не отправляет форму', async () => {
    const api = mockApi();
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText('Клиент CRM'), 'Гидро{Enter}');
    expect(await screen.findByRole('button', { name: /Клиент из CRM/ })).toBeInTheDocument();
    expect(api.searches).toContain('Гидро');
    expect(api.posted).toHaveLength(0);
    expect(onCreated).not.toHaveBeenCalled();
  });

  it('подсказки клиентов появляются при вводе без кнопки «Найти клиента»', async () => {
    const api = mockApi();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={null} onCreated={vi.fn()} onClose={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Найти клиента' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Клиент CRM'), 'Гид');
    expect(await screen.findByRole('button', { name: /Клиент из CRM/ })).toBeInTheDocument();
    expect(api.searches).toEqual(['Гид']);
  });

  it('создаёт заявку по имени контакта без темы', async () => {
    const api = mockApi();
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText('Имя контакта'), 'Иван с объекта');
    await user.click(screen.getByRole('button', { name: 'Создать заявку' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: false }));
    expect(api.posted[0]).toMatchObject({ client_id: null, contact_name: 'Иван с объекта', title: '' });
  });

  it('«Создать и передать в снабжение» создаёт заявку и просит открыть передачу', async () => {
    const api = mockApi();
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={client} onCreated={onCreated} onClose={vi.fn()} />);
    const send = screen.getByRole('button', { name: 'Создать и передать в снабжение' });
    await waitFor(() => expect(send).toBeEnabled());
    await user.type(screen.getByLabelText(/Что нужно/), 'Насос на 5 кВт');
    await user.click(send);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: true }));
    expect(api.posted).toHaveLength(1);
    expect(api.posted[0]).toMatchObject({ client_id: 12, title: 'Насос на 5 кВт' });
  });

  it('подставляет клиента, контакт и телефон, а Enter в другом поле создаёт обычную заявку', async () => {
    const api = mockApi();
    const onCreated = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={client} onCreated={onCreated} onClose={vi.fn()} />);
    expect(screen.getByText('Клиент из CRM')).toBeInTheDocument();
    expect(screen.getByLabelText('Телефон')).toHaveValue('555-0123');
    expect(screen.getByLabelText('Имя контакта')).toHaveValue('Клиент из CRM');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Создать заявку' })).toBeEnabled());
    await user.type(screen.getByLabelText('Имя контакта'), '{Enter}');
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: false }));
    expect(api.posted[0]).toMatchObject({ client_id: 12 });
  });

  it('Esc и «Отмена» закрывают шторку', async () => {
    mockApi();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={null} onCreated={vi.fn()} onClose={onClose} />);
    expect(within(screen.getByRole('dialog')).getByRole('heading', { name: 'Новая заявка' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('держит шторку открытой при медленном POST, включая Esc и клик по фону', async () => {
    let release!: () => void;
    const response = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.post('/api/requests', async () => {
      await response;
      return HttpResponse.json({ request: created });
    }));
    const onCreated = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={onClose} />);
    await user.type(screen.getByLabelText('Имя контакта'), 'Иван');
    await user.click(screen.getByRole('button', { name: 'Создать заявку' }));
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    await user.click(screen.getByRole('button', { name: 'Закрыть' }));
    await user.keyboard('{Escape}');
    const backdrop = document.querySelector('[data-slot=sheet-overlay]')!;
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    const ignoredCloseRequests = onClose.mock.calls.length;
    release();
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: false }));
    expect(ignoredCloseRequests).toBe(0);
  });

  it('после закрытия и потери подтверждения повторяет исходный POST с тем же ключом', async () => {
    const posted: Posted[] = [];
    server.use(http.post('/api/requests', async ({ request }) => {
      posted.push(await request.json() as Posted);
      return posted.length === 1 ? HttpResponse.error() : HttpResponse.json({ request: created });
    }));
    const onCreated = vi.fn();
    const onClose = vi.fn();
    const user = userEvent.setup();
    const first = render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={onClose} />);
    await user.type(screen.getByLabelText('Имя контакта'), 'Иван');
    await user.type(screen.getByLabelText(/Что нужно/), 'Насос');
    await user.click(screen.getByRole('button', { name: 'Создать и передать в снабжение' }));
    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Отмена' }));
    expect(onClose).toHaveBeenCalledOnce();
    first.unmount();

    render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={onClose} />);
    expect(screen.getByLabelText(/Что нужно/)).toHaveValue('Насос');
    expect(screen.getByLabelText(/Что нужно/)).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Повторить отправку' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: true }));
    expect(posted).toHaveLength(2);
    expect(posted[0]).toMatchObject({ contact_name: 'Иван', title: 'Насос' });
    expect(posted[1]).toEqual(posted[0]);
  });

  it('поздний успех после ухода со страницы можно открыть из новой шторки без второго POST', async () => {
    let release!: () => void;
    const response = new Promise<void>((resolve) => { release = resolve; });
    let posts = 0;
    server.use(http.post('/api/requests', async () => {
      posts += 1;
      await response;
      return HttpResponse.json({ request: created });
    }));
    const staleNavigation = vi.fn();
    const user = userEvent.setup();
    const first = render(<CreateRequestForm prefilled={null} onCreated={staleNavigation} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText('Имя контакта'), 'Иван');
    await user.click(screen.getByRole('button', { name: 'Создать заявку' }));
    await waitFor(() => expect(posts).toBe(1));
    first.unmount();

    const onCreated = vi.fn();
    render(<CreateRequestForm prefilled={null} onCreated={onCreated} onClose={vi.fn()} />);
    release();
    await user.click(screen.getByRole('button', { name: 'Повторить отправку' }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created, { handoff: false }));
    expect(staleNavigation).not.toHaveBeenCalled();
    expect(posts).toBe(1);
  });
});
