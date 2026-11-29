import type { Metadata, Viewport } from 'next';
import localFont from 'next/font/local';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Auxance Jourdan', template: '%s — Auxance Jourdan' },
  description: 'Portfolio de Auxance Jourdan, développeur full-stack en route vers l’IA / ML.',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  colorScheme: 'light dark',
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#ffffff' },
    { media: '(prefers-color-scheme: dark)', color: '#000000' },
  ],
};

// Geist, as on the owner's getmanager.app (SIL Open Font License, src/site/fonts/).
const geist = localFont({ src: '../site/fonts/geist-latin.woff2', weight: '100 900', variable: '--font-geist' });
// Not on the home page: declared for the pages to come, but not fetched ahead of anything.
const geistMono = localFont({ src: '../site/fonts/geist-mono-latin.woff2', weight: '100 900', variable: '--font-geist-mono', preload: false });

/**
 * Dark Reader (which the owner's Balise runs) repaints every colour of a page,
 * and this one cuts its letters out with pure black and white: repainted, the
 * cut-outs turn opaque. The site has its own dark theme, so when Dark Reader
 * announces itself on <html> (`data-darkreader-scheme`), the page takes that
 * theme and adds the `darkreader-lock` tag, on which Dark Reader removes its
 * own work. What the visitor asked for, a dark page, is what they get.
 *
 * Dark Reader announces itself a moment after the first paint, so a visitor whose system is light
 * saw a white page turn black on every arrival. The page remembers that Dark Reader was on (one
 * key in localStorage) and starts dark the next time; if Dark Reader has not shown up after four
 * seconds, it forgets and goes back to the system's theme.
 *
 * `?theme=dark|light` also sets the theme: Balise's stand-in asks for its own
 * when it shows this site in a tab.
 */
const DARK_READER = `(function(){var h=document.documentElement,t=new URLSearchParams(location.search).get('theme');if(t==='dark'||t==='light')h.setAttribute('data-theme',t);var k='dark-reader-was-on';try{if(!t&&localStorage.getItem(k))h.setAttribute('data-theme','dark')}catch(e){}var met=false;function see(){var s=h.getAttribute('data-darkreader-scheme');if(!s)return;met=true;if(s==='dark'){h.setAttribute('data-theme','dark');try{localStorage.setItem(k,'1')}catch(e){}}if(!document.querySelector('meta[name="darkreader-lock"]')){var m=document.createElement('meta');m.name='darkreader-lock';document.head.appendChild(m)}}see();new MutationObserver(see).observe(h,{attributes:true,attributeFilter:['data-darkreader-scheme']});setTimeout(function(){if(!met){try{if(localStorage.getItem(k)){localStorage.removeItem(k);if(!t)h.removeAttribute('data-theme')}}catch(e){}}},4000)})()`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // The script below, and browser extensions, write attributes on <html> before React starts.
    <html lang="fr" className={`${geist.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body>
        <script dangerouslySetInnerHTML={{ __html: DARK_READER }} />
        {children}
      </body>
    </html>
  );
}
