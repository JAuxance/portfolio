/**
 * The owner's programs shown running on the home page.
 *
 * Sources. Each line is the owner's own: Balise and Inigmah from their
 * READMEs, Manager from getmanager.app and his GitHub profile, TaskFlow from
 * his GitHub profile, Oberth from its site. Where he wrote one language only,
 * the other is a translation, to be checked by him.
 *
 * `live` is where the program's real interface runs on this site: a copy made
 * from its own repository by web/embedded/sync.mjs into public/embedded/
 * (gitignored, see CLAUDE.md). A program whose copy is not there is not
 * listed: the page only shows what runs.
 */

export type Lang = 'fr' | 'en';

export type Program = {
  key: string;
  name: string;
  /** Under public/, without the language (added by the page). */
  live: string;
  /** Seconds it stays on the screen before the next one takes its turn. */
  hold: number;
  what: Record<Lang, string>;
  small: Record<Lang, string>;
  /** Its mark, under public/ (a file of the program's own copy): drawn in points behind the owner's name. */
  mark?: string;
  /** Where to get it or read more, outside this site. */
  elsewhere?: { href: string; label: Record<Lang, string> };
};

export const PROGRAMS: Program[] = [
  {
    key: 'balise',
    mark: '/embedded/balise/balise.svg',
    name: 'Balise',
    // Always dark, and so is the page it opens on, his GitHub ("go dark mode pour github aussi",
    // 2026-11-29): `pin` keeps the page's own theme from changing it.
    live: '/embedded/balise/index.html?nested=1&theme=dark&pin=1',
    hold: 12,
    what: {
      fr: 'Un navigateur web léger et privé pour Windows, avec le blocage des publicités intégré.',
      en: 'A light, private web browser for Windows, with ad blocking built in.',
    },
    small: { fr: 'Rust, WebView2', en: 'Rust, WebView2' },
    elsewhere: {
      href: 'https://github.com/JAuxance/balise-releases/releases/latest',
      label: { fr: 'Télécharger pour Windows', en: 'Download for Windows' },
    },
  },
  {
    key: 'manager',
    mark: '/embedded/manager-site/favicon.svg',
    name: 'Manager',
    // `look=dusk`: Manager's own « Dusk » theme, picked for the site to sit beside Inigmah's pink
    // (rose accent on deep indigo when dark, teal on warm white when light). The owner asked for
    // "une couleur qui va bien" on 2026-11-29; his to change.
    // `pin`: always dark, whatever the page's theme ("dark mode stp le manager", 2026-11-29).
    live: '/embedded/manager/index.html?tour=0&theme=dark&pin=1&look=dusk',
    hold: 12,
    what: {
      fr: 'Application desktop gratuite pour Windows et Linux. Tâches, focus, planning, journal et bilan.',
      en: 'A free desktop app for focus, discipline and long-term consistency. Tasks, focus sessions, weekly schedule, journal and review in one quiet interface.',
    },
    small: { fr: 'Tauri v2, Rust, JavaScript, SQLite', en: 'Tauri v2, Rust, JavaScript, SQLite' },
    elsewhere: { href: 'https://getmanager.app/', label: { fr: 'getmanager.app', en: 'getmanager.app' } },
  },
  {
    key: 'inigmah',
    mark: '/embedded/inigmah/logo.png',
    name: 'Inigmah',
    // Inigmah's own « Pink » theme, the owner's choice on 2026-11-29 ("mets le thème pink de base").
    // A named theme is kept as it is whatever the page's own theme (see `themed` in programs-live.tsx).
    live: '/embedded/inigmah/index.html?theme=pink',
    hold: 24,
    what: {
      fr: 'Un agent de code en Rust qui dépense le moins de tokens possible : interface terminal, application de bureau, natif sur Linux et Windows.',
      en: 'An AI coding agent in Rust that spends as few tokens as possible: terminal UI, desktop GUI, native on Linux and Windows.',
    },
    small: { fr: 'Pas encore publié, version 0.0.1', en: 'Pre-release, version 0.0.1' },
  },
  {
    key: 'taskflow',
    name: 'TaskFlow',
    live: '/embedded/taskflow/index.html',
    hold: 12,
    what: {
      fr: 'Gestion de projets collaborative : espaces de travail, projets et un flux Kanban.',
      en: 'Collaborative project management: workspaces, projects and a Kanban workflow.',
    },
    small: {
      fr: 'Projet de formation, RNCP niveau 5. Flask, Vue 3, TypeScript, PostgreSQL, Docker',
      en: 'Training project, RNCP level 5. Flask, Vue 3, TypeScript, PostgreSQL, Docker',
    },
  },
  {
    key: 'oberth',
    mark: '/embedded/oberth/favicon.svg',
    name: 'Oberth',
    live: '/embedded/oberth/index.html',
    hold: 16,
    what: { fr: 'Studio d’ingénierie logicielle.', en: 'Software engineering studio.' },
    small: { fr: 'Le site, en construction. Rust, Axum, Askama', en: 'The site, being built. Rust, Axum, Askama' },
  },
];

/** The profile abstract of the v1 site (prisma/content.data.ts), word for word. */
export const ABOUT: Record<Lang, string> = {
  fr: 'Développeur full-stack en formation (Flask, PostgreSQL, Docker), en RNCP niveau 5 Développeur Web & Web Mobile. Je me prépare à l’IA/ML et, plus tard, à la recherche. Je construis de petits projets de bout en bout et j’écris ce que j’ai fini par comprendre.',
  en: 'Full-stack developer in training (Flask, PostgreSQL, Docker), in a RNCP level 5 Web & Mobile Web Developer programme. I am preparing for AI/ML and, later, research. I build small things end to end and write down what I actually ended up understanding.',
};
