// Builds Manager's front end into web/public/embedded/manager/ so the real
// app can run in a plain browser page, with shim.js standing in for the
// native side (Tauri commands, SQLite, plugins).
//
//   node web/embedded/manager/sync.mjs
//
// Manager's repository is private and this one is public: its code only ever
// lands in web/public/embedded/ (gitignored). The source folder is read from
// web/embedded/sources.json (key "manager") and is never written to:
//   - the build runs Manager's own Vite through its JS API with
//     `configFile: false`, so no config file is bundled into
//     node_modules/.vite-temp (vite.config.js only declares the two entry
//     points and the dev server; the widget window is not built, a browser
//     page has no second window);
//   - `envDir: false` keeps Manager's .env out of the bundle. Without
//     Supabase credentials the app runs in its own offline-only mode: no
//     sign-in screen, no sync, no request to any server;
//   - the output folder and Vite's cache folder are outside the repository.

import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..', '..');
const sourcesFile = path.join(webRoot, 'embedded', 'sources.json');
const outDir = path.join(webRoot, 'public', 'embedded', 'manager');
const shimFile = path.join(here, 'shim.js');

const exists = (file) => access(file).then(() => true, () => false);

function skip(message) {
  console.log(`[manager] ${message}`);
  console.log(`[manager] nothing was built, ${path.relative(webRoot, outDir)}/ is left as it was.`);
  process.exit(0);
}

async function readSource() {
  let sources;
  try {
    sources = JSON.parse(await readFile(sourcesFile, 'utf8'));
  } catch {
    skip(`cannot read ${path.relative(webRoot, sourcesFile)} (copy sources.example.json and fill in "manager").`);
  }
  const entry = typeof sources.manager === 'string' ? sources.manager.trim() : '';
  if (!entry) skip('no "manager" entry in embedded/sources.json.');
  const source = path.resolve(path.dirname(sourcesFile), entry);
  if (!(await exists(path.join(source, 'index.html'))) || !(await exists(path.join(source, 'src', 'js', 'app.js')))) {
    skip(`Manager's source was not found at ${source}.`);
  }
  if (!(await exists(path.join(source, 'node_modules', 'vite', 'package.json')))) {
    skip(`${source} has no node_modules/vite (run "npm install" there yourself; this script never installs anything).`);
  }
  return source;
}

async function build(source) {
  // The output folder is emptied by the build: refuse any other location.
  if (!outDir.endsWith(path.join('web', 'public', 'embedded', 'manager'))) {
    throw new Error(`unexpected output folder: ${outDir}`);
  }
  // Credentials must not come from the environment either.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('VITE_')) delete process.env[key];
  }
  const viteEntry = path.join(source, 'node_modules', 'vite', 'dist', 'node', 'index.js');
  const vite = await import(pathToFileURL(viteEntry).href);
  await mkdir(outDir, { recursive: true });
  await vite.build({
    root: source,
    configFile: false,
    envDir: false,
    base: './',
    cacheDir: path.join(tmpdir(), 'portfolio-embedded-manager-vite'),
    // Manager's own build warnings (chunk sizes) are not this script's business.
    logLevel: 'error',
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: { input: { main: path.join(source, 'index.html') } },
    },
  });
}

// The desktop app runs under a Content-Security-Policy set by Tauri. The page
// gets the same one minus every remote host, so the browser itself refuses
// any request that leaves the site. Inline scripts are allowed by hash.
function contentSecurityPolicy(html) {
  const hashes = [];
  for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}'`);
  }
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...hashes].join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' data: blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

async function finishPage(source) {
  const pkg = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').replace(/[^0-9A-Za-z.+-]/g, '');
  const indexFile = path.join(outDir, 'index.html');
  let html = await readFile(indexFile, 'utf8');

  const moduleScript = /<script\b[^>]*\btype="module"[^>]*>/;
  if (!moduleScript.test(html)) throw new Error('index.html has no module script to put the shim before');
  const shimTag = `<script src="shim.js" data-app-version="${version}"></script>\n  `;
  html = html.replace(moduleScript, (match) => shimTag + match);

  const charset = /<meta\b[^>]*\bcharset=[^>]*>/i;
  if (!charset.test(html)) throw new Error('index.html has no <meta charset> to put the policy after');
  const policy = `\n  <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(html)}" />`;
  html = html.replace(charset, (match) => match + policy);

  await writeFile(indexFile, html);
  await copyFile(shimFile, path.join(outDir, 'shim.js'));
  return version;
}

const source = await readSource();
if (!(await exists(shimFile))) throw new Error(`missing ${shimFile}`);
await build(source);
const version = await finishPage(source);
console.log(`[manager] built Manager ${version} from ${source}`);
console.log(`[manager] wrote ${path.relative(webRoot, outDir)}/ (index.html, assets/, shim.js)`);
