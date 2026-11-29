#!/usr/bin/env node
/*
 * Copies Balise's interface from its own repository into
 * web/public/embedded/balise/ (gitignored: that repository is private, this
 * one is public) and adds what makes it run in a page: shim.js, shim.css and
 * the two notes it shows for what it cannot display (pages/).
 *
 *   node embedded/balise/sync.mjs        (from web/)
 *
 * Balise's files are copied as they are, except for what a page cannot do:
 * its root-absolute addresses become relative, index.html gains two tags, and
 * app.js reaches its shell as `window.baliseShell` instead of
 * `window.chrome.webview` (see shim.js for why). Each of those edits fails
 * loudly if Balise's files have changed.
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'public', 'embedded', 'balise');

const sourcesFile = join(here, '..', 'sources.json');
const sources = existsSync(sourcesFile) ? JSON.parse(await readFile(sourcesFile, 'utf8')) : {};
const repo = sources.balise;
if (!repo || !existsSync(join(repo, 'ui', 'index.html'))) {
  console.log('balise: no source. Copy embedded/sources.example.json to embedded/sources.json and point "balise" at its repository.');
  process.exit(0);
}

/** Replaces one exact piece of text, and refuses to go on if it is not there. */
function swap(text, from, to, file) {
  if (!text.includes(from)) throw new Error(`balise: ${file} no longer contains ${JSON.stringify(from)}`);
  return text.replace(from, to);
}

await mkdir(join(out, 'pages'), { recursive: true });

for (const file of ['i18n.js', 'style.css', 'newtab.css']) {
  await cp(join(repo, 'ui', file), join(out, file));
}

// The two places where the interface reaches its shell: sending, and listening.
const SHELL = 'window.chrome.webview';
const script = await readFile(join(repo, 'ui', 'app.js'), 'utf8');
const uses = script.split(SHELL).length - 1;
if (uses !== 2) throw new Error(`balise: app.js names ${SHELL} ${uses} times, 2 expected`);
const renamed = script.replaceAll(SHELL, 'window.baliseShell');
if (/\bchrome\s*\.\s*webview\b/.test(renamed)) throw new Error('balise: app.js still reaches chrome.webview some other way');
await writeFile(join(out, 'app.js'), renamed);
await cp(join(repo, 'assets', 'brand', 'balise.svg'), join(out, 'balise.svg'));

let index = await readFile(join(repo, 'ui', 'index.html'), 'utf8');
index = swap(index, '<link rel="stylesheet" href="/style.css">', '<link rel="stylesheet" href="style.css">\n  <link rel="stylesheet" href="shim.css">', 'index.html');
index = swap(index, '<script type="module" src="/app.js"></script>', '<script src="shim.js"></script>\n  <script type="module" src="app.js"></script>', 'index.html');
await writeFile(join(out, 'index.html'), index);

for (const file of ['newtab.html', 'newtab-fr.html']) {
  const page = await readFile(join(repo, 'ui', file), 'utf8');
  await writeFile(join(out, file), swap(page, 'href="/newtab.css"', 'href="newtab.css"', file));
}

for (const file of ['shim.js', 'shim.css']) await cp(join(here, file), join(out, file));
// Pages removed here must not linger in the copy.
await rm(join(out, 'pages'), { recursive: true, force: true });
await cp(join(here, 'pages'), join(out, 'pages'), { recursive: true });

// The owner's public GitHub profile, for the page Balise opens on (pages/github.html): read now,
// with the `gh` command, so that no visitor's browser ever asks GitHub (or anyone) for it. Only
// what is public: his profile, his pinned repositories, the calendar of his contributions over
// the last year, his profile README with the pictures it uses from its own repository, and his
// most recent repositories that are not forks. If GitHub cannot be read the page says so and
// links to it.
const { execFileSync } = await import('node:child_process');
const { writeFile: write } = await import('node:fs/promises');
const OWNER = 'JAuxance';
try {
  const gh = (args, raw = false) => execFileSync('gh', ['api', ...args], { encoding: raw ? 'buffer' : 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const profile = JSON.parse(gh([`users/${OWNER}`]));
  const graph = JSON.parse(
    gh([
      'graphql',
      '-f',
      `query=query { user(login: "${OWNER}") {
        following { totalCount }
        pinnedItems(first: 6, types: REPOSITORY) { nodes { ... on Repository { name description url stargazerCount forkCount isPrivate primaryLanguage { name color } } } }
      } }`,
    ]),
  ).data.user;
  const repos = JSON.parse(gh([`users/${OWNER}/repos?type=owner&sort=pushed&per_page=100`]))
    .filter((repo) => !repo.fork && !repo.private)
    .slice(0, 8)
    .map((repo) => ({ name: repo.name, description: repo.description, language: repo.language, stars: repo.stargazers_count, pushed: repo.pushed_at, url: repo.html_url }));
  const pinned = graph.pinnedItems.nodes
    .filter((repo) => !repo.isPrivate)
    .map((repo) => ({ name: repo.name, description: repo.description, url: repo.url, stars: repo.stargazerCount, forks: repo.forkCount, language: repo.primaryLanguage?.name ?? null, color: repo.primaryLanguage?.color ?? null }));
  // The year of contributions, as anyone sees it on his profile: read from GitHub's public page,
  // without his token. Asked through the API with his token, the calendar also counts what he did
  // in private repositories (1 381 of 2 587 contributions when this was written), which his
  // profile may not show and which is not this site's to publish.
  let year = null;
  try {
    const page = await (await fetch(`https://github.com/users/${OWNER}/contributions`, { headers: { 'X-Requested-With': 'XMLHttpRequest' } })).text();
    const counts = new Map();
    for (const tip of page.matchAll(/<tool-tip\b[^>]*\bfor="(contribution-day-component-[\d-]+)"[^>]*>\s*(No|\d[\d,]*)\s+contributions?/g)) {
      counts.set(tip[1], tip[2] === 'No' ? 0 : Number(tip[2].replace(/,/g, '')));
    }
    const days = [];
    for (const cell of page.matchAll(/<td\b[^>]*>/g)) {
      const date = /\bdata-date="(\d{4}-\d{2}-\d{2})"/.exec(cell[0])?.[1];
      const id = /\bid="(contribution-day-component-[\d-]+)"/.exec(cell[0])?.[1];
      const level = Number(/\bdata-level="(\d)"/.exec(cell[0])?.[1] ?? 0);
      if (date && id) days.push([date, counts.get(id) ?? 0, level]);
    }
    days.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    // In columns of one week, Sunday first, as the page lays them out.
    const weeks = [];
    for (const one of days) {
      if (!weeks.length || new Date(`${one[0]}T00:00:00Z`).getUTCDay() === 0) weeks.push([]);
      weeks[weeks.length - 1].push(one);
    }
    const total = /([\d,]+)\s+contributions?\s+in the last year/.exec(page.replace(/\s+/g, ' '))?.[1];
    if (days.length > 300) year = { total: total ? Number(total.replace(/,/g, '')) : days.reduce((sum, one) => sum + one[1], 0), weeks };
  } catch {
    year = null; // the page does without the calendar
  }

  let face = null;
  try {
    const picture = await fetch(`${profile.avatar_url}&s=400`);
    if (picture.ok) {
      await write(join(out, 'pages', 'github-face.jpg'), Buffer.from(await picture.arrayBuffer()));
      face = 'github-face.jpg';
    }
  } catch {
    // No picture: the page does without.
  }

  // The profile README, as GitHub renders it. Its pictures are files of the same repository:
  // they are copied here and the README is pointed at the copies. A picture from anywhere else
  // is left out by the page (it only shows pictures kept next to it).
  let readme = null;
  try {
    readme = gh([`repos/${OWNER}/${OWNER}/readme`, '-H', 'Accept: application/vnd.github.html']);
    await mkdir(join(out, 'pages', 'github-readme'), { recursive: true });
    const wanted = [...new Set([...readme.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]))];
    for (const source of wanted) {
      if (/^[a-z]+:|^\/\//i.test(source) || source.includes('..')) continue;
      const name = source.replace(/[^A-Za-z0-9._-]+/g, '-');
      try {
        const bytes = gh([`repos/${OWNER}/${OWNER}/contents/${source.split('/').map(encodeURIComponent).join('/')}`, '-H', 'Accept: application/vnd.github.raw'], true);
        await write(join(out, 'pages', 'github-readme', name), bytes);
        readme = readme.split(`src="${source}"`).join(`src="github-readme/${name}"`);
      } catch {
        // That picture stays out.
      }
    }
  } catch {
    readme = null; // no profile README
  }

  const kept = { login: profile.login, name: profile.name, bio: profile.bio, followers: profile.followers, following: graph.following.totalCount, public_repos: profile.public_repos };
  await write(join(out, 'pages', 'github.json'), JSON.stringify({ profile: kept, pinned, year, readme, repos, face }));
  console.log(`balise: GitHub profile of ${OWNER} copied (${pinned.length} pinned, ${year ? year.total : 'no'} public contributions, README ${readme ? 'yes' : 'no'}, ${repos.length} recent repositories)`);
} catch (error) {
  console.warn(`balise: could not read ${OWNER}'s GitHub profile (${String(error.message).split('\n')[0]}); the page will only link to it`);
}

console.log(`balise: copied to ${out}`);
