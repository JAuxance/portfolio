'use client';

import { CurtainLink } from './lab-nav';
import { useUniverse } from './quality';

const SAMPLES = [
  {
    href: '/lab/encre' as const,
    letter: 'A',
    name: 'Encre & Cinabre',
    mood: 'Jour',
    lines: ['Papier, encre, rouge cinabre.', 'Fluide d’encre en temps réel, typographie éditoriale, caractères tracés trait par trait.'],
    swatches: ['#f3efe6', '#0e0e0c', '#e0321c'],
    className: 'bg-paper text-ink',
  },
  {
    href: '/lab/latent' as const,
    letter: 'B',
    name: 'Espace latent',
    mood: 'Nuit',
    lines: ['Noir profond, lumière, phosphore.', 'Des particules GPU qui se réorganisent au défilement : nom, réseau, embeddings, 学, sphère.'],
    swatches: ['#050507', '#ededed', '#7cffb2'],
    className: 'bg-void text-star',
  },
];

export function LabIndex() {
  useUniverse('lab');
  return (
    <main className="flex min-h-[100svh] flex-col px-5 py-6 md:px-10 md:py-9">
      <header className="label-mono flex items-center justify-between text-paper/70">
        <span>Auxance Jourdan — Portfolio v2</span>
        <span>Lab / direction artistique</span>
      </header>

      <h1 className="mt-14 max-w-5xl font-serif text-[clamp(2.6rem,7vw,6.4rem)] leading-[0.95] tracking-[-0.03em] md:mt-20">
        Deux échantillons, <em>un choix.</em>
      </h1>
      <p className="mt-5 max-w-xl text-[0.98rem] leading-[1.6] text-paper/70">
        Chaque échantillon est une vraie page : intro, hero, titre de section, carte projet, parcours. Le bouton
        Jour / Nuit en haut à droite passe de l’un à l’autre — c’est aussi la piste « C » : A le jour, B la nuit.
      </p>

      <div className="mt-12 grid flex-1 gap-5 md:mt-16 md:grid-cols-2">
        {SAMPLES.map((sample) => (
          <CurtainLink
            key={sample.href}
            href={sample.href}
            className={`group relative flex min-h-[19rem] flex-col justify-between overflow-hidden p-6 transition-transform duration-700 ease-[var(--ease-out-expo)] hover:-translate-y-1.5 md:p-9 ${sample.className}`}
          >
            <div className="label-mono flex items-center justify-between">
              <span>
                Échantillon {sample.letter} — {sample.mood}
              </span>
              <span className="flex gap-1.5">
                {sample.swatches.map((color) => (
                  <span key={color} className="h-3.5 w-3.5 rounded-full border border-current/25" style={{ background: color }} />
                ))}
              </span>
            </div>
            <div>
              <h2 className="font-serif text-[clamp(2.6rem,5.6vw,5.2rem)] leading-[0.92] tracking-[-0.03em]">{sample.name}</h2>
              <p className="mt-4 max-w-md text-[0.98rem] leading-[1.55] opacity-75">
                {sample.lines[0]} {sample.lines[1]}
              </p>
              <p className="label-mono mt-7 inline-flex items-center gap-3 border-b border-current pb-1.5">
                Ouvrir
                <span aria-hidden className="transition-transform duration-500 ease-[var(--ease-out-expo)] group-hover:translate-x-2">
                  →
                </span>
              </p>
            </div>
          </CurtainLink>
        ))}
      </div>

      <footer className="label-mono mt-8 text-paper/50">
        Ajouter <span className="text-paper/80">?tier=medium</span> ou <span className="text-paper/80">?tier=low</span> à
        l’adresse d’un échantillon pour voir les versions allégées.
      </footer>
    </main>
  );
}
