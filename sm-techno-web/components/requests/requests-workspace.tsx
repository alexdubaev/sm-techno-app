'use client';

import type { ReactNode } from 'react';
import { useAuth } from '@/components/auth-provider';
import { RequestTelegramSettings } from '@/components/settings/telegram/request-telegram-settings';
import { RequestChat } from '@/components/supply/request-chat';
import { RequestBoard } from './request-board';
import { RequestDeal } from './request-deal';

export function RequestsWorkspace({ draftsAction }: { draftsAction?: ReactNode }) {
  const { companyId } = useAuth();
  return <RequestBoard
    draftsAction={draftsAction}
    headerSettings={<RequestTelegramSettings />}
    renderChat={({ request, reload, mobileTab, messageId, summaryTarget, onAccessLost }) => companyId && (
      <RequestChat key={`${companyId}:${request.id}`} companyId={companyId} requestId={request.id} scope="requests" reload={reload}
        mobileTab={mobileTab} messageId={messageId} summaryTarget={summaryTarget} onAccessLost={onAccessLost}
        creatorUserId={request.creator_user_id} creatorName={request.creator_name} />
    )}
    renderDeal={({ request, reload }) => companyId && (
      <RequestDeal
        companyId={companyId}
        requestId={request.id}
        clientId={request.client_id}
        archivedAt={request.archived_at}
        scope="requests"
        reload={reload}
      />
    )}
  />;
}
