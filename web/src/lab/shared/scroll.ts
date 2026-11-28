'use client';

import Lenis from 'lenis';
import { useEffect } from 'react';

/**
 * Scroll position shared with the WebGL engines. They read it inside their own
 * frame loop, so nothing here ever forces a layout.
 */
export const scrollState = { y: 0, velocity: 0 };

/** Smooth scrolling (Lenis) when `enabled`, plain native scrolling otherwise. */
export function useSmoothScroll(enabled: boolean) {
  useEffect(() => {
    scrollState.y = window.scrollY;
    scrollState.velocity = 0;

    if (!enabled) {
      const onScroll = () => {
        scrollState.y = window.scrollY;
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      return () => window.removeEventListener('scroll', onScroll);
    }

    const lenis = new Lenis({ autoRaf: true, lerp: 0.11 });
    lenis.on('scroll', (instance: Lenis) => {
      scrollState.y = instance.scroll;
      scrollState.velocity = instance.velocity;
    });
    return () => lenis.destroy();
  }, [enabled]);
}
