import { useState, type ComponentProps } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import * as api from '@/lib/api';
import { MobileClientActions } from '@/components/crm/mobile/mobile-client-actions';
import { MobileClientCard } from '@/components/crm/mobile/mobile-client-card';
import { MobileClientDetail } from '@/components/crm/mobile/mobile-client-detail';
import { MobileCrmWorkspace } from '@/components/crm/mobile/mobile-crm-workspace';
import { getReminderPresetValue } from '@/components/crm/mobile/mobile-client-reminders';
import type { CrmReminder, CrmWorkspaceClient } from '@/lib/types';

const clientNoteApi = vi.hoisted(() => ({
  fetch: vi.fn(),
  save: vi.fn(),
}));

vi.mock('@/lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  fetchCrmContacts: vi.fn(),
  fetchCrmEvents: vi.fn(),
  fetchCrmReminders: vi.fn(),
  fetchCrmAudit: vi.fn(),
  fetchCrmLinkCandidates: vi.fn(),
  fetchCrmSyncConflicts: vi.fn(),
  createCrmContact: vi.fn(),
  createCrmEvent: vi.fn(),
  createCrmReminder: vi.fn(),
  rescheduleCrmReminder: vi.fn(),
  completeCrmReminder: vi.fn(),
  cancelCrmReminder: vi.fn(),
  updateCrmClient: vi.fn(),
  fetchCrmClientNote: clientNoteApi.fetch,
  saveCrmClientNote: clientNoteApi.save,
}));

const client: CrmWorkspaceClient = {
  id: 42,
  version: 7,
  name: 'Короткое',
  documentName: 'ООО Документ',
  fullName: 'Полное наименование',
  inn: '7700000000',
  kpp: '770001001',
  city: 'Москва',
  website: '',
  contactPerson: 'Ирина',
  email: 'office@example.test',
  phone: '+79990000000',
  notes: 'Важный клиент',
  linkedCounterpartyId: null,
  syncStatus: 'local',
  syncError: '',
  createdAt: '',
  updatedAt: '',
  assignment: null,
  workOwners: [],
};
const reminder: CrmReminder = {
  id: 11,
  clientId: 42,
  dueAt: '2026-09-05T10:00:00.000Z',
  status: 'active',
  createdAt: '',
  completedAt: '',
  cancelledAt: '',
  updatedAt: '2026-09-04T10:00:00.000Z',
};
const props = {
  client,
  ownerId: 7,
  activeTab: 3 as const,
  ownerName: 'Менеджер',
  isAdmin: false,
  canEditWorkspace: true,
  canManageReminders: true,
  canResolveSyncConflicts: true,
  onClose: vi.fn(),
  onDetailChanged: vi.fn(),
};

beforeEach(() => {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    value: 375,
  });
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  for (const fn of [
    api.fetchCrmContacts,
    api.fetchCrmEvents,
    api.fetchCrmReminders,
    api.fetchCrmAudit,
    api.fetchCrmLinkCandidates,
    api.fetchCrmSyncConflicts,
  ])
    vi.mocked(fn).mockResolvedValue([]);
  vi.mocked(api.createCrmContact).mockImplementation(async (_id, payload) => ({
    ...payload,
    id: 8,
    createdAt: '',
    updatedAt: '',
  }));
  vi.mocked(api.createCrmEvent).mockImplementation(async (_id, payload) => ({
    ...payload,
    id: 9,
    authorUserId: 7,
    createdAt: '2026-09-06T11:00:00Z',
    updatedAt: '',
  }));
  vi.mocked(api.createCrmReminder).mockImplementation(async (_id, payload) => ({
    ...reminder,
    dueAt: payload.dueAt,
  }));
  vi.mocked(api.rescheduleCrmReminder).mockResolvedValue(reminder);
  vi.mocked(api.completeCrmReminder).mockResolvedValue({
    ...reminder,
    status: 'completed',
  });
  vi.mocked(api.cancelCrmReminder).mockResolvedValue({
    ...reminder,
    status: 'cancelled',
  });
  vi.mocked(api.updateCrmClient).mockImplementation(async (_id, payload) => ({
    ...client,
    ...payload,
    version: 8,
  }));
  clientNoteApi.fetch.mockResolvedValue({
    id: 12,
    body: 'Покупает под проекты; согласовывать сроки заранее.',
    updatedByUserId: 7,
    createdAt: '2026-09-08T09:00:00Z',
    updatedAt: '2026-09-08T09:00:00Z',
  });
  clientNoteApi.save.mockImplementation(async (_id: number, body: string) => ({
    id: 12,
    body,
    updatedByUserId: 7,
    createdAt: '2026-09-08T09:00:00Z',
    updatedAt: '2026-09-08T10:00:00Z',
  }));
});

async function openDetail(extra = {}) {
  const view = render(
    <MobileClientDetail {...props} initialSection="overview" {...extra} />,
  );
  await waitFor(() =>
    expect(screen.queryByText('Загрузка карточки…')).not.toBeInTheDocument(),
  );
  return view;
}

function ClientActionsHarness() {
  const [openClientId, setOpenClientId] = useState<number | null>(null);
  const clients = [
    { ...client, id: 101, documentName: 'Первый клиент' },
    { ...client, id: 102, documentName: 'Второй клиент' },
  ];

  return (
    <>
      {clients.map((item) => (
        <MobileClientActions
          key={item.id}
          client={item}
          color={null}
          isOpen={openClientId === item.id}
          tabs={[]}
          onColor={vi.fn()}
          onMove={vi.fn()}
          onOpenChange={(open) => setOpenClientId(open ? item.id : null)}
        />
      ))}
    </>
  );
}

function mobileWorkspaceProps(
  overrides: Partial<ComponentProps<typeof MobileCrmWorkspace>> = {},
): ComponentProps<typeof MobileCrmWorkspace> {
  return {
    activeTab: 'primary',
    canEditWorkspace: false,
    clients: [client],
    initialDetailSection: 'overview',
    isAdding: false,
    isSavingClient: false,
    importantReminders: [],
    isAdmin: false,
    isExporting: false,
    isLoading: false,
    isLoadingReminders: false,
    isRefreshing: false,
    manualOrderAvailable: false,
    nearestReminderByClient: new Map(),
    notice: null,
    newClientError: null,
    newClientForm: {
      documentName: '',
      city: '',
      contactPerson: '',
      phone: '',
      email: '',
      telegram: '',
      maxLink: '',
      notes: '',
    },
    ownerId: 7,
    ownerName: 'Менеджер',
    owners: [],
    listControls: { sortMode: 'manual', phoneFilter: 'all', emailFilter: 'all' },
    allClients: [client],
    reminderError: null,
    search: '',
    selectedClient: null,
    syncFilter: 'all',
    syncStatusText: null,
    tabs: [{ id: 3, name: 'В работе', systemKind: 'work', sortOrder: 0 }],
    totalClientCount: 1,
    workspaceError: null,
    onAddClient: vi.fn(),
    onChangeClientForm: vi.fn(),
    onCloseClient: vi.fn(),
    onCloseNewClient: vi.fn(),
    onColorClient: vi.fn(),
    onCreateTab: vi.fn(),
    onDeleteTab: vi.fn(),
    onDetailChanged: vi.fn(),
    onExport: vi.fn(),
    onImportCompleted: vi.fn(),
    onMoveClient: vi.fn(),
    onOpenClient: vi.fn(),
    onOpenReminder: vi.fn(),
    onOwnerChange: vi.fn(),
    onListControlsChange: vi.fn(),
    onResetListControls: vi.fn(),
    onRefresh: vi.fn(),
    onRenameTab: vi.fn(),
    onReorder: vi.fn(),
    onSearchChange: vi.fn(),
    onSubmitClient: vi.fn(),
    onSyncFilterChange: vi.fn(),
    onTabChange: vi.fn(),
    ...overrides,
  };
}

describe('mobile detail daily actions', () => {
  it('shows local company call history without loading 1C-only links and conflicts', async () => {
    vi.mocked(api.fetchCrmLinkCandidates).mockRejectedValue(new Error('Локальный клиент не принадлежит выбранной CRM.'));
    vi.mocked(api.fetchCrmEvents).mockResolvedValue([{
      id: 1, kind: 'call', body: 'Дозвонился · Согласовали условия', authorUserId: 7,
      createdAt: '2026-12-02T08:00:00Z', updatedAt: '2026-12-02T08:00:00Z',
    }]);
    render(<MobileClientDetail {...props} pipelineCompanyId="local-company" initialSection="history" />);
    expect(await screen.findByText('Дозвонился · Согласовали условия')).toBeVisible();
    expect(api.fetchCrmLinkCandidates).not.toHaveBeenCalled();
    expect(api.fetchCrmSyncConflicts).not.toHaveBeenCalled();
  });
  it('does not open a mobile dialog or load mobile detail at the desktop boundary', async () => {
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      value: 768,
    });
    render(<MobileClientDetail {...props} />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.fetchCrmContacts).not.toHaveBeenCalled();
  });

  it('keeps one client action menu open and closes it from its backdrop', async () => {
    const user = userEvent.setup();
    render(<ClientActionsHarness />);

    await user.click(screen.getByLabelText('Ещё действия: Первый клиент'));
    expect(screen.getByRole('dialog', { name: 'Действия клиента' })).toBeInTheDocument();

    await user.click(screen.getByLabelText('Ещё действия: Второй клиент'));
    expect(screen.getAllByRole('dialog', { name: 'Действия клиента' })).toHaveLength(1);

    // The Base UI backdrop sits below the sheet and dismisses it on click.
    const sheet = screen.getByRole('dialog', { name: 'Действия клиента' });
    const backdrop = document.querySelector('[data-slot="dialog-backdrop"]');
    expect(backdrop).not.toBeNull();
    expect(sheet.compareDocumentPosition(backdrop!) & Node.DOCUMENT_POSITION_PRECEDING).not.toBe(0);
    await user.click(backdrop!);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Действия клиента' })).not.toBeInTheDocument());
  });

  it('does not request link candidates for a client already linked to 1C', async () => {
    await openDetail({
      client: {
        ...client,
        linkedCounterpartyId: 91,
        syncStatus: 'synced',
      },
    });

    expect(api.fetchCrmLinkCandidates).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('opens the dedicated client-note tab first so the handoff context is immediately visible', async () => {
    await openDetail({ initialSection: undefined });

    expect(screen.getByRole('tab', { name: 'О клиенте' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('shows the shared Excel information alongside a personal note in a company card', async () => {
    await openDetail({
      client: { ...client, city: '', region: 'Новосибирская область', notes: 'Что предложить: оборудование из Excel.' },
      initialSection: 'note',
      pipelineCompanyId: 'local-company',
    });

    expect(screen.getByText(/Новосибирская область/)).toBeVisible();
    expect(screen.getByText('Что предложить: оборудование из Excel.')).toBeVisible();
    expect(screen.getByText('Покупает под проекты; согласовывать сроки заранее.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать заметку' }));
    expect(screen.getByLabelText('Заметка о клиенте')).toHaveValue('Покупает под проекты; согласовывать сроки заранее.');
    expect(screen.getByText('Что предложить: оборудование из Excel.')).toBeVisible();
  });

  it('keeps the global client note in one dedicated mobile section and saves its edited text', async () => {
    await openDetail({ initialSection: 'note' });

    expect(
      screen.getByText('Покупает под проекты; согласовывать сроки заранее.'),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Редактировать заметку' }));
    fireEvent.change(screen.getByLabelText('Заметка о клиенте'), {
      target: { value: 'Закупка под проекты; сроки согласовывать заранее.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить заметку' }));

    await waitFor(() =>
      expect(clientNoteApi.save).toHaveBeenCalledWith(
        42,
        'Закупка под проекты; сроки согласовывать заранее.',
        7,
      ),
    );
    expect(
      screen.getByText('Закупка под проекты; сроки согласовывать заранее.'),
    ).toBeInTheDocument();
  });

  it('opens the call-result form when the user returns from a phone call', async () => {
    await openDetail();

    fireEvent.click(screen.getAllByRole('link', { name: /Позвонить/ })[0]);
    fireEvent(document, new Event('visibilitychange'));

    expect(screen.getByRole('dialog', { name: 'Результат звонка' })).toBeInTheDocument();
  });

  it('adds a primary contact, keeps clickable channels, and refreshes the owner workspace', async () => {
    await openDetail();
    expect(
      screen.getAllByRole('link', { name: /Позвонить/ })[0],
    ).toHaveAttribute('href', 'tel:+79990000000');
    fireEvent.click(screen.getByRole('button', { name: '+ Контакт' }));
    const sheet = screen.getByRole('dialog', { name: 'Новый контакт' });
    fireEvent.change(within(sheet).getByLabelText('Имя контакта'), {
      target: { value: '  Елена  ' },
    });
    fireEvent.change(within(sheet).getByLabelText('Должность'), {
      target: { value: '  Менеджер по закупкам  ' },
    });
    fireEvent.change(within(sheet).getByLabelText('Телефон'), {
      target: { value: '+79991234567' },
    });
    fireEvent.click(within(sheet).getByLabelText('Основной контакт'));
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить контакт' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Новый контакт' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText('Елена')).toBeInTheDocument();
    expect(screen.getByText('Менеджер по закупкам')).toBeInTheDocument();
    expect(api.createCrmContact).toHaveBeenCalledWith(
      42,
      expect.objectContaining({
        name: 'Елена',
        position: 'Менеджер по закупкам',
        phone: '+79991234567',
        isPrimary: true,
      }),
      7,
    );
    expect(props.onDetailChanged).toHaveBeenCalledWith(7, 3);
  });

  it('renders the client-card call action with white text on green', () => {
    render(
      <MobileClientCard
        activeActionsClientId={null}
        activeTab="primary"
        canEditWorkspace={false}
        client={client}
        color={null}
        tabs={[]}
        onColor={vi.fn()}
        onActionsOpenChange={vi.fn()}
        onMove={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.getByRole('link', { name: 'Позвонить' })).toHaveStyle({
      color: '#ffffff',
      backgroundColor: '#16a34a',
    });
  });

  it('renders the selected palette color on the card border and title marker', () => {
    render(
      <MobileClientCard
        activeActionsClientId={null}
        activeTab="primary"
        canEditWorkspace={false}
        client={client}
        color="blue"
        tabs={[]}
        onColor={vi.fn()}
        onActionsOpenChange={vi.fn()}
        onMove={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    const card = document.querySelector<HTMLElement>(
      `[data-mobile-crm-card-id="${client.id}"]`,
    );
    if (!card) {
      throw new Error('Окрашенная карточка клиента не отрисована.');
    }

    const heading = within(card).getByRole('heading', { name: client.documentName });
    const marker = heading.querySelector('[aria-hidden="true"]');

    expect(card.style.backgroundColor).toBe('');
    expect(card).toHaveStyle({ borderColor: '#2563EB' });
    expect(marker).toHaveStyle({ backgroundColor: '#2563EB' });
  });

  it('forwards primary-tab owner status in quiet informational order only', () => {
    const workspaceClient = {
      ...client,
      workOwners: [{ userId: 1, fullName: 'Иван Петров' }],
    };
    const view = render(
      <MobileCrmWorkspace
        {...mobileWorkspaceProps({ clients: [workspaceClient] })}
      />,
    );

    const cityAndInn = screen.getByText('Москва · ИНН 7700000000');
    const ownerLabel = screen.getByText('В работе:');
    const ownerBlock = ownerLabel.parentElement;
    const contact = screen.getByText('Ирина');
    if (!ownerBlock) throw new Error('Блок сотрудников в работе не отрисован.');

    expect(ownerBlock).toHaveClass(
      'border-[#BFDBFE]',
      'bg-[#EFF6FF]',
      'text-[#0F766E]',
      'min-w-0',
      '[overflow-wrap:anywhere]',
    );
    expect(ownerLabel).toHaveClass('text-[#2563EB]');
    expect(
      cityAndInn.compareDocumentPosition(ownerBlock) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      ownerBlock.compareDocumentPosition(contact) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText('Иван Петров')).toBeInTheDocument();

    view.rerender(
      <MobileCrmWorkspace
        {...mobileWorkspaceProps({ activeTab: 3, clients: [workspaceClient] })}
      />,
    );

    expect(screen.queryByText('В работе:')).not.toBeInTheDocument();
    expect(screen.queryByText('Иван Петров')).not.toBeInTheDocument();
  });

  it.each([
    ['a free client', [], 'Свободен'],
    ['one owner', [{ userId: 1, fullName: 'Иван Петров' }], 'Иван Петров'],
    [
      'two long owner names',
      [
        { userId: 1, fullName: 'Александра Константиновна Воронцова' },
        { userId: 2, fullName: 'Владимир Александрович Чернышёв' },
      ],
      'Александра Константиновна Воронцова, Владимир Александрович Чернышёв',
    ],
  ])('shows %s in a primary mobile card', (_caseName, workOwners, expected) => {
    render(
      <MobileClientCard
        activeActionsClientId={null}
        activeTab="primary"
        canEditWorkspace={false}
        client={{ ...client, workOwners }}
        color={null}
        tabs={[]}
        onColor={vi.fn()}
        onActionsOpenChange={vi.fn()}
        onMove={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    const ownerBlock = screen.getByText(expected).parentElement;
    expect(ownerBlock).toHaveClass('min-w-0');
    expect(ownerBlock).toHaveClass('[overflow-wrap:anywhere]');
  });

  it('expands three mobile owners independently of opening the client card', () => {
    const onOpen = vi.fn();
    render(<MobileClientCard
      activeActionsClientId={null} activeTab="primary" canEditWorkspace={false}
      client={{ ...client, workOwners: [
        { userId: 1, fullName: 'Иван Петров' },
        { userId: 2, fullName: 'Алексей Смирнов' },
        { userId: 3, fullName: 'Олег Сидоров' },
      ] }} color={null} tabs={[]} onColor={vi.fn()} onActionsOpenChange={vi.fn()}
      onMove={vi.fn()} onOpen={onOpen}
    />);
    const trigger = screen.getByRole('button', { name: 'В работе у 3 сотрудников' });
    expect(trigger.parentElement?.closest('button')).toBeNull();
    expect(screen.queryByText('Олег Сидоров')).not.toBeInTheDocument();
    fireEvent.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Сотрудники в работе' });
    expect(dialog).toHaveTextContent('Иван Петров');
    expect(dialog).toHaveTextContent('Алексей Смирнов');
    expect(dialog).toHaveTextContent('Олег Сидоров');
    expect(trigger).toHaveAttribute('aria-controls', dialog.id);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: /^ООО Документ/ }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: client.id }));
  });

  it('does not show work owners in a personal mobile tab', () => {
    render(
      <MobileClientCard
        activeActionsClientId={null}
        activeTab={3}
        canEditWorkspace={false}
        client={{
          ...client,
          workOwners: [{ userId: 1, fullName: 'Иван Петров' }],
        }}
        color={null}
        tabs={[]}
        onColor={vi.fn()}
        onActionsOpenChange={vi.fn()}
        onMove={vi.fn()}
        onOpen={vi.fn()}
      />,
    );

    expect(screen.queryByText('Иван Петров')).not.toBeInTheDocument();
  });

  it('uses a newly saved primary contact for detail quick actions', async () => {
    vi.mocked(api.fetchCrmContacts).mockResolvedValue([
      {
        id: 4,
        name: 'Старый основной',
        position: 'Руководитель отдела',
        phone: '+79990000000',
        email: 'old@example.test',
        isPrimary: true,
        createdAt: '',
        updatedAt: '',
      },
    ]);
    await openDetail();
    fireEvent.click(screen.getByRole('button', { name: '+ Контакт' }));
    const sheet = screen.getByRole('dialog', { name: 'Новый контакт' });
    fireEvent.change(within(sheet).getByLabelText('Имя контакта'), {
      target: { value: 'Новый основной' },
    });
    fireEvent.change(within(sheet).getByLabelText('Телефон'), {
      target: { value: '+79991234567' },
    });
    fireEvent.click(within(sheet).getByLabelText('Основной контакт'));
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить контакт' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Новый контакт' }),
      ).not.toBeInTheDocument(),
    );
    expect(
      screen.getAllByRole('link', { name: /Позвонить/ })[0],
    ).toHaveAttribute('href', 'tel:+79991234567');
  });

  it('keeps every required section reachable, including the dedicated client note', async () => {
    await openDetail();
    for (const name of ['Обзор', 'О клиенте', 'История', 'Напоминания', 'Ещё']) {
      const tab = screen.getByRole('tab', { name });
      fireEvent.click(tab);
      expect(tab).toHaveAttribute('aria-selected', 'true');
    }
    fireEvent.click(screen.getByRole('tab', { name: 'О клиенте' }));
    expect(screen.getByText('Покупает под проекты; согласовывать сроки заранее.')).toBeVisible();
  });

  it('records a call result with a required description, showing newest calls first', async () => {
    vi.mocked(api.fetchCrmEvents).mockResolvedValue([
      {
        id: 1,
        kind: 'call',
        body: 'Старый звонок',
        authorUserId: 7,
        createdAt: '2026-09-01T10:00:00Z',
        updatedAt: '',
      },
    ]);
    await openDetail({ initialSection: 'history' });
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Старый звонок');
    fireEvent.click(screen.getByRole('button', { name: '+ Результат звонка' }));
    const sheet = screen.getByRole('dialog', { name: 'Результат звонка' });
    expect(
      within(sheet).getByRole('button', { name: 'Сохранить результат' }),
    ).toBeDisabled();
    fireEvent.change(within(sheet).getByLabelText('Описание'), {
      target: { value: '  Согласовали сроки поставки  ' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить результат' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Результат звонка' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(
      'Согласовали сроки поставки',
    );
    expect(api.createCrmEvent).toHaveBeenCalledWith(
      42,
      { kind: 'call', body: 'Согласовали сроки поставки' },
      7,
    );
    expect(props.onDetailChanged).toHaveBeenCalledWith(7, 3);
  });

  it('saves company version and keeps the chosen detail section on a same-client update', async () => {
    const view = await openDetail();
    fireEvent.click(screen.getByRole('button', { name: 'Изменить реквизиты' }));
    const sheet = screen.getByRole('dialog', { name: 'Реквизиты компании' });
    fireEvent.change(
      within(sheet).getByLabelText('Наименование для документов'),
      { target: { value: 'ООО Новое имя' } },
    );
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить реквизиты' }),
    );
    await waitFor(() =>
      expect(api.updateCrmClient).toHaveBeenCalledWith(
        42,
        expect.objectContaining({
          documentName: 'ООО Новое имя',
          expectedVersion: 7,
        }),
        7,
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Реквизиты компании' }),
      ).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('tab', { name: 'История' }));
    view.rerender(
      <MobileClientDetail
        {...props}
        client={{ ...client, version: 8 }}
        initialSection="reminders"
      />,
    );
    expect(screen.getByRole('tab', { name: 'История' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    view.rerender(
      <MobileClientDetail
        {...props}
        client={{ ...client, id: 43 }}
        initialSection="reminders"
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Напоминания' })).toHaveAttribute(
        'aria-selected',
        'true',
      ),
    );
  });

  it('creates and reschedules in Moscow time with owner and concurrency fields', async () => {
    vi.mocked(api.fetchCrmReminders).mockResolvedValue([reminder]);
    await openDetail({ initialSection: 'reminders' });
    fireEvent.click(screen.getByRole('button', { name: '+ Напоминание' }));
    let sheet = screen.getByRole('dialog', { name: 'Новое напоминание' });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Завтра утром' }),
    );
    expect(
      within(sheet).getByLabelText('Дата и время (Москва)'),
    ).not.toHaveValue('');
    fireEvent.change(within(sheet).getByLabelText('Дата и время (Москва)'), {
      target: { value: '2026-09-07T09:00' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Создать напоминание' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Новое напоминание' }),
      ).not.toBeInTheDocument(),
    );
    expect(api.createCrmReminder).toHaveBeenCalledWith(
      42,
      { dueAt: '2026-09-07T06:00:00.000Z' },
      7,
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Перенести' })[0]);
    sheet = screen.getByRole('dialog', { name: 'Перенести напоминание' });
    fireEvent.change(within(sheet).getByLabelText('Дата и время (Москва)'), {
      target: { value: '2026-09-08T14:00' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить перенос' }),
    );
    await waitFor(() =>
      expect(api.rescheduleCrmReminder).toHaveBeenCalledWith(
        11,
        {
          dueAt: '2026-09-08T11:00:00.000Z',
          expectedUpdatedAt: reminder.updatedAt,
        },
        7,
      ),
    );
    expect(props.onDetailChanged).toHaveBeenCalledWith(7, 3);
  });

  it('closes a successful reschedule sheet and retains its returned concurrency value when refresh fails', async () => {
    const rescheduledReminder = {
      ...reminder,
      dueAt: '2026-09-08T11:00:00.000Z',
      updatedAt: '2026-09-06T12:00:00.000Z',
    };
    vi.mocked(api.fetchCrmReminders)
      .mockResolvedValueOnce([reminder])
      .mockRejectedValueOnce(new Error('Обновление списка недоступно'));
    vi.mocked(api.rescheduleCrmReminder).mockResolvedValue(rescheduledReminder);
    await openDetail({ initialSection: 'reminders' });
    fireEvent.click(screen.getByRole('button', { name: 'Перенести' }));
    let sheet = screen.getByRole('dialog', { name: 'Перенести напоминание' });
    fireEvent.change(within(sheet).getByLabelText('Дата и время (Москва)'), {
      target: { value: '2026-09-08T14:00' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить перенос' }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Перенести напоминание' }),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Напоминание перенесено, но не удалось обновить карточку.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Перенести' }));
    sheet = screen.getByRole('dialog', { name: 'Перенести напоминание' });
    fireEvent.change(within(sheet).getByLabelText('Дата и время (Москва)'), {
      target: { value: '2026-09-09T14:00' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить перенос' }),
    );
    await waitFor(() =>
      expect(api.rescheduleCrmReminder).toHaveBeenLastCalledWith(
        11,
        {
          dueAt: '2026-09-09T11:00:00.000Z',
          expectedUpdatedAt: '2026-09-06T12:00:00.000Z',
        },
        7,
      ),
    );
  });

  it.each(['Выполнено', 'Отменить'])(
    'transitions reminders via %s with their concurrency field',
    async (action) => {
      vi.mocked(api.fetchCrmReminders)
        .mockResolvedValueOnce([reminder])
        .mockResolvedValue([]);
      await openDetail({ initialSection: 'reminders' });
      fireEvent.click(screen.getByRole('button', { name: action }));
      await waitFor(() =>
        expect(
          screen.getByText('Активных напоминаний нет'),
        ).toBeInTheDocument(),
      );
      expect(
        action === 'Выполнено'
          ? api.completeCrmReminder
          : api.cancelCrmReminder,
      ).toHaveBeenCalledWith(11, reminder.updatedAt, 7);
      expect(props.onDetailChanged).toHaveBeenCalledWith(7, 3);
    },
  );

  it('keeps failed contact input and announces its error in the open sheet', async () => {
    vi.mocked(api.createCrmContact).mockRejectedValue(
      new Error('Нет соединения'),
    );
    await openDetail();
    fireEvent.click(screen.getByRole('button', { name: '+ Контакт' }));
    const sheet = screen.getByRole('dialog', { name: 'Новый контакт' });
    fireEvent.change(within(sheet).getByLabelText('Имя контакта'), {
      target: { value: 'Елена' },
    });
    fireEvent.click(
      within(sheet).getByRole('button', { name: 'Сохранить контакт' }),
    );
    await waitFor(() =>
      expect(within(sheet).getByRole('alert')).toHaveTextContent(
        'Нет соединения',
      ),
    );
    expect(within(sheet).getByLabelText('Имя контакта')).toHaveValue('Елена');
    expect(props.onDetailChanged).not.toHaveBeenCalled();
  });

  it('shows requisites and contact channels while hiding mutations for another owner', async () => {
    vi.mocked(api.fetchCrmReminders).mockResolvedValue([reminder]);
    await openDetail({ canEditWorkspace: false, canManageReminders: false });
    expect(screen.getByText('7700000000')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '+ Контакт' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Изменить реквизиты' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Напоминания' }));
    expect(
      screen.queryByRole('button', { name: 'Перенести' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Выполнено' }),
    ).not.toBeInTheDocument();
  });

  it.each([
    {
      section: 'history',
      open: '+ Результат звонка',
      title: 'Результат звонка',
      label: 'Описание',
      value: 'Повторить звонок',
      save: 'Сохранить результат',
      request: api.createCrmEvent,
    },
    {
      section: 'overview',
      open: 'Изменить реквизиты',
      title: 'Реквизиты компании',
      label: 'Наименование для документов',
      value: 'ООО Изменено',
      save: 'Сохранить реквизиты',
      request: api.updateCrmClient,
    },
    {
      section: 'reminders',
      open: '+ Напоминание',
      title: 'Новое напоминание',
      label: 'Дата и время (Москва)',
      value: '2026-09-08T14:00',
      save: 'Создать напоминание',
      request: api.createCrmReminder,
    },
    {
      section: 'reminders',
      open: 'Перенести',
      title: 'Перенести напоминание',
      label: 'Дата и время (Москва)',
      value: '2026-09-08T14:00',
      save: 'Сохранить перенос',
      request: api.rescheduleCrmReminder,
    },
  ] as const)(
    'retains the $title sheet and input after its API fails',
    async (scenario) => {
      vi.mocked(scenario.request).mockRejectedValue(
        new Error('Изменение не сохранено'),
      );
      vi.mocked(api.fetchCrmReminders).mockResolvedValue([reminder]);
      await openDetail({ initialSection: scenario.section });
      fireEvent.click(screen.getByRole('button', { name: scenario.open }));
      const sheet = screen.getByRole('dialog', { name: scenario.title });
      fireEvent.change(within(sheet).getByLabelText(scenario.label), {
        target: { value: scenario.value },
      });
      fireEvent.click(
        within(sheet).getByRole('button', { name: scenario.save }),
      );
      await waitFor(() =>
        expect(within(sheet).getByRole('alert')).toHaveTextContent(
          'Изменение не сохранено',
        ),
      );
      expect(within(sheet).getByLabelText(scenario.label)).toHaveValue(
        scenario.value,
      );
      expect(props.onDetailChanged).not.toHaveBeenCalled();
    },
  );
});

it('calculates quick reminder choices from the Moscow day across a month boundary', () => {
  const now = new Date('2026-09-30T20:30:00.000Z');
  expect(getReminderPresetValue('hour', now)).toBe('2026-10-01T00:30');
  expect(getReminderPresetValue('evening', now)).toBe('2026-09-30T18:00');
  expect(getReminderPresetValue('morning', now)).toBe('2026-10-01T09:00');
  expect(getReminderPresetValue('afternoon', now)).toBe('2026-10-01T14:00');
});
