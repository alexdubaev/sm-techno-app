'use client';

import { useEffect } from 'react';

export function MobileZoomPolicy() {
  useEffect(() => {
    if (!window.matchMedia('(pointer: coarse)').matches) return;

    // Next.js owns the viewport element during hydration. Update it after mount.
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]');
    const originalContent = viewport?.content;
    if (viewport) {
      const settings = viewport.content.split(',').map(item => item.trim()).filter(
        item => !/^(maximum-scale|user-scalable)\s*=/i.test(item),
      );
      viewport.content = [...settings, 'maximum-scale=1', 'user-scalable=no'].join(', ');
    }

    const options = { capture: true, passive: false };
    const preventGestureZoom = (event: Event) => {
      if (event.cancelable) event.preventDefault();
    };
    const preventMultiTouchZoom = (event: TouchEvent) => {
      if (event.touches.length > 1) preventGestureZoom(event);
    };
    window.addEventListener('gesturestart', preventGestureZoom, options);
    window.addEventListener('gesturechange', preventGestureZoom, options);
    window.addEventListener('touchstart', preventMultiTouchZoom, options);
    window.addEventListener('touchmove', preventMultiTouchZoom, options);

    return () => {
      if (viewport && originalContent !== undefined) viewport.content = originalContent;
      window.removeEventListener('gesturestart', preventGestureZoom, true);
      window.removeEventListener('gesturechange', preventGestureZoom, true);
      window.removeEventListener('touchstart', preventMultiTouchZoom, true);
      window.removeEventListener('touchmove', preventMultiTouchZoom, true);
    };
  }, []);

  return null;
}
