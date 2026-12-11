import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { managerPrimaryAction } from '@/components/requests/request-detail';
import type { RequestOffer, RequestOffers } from '@/components/requests/request-lines-api';
import { RequestOffersPanel } from '@/components/requests/request-offers';
import { LEGACY_COMPANY_ID } from '@/lib/company-context';
import { server } from '../auth/server';

const offer = (patch: Partial<RequestOffer> = {}): RequestOffer => ({
  id: 41, number: 'КП-20261205-101500', status: 'Создано', sent_at: null, total_amount: 12450.5, line_count: 2,
  created_at: '2026-12-05T07:15:00', created_by_name: 'Алексей Менеджеров', can_open: true, ...patch,
});
function mockOffers(data: Partial<RequestOffers>) {
  server.use(http.get('/api/requests/7/offers', () => HttpResponse.json({
    offers: [], can_create: true, create_blocker: null, ...data,
  })));
}

beforeEach(() => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => vi.restoreAllMocks());

describe('блок КП в карточке заявки', () => {
  it('показывает номер, статус, сумму, дату и автора; ссылка на КП СМ ТЕХНО без параметра компании', async () => {
    mockOffers({ offers: [offer(), offer({ id: 42, number: 'КП-2', status: 'Отправлено', sent_at: '2026-12-05T09:00:00', can_open: false })] });
    render(<RequestOffersPanel requestId={7} companyId={LEGACY_COMPANY_ID} />);
    const link = await screen.findByRole('link', { name: 'КП-20261205-101500' });
    expect(link).toHaveAttribute('href', '/commercial-offers/41');
    const first = link.closest('li') as HTMLElement;
    expect(within(first).getByText('Черновик')).toBeInTheDocument();
    expect(first.textContent).toMatch(/12\s?450,50\s?₽/);
    expect(first.textContent).toContain('Алексей Менеджеров');
    const second = screen.getByText('КП-2').closest('li') as HTMLElement;
    expect(within(second).getByText('Отправлено')).toBeInTheDocument();
    expect(within(second).queryByRole('link')).toBeNull();
  });

  it('показывает стадию КП: согласовано, закрыто с причиной; без стадии — по отметке отправки', async () => {
    mockOffers({ offers: [
      offer({ id: 1, number: 'КП-A', stage: 'accepted', status: 'Отправлено', sent_at: '2026-12-05T09:00:00' }),
      offer({ id: 2, number: 'КП-B', stage: 'closed', closure_reason: 'won', status: 'Отправлено', sent_at: '2026-12-05T09:00:00' }),
      offer({ id: 3, number: 'КП-C', stage: 'closed', closure_reason: 'price' }),
    ] });
    render(<RequestOffersPanel requestId={7} companyId="company" />);
    const row = async (name: string) => (await screen.findByRole('link', { name })).closest('li') as HTMLElement;
    expect(within(await row('КП-A')).getByText('Согласовано')).toBeInTheDocument();
    expect(within(await row('КП-B')).getByText('Закрыто: Выиграно / счёт выставлен')).toBeInTheDocument();
    expect(within(await row('КП-C')).getByText('Закрыто: Цена')).toBeInTheDocument();
  });

  it('«Создать КП» ведёт в редактор заявки; у SIRNICE ссылка несёт компанию', async () => {
    mockOffers({});
    render(<RequestOffersPanel requestId={7} companyId="sirnice" />);
    const create = await screen.findByRole('link', { name: 'Создать КП' });
    expect(create).toHaveAttribute('href', '/commercial-offers/new?request=7&companyId=sirnice');
    expect(screen.getByText('КП по заявке ещё нет.')).toBeInTheDocument();
  });

  it('без клиента вместо «Создать КП» — привязка клиента', async () => {
    mockOffers({ can_create: false, create_blocker: 'no_client' });
    const bind = vi.fn();
    render(<RequestOffersPanel requestId={7} companyId="company" onBindClient={bind} />);
    const user = userEvent.setup();
    expect(screen.queryByRole('link', { name: 'Создать КП' })).toBeNull();
    await user.click(await screen.findByRole('button', { name: 'Привязать клиента' }));
    expect(bind).toHaveBeenCalledOnce();
  });

  it.each([
    ['archived', 'Заявка в архиве.'],
    ['read_only', 'Создавать КП может создатель заявки или администратор.'],
  ] as const)('причина %s объяснена и кнопки нет', async (blocker, text) => {
    mockOffers({ can_create: false, create_blocker: blocker });
    render(<RequestOffersPanel requestId={7} companyId="company" />);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Создать КП' })).toBeNull();
  });
});

describe('основная кнопка «Создать КП» (спецификация, F2)', () => {
  const common = {
    archived: false, canWrite: true, canHandoff: true, canChat: true, clientLinked: true, hasDeal: false, unread: 0, answerUnread: false,
  };

  it('до передачи — если позиции есть и ни одна не требует снабжения', () => {
    expect(managerPrimaryAction({ ...common, status: 'none', lineCount: 3, linesNeedSupply: 0, offerCount: 0 })?.kind).toBe('offer');
    expect(managerPrimaryAction({ ...common, status: 'none', lineCount: 3, linesNeedSupply: 1, offerCount: 0 })?.kind).toBe('handoff');
    expect(managerPrimaryAction({ ...common, status: 'none', lineCount: 0, linesNeedSupply: 0, offerCount: 0 })?.kind).toBe('handoff');
    expect(managerPrimaryAction({ ...common, status: 'none', lineCount: 3, linesNeedSupply: 0, offerCount: 1 })?.kind).toBe('handoff');
  });

  it('после ответа снабжения — если клиент есть, КП ещё нет и ответ уже открыт', () => {
    const answered = { ...common, status: 'answered' as const, canHandoff: false, lineCount: 2, linesNeedSupply: 2 };
    expect(managerPrimaryAction({ ...answered, offerCount: 0 })).toEqual({ kind: 'offer', label: 'Создать КП' });
    expect(managerPrimaryAction({ ...answered, offerCount: 0, answerUnread: true })?.kind).toBe('answer');
    expect(managerPrimaryAction({ ...answered, offerCount: 1 })?.kind).toBe('deal');
    expect(managerPrimaryAction({ ...answered, offerCount: 0, clientLinked: false })).toBeNull();
    expect(managerPrimaryAction({ ...answered, offerCount: 0, canWrite: false })).toBeNull();
  });

  it('неотправленное КП: главная кнопка «Отметить отправку», остальные стадии — как раньше', () => {
    const answered = { ...common, status: 'answered' as const, canHandoff: false, lineCount: 3, linesNeedSupply: 0, offerCount: 1 };
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'draft' })).toEqual({ kind: 'markSent', label: 'Отметить отправку' });
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'sent' })?.kind).toBe('deal');
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'accepted' })?.kind).toBe('deal');
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'closed' })?.kind).toBe('deal');
    // Непрочитанный ответ важнее; без права записи или после архивации отметки нет.
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'draft', answerUnread: true })?.kind).toBe('answer');
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'draft', canWrite: false })?.kind).not.toBe('markSent');
    expect(managerPrimaryAction({ ...answered, latestOfferStage: 'draft', archived: true })).toBeNull();
    // Заявка не передана в снабжение, но КП уже собрано из каталога: следующий шаг — отправка КП.
    expect(managerPrimaryAction({ ...answered, status: 'none', canHandoff: true, latestOfferStage: 'draft' })?.kind).toBe('markSent');
  });

  it('без данных о КП (старый ответ API) прежнее поведение', () => {
    expect(managerPrimaryAction({ ...common, status: 'answered', canHandoff: false })?.kind).toBe('deal');
    expect(managerPrimaryAction({ ...common, status: 'none', lineCount: 3, linesNeedSupply: 0 })?.kind).toBe('handoff');
  });
});
