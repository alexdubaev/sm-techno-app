import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { IncomingMailDrafts } from '@/components/incoming-mail/incoming-mail-workspace';
import { IncomingMailPilotLink } from '@/components/incoming-mail/incoming-mail-pilot-link';
import { setActiveCompanyId } from '@/lib/company-context';
import { server } from '../auth/server';

const auth = vi.hoisted(() => ({ companyId: 'company-one', role: 'admin' }));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: auth.companyId, company: { role: auth.role }, user: { id: 12 } }),
}));

const stats = { acceptedUnchanged: 3, acceptedEdited: 2, rejected: 1, pending: 25 };
const summary = { id: 'draft-1', version: 3, status: 'review', subject: 'Тестовый запрос', receivedAt: '2026-12-08T10:00:00Z', newClient: true };
const details = {
  ...summary,
  matchKind: 'suggested_domain',
  matchReason: 'Совпал корпоративный домен',
  suggestedClient: { id: 21, name: 'ООО «Механика»' },
  clientCandidates: [],
  client: null,
  requisites: {},
  items: [{ id: 'item-1', article: 'A-101', name: 'Деталь', quantity: '2', unitPrice: null, comment: null }],
  reviewFields: [],
  original: { from: 'purchase@example.test', subject: summary.subject, receivedAt: summary.receivedAt, body: 'Тестовый оригинал' },
  attachments: [],
  sources: [],
};

function assertCompany(request: Request, companyId = 'company-one') {
  expect(request.headers.get('X-Company-Id')).toBe(companyId);
  expect(request.cache).toBe('no-store');
}

describe('Почтовый пилот CRM', () => {
  beforeEach(() => {
    auth.companyId = 'company-one';
    auth.role = 'admin';
    setActiveCompanyId(auth.companyId);
  });

  it('ищет замену клиента и отправляет черновик только после подтверждения передачи', async () => {
    const user = userEvent.setup();
    const transfer = vi.fn();
    server.use(
      http.get('/api/incoming-mail/drafts', ({ request }) => {
        assertCompany(request);
        return HttpResponse.json({ drafts: [summary], stats });
      }),
      http.get('/api/incoming-mail/drafts/draft-1', ({ request }) => {
        assertCompany(request);
        return HttpResponse.json(details);
      }),
      http.get('/api/requests/clients', ({ request }) => {
        assertCompany(request);
        return HttpResponse.json({ clients: [{ id: 22, name: 'ООО «Замена»', phone: null, contact_person: null }] });
      }),
      http.post('/api/incoming-mail/drafts/draft-1/handoff', async ({ request }) => {
        assertCompany(request);
        transfer(await request.json());
        return HttpResponse.json({ ...details, version: 4, status: 'sent', requestId: 5 });
      }),
    );
    render(<IncomingMailDrafts />);

    expect(await screen.findByText('Подготовлена заявка · новый клиент')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Тестовый запрос/ }));
    expect(await screen.findByText('Тестовый оригинал')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Найти другого клиента' }));
    const query = screen.getByRole('searchbox', { name: 'Клиент CRM' });
    await user.type(query, 'Замена{Enter}');
    await user.click(await screen.findByRole('button', { name: 'ООО «Замена»' }));
    await user.click(screen.getByRole('button', { name: 'Подтвердить клиента' }));
    await user.click(screen.getByRole('button', { name: 'Отправить в снабжение' }));
    expect(transfer).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Подтвердить передачу' }));
    await waitFor(() => expect(transfer).toHaveBeenCalledExactlyOnceWith({ version: 3, clientId: 22, confirmed: true }));
    expect(await screen.findByRole('link', { name: 'Открыть заявку' })).toHaveAttribute('href', '/requests?request=5&companyId=company-one');
  });

  it('отбрасывает запоздавший ответ очереди прежней компании', async () => {
    let releaseFirst!: () => void;
    let notifyFirst!: () => void;
    const requestedFirst = new Promise<void>((resolve) => { notifyFirst = resolve; });
    const pendingFirst = new Promise<void>((resolve) => { releaseFirst = resolve; });
    server.use(http.get('/api/incoming-mail/drafts', async ({ request }) => {
      if (request.headers.get('X-Company-Id') === 'company-one') {
        notifyFirst();
        await pendingFirst;
        return HttpResponse.json({ drafts: [summary], stats });
      }
      assertCompany(request, 'company-two');
      return HttpResponse.json({ drafts: [], stats });
    }));
    const { rerender } = render(<IncomingMailDrafts />);
    try {
      await waitFor(async () => {
        await requestedFirst;
      });
      setActiveCompanyId('company-two');
      auth.companyId = 'company-two';
      rerender(<IncomingMailDrafts />);
      expect(await screen.findByText('Черновиков пока нет.')).toBeInTheDocument();
    } finally {
      await act(async () => { releaseFirst(); });
    }
    expect(screen.queryByText('Тестовый запрос')).not.toBeInTheDocument();
  });

  it('keeps the queue hidden without an owned mailbox or draft', async () => {
    const requested = vi.fn();
    server.use(http.get('/api/incoming-mail/drafts', ({ request }) => {
      assertCompany(request);
      requested();
      return HttpResponse.json({ available: false, drafts: [], stats: { ...stats, pending: 0 } });
    }));
    render(<IncomingMailPilotLink />);
    await waitFor(() => expect(requested).toHaveBeenCalledOnce());
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('повторяет опрос после временной ошибки и обновляет счётчик из статистики компании', async () => {
    let response: number;
    server.use(http.get('/api/incoming-mail/drafts', ({ request }) => {
      assertCompany(request);
      if (!response) {
        response = 503;
        return HttpResponse.json({ detail: 'Повторите попытку.' }, { status: 503 });
      }
      return HttpResponse.json({ available: true, drafts: [], stats: { ...stats, pending: 25 } });
    }));
    auth.role = 'manager';
    const timer = vi.spyOn(window, 'setInterval');
    const view = render(<IncomingMailPilotLink />);
    try {
      await waitFor(() => expect(response).toBe(503));
      expect(screen.queryByRole('link')).not.toBeInTheDocument();
      const callback = timer.mock.calls.find(([, delay]) => delay === 20_000)?.[0];
      expect(typeof callback).toBe('function');
      await act(async () => { if (typeof callback === 'function') callback(); });
      expect(await screen.findByRole('link', { name: 'Почтовые черновики' })).toBeVisible();
      expect(screen.getByText('25')).toBeVisible();
    } finally {
      view.unmount();
      timer.mockRestore();
    }
  });

  it('скачивает вложение только через защищённый маршрут и скрывает детали при отказе в доступе', async () => {
    const user = userEvent.setup();
    const attachmentRequest = vi.fn();
    server.use(
      http.get('/api/incoming-mail/drafts', () => HttpResponse.json({ drafts: [summary], stats })),
      http.get('/api/incoming-mail/drafts/draft-1', ({ request }) => {
        assertCompany(request);
        return HttpResponse.json({ ...details, attachments: [{ id: 'file-1', filename: 'Позиции.xlsx' }] });
      }),
      http.get('/api/incoming-mail/drafts/draft-1/attachments/file-1', ({ request }) => {
        assertCompany(request);
        attachmentRequest();
        return HttpResponse.json({ detail: 'Вложение недоступно.' }, { status: 403 });
      }),
    );
    render(<IncomingMailDrafts />);
    await user.click(await screen.findByRole('button', { name: /^Тестовый запрос/ }));
    await user.click(await screen.findByRole('button', { name: 'Скачать Позиции.xlsx' }));
    expect(await screen.findByText('Черновик недоступен.')).toBeInTheDocument();
    expect(screen.queryByText('Тестовый оригинал')).not.toBeInTheDocument();
    expect(attachmentRequest).toHaveBeenCalledOnce();
  });

  it('показывает счётчик полного списка и удаляет черновик только после подтверждения', async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    server.use(
      http.get('/api/incoming-mail/drafts', ({ request }) => {
        assertCompany(request);
        return HttpResponse.json(remove.mock.calls.length
          ? { drafts: [], stats: { ...stats, pending: 0 } }
          : { drafts: [summary], stats });
      }),
      http.post('/api/incoming-mail/drafts/draft-1/delete', async ({ request }) => {
        assertCompany(request);
        remove(await request.json());
        return HttpResponse.json({ deleted: true });
      }),
    );
    render(<IncomingMailDrafts />);
    expect(await screen.findByText('25')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Действия черновика Тестовый запрос' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Удалить' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Удалить черновик?' });
    expect(remove).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Удалить черновик' }));
    expect(await screen.findByText('Черновиков пока нет.')).toBeInTheDocument();
    expect(remove).toHaveBeenCalledExactlyOnceWith({ version: 3 });
  });

  it('после сбоя оставляет предпросмотр Excel, а после успешного применения закрывает его', async () => {
    const user = userEvent.setup();
    const apply = vi.fn();
    const token = 'preview-token';
    const updated = { ...details.items[0], unitPrice: '10.05', comment: 'Для клиента' };
    let finishApply!: () => void;
    const pendingApply = new Promise<void>((resolve) => { finishApply = resolve; });
    server.use(
      http.get('/api/incoming-mail/drafts', () => HttpResponse.json({ drafts: [summary], stats })),
      http.get('/api/incoming-mail/drafts/draft-1', () => HttpResponse.json(details)),
      http.post('/api/incoming-mail/drafts/draft-1/excel/preview', async ({ request }) => {
        assertCompany(request);
        return HttpResponse.json({
          version: 3, token, changes: [{ row: 2, before: details.items[0], after: updated }], errors: [], omitted: [],
        });
      }),
      http.post('/api/incoming-mail/drafts/draft-1/excel/apply', async ({ request }) => {
        assertCompany(request);
        expect(request.headers.get('X-Draft-Preview-Token')).toBe(token);
        apply(await request.text());
        if (apply.mock.calls.length === 1) {
          return HttpResponse.json({ detail: 'Связь прервалась. Повторите попытку.' }, { status: 503 });
        }
        await pendingApply;
        return HttpResponse.json({ ...details, version: 4, items: [updated] });
      }),
    );
    render(<IncomingMailDrafts />);
    await user.click(await screen.findByRole('button', { name: /^Тестовый запрос/ }));
    await user.upload(await screen.findByLabelText('Файл Excel'), new File(['same-file'], 'draft.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }));
    expect(await screen.findByRole('heading', { name: 'Изменения из Excel' })).toBeVisible();
    expect(screen.getByText('Для клиента')).toBeVisible();
    expect(apply).not.toHaveBeenCalled();
    const confirm = screen.getByRole('button', { name: 'Применить изменения' });
    await user.click(confirm);
    expect(await screen.findByRole('alert')).toHaveTextContent('Связь прервалась');
    expect(confirm).toBeEnabled();
    expect(screen.getByRole('heading', { name: 'Изменения из Excel' })).toBeVisible();
    try {
      await user.click(confirm);
      await waitFor(() => expect(apply.mock.calls).toEqual([['same-file'], ['same-file']]));
      expect(confirm).toBeDisabled();
      expect(screen.getByRole('heading', { name: 'Изменения из Excel' })).toBeVisible();
    } finally {
      await act(async () => { finishApply(); });
    }
    const status = await screen.findByText('Изменения из Excel применены.');
    expect(status).toHaveFocus();
    expect(screen.queryByRole('heading', { name: 'Изменения из Excel' })).not.toBeInTheDocument();
    expect(screen.getByText('Для клиента')).toBeVisible();
  });

  it('после конфликта сохраняет изменения для просмотра и отключает повторное применение старого Excel', async () => {
    const user = userEvent.setup();
    const updated = { ...details.items[0], unitPrice: '10.05' };
    server.use(
      http.get('/api/incoming-mail/drafts', () => HttpResponse.json({ drafts: [summary], stats })),
      http.get('/api/incoming-mail/drafts/draft-1', () => HttpResponse.json(details)),
      http.post('/api/incoming-mail/drafts/draft-1/excel/preview', () => HttpResponse.json({
        version: 3, token: 'preview-token',
        changes: [{ row: 2, before: details.items[0], after: updated }], errors: [], omitted: [],
      })),
      http.post('/api/incoming-mail/drafts/draft-1/excel/apply', () => HttpResponse.json({
        detail: 'Файл Excel или предпросмотр изменился. Проверьте файл ещё раз.',
      }, { status: 409 })),
    );
    render(<IncomingMailDrafts />);
    await user.click(await screen.findByRole('button', { name: /^Тестовый запрос/ }));
    await user.upload(await screen.findByLabelText('Файл Excel'), new File(['same-file'], 'draft.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    }));
    await user.click(await screen.findByRole('button', { name: 'Применить изменения' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('предпросмотр изменился');
    expect(screen.getByRole('heading', { name: 'Изменения из Excel' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Применить изменения' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Загрузить Excel' })).toBeEnabled();
  });
});
