#!/usr/bin/env node
/*
 * Oberth's site is not online yet, and nothing of it runs here: its tab is a
 * page of this site (embedded/balise/pages/oberth.html). This only copies the
 * studio's mark from its repository, for the tab's icon, into
 * web/public/embedded/oberth/ (gitignored).
 *
 *   node embedded/oberth/sync.mjs        (from web/)
 */
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', '..', 'public', 'embedded', 'oberth');

const sourcesFile = join(here, '..', 'sources.json');
const sources = existsSync(sourcesFile) ? JSON.parse(await readFile(sourcesFile, 'utf8')) : {};
const mark = sources.oberth ? join(sources.oberth, 'static', 'favicon.svg') : null;
if (!mark || !existsSync(mark)) {
  console.log('oberth: no source. Point "oberth" in embedded/sources.json at its repository.');
  process.exit(0);
}

await mkdir(out, { recursive: true });
await cp(mark, join(out, 'favicon.svg'));
console.log(`oberth: copied to ${out}`);
