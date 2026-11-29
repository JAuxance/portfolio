import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { NOW, PATH } from '@/site/content';
import { Hero, Programs, type LiveProgram } from '@/site/programs-live';
import { ABOUT, PROGRAMS, type Lang } from '@/site/programs';
import '@/site/home.css';

/**
 * The home page: the owner's name, his programs running, one band each, then
 * what he is doing now and where he is going.
 *
 * The programs are the real ones: their interfaces are copied from their own
 * repositories by `node embedded/sync.mjs` into `public/embedded/` and answer
 * from memory what their native side would (see CLAUDE.md). Only those whose
 * copy is there are listed.
 *
 * `?lang=fr|en` sets the language, the browser's otherwise. `?still` (used
 * when the page is shown inside Balise, on its own screen) leaves the screens
 * out. `#<program>` opens that program over the whole window.
 */

const NAME = 'Auxance Jourdan';
const HANDLE = '@Auxance_J'; // his X account, linked in the header

// Section names, written for the site (not the owner's): his to rewrite.
const words = {
  fr: { programs: 'Programmes', now: 'En ce moment', path: 'Parcours', current: 'en cours', sections: 'Sections' },
  en: { programs: 'Programs', now: 'Now', path: 'Path', current: 'current', sections: 'Sections' },
} as const;

/**
 * « Windows » unless the visitor asked for less data, or the page is itself on
 * a screen (`?still`); `?tier=low` forces the calm form. A visitor who asked
 * for less motion gets « windows » too, quiet: nothing in it moves by itself
 * (see `quiet` in programs-live.tsx).
 */
const PICK_FORM = `(function(){var q=new URLSearchParams(location.search),t=q.get('tier'),c=navigator.connection;var calm=q.has('still')||t==='low'||(!t&&c&&c.saveData);if(!calm)document.currentScript.parentElement.classList.add('windows')})()`;

export const metadata: Metadata = { title: { absolute: NAME } };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

export default async function Home({ searchParams }: Props) {
  const query = await searchParams;
  const asked = typeof query.lang === 'string' ? query.lang : null;
  const accepted = (await headers()).get('accept-language') ?? '';
  const lang: Lang = asked === 'en' || asked === 'fr' ? asked : /^en\b/i.test(accepted) ? 'en' : 'fr';
  const still = 'still' in query;
  const t = words[lang];

  const programs: LiveProgram[] = PROGRAMS.filter((program) =>
    existsSync(join(process.cwd(), 'public', program.live.split('?')[0])),
  ).map((program) => ({
    key: program.key,
    name: program.name,
    src: `${program.live}${program.live.includes('?') ? '&' : '?'}lang=${lang}`,
    hold: program.hold,
    mark: program.mark && existsSync(join(process.cwd(), 'public', program.mark)) ? program.mark : undefined,
    what: program.what[lang],
    small: program.small[lang],
    elsewhere: program.elsewhere && { href: program.elsewhere.href, label: program.elsewhere.label[lang] },
  }));

  return (
    // The script below adds a class to this element before React starts; React must leave it.
    <div className="site" lang={lang} suppressHydrationWarning>
      {/* Picks the page's form before the first paint, so nothing jumps (see programs-live.tsx). */}
      <script dangerouslySetInnerHTML={{ __html: PICK_FORM }} />
      {/* Without the script nothing runs: the bands stand as text. */}
      <noscript>
        <style>{'.slot{display:none}'}</style>
      </noscript>

      <nav className="nav" aria-label={t.sections}>
        <div className="wrap">
          <a className="nav__name" href="#top">
            {NAME}
          </a>
          <a href="#programs">{t.programs}</a>
          <a href="#now">{t.now}</a>
          <a href="#path">{t.path}</a>
          {/* GitHub's own mark, as its guidelines allow for a link to a profile there. */}
          <a className="nav__github" href="https://github.com/JAuxance" target="_blank" rel="noopener">
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
              <path
                fill="currentColor"
                d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
              />
            </svg>
            GitHub
          </a>
        </div>
      </nav>

      <main id="top">
        <Hero name={NAME} programs={programs} still={still}>
          <p>{ABOUT[lang]}</p>
          <ul className="hero__out">
            <li>
              <a className="text-link" href="https://github.com/JAuxance">
                GitHub
              </a>
            </li>
            <li>
              <a className="text-link" href="https://x.com/Auxance_J">
                X
              </a>
            </li>
            <li>
              <a className="text-link" href="mailto:jauxance@gmail.com">
                jauxance@gmail.com
              </a>
            </li>
          </ul>
        </Hero>

        <Programs programs={programs} lang={lang} still={still} />

        <section id="now" className="wrap">
          <h2 className="column-title">{t.now}</h2>
          <div className="feed">
            {NOW.map((item) => (
              <article className="post" key={item.title.en}>
                <div className="post__face" aria-hidden="true">
                  {NAME[0]}
                </div>
                <div>
                  <p className="post__who">
                    <b>{NAME}</b> <span>{HANDLE}</span>
                  </p>
                  <h3>{item.title[lang]}</h3>
                  <p>{item.body[lang]}</p>
                  {item.stack.length > 0 && <p className="post__stack">{item.stack.join(', ')}</p>}
                </div>
              </article>
            ))}
          </div>
        </section>

        <section id="path" className="wrap">
          <h2 className="column-title">{t.path}</h2>
          <div className="feed">
            {PATH.map((station) => (
              <div className="station" key={station.year}>
                <span className="station__year">{station.year}</span>
                <div>
                  <h3>
                    {station.where[lang]}
                    {station.current && <span className="station__now"> {t.current}</span>}
                  </h3>
                  <p>{station.what[lang]}</p>
                </div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="foot">
        <div className="wrap">
          <span>{NAME}</span>
          <div className="langs">
            <a href="?lang=fr" aria-current={lang === 'fr' ? 'true' : undefined}>
              Français
            </a>
            <a href="?lang=en" aria-current={lang === 'en' ? 'true' : undefined}>
              English
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
