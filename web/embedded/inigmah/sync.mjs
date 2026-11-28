// Copies the front end of Inigmah's desktop GUI into web/public/embedded/inigmah/
// so the real interface can run in a plain browser page, with shim.js standing
// in for the Rust side (Tauri commands and events).
//
//   node web/embedded/inigmah/sync.mjs
//
// Inigmah's repository is private and this one is public: its code only ever
// lands in web/public/embedded/ (gitignored). The source folder is read from
// web/embedded/sources.json (key "inigmah") and is never written to.
//
// The GUI is plain ES modules with no build step, so this is a copy of
// crates/inigmah-gui/ui/ plus one change: a <script src="shim.js"> tag placed
// before the main.js module in the copied index.html. That tag also carries,
// as data- attributes, the few texts the shim shows that belong to Inigmah
// (version, repository address, descriptions of the Claude models), read here
// from Inigmah's own Cargo.toml and locale files so they are never typed into
// this repository.

import { copyFile, lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..', '..');
const sourcesFile = path.join(webRoot, 'embedded', 'sources.json');
const outDir = path.join(webRoot, 'public', 'embedded', 'inigmah');
const shimFile = path.join(here, 'shim.js');

const isFile = (file) => lstat(file).then((s) => s.isFile(), () => false);
const read = (file) => readFile(file, 'utf8').catch(() => '');

function skip(message) {
  console.log(`[inigmah] ${message}`);
  console.log('[inigmah] nothing was copied; the page /embedded/inigmah/index.html is unavailable until this is fixed.');
  process.exit(0);
}

async function readSource() {
  let sources;
  try {
    sources = JSON.parse(await readFile(sourcesFile, 'utf8'));
  } catch {
    skip(`cannot read ${path.relative(webRoot, sourcesFile)} (copy sources.example.json and fill in "inigmah").`);
  }
  const source = typeof sources.inigmah === 'string' ? sources.inigmah.trim() : '';
  if (!source) skip('no "inigmah" entry in embedded/sources.json.');
  const ui = path.join(source, 'crates', 'inigmah-gui', 'ui');
  if (!(await isFile(path.join(ui, 'index.html'))) || !(await isFile(path.join(ui, 'main.js')))) {
    skip(`Inigmah's GUI was not found at ${ui}.`);
  }
  return { source, ui };
}

/** `key = "value"` inside one `[section]` of a TOML file (plain strings only). */
function tomlString(text, section, key) {
  const start = text.indexOf(`\n[${section}]`);
  if (start === -1) return '';
  const rest = text.slice(start + section.length + 3);
  const end = rest.search(/\n\[/);
  const body = end === -1 ? rest : rest.slice(0, end);
  const match = new RegExp(`^${key}\\s*=\\s*"((?:[^"\\\\]|\\\\.)*)"`, 'm').exec(body);
  return match ? match[1].replace(/\\(["\\])/g, '$1') : '';
}

/** What the shim shows that is Inigmah's own text. Anything not found is left out. */
async function appData(source) {
  const cargo = `\n${await read(path.join(source, 'Cargo.toml'))}`;
  const version = tomlString(cargo, 'workspace.package', 'version').replace(/[^0-9A-Za-z.+-]/g, '');
  const address = tomlString(cargo, 'workspace.package', 'repository');
  const repository = /^https:\/\/[\w.\-/]+$/.test(address) ? address : '';
  const models = {};
  for (const lang of ['en', 'fr']) {
    const locale = `\n${await read(path.join(source, 'crates', 'inigmah-i18n', 'locales', `${lang}.toml`))}`;
    for (const name of ['haiku', 'sonnet', 'opus']) {
      const text = tomlString(locale, 'models', `claude_${name}`);
      if (text) (models[lang] ??= {})[name] = text;
    }
  }
  return { version, repository, models };
}

const attribute = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The copied index.html: Inigmah's own, plus the shim's <script> tag before main.js. */
async function shimmedIndex(ui, data) {
  const html = await readFile(path.join(ui, 'index.html'), 'utf8');
  const mainScript = /<script\b[^>]*\bsrc="main\.js"[^>]*>/;
  if (!mainScript.test(html)) throw new Error('index.html has no main.js script to put the shim before');
  const attributes = [
    'src="shim.js"',
    data.version && `data-app-version="${attribute(data.version)}"`,
    data.repository && `data-app-repository="${attribute(data.repository)}"`,
    Object.keys(data.models).length && `data-claude-models="${attribute(JSON.stringify(data.models))}"`,
  ].filter(Boolean);
  return html.replace(mainScript, (match) => `<script ${attributes.join(' ')}></script>\n  ${match}`);
}

/** Regular files only (no symbolic link is followed out of the source tree). */
async function copyTree(from, to) {
  let count = 0;
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) count += await copyTree(source, target);
    else if (entry.isFile()) {
      await copyFile(source, target);
      count += 1;
    }
  }
  return count;
}

const { source, ui } = await readSource();
if (!(await isFile(shimFile))) throw new Error(`missing ${shimFile}`);
const data = await appData(source);
const index = await shimmedIndex(ui, data);

// The output folder is emptied first, so a file removed from Inigmah does not
// linger here: refuse any other location.
if (!outDir.endsWith(path.join('web', 'public', 'embedded', 'inigmah'))) {
  throw new Error(`unexpected output folder: ${outDir}`);
}
await rm(outDir, { recursive: true, force: true });
const count = await copyTree(ui, outDir);
await writeFile(path.join(outDir, 'index.html'), index);
await copyFile(shimFile, path.join(outDir, 'shim.js'));

console.log(`[inigmah] copied Inigmah's GUI${data.version ? ` ${data.version}` : ''} from ${ui}`);
console.log(`[inigmah] wrote ${path.relative(webRoot, outDir)}/ (${count} files, index.html with the shim tag, shim.js)`);
