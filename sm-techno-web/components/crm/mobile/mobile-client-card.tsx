'use client';

import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Check, ChevronDown, GripVertical, Mail, Phone } from 'lucide-react';

import { MobileClientActions } from '@/components/crm/mobile/mobile-client-actions';
import { getCrmClientLocation } from '@/components/crm/crm-client-list-controls';
import {
  getCrmContactSelectionRevision,
  getCrmDisplayContacts,
  resolveCrmDisplayContact,
} from '@/components/crm/crm-contact-selection';
import { getSafeMailtoHref } from '@/components/crm/mobile/mobile-crm-utils';
import { ROW_COLORS } from '@/components/crm/mobile/mobile-row-colors';
import { MobileSheet } from '@/components/crm/mobile/mobile-sheets';
import { MessengerLinks } from '@/components/crm/messenger-links';
import { CrmClientPhoneActions } from '@/components/crm/crm-client-phone-actions';
import { getCrmClientEmail, getCrmClientPhones } from '@/components/crm/crm-client-phones';
import type { ReactNode } from 'react';
import { WorkOwnersStatus } from '@/components/crm/work-owners-status';
import { useMarkCallStarted } from '@/components/crm/use-call-return';
import { formatLastContact } from '@/components/crm/mobile/mobile-call-context';
import type { CrmReminder, CrmTab, CrmWorkspaceClient } from '@/lib/types';

const reminderDate = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export type MobileDragControls = {
  isGrabbed: boolean;
  onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => void;
  onPointerCancel: () => void;
  onPointerDown: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLButtonElement>) => void;
  onPointerUp: () => void;
};

type MobileClientCardProps = {
  activeActionsClientId: number | null;
  activeTab: 'primary' | number;
  canEditWorkspace: boolean;
  readOnly?: boolean;
  usesAllocation?: boolean;
  client: CrmWorkspaceClient;
  children?: ReactNode;
  color: string | null;
  dragControls?: MobileDragControls;
  nearestReminder?: CrmReminder;
  tabs: CrmTab[];
  onColor: (client: CrmWorkspaceClient, color: string | null) => void;
  onActionsOpenChange: (clientId: number | null) => void;
  onMove: (client: CrmWorkspaceClient, tabId: number) => void;
  onOpen: (client: CrmWorkspaceClient) => void;
};

export function MobileClientCard({
  activeActionsClientId,
  activeTab,
  canEditWorkspace,
  readOnly = false,
  usesAllocation,
  client,
  children,
  color,
  dragControls,
  nearestReminder,
  tabs,
  onColor,
  onActionsOpenChange,
  onMove,
  onOpen,
}: MobileClientCardProps) {
  const companyName = client.documentName || client.fullName || client.name;
  const markCall = useMarkCallStarted();
  const lastContact = formatLastContact(client);
  const location = usesAllocation
    ? getCrmClientLocation(client) || 'Местоположение не указано'
    : client.city || 'Город не указан';
  const accent = ROW_COLORS.find(([key]) => key === color)?.[2];
  const [contactSelection, setContactSelection] = useState<{
    revision: string;
    key: string;
  } | null>(null);
  const [isContactSheetOpen, setIsContactSheetOpen] = useState(false);
  const contactOptions = getCrmDisplayContacts(client, usesAllocation);
  const contactRevision = getCrmContactSelectionRevision(contactOptions);
  const selectedContactKey =
    contactSelection?.revision === contactRevision ? contactSelection.key : null;
  const selectedContact = resolveCrmDisplayContact(contactOptions, selectedContactKey);
  const phones = usesAllocation ? getCrmClientPhones(client, selectedContact) : [];
  const selectedPhone = usesAllocation ? phones[0]?.number ?? '' : selectedContact?.phone ?? '';
  const selectedEmail = usesAllocation ? getCrmClientEmail(client, selectedContact?.email) : selectedContact?.email ?? '';
  const mailtoHref = getSafeMailtoHref(selectedEmail);

  return (
    <article
      data-mobile-crm-card-id={client.id}
      style={{ borderColor: accent }}
      className={`app-surface rounded-xl border border-[var(--border-color)] bg-white p-3 shadow-[0_1px_3px_rgba(7,22,46,0.05)] ${dragControls?.isGrabbed ? 'ring-2 ring-[var(--brand-yellow)]' : ''}`}
    >
      <div className="flex items-start gap-2">
        {dragControls ? (
          <button
            type="button"
            aria-label={`Переместить ${companyName}`}
            aria-pressed={dragControls.isGrabbed}
            aria-describedby="mobile-crm-reorder-help"
            onPointerDown={dragControls.onPointerDown}
            onPointerMove={dragControls.onPointerMove}
            onPointerUp={dragControls.onPointerUp}
            onPointerCancel={dragControls.onPointerCancel}
            onKeyDown={dragControls.onKeyDown}
            className="app-icon-button size-11 touch-none rounded-[11px] bg-[#F1F5F9] text-[var(--text-secondary)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-dark)]"
            title="Переместить"
          >
            <GripVertical aria-hidden="true" className="size-5" />
          </button>
        ) : null}
        <div className="min-w-0 flex-1">
          <button
            type="button" data-open-client
            onClick={() => onOpen(client)}
            disabled={dragControls !== undefined}
            className="w-full min-w-0 rounded-[8px] text-left outline-offset-4 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:cursor-default"
          >
            <div className="flex items-start justify-between gap-2">
              <h2 className="flex min-w-0 items-start gap-1.5 text-[15px] font-bold leading-5 tracking-[-0.02em] text-[var(--text-primary)]">
                {accent ? (
                  <span
                    aria-hidden="true"
                    className="mt-1.5 size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: accent }}
                  />
                ) : null}
                <span className="min-w-0 [overflow-wrap:anywhere]">{companyName}</span>
              </h2>
              <StatusBadge status={client.syncStatus} />
            </div>
            <p className="mt-1 break-words text-[11px] leading-4 text-[var(--text-secondary)] [overflow-wrap:anywhere]">
              {[
                location,
                client.inn ? `ИНН ${client.inn}` : 'ИНН не указан',
              ].join(' · ')}
            </p>
          </button>
          {activeTab === 'primary' && !usesAllocation ? (
            <div className="app-crm-client-inset app-crm-client-inset--owners mt-2 min-w-0 rounded-[9px] border border-[#BFDBFE] bg-[#EFF6FF] px-2 py-1.5 text-[11px] font-semibold leading-4 text-[#0F766E] [overflow-wrap:anywhere]">
              <WorkOwnersStatus owners={client.workOwners} variant="mobile" />
            </div>
          ) : null}
          <div className="app-crm-client-inset mt-2 min-w-0 rounded-[11px] bg-[#F7F9FC] p-2.5">
            <p className="text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-secondary)]">Контактное лицо</p>
            {contactOptions.length > 1 ? (
              <button
                type="button"
                aria-label="Выбрать контактное лицо"
                aria-haspopup="dialog"
                aria-expanded={isContactSheetOpen}
                onClick={() => setIsContactSheetOpen(true)}
                disabled={dragControls !== undefined}
                className="mt-1 flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-[9px] text-left outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)] disabled:cursor-default"
              >
                <span className="min-w-0 break-words text-[13px] font-bold text-[var(--text-primary)] [overflow-wrap:anywhere]">{selectedContact?.name || 'Контактное лицо не указано'}</span>
                <ChevronDown aria-hidden="true" className="size-5 shrink-0 text-[var(--text-secondary)]" />
              </button>
            ) : (
              <p className="mt-1 break-words text-[13px] font-bold text-[var(--text-primary)] [overflow-wrap:anywhere]">{selectedContact?.name || 'Контактное лицо не указано'}</p>
            )}
            {selectedContact?.position ? <p className="mt-0.5 break-words text-[12px] leading-4 text-[var(--text-secondary)] [overflow-wrap:anywhere]">{selectedContact.position}</p> : null}
            {selectedPhone ? <p className="mt-2 break-all text-[12px] text-[var(--text-primary)]">{selectedPhone}</p> : null}
            {selectedEmail ? <p className="mt-1 break-all text-[12px] text-[var(--text-primary)]">{selectedEmail}</p> : null}
            {!selectedPhone && !selectedEmail ? <p className="mt-1 text-[11px] text-[var(--text-secondary)]">Телефон и почта не указаны</p> : null}
          </div>
          {lastContact ? (
            <p className="mt-2 break-words text-[11px] leading-4 text-[var(--text-secondary)]">
              Последний контакт: <span className="font-semibold text-[var(--text-primary)]">{lastContact}</span>
            </p>
          ) : null}
          {nearestReminder ? (
            <button
              type="button"
              onClick={() => onOpen(client)}
              disabled={dragControls !== undefined}
              className="mt-2 w-full rounded-[9px] bg-[#FFF9E8] px-2 py-1.5 text-left text-[11px] font-semibold text-[#7A4A00] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
            >
              Напомнить: <time dateTime={nearestReminder.dueAt}>{reminderDate.format(new Date(nearestReminder.dueAt))} МСК</time>
            </button>
          ) : null}
        </div>
      </div>

      {dragControls ||
      (!selectedPhone &&
        !mailtoHref &&
        !client.telegram &&
        !client.maxLink &&
        !canEditWorkspace) ? null : (
        <div className={`mt-3 flex items-center gap-2 border-t border-[var(--border-color)] pt-3 ${usesAllocation ? 'flex-wrap' : ''}`}>
          {usesAllocation ? <CrmClientPhoneActions
            clientId={client.id}
            phones={phones}
            readOnly={readOnly}
            className="flex min-h-11 flex-1 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--app-control-radius)] bg-[#15803D] px-3 text-xs font-bold text-white outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
          /> : selectedPhone ? (
            <a
              href={`tel:${selectedPhone}`}
              aria-label="Позвонить"
              title={selectedPhone}
              onClick={(event) => {
                event.stopPropagation();
                markCall(client.id);
              }}
              style={{ color: '#FFFFFF', backgroundColor: '#16A34A' }}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-[var(--app-control-radius)] px-3 text-[12px] font-bold text-white outline-offset-2 hover:bg-[#15803D] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
            >
              <Phone aria-hidden="true" className="size-4 shrink-0" />
              Позвонить
            </a>
          ) : null}
          {mailtoHref ? (
            <a
              href={mailtoHref}
              data-app-action="secondary"
              aria-label="Написать"
              title={selectedEmail}
              onClick={(event) => event.stopPropagation()}
              className="flex min-h-11 min-w-0 flex-1 items-center justify-center gap-2 rounded-[11px] border border-[var(--border-color)] bg-white px-3 text-[12px] font-bold text-[var(--brand-dark)] outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
            >
              <Mail aria-hidden="true" className="size-4 shrink-0" />
              Написать
            </a>
          ) : null}
          <MessengerLinks telegram={client.telegram} maxLink={client.maxLink} />
          {canEditWorkspace ? (
            <MobileClientActions
              client={client}
              color={color}
              isOpen={activeActionsClientId === client.id}
              tabs={tabs}
              onColor={usesAllocation && activeTab === 'primary' ? undefined : onColor}
              onMove={onMove}
              onOpenChange={(isOpen) =>
                onActionsOpenChange(isOpen ? client.id : null)
              }
            />
          ) : null}
        </div>
      )}
      {children}
      {isContactSheetOpen ? (
        <MobileSheet
          title={`Контактные лица ${companyName}`}
          description="Выбор действует только на этой странице."
          onClose={() => setIsContactSheetOpen(false)}
        >
          <ul className="divide-y divide-[var(--border-color)]">
            {contactOptions.map((contact) => {
              const isSelected = contact.key === selectedContact?.key;
              const accessibleName = [
                contact.name,
                contact.position,
                contact.isPrimary ? 'основной контакт' : '',
              ]
                .filter(Boolean)
                .join(', ');
              return (
                <li key={contact.key}>
                  <button
                    type="button"
                    aria-label={accessibleName}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setContactSelection({
                        revision: contactRevision,
                        key: contact.key,
                      });
                      setIsContactSheetOpen(false);
                    }}
                    className="flex min-h-14 w-full items-center gap-3 py-3 text-left outline-offset-[-2px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-yellow)]"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="break-words text-[14px] font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">
                          {contact.name}
                        </span>
                        {contact.isPrimary ? (
                          <span className="rounded-[6px] bg-[#FFF6D5] px-2 py-1 text-[10px] font-semibold text-[#735100]">
                            Основной
                          </span>
                        ) : null}
                      </span>
                      {contact.position ? (
                        <span className="mt-1 block break-words text-[12px] text-[var(--text-secondary)] [overflow-wrap:anywhere]">
                          {contact.position}
                        </span>
                      ) : null}
                    </span>
                    {isSelected ? (
                      <Check
                        aria-hidden="true"
                        className="size-5 shrink-0 text-[#067647]"
                      />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </MobileSheet>
      ) : null}
    </article>
  );
}

function StatusBadge({ status }: { status: CrmWorkspaceClient['syncStatus'] }) {
  const labels: Record<CrmWorkspaceClient['syncStatus'], string> = {
    synced: '1С',
    local: 'Локальный',
    pending: 'Ожидает',
    blocked_capability: 'Заблокирован',
    blocked_credentials: 'Нет доступа 1С',
    conflict: 'Конфликт',
    sync_error: 'Ошибка',
    archived: 'Архив',
  };
  const tone =
    status === 'synced'
      ? 'bg-[#067647] text-white'
      : status === 'pending'
        ? 'bg-[#FBBF24] text-[#422006]'
        : status === 'conflict' ||
            status === 'sync_error' ||
            status === 'blocked_capability' ||
            status === 'blocked_credentials'
          ? 'bg-[#B42318] text-white'
          : 'bg-[#334155] text-white';
  return (
    <span
      className={`shrink-0 rounded-[7px] px-2 py-1 text-[9px] font-bold ${tone}`}
    >
      {labels[status]}
    </span>
  );
}
