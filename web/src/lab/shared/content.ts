/**
 * Real portfolio copy used by the art-direction samples (French). It mirrors
 * the v1 seed data (prisma/content.data.ts, prisma/projects.data.ts); the final
 * site reads all of this from the API instead.
 */

export const profile = {
  firstName: 'Auxance',
  lastName: 'Jourdan',
  role: 'Développeur full-stack en formation',
  heading: 'Cap sur l’IA / ML, puis la recherche.',
  abstract:
    'Développeur full-stack en formation (Flask, PostgreSQL, Docker), en RNCP niveau 5 Développeur Web & Web Mobile. Je me prépare à l’IA/ML et, plus tard, à la recherche. Je construis de petits projets de bout en bout et j’écris ce que j’ai fini par comprendre.',
  email: 'jauxance@gmail.com',
  github: 'https://github.com/JAuxance',
  x: 'https://x.com/Auxance_J',
};

export const stela = {
  index: '03',
  name: 'Stela',
  status: 'Livré',
  tagline:
    'Une app de notes Markdown minimaliste pour Windows — des fichiers .md synchronisés directement dans votre propre Google Drive. Sans serveur, sans tracking, sans lock-in.',
  stack: ['Tauri v2', 'Rust', 'React 19', 'TypeScript', 'Google Drive API'],
  video: '/projects/stela.webm',
  repo: 'https://github.com/JAuxance/Stela',
};

export const manager = {
  index: '02',
  name: 'Manager',
  status: 'Livré',
  tagline:
    'Compter les jours, tenir le journal — une app desktop local-first pour la discipline : compteur de jours, timer de focus, planning, journal. Gratuite à vie, sans compte, sans tracking.',
  stack: ['Tauri', 'React', 'SQLite', 'Supabase'],
  image: '/projects/manager.webp',
  live: 'https://managerladger.com',
};

export type Station = { year: string; title: string; note?: string; state: 'past' | 'current' | 'planned' | 'goal' };

export const trajectory: Station[] = [
  { year: '2025 — 2026', title: 'École Holberton', state: 'past' },
  { year: '2026', title: 'RNCP5 — Développeur Web & Web Mobile', state: 'current' },
  { year: '2027', title: 'Bac de français et bac en candidat libre', state: 'planned' },
  { year: '~2028 — 2031', title: 'Licence, France', state: 'planned' },
  { year: '~2031 — 2033', title: 'Master, France', note: 'Un master exigeant en France, orienté ML.', state: 'planned' },
  {
    year: '~2033 →',
    title: 'Thèse en Chine',
    note: 'C’est un plan, pas une promesse.',
    state: 'goal',
  },
];

export const learning = [
  { title: 'AI Journey — Word2Vec en PyTorch', note: 'PyTorch · Python' },
  { title: 'Maths pour l’IA', note: 'L’algèbre linéaire d’abord, en notebooks, avec NumPy.' },
  { title: 'Mandarin', note: 'Débutant. Pinyin et tons pour l’instant.' },
];

/** Words that label the clusters of the embedding cloud (stacks of the real projects). */
export const vocabulary = ['PyTorch', 'Rust', 'Flask', 'PostgreSQL', 'Tauri', 'React', 'Docker', 'Word2Vec'];
