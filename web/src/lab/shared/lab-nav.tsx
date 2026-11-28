'use client';

import type { MouseEvent, ReactNode } from 'react';
import { useCurtain } from './curtain';

const TONES = {
  '/lab': '#0e0e0c',
  '/lab/encre': '#f3efe6',
  '/lab/latent': '#050507',
} as const;

type LabHref = keyof typeof TONES;

/** A link that changes page behind the ink-wash transition. */
export function CurtainLink({
  href,
  className,
  children,
  ariaCurrent,
}: {
  href: LabHref;
  className?: string;
  children: ReactNode;
  ariaCurrent?: boolean;
}) {
  const { go } = useCurtain();
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    // Let the browser handle new-tab / new-window clicks.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    if (!ariaCurrent) go(href, TONES[href]);
  };
  return (
    <a href={href} onClick={onClick} className={className} aria-current={ariaCurrent ? 'page' : undefined}>
      {children}
    </a>
  );
}

/** Day / night switch: the two samples are also the two candidate themes. */
export function UniverseSwitch({ active, className }: { active: 'encre' | 'latent'; className?: string }) {
  return (
    <nav aria-label="Univers" className={`label-mono flex items-center gap-3 ${className ?? ''}`}>
      <CurtainLink
        href="/lab/encre"
        ariaCurrent={active === 'encre'}
        className={active === 'encre' ? 'underline underline-offset-4' : 'opacity-60 transition-opacity hover:opacity-100'}
      >
        Jour
      </CurtainLink>
      <span aria-hidden>/</span>
      <CurtainLink
        href="/lab/latent"
        ariaCurrent={active === 'latent'}
        className={active === 'latent' ? 'underline underline-offset-4' : 'opacity-60 transition-opacity hover:opacity-100'}
      >
        Nuit
      </CurtainLink>
    </nav>
  );
}
