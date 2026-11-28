import type { Metadata, Viewport } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Auxance Jourdan — Portfolio', template: '%s — Auxance Jourdan' },
  description: 'Portfolio de Auxance Jourdan, développeur full-stack en route vers l’IA / ML.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1 };

// No typefaces or colours are loaded yet: they will be chosen with the design, not before it.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>{children}</body>
    </html>
  );
}
