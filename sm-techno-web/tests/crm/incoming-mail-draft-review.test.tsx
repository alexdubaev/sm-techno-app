import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import {
  IncomingMailDraftReview,
  type IncomingMailDraftReviewDraft,
} from '@/components/incoming-mail/incoming-mail-draft-review';

function draft(overrides: Partial<IncomingMailDraftReviewDraft> = {}): IncomingMailDraftReviewDraft {
  return {
    id: 'draft-1',
    version: 3,
    status: 'Требует проверки',
    matchKind: 'suggested_domain',
    matchReason: 'Совпал корпоративный домен',
    suggestedClient: { id: 21, name: 'ООО «Механика Севера»' },
    requisites: { inn: '7707083893', kpp: '770701001', legalName: 'ООО «Механика Севера»' },
    items: [{ article: 'P-104', name: 'Подшипник', quantity: '4' }, { name: '', quantity: '' }],
    reviewFields: ['Количество во второй строке'],
    original: {
      from: 'parts@north.example',
      subject: 'Запрос на подшипники',
      receivedAt: '2026-12-08 10:30',
      body: 'Добрый день. Нужны четыре подшипника. <script>alert("тест")</script>',
    },
    attachments: [{ id: 'attachment-1', filename: 'Запрос.xlsx', size: 14_200 }],
    ...overrides,
  };
}

describe('IncomingMailDraftReview', () => {
  it('показывает позиции, реквизиты, оригинал и скачивает вложение через callback', async () => {
    const user = userEvent.setup();
    const onDownloadAttachment = vi.fn();
    const original = '<script>alert("тест")</script>';

    render(
      <IncomingMailDraftReview
        draft={draft({ original: { ...draft().original, body: original } })}
        clientCandidates={[]}
        onSelectClient={vi.fn()}
        onSaveChanges={vi.fn()}
        onReject={vi.fn()}
        onHandoff={vi.fn()}
        onDownloadAttachment={onDownloadAttachment}
      />,
    );

    expect(screen.getByText('P-104')).toBeInTheDocument();
    expect(screen.getByText('Подшипник')).toBeInTheDocument();
    expect(screen.getByText('Количество во второй строке')).toBeInTheDocument();
    expect(screen.getByText('7707083893')).toBeInTheDocument();
    expect(screen.getByText(original)).toBeInTheDocument();
    expect(screen.getByText('Запрос.xlsx')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Скачать Запрос.xlsx/ }));
    expect(onDownloadAttachment).toHaveBeenCalledWith('attachment-1', 'Запрос.xlsx');
  });

  it('требует подтвердить предложенного email клиента и отдельно подтвердить передачу', async () => {
    const user = userEvent.setup();
    const onSelectClient = vi.fn();
    const onHandoff = vi.fn();

    render(
      <IncomingMailDraftReview
        draft={draft()}
        clientCandidates={[{ id: 21, name: 'ООО «Механика Севера»' }]}
        onSelectClient={onSelectClient}
        onSaveChanges={vi.fn()}
        onReject={vi.fn()}
        onHandoff={onHandoff}
        onDownloadAttachment={vi.fn()}
      />,
    );

    expect(screen.getByText('Совпал корпоративный домен')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Подтвердить клиента' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Отправить в снабжение' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Подтвердить клиента' }));
    expect(onSelectClient).toHaveBeenCalledWith(21);
    expect(onHandoff).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Отправить в снабжение' }));
    const confirmation = screen.getByRole('alertdialog', { name: 'Подтвердите передачу в снабжение' });
    expect(confirmation).toBeInTheDocument();
    expect(onHandoff).not.toHaveBeenCalled();

    await user.click(within(confirmation).getByRole('button', { name: 'Подтвердить передачу' }));
    expect(onHandoff).toHaveBeenCalledWith(21);
  });

  it('редактирование позиции не передаёт заявку автоматически', async () => {
    const user = userEvent.setup();
    const onSaveChanges = vi.fn();
    const onHandoff = vi.fn();

    render(
      <IncomingMailDraftReview
        draft={draft()}
        clientCandidates={[{ id: 21, name: 'ООО «Механика Севера»' }]}
        onSelectClient={vi.fn()}
        onSaveChanges={onSaveChanges}
        onReject={vi.fn()}
        onHandoff={onHandoff}
        onDownloadAttachment={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Исправить' }));
    const quantity = screen.getAllByLabelText('Количество')[1];
    fireEvent.change(quantity, { target: { value: '2' } });
    const price = screen.getAllByLabelText('Цена за единицу')[0];
    expect(price).toHaveValue('');
    await user.type(price, '0');
    await user.type(screen.getAllByLabelText('Комментарий')[0], 'Забрать со склада');
    await user.click(screen.getByRole('button', { name: 'Сохранить исправления' }));

    expect(onSaveChanges).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({ article: 'P-104', unitPrice: '0', comment: 'Забрать со склада' }),
          expect.objectContaining({ quantity: '2' }),
        ],
      }),
    );
    expect(onHandoff).not.toHaveBeenCalled();
  });

  it('сбрасывает подтверждение клиента после изменения версии черновика', async () => {
    const user = userEvent.setup();
    const onSelectClient = vi.fn();

    const props = {
      draft: draft(),
      clientCandidates: [{ id: 21, name: 'ООО «Механика Севера»' }],
      onSelectClient,
      onSaveChanges: vi.fn(),
      onReject: vi.fn(),
      onHandoff: vi.fn(),
      onDownloadAttachment: vi.fn(),
    };
    const view = render(<IncomingMailDraftReview {...props} />);

    await user.click(screen.getByRole('button', { name: 'Подтвердить клиента' }));
    expect(screen.getByRole('button', { name: 'Отправить в снабжение' })).toBeEnabled();

    view.rerender(
      <IncomingMailDraftReview
        {...props}
        draft={draft({ version: 4 })}
      />,
    );

    expect(screen.getByRole('button', { name: 'Подтвердить клиента' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Отправить в снабжение' })).toBeDisabled();
  });

  it('позволяет отклонить черновик с отдельным действием', async () => {
    const user = userEvent.setup();
    const onReject = vi.fn();

    render(
      <IncomingMailDraftReview
        draft={draft()}
        clientCandidates={[]}
        onSelectClient={vi.fn()}
        onSaveChanges={vi.fn()}
        onReject={onReject}
        onHandoff={vi.fn()}
        onDownloadAttachment={vi.fn()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Отклонить' }));
    expect(onReject).toHaveBeenCalledOnce();
  });
});
