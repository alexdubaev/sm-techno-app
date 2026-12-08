'use client';

import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

const listeners = new Set<() => void>();
let slot: HTMLDivElement | null = null;

function registerSlot(element: HTMLDivElement | null) {
  slot = element;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function IncomingMailToolbarSlot() {
  return <div ref={registerSlot} className="min-w-0 px-1 max-md:basis-full md:ml-1" />;
}

export function IncomingMailToolbar({ children }: { children: ReactNode }) {
  const target = useSyncExternalStore(subscribe, () => slot, () => null);
  return target ? createPortal(children, target) : children;
}
