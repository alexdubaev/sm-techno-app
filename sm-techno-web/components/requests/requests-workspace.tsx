'use client';

import { useAuth } from '@/components/auth-provider';
import { RequestChat } from '@/components/supply/request-chat';
import { RequestBoard } from './request-board';

export function RequestsWorkspace() {
  const { companyId } = useAuth();
  return <RequestBoard
    renderChat={({ request, reload }) => companyId && (
      <RequestChat key={`${companyId}:${request.id}`} companyId={companyId} requestId={request.id} scope="requests" reload={reload} />
    )}
  />;
}
