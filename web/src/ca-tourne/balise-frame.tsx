'use client';

import { useEffect, useRef, useState } from 'react';

type FromBalise = { from: 'balise'; key: string | null; title: string };

function isFromBalise(data: unknown): data is FromBalise {
  return typeof data === 'object' && data !== null && (data as { from?: unknown }).from === 'balise';
}

/**
 * Balise's interface, running in a frame that fills the window.
 *
 * The frame holds the real interface and the code that stands in for its
 * native side (`web/embedded/balise/shim.js`). This component does what only
 * the outer page can do: its address and its title follow the open tab, so a
 * tab can be linked to.
 */
export function BaliseFrame({
  base,
  open,
  language,
  fallbackTitle,
}: {
  base: string;
  open: string | null;
  language: 'fr' | 'en' | null;
  fallbackTitle: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  // Fixed at first render: the address changes with the tabs, the frame must not reload with it.
  const [source] = useState(() => {
    const query = new URLSearchParams({ base });
    if (open) query.set('open', open);
    if (language) query.set('lang', language);
    return `/embedded/balise/index.html?${query}`;
  });

  useEffect(() => {
    // The title is the open tab's. Next owns the <title> element and may write
    // its own text back when it renders again: this puts the tab's title back.
    let wanted: string | null = null;
    const keepTitle = new MutationObserver(() => {
      if (wanted !== null && document.title !== wanted) document.title = wanted;
    });
    keepTitle.observe(document.head, { childList: true, characterData: true, subtree: true });

    function onMessage(event: MessageEvent) {
      const element = frame.current;
      if (!element || event.origin !== location.origin || event.source !== element.contentWindow) return;
      if (!isFromBalise(event.data)) return;
      const { key, title } = event.data;
      wanted = title || fallbackTitle;
      document.title = wanted;
      // A tab without a place on this site (a new tab, an outside address) leaves the address alone.
      if (key === null) return;
      const path = key === '' ? base : `${base}/${encodeURIComponent(key)}`;
      if (path !== location.pathname) window.history.replaceState(null, '', path + location.search);
    }
    window.addEventListener('message', onMessage);
    // Balise may have started before this listener existed: ask where it stands.
    frame.current?.contentWindow?.postMessage({ to: 'balise' }, location.origin);
    return () => {
      window.removeEventListener('message', onMessage);
      keepTitle.disconnect();
    };
  }, [base, fallbackTitle]);

  return (
    <iframe
      ref={frame}
      src={source}
      title="Balise"
      allow="fullscreen; clipboard-write"
      // Classes, not an inline style: extensions such as Dark Reader rewrite inline styles before
      // React starts, which React then reports as a mismatch. They may still add attributes.
      className="fixed inset-0 h-full w-full border-0"
      suppressHydrationWarning
    />
  );
}
