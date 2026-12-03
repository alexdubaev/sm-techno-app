import { useEffect, useRef, useState, type RefObject } from 'react';

type Options = {
  active: boolean;
  chatKey: string;
  targetId?: number;
  waitForTarget: boolean;
  first?: number;
  last?: number;
  section: RefObject<HTMLElement | null>;
  panel: RefObject<HTMLDivElement | null>;
  composer: RefObject<HTMLDivElement | null>;
};

const scrollKeys = new Set(['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' ']);

export function useVisibleRequestCursor({ active, chatKey, targetId, waitForTarget, first, last, section, panel, composer }: Options) {
  const [observed, setObserved] = useState<{ chatKey: string; cursor: number }>();
  const unlocked = useRef<string | null>(null);

  useEffect(() => {
    const root = section.current;
    if (!active || !root || waitForTarget || !first || !last) {
      if (!active) unlocked.current = null;
      return;
    }

    const messages = [...root.querySelectorAll<HTMLElement>('[data-chat-message]')];
    const historyPanel = panel.current;
    const header = historyPanel ? null : root.closest('article')?.querySelector<HTMLElement>('[data-mobile-request-header]');
    const viewport = window.visualViewport;
    let frame = 0;
    let targetPosition: string | null = null;
    let userScroll = false;
    const position = () => `${window.scrollY}:${historyPanel?.scrollTop ?? 0}:${viewport?.offsetTop ?? 0}`;
    const gesture = (event: Event) => {
      if (event.isTrusted && targetPosition !== null && unlocked.current !== chatKey) {
        userScroll = true;
        schedule();
      }
    };
    const markPointer = (event: PointerEvent) => {
      const bounds = historyPanel?.getBoundingClientRect();
      if (bounds ? event.clientX >= bounds.right - 16 && event.clientX <= bounds.right
        && event.clientY >= bounds.top && event.clientY <= bounds.bottom
        : event.clientX >= document.documentElement.clientWidth - 16) gesture(event);
    };
    const markKey = (event: KeyboardEvent) => {
      if (scrollKeys.has(event.key) && !(event.target instanceof HTMLElement
        && event.target.closest('input, textarea, select, button, [contenteditable]'))) gesture(event);
    };

    const measure = () => {
      frame = 0;
      if (document.visibilityState === 'hidden' || !root.getClientRects().length) return;
      const clip = historyPanel?.getBoundingClientRect();
      const composerBounds = composer.current?.getBoundingClientRect();
      const headerBounds = header?.getBoundingClientRect();
      const top = Math.max(viewport?.offsetTop ?? 0, clip?.top ?? 0, headerBounds?.bottom ?? 0);
      const bottom = Math.min((viewport?.offsetTop ?? 0) + (viewport?.height ?? window.innerHeight),
        clip?.bottom ?? Infinity, composerBounds?.top ?? Infinity);
      if (userScroll && targetPosition !== null && position() !== targetPosition) unlocked.current = chatKey;
      const cap = targetId !== undefined && unlocked.current !== chatKey ? targetId : Infinity;
      let cursor = 0;
      for (const message of messages) {
        const id = Number(message.dataset.chatMessage);
        if (id > cap) break;
        const rect = message.getBoundingClientRect();
        const visibleHeight = Math.min(rect.bottom, bottom) - Math.max(rect.top, top);
        if (rect.height > 0 && visibleHeight >= Math.min(24, rect.height / 2)) cursor = id;
      }
      if (cursor === targetId && targetPosition === null) targetPosition = position();
      if (cursor) setObserved((previous) => previous?.chatKey === chatKey && previous.cursor === cursor
        ? previous : { chatKey, cursor });
    };

    function schedule() {
      if (!frame) frame = requestAnimationFrame(measure);
    }
    const intersection = new IntersectionObserver(schedule, { threshold: [0, 0.1, 0.5, 1] });
    const resize = new ResizeObserver(schedule);
    messages.forEach((message) => intersection.observe(message));
    for (const element of [root, header, historyPanel, composer.current]) {
      if (element) resize.observe(element);
    }
    window.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    window.addEventListener('keydown', markKey);
    window.addEventListener('pointerdown', markPointer);
    window.addEventListener('wheel', gesture, { passive: true });
    window.addEventListener('touchmove', gesture, { passive: true });
    viewport?.addEventListener('resize', schedule);
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      intersection.disconnect();
      resize.disconnect();
      window.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('keydown', markKey);
      window.removeEventListener('pointerdown', markPointer);
      window.removeEventListener('wheel', gesture);
      window.removeEventListener('touchmove', gesture);
      viewport?.removeEventListener('resize', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [active, chatKey, composer, first, last, panel, section, targetId, waitForTarget]);

  return active && observed?.chatKey === chatKey ? observed.cursor : 0;
}
