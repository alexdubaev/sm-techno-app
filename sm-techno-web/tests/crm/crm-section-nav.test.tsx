import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { CrmSectionNav } from '@/components/crm/crm-section-nav';

const companyId = '00000000000000000000000000000002';
const state = vi.hoisted(() => ({ role: 'manager', path: '/crm', query: '', mobile: true as boolean | null }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId, company: { role: state.role } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(state.query),
}));
vi.mock('@/components/requests/mobile-request-header', () => ({
  useMobileRequestViewport: () => state.mobile,
}));

beforeEach(() => {
  Object.assign(state, { role: 'manager', path: '/crm', query: '', mobile: true });
});

it('на телефонной главной CRM («Требуют внимания») не подсвечивает ни один раздел', () => {
  render(<CrmSectionNav />);
  const nav = screen.getByRole('navigation', { name: 'Разделы CRM' });
  expect(nav.querySelector('[aria-current="page"]')).toBeNull();
});

it('на десктопе /crm остаётся разделом «Клиенты»', () => {
  state.mobile = false;
  render(<CrmSectionNav />);
  expect(screen.getByRole('link', { name: 'Клиенты' })).toHaveAttribute('aria-current', 'page');
});

it('на телефоне список клиентов подсвечивает «Клиенты»', () => {
  state.query = 'view=clients';
  render(<CrmSectionNav />);
  expect(screen.getByRole('link', { name: 'Клиенты' })).toHaveAttribute('aria-current', 'page');
});

it('снабженцу не показывает полосу разделов из одной вкладки', () => {
  Object.assign(state, { role: 'supplier', path: '/supply' });
  render(<CrmSectionNav />);
  expect(screen.queryByRole('navigation', { name: 'Разделы CRM' })).toBeNull();
});

it('администратору показывает все пять разделов', () => {
  Object.assign(state, { role: 'admin', path: '/supply' });
  render(<CrmSectionNav />);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(5);
  ['Клиенты', 'Заявки', 'Снабжение', 'Требует действия', 'Почта'].forEach((label, index) => {
    expect(links[index]).toHaveAccessibleName(label);
  });
});

it('менеджеру показывает «Требует действия» после заявок, без «Снабжения»', () => {
  render(<CrmSectionNav />);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(4);
  ['Клиенты', 'Заявки', 'Требует действия', 'Почта'].forEach((label, index) => {
    expect(links[index]).toHaveAccessibleName(label);
  });
  expect(screen.getByRole('link', { name: 'Требует действия' })).toHaveAttribute('href', `/crm/actions?companyId=${companyId}`);
});

it('на /crm/actions подсвечивает только «Требует действия», в том числе на десктопе', () => {
  Object.assign(state, { path: '/crm/actions', mobile: false });
  render(<CrmSectionNav />);
  const current = screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page');
  expect(current).toHaveLength(1);
  expect(current[0]).toHaveAccessibleName('Требует действия');
});
