import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CrmSectionNav } from '@/components/crm/crm-section-nav';

const companyId = '00000000000000000000000000000002';
const state = vi.hoisted(() => ({ path: '/crm', visibility: 'visible' as 'visible' | 'hidden' }));
const requestsApi = vi.hoisted(() => vi.fn(async () => ({ requests: [] })));

vi.mock('@/components/auth-provider', () => ({
  useAuth: () => ({ companyId, company: { role: 'manager' }, user: { id: 5 } }),
}));
vi.mock('next/navigation', () => ({
  usePathname: () => state.path,
  useSearchParams: () => new URLSearchParams(''),
}));
vi.mock('@/components/requests/request-api', () => ({ requestsApi }));

function setVisibility(value: 'visible' | 'hidden') {
  state.visibility = value;
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state.visibility });
}

beforeEach(() => {
  vi.useFakeTimers();
  requestsApi.mockClear();
  state.path = '/crm';
  setVisibility('visible');
});
afterEach(() => {
  vi.useRealTimers();
  setVisibility('visible');
});

it('navigation between CRM pages does not restart the counters', async () => {
  const { rerender } = render(<CrmSectionNav />);
  await act(async () => { await Promise.resolve(); });
  expect(requestsApi).toHaveBeenCalledTimes(1);
  state.path = '/requests';
  rerender(<CrmSectionNav />);
  state.path = '/crm?view=clients';
  rerender(<CrmSectionNav />);
  await act(async () => { await Promise.resolve(); });
  expect(requestsApi).toHaveBeenCalledTimes(1);
});

it('a hidden tab does not poll and refreshes on return', async () => {
  setVisibility('hidden');
  render(<CrmSectionNav />);
  await act(async () => { await vi.advanceTimersByTimeAsync(95_000); });
  expect(requestsApi).not.toHaveBeenCalled();
  setVisibility('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(requestsApi).toHaveBeenCalledTimes(1);
});
