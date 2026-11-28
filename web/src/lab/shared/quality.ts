'use client';

import { useEffect, useState } from 'react';

/**
 * Rendering tier, picked once per page load.
 *  - high   : comfortable GPU → full simulation
 *  - medium : phones / integrated GPUs → smaller simulation, no post-processing
 *  - low    : reduced motion, software rendering or no WebGL2 → static fallback
 */
export type Tier = 'high' | 'medium' | 'low';

/** True when a hardware-accelerated WebGL2 context can be created. */
export function webglUsable(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: true });
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

export function detectTier(): Tier {
  // `?tier=` forces a tier (used by visual checks, including software GPUs).
  const forced = new URLSearchParams(window.location.search).get('tier');
  if (forced === 'high' || forced === 'medium' || forced === 'low') return forced;

  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 'low';
  if (!webglUsable()) return 'low';

  const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (nav.connection?.saveData) return 'low';

  const phone = window.matchMedia('(max-width: 820px), (pointer: coarse)').matches;
  const weak = (nav.hardwareConcurrency ?? 8) <= 4 || (nav.deviceMemory ?? 8) <= 4;
  return phone || weak ? 'medium' : 'high';
}

/** `null` during SSR and the first client render, then the detected tier. */
export function useTier(): Tier | null {
  const [tier, setTier] = useState<Tier | null>(null);
  useEffect(() => {
    setTier(detectTier());
  }, []);
  return tier;
}

/** Marks <html> so the page background matches the active universe. */
export function useUniverse(name: 'encre' | 'latent' | 'lab') {
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.dataset.universe;
    root.dataset.universe = name;
    return () => {
      if (previous) root.dataset.universe = previous;
      else delete root.dataset.universe;
    };
  }, [name]);
}
