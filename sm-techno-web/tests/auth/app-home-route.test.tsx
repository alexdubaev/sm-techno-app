import { render, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ role: 'manager', replace: vi.fn() }));

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: state.replace }) }));
vi.mock('@/components/auth-provider', () => ({ useAuth: () => ({ company: { role: state.role } }) }));

import HomePage from '@/app/page';

beforeEach(() => {
  state.role = 'manager';
  state.replace.mockClear();
});

it.each(['admin', 'manager', 'observer'])('routes CRM role %s to the CRM home', async (role) => {
  state.role = role;
  render(<HomePage />);
  await waitFor(() => expect(state.replace).toHaveBeenCalledWith('/crm'));
});

it('routes suppliers to their Supply queue', async () => {
  state.role = 'supplier';
  render(<HomePage />);
  await waitFor(() => expect(state.replace).toHaveBeenCalledWith('/supply'));
});
