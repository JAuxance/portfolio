#!/usr/bin/env node
/*
 * Copies the built site of Manager (getmanager.app, an Astro build in the
 * site repository's dist/) into web/public/embedded/manager-site/, so that it
 * can be shown in a frame: the live site answers `X-Frame-Options: SAMEORIGIN`.
 *
 *   node embedded/manager-site/sync.mjs        (from web/)
 *
 * The build addresses its files from the root of its own domain ("/_astro/…",
 * "/tour"). Here it lives in a folder, so those addresses become relative.
 * Nothing else is changed. This copies whatever is in dist/: rebuild the site
 * in its own repository first if it has changed.
 */
import { existsSync } from 'node:fs';
import { cp, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, extname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'public', 'embedded', 'manager-site');

const sourcesFile = join(here, '..', 'sources.json');
const sources = existsSync(sourcesFile) ? JSON.parse(await readFile(sourcesFile, 'utf8')) : {};
const dist = sources.managerSite ? join(sources.managerSite, 'dist') : null;
if (!dist || !existsSync(join(dist, 'index.html'))) {
  console.log('manager-site: no build. Point "managerSite" in embedded/sources.json at the site repository and build it there.');
  process.exit(0);
}

await cp(dist, out, { recursive: true });

async function* walk(folder) {
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) yield* walk(path);
    else yield path;
  }
}

/** "/tour" → the file that answers it in the build, relative to the page that links to it. */
function local(address, up) {
  const [path, tail = ''] = address.split(/(?=[?#])/, 2);
  const clean = path.replace(/^\/+|\/+$/g, '');
  if (clean === '') return `${up}index.html${tail}`;
  if (existsSync(join(dist, clean, 'index.html'))) return `${up}${clean}/index.html${tail}`;
  return `${up}${clean}${tail}`;
}

let edited = 0;
for await (const file of walk(out)) {
  const kind = extname(file);
  if (kind !== '.html' && kind !== '.css') continue;
  const depth = relative(out, dirname(file)).split(sep).filter(Boolean).length;
  const up = '../'.repeat(depth);
  const before = await readFile(file, 'utf8');
  const after =
    kind === '.css'
      ? before.replace(/url\((["']?)\/(?!\/)([^)"']*)\1\)/g, (_, quote, path) => `url(${quote}${local(`/${path}`, up)}${quote})`)
      : before
          .replace(/\b(href|src|poster|action)="\/(?!\/)([^"]*)"/g, (_, name, path) => `${name}="${local(`/${path}`, up)}"`)
          .replace(/\bsrcset="([^"]*)"/g, (_, list) => `srcset="${list.replace(/(^|,\s*)\/(?!\/)(\S+)/g, (__, lead, path) => `${lead}${local(`/${path}`, up)}`)}"`);
  if (after !== before) {
    await writeFile(file, after);
    edited += 1;
  }
}

console.log(`manager-site: copied to ${out} (${edited} files made relative)`);
