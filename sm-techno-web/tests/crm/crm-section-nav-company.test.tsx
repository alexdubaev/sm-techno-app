import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, it, vi } from 'vitest';

import { CrmSectionNav } from '@/components/crm/crm-section-nav';

const state = vi.hoisted(() => ({ companies: [] as { id: string; name: string }[] }));
const selectCompany = vi.hoisted(() => vi.fn());
vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId: 'a', company: { role: 'admin', id: 'a' }, companies: state.companies, selectCompany, user: { id: 1 } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => '/crm',
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/components/requests/request-api', () => ({ requestsApi: vi.fn(async () => ({ requests: [] })) }));
vi.mock('@/components/supply/supply-api', () => ({ supplyRequest: vi.fn(async () => ({ requests: [] })) }));

beforeEach(() => {
  state.companies = [];
  selectCompany.mockClear();
});

it('shows the company switch in the CRM section bar only with two or more companies', async () => {
  const { unmount } = render(<CrmSectionNav />);
  expect(screen.queryByRole('combobox', { name: 'Компания' })).toBeNull();
  unmount();
  state.companies = [{ id: 'a', name: 'СМ ТЕХНО' }, { id: 'b', name: 'SIRNICE' }];
  render(<CrmSectionNav />);
  const select = screen.getByRole('combobox', { name: 'Компания' });
  expect(select).toHaveValue('a');
  await userEvent.selectOptions(select, 'b');
  expect(selectCompany).toHaveBeenCalledWith('b');
});
