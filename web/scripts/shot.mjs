// Visual check helper: drives a headless Chromium through a list of actions
// and saves screenshots.
//
//   node scripts/shot.mjs <url> <outDir> [--w 1440] [--h 900] [--mobile] <actions>
//
// Actions, comma separated, run in order:
//   wait:<ms>        pause
//   draw             sweep the mouse across the hero (leaves ink / pushes particles)
//   move:<x>:<y>     move the mouse to viewport coordinates
//   click:<x>:<y>    click at viewport coordinates
//   scroll:<px>      scroll to an absolute position (smoothly, in steps)
//   shot:<name>      save <outDir>/<name>.png
//   fps              print the page's frame rate over one second
//
// Headless Chromium renders WebGL in software, so pages are opened with
// ?tier=high (or whatever the URL says) to bypass the hardware-GPU check.
import { chromium, devices } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  if (index === -1) return fallback;
  const value = args[index + 1];
  args.splice(index, 2);
  return value;
};
const mobile = args.includes('--mobile');
if (mobile) args.splice(args.indexOf('--mobile'), 1);
const width = Number(flag('w', mobile ? 390 : 1440));
const height = Number(flag('h', mobile ? 844 : 900));
const [url, outDir, actionList = 'wait:2500,shot:page'] = args;
if (!url || !outDir) {
  console.error('usage: node scripts/shot.mjs <url> <outDir> [--w n] [--h n] [--mobile] <actions>');
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const context = await browser.newContext(
  mobile
    ? { ...devices['iPhone 14'], viewport: { width, height } }
    : { viewport: { width, height }, deviceScaleFactor: 1 },
);
const page = await context.newPage();
const problems = [];
page.on('console', (message) => {
  if (message.type() === 'error') problems.push(`console: ${message.text()}`);
});
page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));

await page.goto(url, { waitUntil: 'load' });

for (const action of actionList.split(',')) {
  const [name, a, b] = action.split(':');
  if (name === 'wait') await page.waitForTimeout(Number(a));
  else if (name === 'move') await page.mouse.move(Number(a), Number(b), { steps: 12 });
  else if (name === 'click') await page.mouse.click(Number(a), Number(b));
  else if (name === 'draw') {
    const points = 46;
    for (let i = 0; i <= points; i++) {
      const t = i / points;
      const x = width * (0.12 + 0.76 * t);
      const y = height * (0.5 + 0.22 * Math.sin(t * Math.PI * 2.4));
      await page.mouse.move(x, y, { steps: 2 });
      await page.waitForTimeout(16);
    }
  } else if (name === 'scroll') {
    const target = Number(a);
    const start = await page.evaluate(() => window.scrollY);
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      const y = start + ((target - start) * i) / steps;
      await page.evaluate((value) => window.scrollTo(0, value), y);
      await page.waitForTimeout(24);
    }
  } else if (name === 'fps') {
    const frames = await page.evaluate(
      () =>
        new Promise((resolve) => {
          let count = 0;
          const start = performance.now();
          const tick = (now) => {
            count += 1;
            if (now - start < 1000) requestAnimationFrame(tick);
            else resolve(count);
          };
          requestAnimationFrame(tick);
        }),
    );
    console.log('fps', frames);
  } else if (name === 'shot') {
    const file = join(outDir, `${a}.png`);
    await page.screenshot({ path: file });
    console.log('saved', file);
  }
}

if (problems.length) console.log(problems.join('\n'));
await browser.close();
