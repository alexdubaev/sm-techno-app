import Link from 'next/link';
import { ArrowLeft, Building2, ClipboardList, Files, MessageCircle, Phone } from 'lucide-react';
import { useSyncExternalStore } from 'react';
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

export const mobileRequestPanel = 'app-surface rounded-2xl border border-[var(--border-color)] bg-[var(--surface,#fff)]';

const tabs = [
  { id: 'card', label: 'Карточка', Icon: ClipboardList },
  { id: 'chat', label: 'Чат', Icon: MessageCircle },
  { id: 'files', label: 'Файлы', Icon: Files },
] as const;

export function MobileRequestHeader({ companyId, route, requestId, title, client, phone, backPath, backLabel, tab, query, unread = 0 }: {
  companyId: string;
  route: '/requests' | '/supply';
  requestId: number;
  title: string;
  client?: string | null;
  phone?: string | null;
  backPath: string;
  backLabel: string;
  tab: MobileRequestTab;
  query: string;
  unread?: number;
}) {
  return <header className={`sticky top-0 z-30 grid gap-2 p-2 backdrop-blur-xl md:hidden ${mobileRequestPanel}`}>
    <div className="flex min-w-0 items-center gap-2 md:hidden">
      <Link href={withCompanyContext(backPath, companyId)} aria-label={backLabel} className="grid size-11 shrink-0 place-items-center rounded-xl border border-[var(--border-color)]">
        <ArrowLeft size={20} aria-hidden="true" />
      </Link>
      <div className="min-w-0 flex-1">
        <h2 className={`font-bold leading-tight ${tab === 'card' ? '[overflow-wrap:anywhere]' : 'truncate'}`}>№{requestId} · {title}</h2>
        {client && <p className="flex min-w-0 items-center gap-1.5 text-sm text-[var(--text-secondary)]">
          <Building2 size={15} className="shrink-0" aria-hidden="true" /> <span className="truncate">{client}</span>
        </p>}
      </div>
      {phone && <a className="grid size-11 shrink-0 place-items-center rounded-xl border border-[var(--border-color)]" aria-label="Позвонить клиенту" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>
        <Phone size={18} aria-hidden="true" />
      </a>}
    </div>
    <nav aria-label="Разделы заявки" className="grid grid-cols-3 gap-1">
      {tabs.map(({ id, label, Icon }) => {
        const params = new URLSearchParams(query);
        params.delete('companyId');
        params.set('request', String(requestId));
        params.set('tab', id);
        return <Link key={id} href={withCompanyContext(`${route}?${params}`, companyId)} replace scroll={false}
          aria-current={tab === id ? 'page' : undefined}
          className={`flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-1 text-[13px] font-semibold ${tab === id ? 'border-transparent bg-[var(--brand-dark,#102342)] text-white!' : 'border-[var(--border-color)]'}`}>
          <Icon size={16} aria-hidden="true" /> {label}
          {id === 'chat' && unread > 0 && <span aria-label={`Непрочитанные · ${unread}`} className="rounded-full bg-amber-300 px-1.5 text-xs text-slate-950">{unread}</span>}
        </Link>;
      })}
    </nav>
  </header>;
}
