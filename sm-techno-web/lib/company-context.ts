export const LEGACY_COMPANY_ID = '00000000000000000000000000000001';

export type CompanyRole = 'admin' | 'manager';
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

export function withCompanyNavigation(href: string) {
  return activeCompanyId === LEGACY_COMPANY_ID ? href : withCompanyContext(href);
}

export function resolveTabCompany(items: Company[], userId: number) {
  const linkedId = new URLSearchParams(window.location.search).getAll('companyId');
  if (linkedId.length) {
    return linkedId.length === 1 ? items.find((item) => item.id === linkedId[0]) ?? null : null;
  }
  const saved = window.sessionStorage.getItem(`sm-techno-active-company:${userId}`);
  return saved ? items.find((item) => item.id === saved) ?? null : items[0] ?? null;
}

export function rememberTabCompany(userId: number, companyId: string) {
  window.sessionStorage.setItem(`sm-techno-active-company:${userId}`, companyId);
}
