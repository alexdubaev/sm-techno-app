export const LEGACY_COMPANY_ID = '00000000000000000000000000000001';

export const LAST_COMPANY_KEY_PREFIX = 'sm-techno-last-company:';

export const COMPANY_SWITCH_REQUEST = 'sm-techno-company-switch-request';

export type CompanyRole = 'admin' | 'manager' | 'observer' | 'supplier';
export type Company = {
  id: string;
  name: string;
  role: CompanyRole;
  isLegacy: boolean;
  timezone: string;
  capabilities: { onec: boolean };
};

export type CompanyAccess = { items: Company[]; isOwner: boolean };

let activeCompanyId: string | null = null;

export function getActiveCompanyId() {
  return activeCompanyId;
}

export function setActiveCompanyId(companyId: string | null) {
  activeCompanyId = companyId;
}

export function withCompanyContext(href: string, companyId = activeCompanyId): string {
  if (!companyId || !href.startsWith('/') || href.startsWith('//')) return href;
  const url = new URL(href, 'https://internal.invalid');
  if (!url.searchParams.has('companyId')) url.searchParams.set('companyId', companyId);
  return url.pathname + url.search + url.hash;
}

export function withCompanyNavigation(href: string, companyId = activeCompanyId) {
  return companyId === LEGACY_COMPANY_ID ? href : withCompanyContext(href, companyId);
}

export function companyHome(company: Company) {
  return company.role === 'supplier' ? '/supply' : '/crm';
}

export function resolveTabCompany(items: Company[], userId: number) {
  const { pathname, search } = window.location;
  const params = new URLSearchParams(search);
  const linkedId = params.getAll('companyId');
  if (linkedId.length) {
    return linkedId.length === 1 ? items.find((item) => item.id === linkedId[0]) ?? null : null;
  }
  const path = pathname.replace(/\/$/, '');
  const detailRoute = /^\/(orders|commercial-offers|requests|supply)\/[^/]+$/.test(path) && path !== '/commercial-offers/new';
  const dealRoute = /^\/(requests|supply)\/deal\/[^/]+$/.test(path);
  const recordParameters: Record<string, string[]> = {
    '/crm': ['documents'],
    '/documents': ['clientId', 'specClientId', 'invoiceJob', 'contractJob'],
    '/manager': ['managerId'],
  };
  if (detailRoute || dealRoute || recordParameters[path]?.some((key) => params.has(key))) {
    return items.find((item) => item.id === LEGACY_COMPANY_ID) ?? null;
  }
  const saved = window.sessionStorage.getItem(`sm-techno-active-company:${userId}`);
  if (saved) return items.find((item) => item.id === saved) ?? null;
  // Новая вкладка: последняя компания пользователя, если доступ к ней сохранился.
  let last: string | null = null;
  try { last = window.localStorage.getItem(`${LAST_COMPANY_KEY_PREFIX}${userId}`); } catch { /* Storage is optional. */ }
  return (last ? items.find((item) => item.id === last) : undefined) ?? items[0] ?? null;
}

export function rememberTabCompany(userId: number, companyId: string) {
  window.sessionStorage.setItem(`sm-techno-active-company:${userId}`, companyId);
  try { window.localStorage.setItem(`${LAST_COMPANY_KEY_PREFIX}${userId}`, companyId); } catch { /* Storage is optional. */ }
}

export function clearRememberedCompanies() {
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(LAST_COMPANY_KEY_PREFIX)) window.localStorage.removeItem(key);
    }
  } catch { /* Storage is optional. */ }
}
