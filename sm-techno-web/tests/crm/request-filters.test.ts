import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useRequestFilters } from '@/components/requests/use-request-filters';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('next/navigation', () => ({
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: navigation.replace }),
}));

function viewport(mobile: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: mobile, media: query, addEventListener() {}, removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}

function open(url: string) {
  window.history.replaceState(null, '', url);
}

beforeEach(() => {
  navigation.replace.mockImplementation((url: string) => open(url));
  viewport(false);
  open('/requests');
});

describe('useRequestFilters', () => {
  it('по умолчанию «Мои» только у менеджера, раскладка по ширине экрана', () => {
    const manager = renderHook(() => useRequestFilters('c1', 'manager', 7));
    expect(manager.result.current.filters).toEqual({ mine: true, preset: 'active', q: '', stage: null, layout: 'board' });
    expect(manager.result.current.activeCount).toBe(0);
    expect(renderHook(() => useRequestFilters('c1', 'admin', 1)).result.current.filters.mine).toBe(false);
    expect(renderHook(() => useRequestFilters('c1', 'observer', 2)).result.current.filters.mine).toBe(false);
    viewport(true);
    expect(renderHook(() => useRequestFilters('c1', 'manager', 7)).result.current.filters.layout).toBe('list');
  });

  it('читает фильтры из URL и отбрасывает неверные значения', () => {
    open('/requests?mine=0&preset=overdue&q=%D1%82%D1%80%D1%83%D0%B1%D0%B0&stage=3&layout=list&request=5');
    const { result } = renderHook(() => useRequestFilters('c1', 'manager', 7));
    expect(result.current.filters).toEqual({ mine: false, preset: 'overdue', q: 'труба', stage: 3, layout: 'list' });
    expect(result.current.activeCount).toBe(3);
    open('/requests?mine=yes&preset=bogus&stage=abc&layout=grid');
    const fallback = renderHook(() => useRequestFilters('c1', 'manager', 7));
    expect(fallback.result.current.filters).toEqual({ mine: true, preset: 'active', q: '', stage: null, layout: 'board' });
  });

  it('пишет фильтры в URL и не трогает параметры заявки и возврата', () => {
    open('/requests?request=5&tab=chat&message=answer&client=9&new=1&from=client');
    const { result, rerender } = renderHook(() => useRequestFilters('c1', 'manager', 7));
    act(() => result.current.setFilters({ preset: 'answers', q: 'кран', stage: 4 }));
    rerender();
    const params = new URLSearchParams(window.location.search);
    expect(Object.fromEntries(params)).toMatchObject({
      request: '5', tab: 'chat', message: 'answer', client: '9', new: '1', from: 'client',
      preset: 'answers', q: 'кран', stage: '4',
    });
    expect(window.location.pathname).toBe('/requests');
    expect(result.current.filters).toMatchObject({ preset: 'answers', q: 'кран', stage: 4 });
    expect(result.current.activeCount).toBe(3);

    act(() => result.current.reset());
    rerender();
    const cleared = new URLSearchParams(window.location.search);
    expect(cleared.has('preset') || cleared.has('q') || cleared.has('stage')).toBe(false);
    expect(cleared.get('request')).toBe('5');
    expect(cleared.get('from')).toBe('client');
    expect(result.current.activeCount).toBe(0);
  });

  it('запоминает «Мои / Все» на устройстве для компании и пользователя', () => {
    const { result, rerender } = renderHook(() => useRequestFilters('c1', 'manager', 7));
    act(() => result.current.setFilters({ mine: false }));
    rerender();
    expect(window.localStorage.getItem('crm-requests-mine:c1:7')).toBe('0');
    expect(new URLSearchParams(window.location.search).get('mine')).toBe('0');
    expect(result.current.filters.mine).toBe(false);

    open('/requests');
    expect(renderHook(() => useRequestFilters('c1', 'manager', 7)).result.current.filters.mine).toBe(false);
    expect(renderHook(() => useRequestFilters('c2', 'manager', 7)).result.current.filters.mine).toBe(true);
    expect(renderHook(() => useRequestFilters('c1', 'manager', 8)).result.current.filters.mine).toBe(true);
  });

  it('сохраняет «Все» при поиске до следующей перерисовки', () => {
    open('/requests?companyId=c2&request=5&tab=chat#latest');
    const historyLength = window.history.length;
    const { result, rerender } = renderHook(() => useRequestFilters('c2', 'manager', 7));

    act(() => {
      result.current.setFilters({ mine: false });
      result.current.setFilters({ q: 'стартовая заявка' });
    });
    rerender();

    const params = new URLSearchParams(window.location.search);
    expect(params.get('mine')).toBe('0');
    expect(params.get('q')).toBe('стартовая заявка');
    expect(params.get('companyId')).toBe('c2');
    expect(params.get('request')).toBe('5');
    expect(params.get('tab')).toBe('chat');
    expect(window.location.hash).toBe('#latest');
    expect(window.history.length).toBe(historyLength);
    expect(result.current.filters).toMatchObject({ mine: false, q: 'стартовая заявка' });
  });
});

describe('useRequestData', () => {
  it('при смене запроса держит прежний список с признаком обновления', async () => {
    const { http, HttpResponse, delay } = await import('msw');
    const { server } = await import('../auth/server');
    const { useRequestData } = await import('@/components/requests/use-request-data');
    const { waitFor } = await import('@testing-library/react');
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    server.use(http.get('/api/requests', async ({ request }) => {
      const q = new URL(request.url).searchParams.get('q') ?? '';
      if (q) await gate;
      else await delay(1);
      return HttpResponse.json({ requests: [{ id: q ? 2 : 1 }] });
    }));
    type Listing = { requests: { id: number }[] };
    const { result, rerender } = renderHook(
      ({ path }) => useRequestData<Listing>(path, 0, { keepPrevious: true }),
      { initialProps: { path: '/api/requests' } },
    );
    await waitFor(() => expect(result.current?.data?.requests[0].id).toBe(1));
    expect(result.current).toMatchObject({ loading: false, stale: false });

    rerender({ path: '/api/requests?q=x' });
    expect(result.current).toMatchObject({ loading: true, stale: true, data: { requests: [{ id: 1 }] } });
    release();
    await waitFor(() => expect(result.current?.data?.requests[0].id).toBe(2));
    expect(result.current).toMatchObject({ loading: false, stale: false });
    expect(renderHook(() => useRequestData<Listing>(null, 0)).result.current).toBeUndefined();
  });
});
