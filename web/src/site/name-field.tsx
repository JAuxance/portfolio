'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { ParticleEngine } from '@/lab/latent/particle-engine';
import { fromCanvas } from '@/lab/latent/targets';
import { detectTier } from '@/lab/shared/quality';

/**
 * The owner's name drawn by the particle field of the « Espace latent »
 * sample, which he asked back: white points that turn phosphor green while
 * they move. The heading passed as `children` stays the real heading: it is
 * shown as text whenever the field does not run (low tier: reduced motion,
 * software GPU, data saver) and only stops being painted once the field runs.
 *
 * Whoever changes the program on the screen sends `on-air` on the document;
 * the field loosens for a moment and gathers again.
 */
export function NameField({ text, children }: { text: string; children: ReactNode }) {
  const band = useRef<HTMLElement>(null);

  useEffect(() => {
    const container = band.current;
    const heading = container?.querySelector('h1');
    if (!container || !heading) return;
    const tier = detectTier();
    if (tier === 'low') return;

    let engine: ParticleEngine | null = null;
    let disposed = false;
    let timer = 0;
    let observer: ResizeObserver | null = null;
    const font = getComputedStyle(heading).fontFamily;
    const stir = () => engine?.stir(1);
    const follow = () => (document.hidden ? engine?.pause() : engine?.resume());

    const shape = () => {
      if (!engine) return;
      const target = nameTarget(engine, text.toUpperCase(), font);
      engine.setShapes([target, target], [0, 0], [1.05, 1.05]);
    };

    document.fonts
      .load(`700 100px ${font}`)
      .catch(() => undefined)
      .then(() => {
        if (disposed) return;
        try {
          engine = new ParticleEngine(container, tier, { parallax: 0.2, bloom: 0.18, accent: 0.45 });
        } catch {
          return; // the GPU refused the simulation: the heading stays as text
        }
        engine.onContextLost = () => {
          container.removeAttribute('data-drawn');
          engine?.dispose();
          engine = null;
        };
        shape();
        container.setAttribute('data-drawn', '');
        observer = new ResizeObserver(() => {
          clearTimeout(timer);
          timer = window.setTimeout(shape, 160);
        });
        observer.observe(container);
        document.addEventListener('on-air', stir);
        document.addEventListener('visibilitychange', follow);
      });

    return () => {
      disposed = true;
      clearTimeout(timer);
      observer?.disconnect();
      document.removeEventListener('on-air', stir);
      document.removeEventListener('visibilitychange', follow);
      container.removeAttribute('data-drawn');
      engine?.dispose();
      engine = null;
    };
  }, [text]);

  return (
    <header ref={band} className="band">
      {children}
    </header>
  );
}

/** The name, as positions on the focus plane, filling the band it is drawn in. */
function nameTarget(engine: ParticleEngine, text: string, font: string): Float32Array {
  const view = engine.view();
  const oneLine = view.width / view.height > 3.4;
  const lines = oneLine ? [text] : text.split(' ');
  const canvas = document.createElement('canvas');
  canvas.width = oneLine ? 3600 : 1800;
  canvas.height = oneLine ? 500 : 900;
  const ctx = canvas.getContext('2d')!;
  const size = 360;
  ctx.font = `700 ${size}px ${font}`;
  if ('letterSpacing' in ctx) (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = '-14px';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff';
  lines.forEach((line, index) => {
    ctx.fillText(line, canvas.width / 2, canvas.height / 2 + (index - (lines.length - 1) / 2) * size * 0.9);
  });
  return fromCanvas(canvas, engine.count, { width: view.width * 0.86, height: view.height * 0.7, x: 0, y: 0 }, 11);
}
