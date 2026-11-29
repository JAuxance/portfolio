/**
 * What the owner says about now and about where he is going, on the home page.
 *
 * Source: the v1 seed, `prisma/content.data.ts` (`nowItemsCopy`,
 * `trajectoryCopy`), word for word in both languages. The API replaces this
 * file once the pages read from it. The seed's stack strings are joined with
 * « · »; they are kept here as lists and the page joins them with commas.
 */

import type { Lang } from './programs';

export type NowItem = {
  title: Record<Lang, string>;
  body: Record<Lang, string>;
  stack: string[];
};

export const NOW: NowItem[] = [
  {
    title: {
      fr: 'TaskFlow — gestion de projets et de tâches',
      en: 'TaskFlow — project and task management',
    },
    body: {
      fr: "Une application Flask pour freelances et petites équipes : Workspace → Projets → Tâches, quatre rôles (owner, admin, member, guest), contrôle des permissions centralisé, chat de workspace et messages directs. Docker Compose, Caddy, Gunicorn, PostgreSQL, Redis. Pas terminé — c'est le projet de mon dossier de certification RNCP5, à rendre le 31 décembre 2026. Une démo tourne sur taskflow.auxance.dev.",
      en: 'A Flask app for freelancers and small teams: Workspace → Projects → Tasks, four roles (owner, admin, member, guest), centralised permission checks, workspace chat and direct messages. Docker Compose, Caddy, Gunicorn, PostgreSQL, Redis. Not finished — it is the project behind my RNCP5 certification file, due 31 December 2026. A demo runs at taskflow.auxance.dev.',
    },
    stack: ['Flask', 'PostgreSQL', 'Docker'],
  },
  {
    title: { fr: 'AI Journey — Word2Vec en PyTorch', en: 'AI Journey — Word2Vec in PyTorch' },
    body: {
      fr: "J'ai implémenté Word2Vec en PyTorch : embeddings d'entrée et de sortie, negative sampling, BCEWithLogitsLoss, SGD simple. Il est dans mon dossier sandbox, pas dans celui des modèles publiés — je finis encore de comprendre le rôle de chaque pièce. Ensuite : une V2 du bot de portfolio avec des sentence embeddings, comparée honnêtement à la V1 (TF-IDF + régression logistique, F1 macro 0,629).",
      en: 'I implemented Word2Vec in PyTorch: input and output embeddings, negative sampling, BCEWithLogitsLoss, plain SGD. It sits in my sandbox folder, not in the released one — I am still working out what each piece does. Next: a V2 of the portfolio bot with sentence embeddings, compared honestly against the V1 (TF-IDF + logistic regression, macro F1 0.629).',
    },
    stack: ['PyTorch', 'Python'],
  },
  {
    title: { fr: "Maths pour l'IA", en: 'Maths for AI' },
    body: {
      fr: "L'algèbre linéaire d'abord, en notebooks, avec NumPy.",
      en: 'Linear algebra first, in notebooks, with NumPy.',
    },
    stack: ['NumPy', 'Jupyter'],
  },
  {
    title: { fr: 'Mandarin', en: 'Mandarin' },
    body: { fr: 'Débutant. Pinyin et tons pour l’instant.', en: 'Beginner. Pinyin and tones for now.' },
    stack: [],
  },
  {
    title: { fr: 'Le livre — en pause', en: 'The book — on pause' },
    body: {
      fr: 'Le livre est en pause pour le moment. Les chapitres déjà publiés restent lisibles ici.',
      en: 'The book is on pause for now. The chapters already published stay readable here.',
    },
    stack: [],
  },
];

export type Station = {
  year: string;
  where: Record<Lang, string>;
  what: Record<Lang, string>;
  /** The one he is in now (the seed's `CURRENT` state). */
  current?: boolean;
};

export const PATH: Station[] = [
  {
    year: '2025 — 2026',
    where: { fr: 'École Holberton', en: 'Holberton School' },
    what: {
      fr: 'C, systèmes, réseau, Python et bases du web. Là où j’ai appris comment une machine fonctionne vraiment.',
      en: 'C, systems, networking, Python and web fundamentals. Where I learned how a machine actually works.',
    },
  },
  {
    year: '2026',
    where: { fr: 'RNCP5 — Développeur Web & Web Mobile', en: 'RNCP5 — Web & Mobile Web Developer' },
    what: {
      fr: 'Terminer TaskFlow et le dossier de certification, à rendre le 31 décembre 2026. En parallèle : maths pour l’IA, AI Journey, mandarin.',
      en: 'Finish TaskFlow and the certification file, due 31 December 2026. Alongside: maths for AI, AI Journey, Mandarin.',
    },
    current: true,
  },
  {
    year: '2027',
    where: { fr: 'Bac de français et bac en candidat libre', en: 'Baccalauréat, as a candidat libre' },
    what: {
      fr: 'Le bac de français puis le baccalauréat en candidat libre, pour ouvrir la porte à une licence.',
      en: 'The French bac (bac de français) and the baccalauréat as a candidat libre, to open the door to a bachelor’s degree.',
    },
  },
  {
    year: '~2028 — 2031',
    where: { fr: 'Licence, France', en: 'Bachelor’s degree, France' },
    what: {
      fr: 'Une licence en France, pour les bases en maths et en informatique. Pas encore de candidature.',
      en: 'A bachelor’s degree in France, with the foundations in maths and computer science. Not applied for yet.',
    },
  },
  {
    year: '~2031 — 2033',
    where: { fr: 'Master, France', en: 'Master’s degree, France' },
    what: { fr: 'Un master exigeant en France, orienté ML.', en: 'A demanding master’s in France, aimed at ML.' },
  },
  {
    year: '~2033 →',
    where: { fr: 'Thèse en Chine', en: 'PhD in China' },
    what: {
      fr: "Vivre, étudier et travailler en Chine, et y construire un réseau. Le mandarin est la clé pour en faire partie plutôt que regarder de l'extérieur. C'est un plan, pas une promesse.",
      en: 'Live, study and work in China, and build a network there. Mandarin is the key to being part of it rather than watching from outside. This is a plan, not a promise.',
    },
  },
];
