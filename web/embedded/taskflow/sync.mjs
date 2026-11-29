// Builds TaskFlow's front end into web/public/embedded/taskflow/ so the real
// app can run in a plain page of this site, with shim.js standing in for its
// server (the Flask API and its PostgreSQL database).
//
//   node web/embedded/taskflow/sync.mjs
//
// TaskFlow's repository is private and this one is public: its code only ever
// lands in web/public/embedded/ (gitignored). The repository is read from
// web/embedded/sources.json (key "taskflow") and is never written to:
//   - the build runs TaskFlow's own Vite through its JS API with
//     `configFile: false`, so no config file is bundled into
//     node_modules/.vite-temp; what frontend/vite.config.ts asks of a build
//     (the Vue plugin, SVG icons kept as files under their own name) is
//     repeated below;
//   - `envDir: false` keeps any .env out of the bundle;
//   - the output folder and Vite's cache folder are outside the repository.
//
// Two things differ from the build TaskFlow deploys, both made here and
// neither by editing a file of the repository:
//   - the router keeps its location in memory instead of the address bar
//     (see memoryHistory below);
//   - the page loads shim.js first, and carries TaskFlow's own
//     Content-Security-Policy without its remote host.
//
// The data the app starts with is TaskFlow's own reference workspace
// (e2e/support/seed.ts, the one its landing page shows). It is read here and
// handed to the shim in a data- attribute of the gitignored page, so none of
// it is typed into this repository (see readSeed below).

import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..', '..');
const sourcesFile = path.join(webRoot, 'embedded', 'sources.json');
const outDir = path.join(webRoot, 'public', 'embedded', 'taskflow');
const shimFile = path.join(here, 'shim.js');

const exists = (file) => access(file).then(() => true, () => false);

function skip(message) {
  console.log(`[taskflow] ${message}`);
  console.log(`[taskflow] nothing was built, ${path.relative(webRoot, outDir)}/ is left as it was.`);
  process.exit(0);
}

async function readSource() {
  let sources;
  try {
    sources = JSON.parse(await readFile(sourcesFile, 'utf8'));
  } catch {
    skip(`cannot read ${path.relative(webRoot, sourcesFile)} (copy sources.example.json and fill in "taskflow").`);
  }
  const entry = typeof sources.taskflow === 'string' ? sources.taskflow.trim() : '';
  if (!entry) skip('no "taskflow" entry in embedded/sources.json.');
  const source = path.resolve(path.dirname(sourcesFile), entry);
  const frontend = path.join(source, 'frontend');
  if (!(await exists(path.join(frontend, 'index.html'))) || !(await exists(path.join(frontend, 'src', 'router.ts')))) {
    skip(`TaskFlow's front end was not found at ${frontend}.`);
  }
  for (const needed of ['vite', '@vitejs/plugin-vue', 'vue', 'vue-router', 'pinia']) {
    if (!(await exists(path.join(frontend, 'node_modules', ...needed.split('/'), 'package.json')))) {
      skip(`${frontend} has no node_modules/${needed} (run "npm install" there yourself; this script never installs anything).`);
    }
  }
  return { source, frontend };
}

// TaskFlow's router writes each screen's address in the address bar
// (`createWebHistory()`, from the root of its own domain). Here the app lives
// at /embedded/taskflow/index.html, in a frame: an address such as
// /workspaces/1 would belong to this site, which has no such page, and a
// reload would land on its "not found". The router is built with vue-router's
// in-memory history instead: the frame's address never changes, a reload
// always finds the page, and the visitor's own back button stays out of the
// frame (as Balise wants, see `load` in web/embedded/balise/shim.js).
// The source is edited in the bundler's memory only, by exact replacements
// that fail the build when src/router.ts no longer reads as expected.
function memoryHistory(routerFile) {
  const edits = [
    [
      "import { createRouter, createWebHistory } from 'vue-router';",
      "import { createRouter, createMemoryHistory } from 'vue-router';",
    ],
    ['history: createWebHistory(),', 'history: createMemoryHistory(),'],
  ];
  const wanted = path.normalize(routerFile);
  let applied = false;
  return {
    name: 'portfolio:taskflow-memory-history',
    enforce: 'pre',
    transform(code, id) {
      if (path.normalize(id.split('?')[0]) !== wanted) return null;
      let edited = code;
      for (const [from, to] of edits) {
        const found = edited.split(from).length - 1;
        if (found !== 1) {
          throw new Error(`src/router.ts has changed: expected one "${from}", found ${found}. Update memoryHistory in ${path.relative(webRoot, fileURLToPath(import.meta.url))}.`);
        }
        edited = edited.replace(from, () => to);
      }
      if (edited.includes('createWebHistory')) {
        throw new Error('src/router.ts has changed: it still names createWebHistory after the replacement.');
      }
      applied = true;
      return { code: edited, map: null };
    },
    buildEnd(error) {
      if (!error && !applied) throw new Error('src/router.ts was not part of the build: the router still uses the address bar.');
    },
  };
}

async function build(frontend, vite) {
  // The output folder is emptied by the build: refuse any other location.
  if (!outDir.endsWith(path.join('web', 'public', 'embedded', 'taskflow'))) {
    throw new Error(`unexpected output folder: ${outDir}`);
  }
  // Nothing of this machine's environment goes into the bundle.
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('VITE_')) delete process.env[key];
  }
  const vuePlugin = path.join(frontend, 'node_modules', '@vitejs', 'plugin-vue', 'dist', 'index.mjs');
  const { default: vue } = await import(pathToFileURL(vuePlugin).href);
  await mkdir(outDir, { recursive: true });
  await vite.build({
    root: frontend,
    configFile: false,
    envDir: false,
    base: './',
    cacheDir: path.join(tmpdir(), 'portfolio-embedded-taskflow-vite'),
    // TaskFlow's own build warnings are not this script's business.
    logLevel: 'error',
    plugins: [memoryHistory(path.join(frontend, 'src', 'router.ts')), vue()],
    build: {
      outDir,
      emptyOutDir: true,
      // As frontend/vite.config.ts: the stylesheet recognizes some icons by
      // their file name, so SVG files stay files, under their own name.
      assetsInlineLimit: (file) => (file.endsWith('.svg') ? false : undefined),
      rolldownOptions: {
        output: {
          assetFileNames: (asset) =>
            asset.names.some((name) => name.endsWith('.svg')) ? 'assets/icons/[name][extname]' : 'assets/[name]-[hash][extname]',
        },
      },
    },
  });
}

// TaskFlow's reference workspace is not a data file: e2e/support/seed.ts is a
// function that creates it through the API, one call after the other. That
// function is run here, with recorders in place of the helpers it imports
// (./api, ./test): what comes out is the list of things it created, in order,
// which the shim replays in memory when the page opens. A helper or an export
// this script does not know stops the build, so a changed seed is noticed.
async function readSeed(source, vite) {
  const file = path.join(source, 'e2e', 'support', 'seed.ts');
  if (!(await exists(file))) return null;
  const changed = (what) => new Error(`e2e/support/seed.ts has changed: ${what}. Update readSeed in ${path.relative(webRoot, fileURLToPath(import.meta.url))}.`);

  const { code } = await vite.transformWithOxc(await readFile(file, 'utf8'), file);
  const imported = [];
  let body = code.replace(/^import\s*\{([^}]*)\}\s*from\s*["'][^"']+["'];?[ \t]*$/gm, (_, names) => {
    for (const name of names.split(',').map((item) => item.trim()).filter(Boolean)) imported.push(name);
    return '';
  });
  if (/^\s*import\b/m.test(body)) throw changed('an import is not of the form `import { a, b } from "…"`');
  body = body.replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b)/gm, '');
  if (/^\s*export\b/m.test(body)) throw changed('an export is neither a function nor a constant');

  const steps = [];
  const actors = [];
  const next = { workspace: 0, project: 0, task: 0 };
  const by = (request) => {
    if (!request || !actors.includes(request.actor)) throw changed('a helper was called without the request of an actor');
    return request.actor;
  };
  // Same defaults as the helpers of e2e/support/api.ts.
  const recorders = {
    async createWorkspace(request, name) {
      const id = ++next.workspace;
      steps.push({ make: 'workspace', by: by(request), id, name });
      return { id, name };
    },
    async addMember(request, workspace, user, role) {
      if (!actors.includes(user)) throw changed(`"${user}" is added to a workspace before being an actor`);
      steps.push({ make: 'member', by: by(request), workspace, user, role });
    },
    async createProject(request, workspace, name, description = '') {
      const id = ++next.project;
      steps.push({ make: 'project', by: by(request), workspace, id, name, description });
      return { id, name };
    },
    async createTask(request, project, fields) {
      const id = ++next.task;
      const task = { status: 'todo', priority: 'medium', ...fields };
      steps.push({ make: 'task', by: by(request), project, id, fields: task });
      return { id, title: task.title, status: task.status };
    },
    async reloadApp() {},
  };
  for (const name of imported) {
    if (!recorders[name]) throw changed(`it imports "${name}", which this script has no recorder for`);
  }
  // The seed pins the browser clock to a "today" its due dates are written
  // around. Only the day as written matters here, not the instant.
  class WrittenDate {
    constructor(text) {
      this.text = String(text);
    }
  }
  const actor = async (name) => {
    if (!actors.includes(name)) actors.push(name);
    return {
      page: { clock: { setFixedTime: async () => {} } },
      request: { actor: name },
      user: { id: actors.indexOf(name) + 1, username: name },
    };
  };

  let today;
  try {
    const run = new Function(...imported, 'Date', `${body}\nreturn { seedStudio, TODAY };`);
    const seed = run(...imported.map((name) => recorders[name]), WrittenDate);
    await seed.seedStudio(actor);
    today = seed.TODAY;
  } catch (error) {
    if (String(error?.message).startsWith('e2e/support/seed.ts has changed')) throw error;
    throw changed(`it could not be replayed (${error?.message ?? error})`);
  }
  const day = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(today instanceof WrittenDate ? today.text : '');
  if (!day) throw changed('TODAY is not `new Date("YYYY-MM-DD…")`');
  if (!actors.length || !steps.length) throw changed('it creates nothing');
  return { today: day[1], actors, steps };
}

// The live site sends this policy (deploy/nginx/security-headers.conf). The
// page gets the same one without the remote host of `connect-src`, so the
// browser itself refuses any request that leaves the site, and without
// `frame-ancestors`, which a <meta> cannot carry and which would forbid the
// frame this copy exists for. A script written in the page, should the build
// ever produce one, is allowed by hash.
function contentSecurityPolicy(html) {
  const hashes = [];
  for (const match of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    hashes.push(`'sha256-${createHash('sha256').update(match[1], 'utf8').digest('base64')}'`);
  }
  return [
    "default-src 'self'",
    `script-src ${["'self'", ...hashes].join(' ')}`,
    "style-src 'self'",
    "font-src 'self'",
    "img-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

const attribute = (value) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function finishPage(seed) {
  const indexFile = path.join(outDir, 'index.html');
  let html = await readFile(indexFile, 'utf8');

  // Every file the page names must be found from its own folder.
  const rooted = /\b(?:src|href)="\/[^"]*"/.exec(html);
  if (rooted) throw new Error(`index.html still addresses a file from the root of the site: ${rooted[0]}`);

  // The shim goes before the first script of the page: theme-init.js reads
  // localStorage, which the shim replaces.
  const firstScript = /<script\b[^>]*>/;
  if (!firstScript.test(html)) throw new Error('index.html has no script to put the shim before');
  const attributes = ['src="shim.js"', seed && `data-seed="${attribute(JSON.stringify(seed))}"`].filter(Boolean);
  html = html.replace(firstScript, (match) => `<script ${attributes.join(' ')}></script>\n        ${match}`);

  const charset = /<meta\b[^>]*\bcharset=[^>]*>/i;
  if (!charset.test(html)) throw new Error('index.html has no <meta charset> to put the policy after');
  const policy = `\n        <meta http-equiv="Content-Security-Policy" content="${contentSecurityPolicy(html)}" />`;
  html = html.replace(charset, (match) => match + policy);

  await writeFile(indexFile, html);
  await copyFile(shimFile, path.join(outDir, 'shim.js'));
}

const { source, frontend } = await readSource();
if (!(await exists(shimFile))) throw new Error(`missing ${shimFile}`);
const viteEntry = path.join(frontend, 'node_modules', 'vite', 'dist', 'node', 'index.js');
const vite = await import(pathToFileURL(viteEntry).href);
const seed = await readSeed(source, vite);
await build(frontend, vite);
await finishPage(seed);
console.log(`[taskflow] built TaskFlow's front end from ${frontend}`);
console.log(
  seed
    ? `[taskflow] starting data: e2e/support/seed.ts (${seed.steps.length} things created by ${seed.actors.length} accounts)`
    : '[taskflow] no e2e/support/seed.ts: the app starts with a fresh account and nothing in it',
);
console.log(`[taskflow] wrote ${path.relative(webRoot, outDir)}/ (index.html, assets/, shim.js)`);
