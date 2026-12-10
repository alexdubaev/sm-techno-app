import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markCallStarted, useCallReturn } from '@/components/crm/use-call-return';

const KEY = 'crm-call-pending:company-a';

function goBackToPage(visibility: 'visible' | 'hidden' = 'visible') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: visibility });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('возврат из звонка', () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  });

  it('хранит ожидание по компании с меткой времени', () => {
    markCallStarted('company-a', 42);
    expect(JSON.parse(sessionStorage.getItem(KEY) ?? '{}')).toEqual({ clientId: 42, at: Date.parse('2026-12-10T09:00:00Z') });
    expect(sessionStorage.getItem('crm-call-pending:company-b')).toBeNull();
  });

  it('на телефоне срабатывает один раз при возврате на страницу', () => {
    const onReturn = vi.fn();
    renderHook(() => useCallReturn('company-a', onReturn));
    markCallStarted('company-a', 42);
    act(() => goBackToPage('hidden'));
    expect(onReturn).not.toHaveBeenCalled();
    act(() => goBackToPage('visible'));
    act(() => goBackToPage('visible'));
    expect(onReturn).toHaveBeenCalledTimes(1);
    expect(onReturn).toHaveBeenCalledWith(42);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('на десктопе срабатывает при возврате фокуса окна', () => {
    const onReturn = vi.fn();
    renderHook(() => useCallReturn('company-a', onReturn));
    markCallStarted('company-a', 7);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(onReturn).toHaveBeenCalledWith(7);
  });

  it('игнорирует ожидание старше 30 минут и чужую компанию', () => {
    const onReturn = vi.fn();
    renderHook(() => useCallReturn('company-a', onReturn));
    markCallStarted('company-b', 1);
    markCallStarted('company-a', 2);
    vi.setSystemTime(new Date('2026-12-10T09:31:00Z'));
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(onReturn).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('crm-call-pending:company-b')).not.toBeNull();
  });

  it('сообщает обо всех подписчиках, но ожидание расходуется один раз', () => {
    const screen = vi.fn();
    const card = vi.fn();
    renderHook(() => useCallReturn('company-a', screen));
    renderHook(() => useCallReturn('company-a', card));
    markCallStarted('company-a', 5);
    act(() => { window.dispatchEvent(new Event('focus')); });
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(screen).toHaveBeenCalledTimes(1);
    expect(card).toHaveBeenCalledTimes(1);
  });
});
