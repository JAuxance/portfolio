#!/usr/bin/env node
/*
 * Copies Balise's interface from its own repository into
 * web/public/embedded/balise/ (gitignored: that repository is private, this
 * one is public) and adds what makes it run in a page: shim.js, shim.css and
 * the pages of this site.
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
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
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
await cp(join(here, 'pages'), join(out, 'pages'), { recursive: true });

console.log(`balise: copied to ${out}`);
