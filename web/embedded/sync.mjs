#!/usr/bin/env node
/*
 * « Ça tourne » shows the owner's other programs running in the page. Their
 * interfaces are not part of this repository: each one is copied from its own
 * repository into web/public/embedded/<name>/ (gitignored) by the sync.mjs of
 * its folder here, next to the code that stands in for its native side.
 *
 *   node embedded/sync.mjs              every program
 *   node embedded/sync.mjs balise       only that one
 *
 * Where each repository is on this machine is read from embedded/sources.json
 * (see sources.example.json). A program without a source is skipped.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const wanted = process.argv.slice(2);
const names = readdirSync(here, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(join(here, entry.name, 'sync.mjs')))
  .map((entry) => entry.name)
  .filter((name) => wanted.length === 0 || wanted.includes(name));

let failed = false;
for (const name of names) {
  const run = spawnSync(process.execPath, [join(here, name, 'sync.mjs')], { stdio: 'inherit' });
  if (run.status !== 0) failed = true;
}
process.exit(failed ? 1 : 0);
