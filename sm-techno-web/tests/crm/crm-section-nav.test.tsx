import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

import { CrmSectionNav } from '@/components/crm/crm-section-nav';

const companyId = '00000000000000000000000000000002';
const state = vi.hoisted(() => ({ role: 'manager', path: '/crm', query: '' }));
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId, company: { role: state.role } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(state.query),
}));
beforeEach(() => {
  Object.assign(state, { role: 'manager', path: '/crm', query: '' });
});

it('на телефонной главной CRM подсвечивает «Главная»', () => {
  render(<CrmSectionNav />);
  screen.getByRole('navigation', { name: 'Разделы CRM' });
  expect(screen.getByRole('link', { name: 'Главная' })).toHaveAttribute('aria-current', 'page');
});

it('на десктопе /crm подсвечивает «Главная»', () => {
  render(<CrmSectionNav />);
  expect(screen.getByRole('link', { name: 'Главная' })).toHaveAttribute('aria-current', 'page');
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

it('администратору показывает главную и четыре раздела', () => {
  Object.assign(state, { role: 'admin', path: '/supply' });
  render(<CrmSectionNav />);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(5);
  ['Главная', 'Клиенты', 'Заявки', 'Снабжение', 'Почта'].forEach((label, index) => {
    expect(links[index]).toHaveAccessibleName(label);
  });
});

it('менеджеру показывает главную, клиентов, заявки и почту без снабжения', () => {
  render(<CrmSectionNav />);
  const links = screen.getAllByRole('link');
  expect(links).toHaveLength(4);
  ['Главная', 'Клиенты', 'Заявки', 'Почта'].forEach((label, index) => {
    expect(links[index]).toHaveAccessibleName(label);
  });
  expect(screen.queryByRole('link', { name: 'Требует действия' })).toBeNull();
});

it('на legacy /crm/actions подсвечивает «Главная»', () => {
  Object.assign(state, { path: '/crm/actions' });
  render(<CrmSectionNav />);
  const current = screen.getAllByRole('link').filter((link) => link.getAttribute('aria-current') === 'page');
  expect(current).toHaveLength(1);
  expect(current[0]).toHaveAccessibleName('Главная');
});
