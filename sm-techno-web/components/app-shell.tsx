'use client';

import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Settings } from 'lucide-react';
import {
  useEffect,
  useState,
  type ReactNode,
  type SVGProps,
} from 'react';

import { useAuth } from '@/components/auth-provider';
import { MobileBottomNav } from '@/components/mobile/mobile-bottom-nav';
import { MobileMoreMenu } from '@/components/mobile/mobile-more-menu';
import { fetchCurrentUserDueCrmReminders } from '@/lib/api';
import { appUserRoleLabels } from '@/lib/types';
import { withCompanyNavigation } from '@/lib/company-context';
import {
  isNavGroupActive,
  isNavItemActive,
  navigationGroups,
  type AppNavGroup,
  type AppNavItem,
} from '@/components/navigation/app-navigation';
import { markReminderSeen } from '@/components/navigation/seen-reminders';
import { Toaster, toast } from '@/components/ui/toast';
import { useUiTheme } from '@/hooks/use-ui-theme';

type ShellProps = {
  children: ReactNode;
};

type MenuState = {
  expandedGroupLabel: string;
  selectedGroupLabel: string;
  pathname: string;
};

function formatMoscowDeadline(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : date.toLocaleString('ru-RU', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'Europe/Moscow',
      });
}

let menuStateSnapshot: MenuState = {
  expandedGroupLabel: '',
  selectedGroupLabel: '',
  pathname: '',
};

// Matches the Glassy shell breakpoint in glassy.css.
const glassyDesktopQuery = '(min-width: 80rem)';

/** A new address (link on a page, back/forward, fresh load) selects and opens its group. */
function syncMenuWithRoute(
  state: MenuState,
  pathname: string,
  routeGroupLabel: string,
): MenuState {
  if (state.pathname === pathname) return state;
  if (!routeGroupLabel) return { ...state, pathname };
  return {
    expandedGroupLabel: routeGroupLabel,
    selectedGroupLabel: routeGroupLabel,
    pathname,
  };
}

export function AppShell({ children }: ShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, isAdmin, isObserver, canViewAdminData = isAdmin || isObserver, logout, company, companies, selectCompany } = useAuth();
  const isSupplier = company?.role === 'supplier';
  const companyId = company?.id;
  const companyName = company?.name;

  useCompanyDocumentTitle(companyName, pathname);

  useEffect(() => {
    if (!user.id || isObserver || isSupplier) return;
    const checkDueReminders = () => {
      if (document.visibilityState === 'hidden') return;
      void fetchCurrentUserDueCrmReminders()
        .then((items) =>
          items.forEach((reminder) => {
            const revision = `${reminder.id}:${reminder.updatedAt}`;
            if (!markReminderSeen(companyId ?? '', user.id, revision)) return;
            toast.add({
              title: companyName ? `Напоминание · ${companyName}` : 'Напоминание',
              description: `${reminder.clientLabel || 'Клиент'} · ${formatMoscowDeadline(reminder.dueAt)}`,
              actionProps: {
                children: 'Открыть CRM',
                onClick: () => router.push(withCompanyNavigation('/crm')),
              },
            });
          }),
        )
        .catch(() => undefined);
    };
    checkDueReminders();
    const interval = window.setInterval(checkDueReminders, 60_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkDueReminders();
    };
    window.addEventListener('focus', checkDueReminders);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', checkDueReminders);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [companyId, companyName, isObserver, isSupplier, router, user.id]);

  const visibleNavGroups = navigationGroups
    .map((group) => ({
      ...group,
      label: isSupplier && group.items.some((item) => item.supplyBoard) ? 'Снабжение' : group.label,
      items: group.items
        .filter((item) => {
          if (isSupplier) return item.supplyBoard;
          if (item.supplyBoard) return isSupplier;
          if (item.requiresOnec && company && !company.capabilities.onec) return false;
          return (!item.adminOnly || canViewAdminData) && (!isObserver || !item.requiresWrite);
        })
        .map((item) => {
          if (item.href !== '/manager') return item;
          if (isObserver) return { ...item, label: 'Продажи сотрудников' };
          return isAdmin ? { ...item, label: 'Мои продажи' } : item;
        }),
    }))
    .filter((group) => group.items.length > 0);
  const routeGroupLabel =
    visibleNavGroups.find((group) => isNavGroupActive(group, pathname))
      ?.label ?? '';
  const [storedMenuState, setMenuState] = useState<MenuState>(() =>
    syncMenuWithRoute(menuStateSnapshot, pathname, routeGroupLabel),
  );
  const menuState = syncMenuWithRoute(
    storedMenuState,
    pathname,
    routeGroupLabel,
  );
  useEffect(() => {
    menuStateSnapshot = menuState;
  }, [menuState]);
  const [moreOpen, setMoreOpen] = useState(false);
  const headerCollapsed = useCollapsingCrmHeader(pathname);
  const theme = useUiTheme();
  useEffect(() => {
    if (theme !== 'glassy') return;
    const query = window.matchMedia?.(glassyDesktopQuery);
    const closeOnDesktop = (event: MediaQueryListEvent) => {
      if (event.matches) setMoreOpen(false);
    };
    query?.addEventListener('change', closeOnDesktop);
    return () => query?.removeEventListener('change', closeOnDesktop);
  }, [theme]);
  const selectedGroupIsVisible = visibleNavGroups.some(
    (group) => group.label === menuState.selectedGroupLabel,
  );
  const activeGroupLabel = selectedGroupIsVisible
    ? menuState.selectedGroupLabel
    : routeGroupLabel;
  const displayName = user.fullName.trim() || user.username;
  const roleLabel = appUserRoleLabels[user.role];
  const companyWordmark = company && !company.isLegacy ? (
    <span className="app-shell-company-wordmark max-w-full truncate text-center font-bold" title={company.name}>
      {company.name}
    </span>
  ) : null;
  const mobilePrimaryItems = visibleNavGroups.flatMap((group) =>
    group.items.filter(
      (item) =>
        (item.href === '/supply' && isSupplier) || item.href === (canViewAdminData ? '/dashboard' : '/manager') || item.href === '/stock' || item.href === '/crm' || item.href === '/settings',
    ),
  );

  const updateMenuState = (updater: (current: MenuState) => MenuState) => {
    setMenuState((current) =>
      updater(syncMenuWithRoute(current, pathname, routeGroupLabel)),
    );
  };

  const handleGroupClick = (group: AppNavGroup) => {
    updateMenuState((current) => ({
      ...current,
      expandedGroupLabel:
        current.expandedGroupLabel === group.label ? '' : group.label,
      selectedGroupLabel: group.label,
    }));
  };

  const handleItemClick = (groupLabel: string) => {
    updateMenuState((current) => ({
      ...current,
      expandedGroupLabel: groupLabel,
      selectedGroupLabel: groupLabel,
    }));
  };

  return (
    <Toaster>
      <div className="app-shell min-h-screen max-md:[&:has([data-mobile-request-detail])_.app-shell-dock]:hidden! max-md:[&:has([data-mobile-request-detail])_.app-shell-mobile-header]:static! max-md:[&:has([data-mobile-request-detail])_.app-shell-main]:pb-[env(safe-area-inset-bottom)]! bg-[var(--page-bg)] text-[var(--text-primary)]">
        <div className="app-shell-frame mx-auto min-h-screen max-w-[1680px] 2xl:flex">
          <aside className="app-shell-sidebar hidden w-[246px] shrink-0 border-r border-[var(--border-color)] bg-white/92 px-3 py-3 backdrop-blur-sm 2xl:flex 2xl:flex-col">
            <div className="app-shell-sidebar-brand mb-4 px-1.5">
              <div className="app-shell-sidebar-logo relative grid h-[76px] w-[198px] place-items-center overflow-hidden px-2 text-[26px] 2xl:h-[82px] 2xl:w-[226px]">
                {companyWordmark ?? (
                  <Image
                    src="/logo.png"
                    alt="СМ Техно"
                    width={310}
                    height={120}
                    className="absolute left-1/2 top-[56%] h-auto w-[270px] max-w-none -translate-x-1/2 -translate-y-1/2 2xl:w-[310px]"
                    priority
                  />
                )}
              </div>
            </div>

            <div className="app-shell-user mb-3 rounded-[16px] border border-[var(--border-color)] bg-[#FBFCFE] px-3 py-2.5">
              <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                {displayName}
              </div>
              <div className="mt-0.5 text-[10px] text-[var(--text-secondary)]">
                {roleLabel}
              </div>
              {company?.isLegacy && <div className="mt-1 break-words text-[11px] font-semibold text-[var(--text-primary)]">{company.name}</div>}
            </div>

            {isSupplier && <SupplierCompanySwitch />}
            <nav className="space-y-1.5" aria-label="Главное меню">
              {visibleNavGroups.map((group, groupIndex) => {
                const groupActive = activeGroupLabel === group.label;
                const groupExpanded =
                  menuState.expandedGroupLabel === group.label;
                const collapseId = `desktop-nav-group-${groupIndex}`;

                if (group.items.length === 1) {
                  const [item] = group.items;
                  const Icon = item.Icon;
                  return (
                    <div key={group.label}>
                      <Link
                        href={withCompanyNavigation(item.href)}
                        prefetch={false}
                        aria-current={
                          isNavItemActive(item, pathname) ? 'page' : undefined
                        }
                        onClick={() => handleItemClick(group.label)}
                        className={navGroupClassName(groupActive, false)}
                        data-active={groupActive}
                      >
                        <span className="flex min-w-0 items-center gap-2.5 text-left"><Icon aria-hidden="true" className="app-glassy-only size-5 shrink-0" />{group.label}</span>
                      </Link>
                    </div>
                  );
                }

                return (
                  <div key={group.label}>
                    <NavGroupButton
                      active={groupActive}
                      controlsId={collapseId}
                      expanded={groupExpanded}
                      label={group.label}
                      Icon={group.items[0].Icon}
                      onClick={() => handleGroupClick(group)}
                    />
                    <div
                      id={collapseId}
                      className="app-nav-collapse"
                      data-open={groupExpanded ? 'true' : 'false'}
                      aria-hidden={groupExpanded ? undefined : true}
                      inert={!groupExpanded}
                    >
                      <div>
                        <div className="space-y-1 pb-1 pl-2 pt-1.5">
                          {group.items.map((item) => (
                            <SidebarLink
                              key={item.href}
                              item={item}
                              onClick={() => handleItemClick(group.label)}
                              pathname={pathname}
                            />
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </nav>

            <div className="mt-auto">
              <button
                type="button"
                onClick={() => void logout()}
                className="app-shell-logout flex h-[40px] w-full items-center justify-center rounded-[14px] border border-[var(--border-color)] bg-white text-[12px] font-semibold text-[var(--text-primary)] transition hover:bg-[#F8FAFD]"
              >
                Выйти
              </button>
            </div>
          </aside>

          <div className="app-shell-column min-w-0 flex-1">
            <div
              data-testid="mobile-shell-header"
              data-collapsed={headerCollapsed || undefined}
              inert={headerCollapsed || undefined}
              className={`app-shell-mobile-header border-b border-[var(--border-color)] bg-white/92 px-2 py-2 backdrop-blur-sm 2xl:hidden ${
                crmRoutePattern.test(pathname)
                  ? 'max-md:sticky max-md:top-1.5 max-md:z-40 transition-[translate,opacity] duration-200 ease-out motion-reduce:transition-none'
                  : ''
              } ${headerCollapsed ? 'max-md:pointer-events-none max-md:-translate-y-[calc(100%+1rem)] max-md:opacity-0' : ''}`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="app-shell-mobile-logo relative grid h-[50px] w-[146px] min-w-0 place-items-center overflow-hidden px-1 text-[20px]">
                  {companyWordmark ?? (
                    <Image
                      src="/logo.png"
                      alt="СМ Техно"
                      width={240}
                      height={92}
                      className="absolute left-1/2 top-[56%] h-auto w-[192px] max-w-none -translate-x-1/2 -translate-y-1/2"
                      priority
                    />
                  )}
                </div>
                <div className="min-w-0 text-right">
                  <div className="truncate text-[11px] font-semibold text-[var(--text-primary)]">
                    {displayName}
                  </div>
                  <div className="text-[9px] text-[var(--text-secondary)]">
                    {roleLabel}
                  </div>
                  {company?.isLegacy && <div className="truncate text-[10px] font-semibold text-[var(--text-primary)]">{company.name}</div>}
                </div>
                {!isSupplier && <Link href={withCompanyNavigation('/settings')} prefetch={false} aria-label="Открыть настройки" className="app-glassy-only app-shell-mobile-settings app-icon-button size-11">
                  <Settings size={20} aria-hidden="true" />
                </Link>}
              </div>
              {isSupplier && <SupplierCompanySwitch />}
            </div>

            {headerCollapsed && company && (
              <div
                data-testid="mobile-company-strip"
                className="fixed inset-x-0 top-0 z-40 flex h-6 items-center justify-center truncate border-b border-[var(--border-color)] bg-[var(--page-bg)] px-3 text-[11px] font-semibold text-[var(--text-primary)] md:hidden"
              >
                {company.name}
              </div>
            )}
            <main className="app-shell-main min-w-0 px-2 pb-[calc(5.5rem+env(safe-area-inset-bottom))] pt-2 md:px-3 md:pb-[calc(5.5rem+env(safe-area-inset-bottom))] md:pt-3 xl:px-3.5 xl:pb-[calc(5.5rem+env(safe-area-inset-bottom))] xl:pt-3.5 2xl:px-4 2xl:py-4">
              <div className="app-shell-content relative">{children}</div>
            </main>
            <MobileBottomNav
              items={mobilePrimaryItems}
              moreOpen={moreOpen}
              onMoreClick={() => setMoreOpen(true)}
              pathname={pathname}
            />
            <MobileMoreMenu
              displayName={displayName}
              company={company ?? undefined}
              companies={companies ?? []}
              onSelectCompany={selectCompany}
              groups={visibleNavGroups}
              logout={logout}
              onOpenChange={setMoreOpen}
              open={moreOpen}
              roleLabel={roleLabel}
            />
          </div>
        </div>
      </div>
    </Toaster>
  );
}

const baseDocumentTitle = 'СМ ТЕХНО — локальный прайс и заказы';

// Название компании в заголовке вкладки. Next сбрасывает заголовок при переходах, поэтому его возвращают.
function useCompanyDocumentTitle(companyName: string | undefined, pathname: string) {
  useEffect(() => {
    if (!companyName) return;
    const title = `${companyName} — ${baseDocumentTitle}`;
    const apply = () => { if (document.title !== title) document.title = title; };
    apply();
    const element = document.head.querySelector('title');
    if (!element) return;
    const observer = new MutationObserver(apply);
    observer.observe(element, { childList: true, characterData: true, subtree: true });
    return () => observer.disconnect();
  }, [companyName, pathname]);
}

// Разделы CRM: на телефоне шапка приложения уходит при прокрутке вниз и возвращается при прокрутке вверх,
// чтобы список занимал освободившееся место.
const crmRoutePattern = /^\/(crm|requests|supply)(\/|$)/;
const collapseAfter = 96;
const scrollStep = 6;

function useCollapsingCrmHeader(pathname: string) {
  const [collapsedPath, setCollapsedPath] = useState<string>();
  const enabled = crmRoutePattern.test(pathname);
  useEffect(() => {
    if (!enabled) return;
    const media = window.matchMedia?.('(width < 48rem)');
    let last = window.scrollY;
    let scroller: HTMLElement | null = null;
    let frame = 0;
    function sync() {
      frame = 0;
      const position = scroller?.scrollTop ?? window.scrollY;
      if (!media?.matches || position < collapseAfter) {
        setCollapsedPath(undefined);
        last = position;
        return;
      }
      if (Math.abs(position - last) < scrollStep) return;
      setCollapsedPath(position > last ? pathname : undefined);
      last = position;
    }
    function onScroll(event: Event) {
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (!target.matches('.crm-home-scroll, .crm-fab-scroll-region')) return;
        scroller = target;
      } else {
        scroller = null;
      }
      if (!frame) frame = requestAnimationFrame(sync);
    }
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll, true);
      cancelAnimationFrame(frame);
    };
  }, [enabled, pathname]);
  return enabled && pathname === collapsedPath;
}

function navGroupClassName(active: boolean, expanded: boolean) {
  const toneClass = active
    ? 'bg-[var(--brand-dark)] shadow-[0_12px_24px_rgba(7,22,46,0.14)]'
    : expanded
      ? 'bg-[#F1F4F9] text-[var(--text-primary)] hover:bg-[#EBEFF5]'
      : 'bg-transparent text-[var(--text-primary)] hover:bg-[#F1F4F9]';
  return `app-nav-group inline-flex min-h-[36px] w-full items-center justify-between gap-2 rounded-[12px] px-3 py-1.5 text-left transition-[background-color,color,box-shadow,transform] duration-200 ease-out active:scale-[.985] focus-visible:outline-none focus-visible:shadow-[0_0_0_3px_rgba(255,196,0,0.35)] motion-reduce:transition-none ${toneClass}`;
}

function NavGroupButton({
  active,
  controlsId,
  expanded,
  label,
  Icon,
  onClick,
}: {
  active: boolean;
  controlsId: string;
  expanded: boolean;
  label: string;
  Icon: AppNavItem['Icon'];
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-controls={controlsId}
      aria-expanded={expanded}
      data-active={active}
      onClick={onClick}
      className={navGroupClassName(active, expanded)}
    >
      <span className="flex min-w-0 items-center gap-2.5 text-left"><Icon aria-hidden="true" className="app-glassy-only size-5 shrink-0" />{label}</span>
      <ChevronIcon
        className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none ${expanded ? 'rotate-180' : ''}`}
      />
    </button>
  );
}

function SidebarLink({
  item,
  onClick,
  pathname,
}: {
  item: AppNavItem;
  onClick: () => void;
  pathname: string;
}) {
  const active = isNavItemActive(item, pathname);
  const Icon = item.Icon;

  return (
    <Link
      href={withCompanyNavigation(item.href)}
      prefetch={false}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={`app-nav-link flex h-[38px] items-center gap-2 rounded-[12px] border px-3 text-[12px] font-semibold transition-[background-color,border-color,color,transform] duration-200 ease-out active:scale-[.985] focus-visible:outline-none focus-visible:shadow-[0_0_0_3px_rgba(255,196,0,0.35)] motion-reduce:transition-none ${
        active
          ? 'border-[var(--brand-dark)] bg-white text-[var(--brand-dark)] shadow-[inset_3px_0_0_var(--brand-yellow)]'
          : 'border-transparent text-[var(--text-primary)] hover:bg-[#F1F4F9]'
      }`}
    >
      <Icon className="h-[17px] w-[17px] shrink-0" />
      <span className="truncate">{item.sidebarLabel ?? item.label}</span>
    </Link>
  );
}

function ChevronIcon(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="none" {...props}>
      <path
        d="m6 9 6 6 6-6"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function SupplierCompanySwitch() {
  const { company, companies, selectCompany } = useAuth();
  if (!company || companies.length < 2) return null;
  return (
    <label className="my-2 block text-sm">
      Компания
      <select className="block min-h-11 w-full rounded-md border border-[var(--border-color)] bg-[var(--page-bg)] px-2"
        value={company.id} onChange={(event) => selectCompany(event.target.value)}>
        {companies.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
    </label>
  );
}
