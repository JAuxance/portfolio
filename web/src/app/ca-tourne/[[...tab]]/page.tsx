import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { BaliseFrame } from '@/ca-tourne/balise-frame';

/**
 * Prototype « Ça tourne »: the site is the owner's software, running.
 *
 * The page is Balise, his browser: its real interface, with a stand-in for
 * its native side (`web/embedded/balise/`). Its tabs hold his other programs,
 * running the same way. Their interfaces come from their own repositories and
 * are copied by `node embedded/sync.mjs`; they are not part of this one.
 *
 * `/ca-tourne/<tab>` opens on that tab. `?lang=fr` or `?lang=en` sets the
 * language; without it Balise takes the visitor's.
 */

const BASE = '/ca-tourne';
const NAME = 'Auxance Jourdan';

export const metadata: Metadata = { title: { absolute: NAME } };

type Props = {
  params: Promise<{ tab?: string[] }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function Page({ params, searchParams }: Props) {
  const { tab } = await params;
  const { lang } = await searchParams;
  const language = lang === 'fr' || lang === 'en' ? lang : null;
  const copied = existsSync(join(process.cwd(), 'public', 'embedded', 'balise', 'index.html'));

  if (!copied) {
    return (
      <main style={{ padding: '2rem', maxWidth: '40rem' }}>
        <h1>{NAME}</h1>
        <p>
          L’interface de Balise n’a pas été copiée sur cette machine. Dans <code>web/</code> : <code>node embedded/sync.mjs</code>
        </p>
      </main>
    );
  }

  return (
    <>
      <BaliseFrame base={BASE} open={tab?.[0] ?? null} language={language} fallbackTitle={NAME} />
      {/* Without JavaScript the frame stays empty: the same words, plainly. */}
      <noscript>
        <main style={{ position: 'relative', zIndex: 1, minHeight: '100vh', padding: '2rem', background: 'Canvas', color: 'CanvasText' }}>
          <h1>{NAME}</h1>
          <p style={{ maxWidth: '40rem' }}>
            Développeur full-stack en formation (Flask, PostgreSQL, Docker), en RNCP niveau 5 Développeur Web &amp; Web Mobile. Je me
            prépare à l’IA/ML et, plus tard, à la recherche. Je construis de petits projets de bout en bout et j’écris ce que j’ai fini
            par comprendre.
          </p>
          <ul>
            <li>
              <a href="https://github.com/JAuxance/balise-releases/releases/latest">Balise</a>
            </li>
            <li>
              <a href="https://getmanager.app/">Manager</a>
            </li>
            <li>
              <a href="https://taskflow.auxance.dev/">TaskFlow</a>
            </li>
            <li>
              <a href="https://github.com/JAuxance">github.com/JAuxance</a>
            </li>
          </ul>
        </main>
      </noscript>
    </>
  );
}
