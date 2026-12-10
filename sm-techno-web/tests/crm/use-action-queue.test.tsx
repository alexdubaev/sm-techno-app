import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useActionQueue } from '@/components/crm/action-queue/use-action-queue';
import { fetchActionQueue } from '@/lib/api';

vi.mock('@/lib/api', async (original) => ({
  ...(await original<typeof import('@/lib/api')>()),
  fetchActionQueue: vi.fn(),
}));

const empty = {
  items: [], counts: { answer_no_offer: 0, offer_not_sent: 0, contact_due: 0, accepted_no_invoice: 0, contact_due_urgent: 0 },
  stuck_count: 0, responsibles: [], can_filter_responsible: false, generated_at: '2026-12-06T09:00:00',
};

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(fetchActionQueue).mockResolvedValue(empty);
});

afterEach(() => {
  setVisibility('visible');
  vi.useRealTimers();
  vi.mocked(fetchActionQueue).mockReset();
});

describe('опрос очереди', () => {
  it('в видимой вкладке опрашивает раз в 30 секунд', async () => {
    renderHook(() => useActionQueue({ companyId: 'c' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(2);
  });

  it('в скрытой вкладке пропускает тики, при возврате обновляется сразу', async () => {
    renderHook(() => useActionQueue({ companyId: 'c' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await act(async () => { await vi.advanceTimersByTimeAsync(120_000); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(2);
  });

  it('возврат в вкладку без пропущенных тиков лишнего запроса не делает', async () => {
    renderHook(() => useActionQueue({ companyId: 'c' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    setVisibility('hidden');
    setVisibility('visible');
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchActionQueue).toHaveBeenCalledTimes(1);
  });
});
