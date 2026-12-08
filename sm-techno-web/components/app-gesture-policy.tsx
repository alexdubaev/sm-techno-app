'use client';

import { useEffect } from 'react';

export function AppGesturePolicy() {
  useEffect(() => {
    if (!window.matchMedia('(display-mode: standalone) and (pointer: fine)').matches) {
      return;
    }

    // Chromium reports trackpad pinch as a wheel event with Ctrl set.
    const preventPinch = (event: WheelEvent) => {
      if (event.ctrlKey) event.preventDefault();
    };

    window.addEventListener('wheel', preventPinch, { capture: true, passive: false });
    return () => window.removeEventListener('wheel', preventPinch, { capture: true });
  }, []);

  return null;
}
