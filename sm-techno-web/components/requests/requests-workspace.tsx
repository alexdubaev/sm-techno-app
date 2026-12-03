'use client';

import { useAuth } from '@/components/auth-provider';
import { RequestTelegramSettings } from '@/components/settings/telegram/request-telegram-settings';
import { RequestChat } from '@/components/supply/request-chat';
import { RequestBoard } from './request-board';
import { RequestDeal } from './request-deal';
import { useMobileRequestViewport } from './mobile-request-header';

export function RequestsWorkspace() {
  const { companyId } = useAuth();
  const mobile = useMobileRequestViewport();
  return <div className="crm-request-ui contents max-md:[&:has([data-mobile-request-detail])>div]:hidden">
    {mobile && <div className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6"><RequestTelegramSettings /></div>}
    <RequestBoard
      headerSettings={mobile === false ? <RequestTelegramSettings /> : undefined}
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
    />
  </div>;
}
