'use client';

// Блок «Заявки» в карточке клиента (десктоп и телефон): заявки клиента со статусом снабжения и сроком,
// ссылка «Новая заявка» и переход в заявку с возвратом в эту же карточку.
import Link from 'next/link';
import { NewClientRequestLink } from '@/components/requests/new-client-request-link';
import { DueBadge, RequestStatusChip } from '@/components/requests/request-status-chip';
import { dueView, managerStatus, sortByUrgency } from '@/components/requests/request-status';
import type { Listing, RequestRecord } from '@/components/requests/request-board';
import { useRequestData } from '@/components/requests/use-request-data';
import { getActiveCompanyId, withCompanyContext } from '@/lib/company-context';

const LIMIT = 5;
const linkClass = 'app-action-button app-action-button--secondary app-action-button--wrap min-h-11 px-3 py-2 text-xs';

function requestTitle(request: RequestRecord) {
  return request.title.trim() || request.contact_name.trim() || 'Без темы';
}

export function ClientRequestsPanel({ clientId, canCreate }: { clientId: number; canCreate: boolean }) {
  const companyId = getActiveCompanyId();
  const listing = useRequestData<Listing>(`/api/requests?client_id=${clientId}`, 0, { poll: true, keepPrevious: true });
  const now = new Date();
  const requests = listing?.data ? sortByUrgency(listing.data.requests, now) : [];
  const shown = requests.slice(0, LIMIT);
  if (!companyId) return null;
  const href = (id: number) => withCompanyContext(`/requests?request=${id}&from=client&client=${clientId}`, companyId);
  // Новая заявка доступна, если её вообще можно создать (ответ списка) и пользователь не наблюдатель.
  const createLink = canCreate && listing?.data?.can_create !== false;
  return <section aria-labelledby={`client-requests-${clientId}`} className="crm-request-ui mt-3 min-w-0">
    <div className="crm-panel grid gap-3 p-3 text-sm [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={`client-requests-${clientId}`} className="font-semibold">
          Заявки{listing?.data ? ` · ${requests.length}` : ''}
        </h3>
        {createLink && requests.length > 0 && <NewClientRequestLink clientId={clientId} className={linkClass} />}
      </div>
      {listing?.error && !listing.data && <p role="alert">{listing.error}</p>}
      {!listing?.data && !listing?.error && <output>Загружаем заявки…</output>}
      {listing?.data && requests.length === 0 && <div className="grid justify-items-start gap-2">
        <p>У клиента пока нет заявок.</p>
        {createLink && <NewClientRequestLink clientId={clientId} className={linkClass} />}
      </div>}
      {shown.length > 0 && <ul className="grid gap-2">
        {shown.map((request) => <li key={request.id}>
          <Link href={href(request.id)} className="crm-control crm-card grid min-h-11 gap-1.5 p-3">
            <span className="font-semibold">№{request.request_number ?? request.id} · {requestTitle(request)}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              <RequestStatusChip view={managerStatus(request)} />
              <DueBadge view={dueView(request.due_at, request.supply_status === 'answered', now)} />
            </span>
          </Link>
        </li>)}
      </ul>}
      {requests.length > LIMIT && <p className="text-[var(--text-secondary)]">Показаны {LIMIT} самых срочных из {requests.length}.</p>}
    </div>
  </section>;
}
