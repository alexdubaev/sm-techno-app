import Link from 'next/link';
import { ArrowLeft, Building2, ClipboardList, Files, MessageCircle, Phone } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { withCompanyContext } from '@/lib/company-context';

export type MobileRequestTab = 'card' | 'chat' | 'files';
export type RequestMessageId = number | 'answer' | 'unread';

const mobileWidth = '(width < 48rem)';

function subscribeToWidth(callback: () => void) {
  const media = window.matchMedia(mobileWidth);
  media.addEventListener('change', callback);
  return () => media.removeEventListener('change', callback);
}

export function useMobileRequestViewport() {
  return useSyncExternalStore(subscribeToWidth, () => window.matchMedia(mobileWidth).matches, () => null);
}

export function mobileRequestTab(value: string | null | undefined): MobileRequestTab {
  return value === 'chat' || value === 'files' ? value : 'card';
}

export function requestMessageId(value: string | null | undefined): RequestMessageId | undefined {
  if (value === 'answer' || value === 'unread') return value;
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : undefined;
}

export const mobileRequestPanel = 'crm-panel';

const tabs = [
  { id: 'card', label: 'Карточка', Icon: ClipboardList },
  { id: 'chat', label: 'Чат', Icon: MessageCircle },
  { id: 'files', label: 'Файлы', Icon: Files },
] as const;

export function MobileRequestHeader({ companyId, route, requestId, requestNumber, title, client, phone, backPath, backLabel, tab, query, unread = 0, actions }: {
  companyId: string;
  route: '/requests' | '/supply';
  requestId: number;
  requestNumber?: string | null;
  title: string;
  client?: string | null;
  phone?: string | null;
  backPath: string;
  backLabel: string;
  tab: MobileRequestTab;
  query: string;
  unread?: number;
  /** Кнопка меню «⋯» карточки заявки. */
  actions?: ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => {
    if (tab !== 'chat') return;
    function syncScroll() {
      const position = window.scrollY;
      setCollapsed((current) => current ? position > 24 : position > 72);
    }
    const frame = requestAnimationFrame(syncScroll);
    window.addEventListener('scroll', syncScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', syncScroll);
    };
  }, [tab]);
  const compact = tab === 'chat' && collapsed;
  return <header data-mobile-request-header data-collapsed={compact || undefined}
    className={`${mobileRequestPanel} crm-sticky sticky top-0 z-30 grid md:hidden ${compact ? 'gap-1 p-1' : 'gap-2 p-2'}`}>
    <div className="flex min-w-0 items-center gap-2 md:hidden">
      <Link href={withCompanyContext(backPath, companyId)} aria-label={backLabel} className="crm-control grid size-11 shrink-0 place-items-center">
        <ArrowLeft size={20} aria-hidden="true" />
      </Link>
      <div className="min-w-0 flex-1">
        <h2 className={`font-bold leading-tight ${tab === 'card' ? '[overflow-wrap:anywhere]' : 'truncate'}`}>№{requestNumber ?? requestId} · {title}</h2>
        {client && !compact && <p className="flex min-w-0 items-center gap-1.5 text-sm text-[var(--text-secondary)]">
          <Building2 size={15} className="shrink-0" aria-hidden="true" /> <span className="truncate">{client}</span>
        </p>}
      </div>
      {phone && <a className="crm-control grid size-11 shrink-0 place-items-center" aria-label="Позвонить клиенту" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
        <Phone size={18} aria-hidden="true" />
      </a>}
      {actions}
    </div>
    <nav aria-label="Разделы заявки" className="grid grid-cols-3 gap-1">
      {tabs.map(({ id, label, Icon }) => {
        const params = new URLSearchParams(query);
        params.delete('companyId');
        // Форма передачи открывается по handoff=1 один раз; при смене вкладки её не переоткрываем.
        params.delete('handoff');
        params.set('request', String(requestId));
        params.set('tab', id);
        return <Link key={id} href={withCompanyContext(`${route}?${params}`, companyId)} replace scroll={false}
          aria-current={tab === id ? 'page' : undefined}
          className="crm-control crm-tab flex min-h-11 items-center justify-center gap-1.5 px-1 text-[13px] font-semibold">
          <Icon size={16} aria-hidden="true" /> {label}
          {id === 'chat' && unread > 0 && <span aria-label={`Непрочитанные · ${unread}`} className="crm-badge crm-badge--due rounded-full px-1.5 text-xs">{unread}</span>}
        </Link>;
      })}
    </nav>
  </header>;
}
