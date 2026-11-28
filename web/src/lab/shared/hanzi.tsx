'use client';

import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { HANZI } from './hanzi-data';

type Props = {
  char: string;
  className?: string;
  /** Force the animation state. When omitted it starts once the glyph scrolls into view. */
  play?: boolean;
  /** Delay before the first stroke, in ms. */
  startDelay?: number;
  /** Time between the start of two consecutive strokes, in ms. */
  strokeGap?: number;
  /** Duration of one stroke, in ms. */
  strokeDuration?: number;
  label?: string;
};

/** Brush centre line, lengthened at both ends so the round cap covers the stroke tips. */
function medianPath(points: [number, number][]): string {
  const pts = points.map(([x, y]) => [x, y] as [number, number]);
  const extend = (from: [number, number], toward: [number, number]) => {
    const dx = from[0] - toward[0];
    const dy = from[1] - toward[1];
    const length = Math.hypot(dx, dy) || 1;
    return [from[0] + (dx / length) * 80, from[1] + (dy / length) * 80] as [number, number];
  };
  if (pts.length >= 2) {
    pts[0] = extend(pts[0], pts[1]);
    pts[pts.length - 1] = extend(pts[pts.length - 1], pts[pts.length - 2]);
  }
  return `M ${pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join(' L ')}`;
}

/**
 * A Chinese character written stroke by stroke, in the correct stroke order.
 * Each stroke outline is used as a clip path over a thick line that follows
 * the stroke's centre line; drawing that line reveals the stroke like a brush.
 */
export function Hanzi({
  char,
  className,
  play,
  startDelay = 0,
  strokeGap = 240,
  strokeDuration = 460,
  label,
}: Props) {
  const glyph = HANZI[char];
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const ref = useRef<SVGSVGElement>(null);
  const [seen, setSeen] = useState(false);

  useEffect(() => {
    if (play !== undefined || !ref.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setSeen(true);
          observer.disconnect();
        }
      },
      { threshold: 0.4 },
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [play]);

  if (!glyph) return null;

  const style = {
    '--stroke-start': `${startDelay}ms`,
    '--stroke-gap': `${strokeGap}ms`,
    '--stroke-duration': `${strokeDuration}ms`,
  } as CSSProperties;

  return (
    <svg
      ref={ref}
      viewBox="0 0 1024 1024"
      className={`hanzi ${className ?? ''}`}
      data-play={play ?? seen}
      role="img"
      aria-label={label ?? char}
      style={style}
    >
      <g transform="scale(1,-1) translate(0,-900)">
        <defs>
          {glyph.strokes.map((d, i) => (
            <clipPath id={`${id}-${i}`} key={i}>
              <path d={d} />
            </clipPath>
          ))}
        </defs>
        {glyph.medians.map((median, i) => (
          <path
            key={i}
            className="hanzi-stroke"
            d={medianPath(median)}
            pathLength={1}
            clipPath={`url(#${id}-${i})`}
            stroke="currentColor"
            strokeWidth={210}
            style={{ '--i': i } as CSSProperties}
          />
        ))}
      </g>
    </svg>
  );
}
