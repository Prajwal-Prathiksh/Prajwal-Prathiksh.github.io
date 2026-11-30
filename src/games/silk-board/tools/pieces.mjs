// Renders Silk Board's token pictures: every token in every player colour, as
// public/games/silk-board/pieces/<token>-<colour>.avif (320 px square, transparent). Run after
// changing a token model or the colours in colours.ts:
//
//   npm run silk-board:pieces
//
// Bundles tools/pieces-studio.ts, which draws them with three.js in Chromium (CHROMIUM_PATH, or
// the first Chromium or Chrome found), serves the models from public/, trims each picture to the
// stand and encodes it with sharp. Pictures for colours or tokens no longer offered are deleted.

import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = resolve(new URL('../../../../', import.meta.url).pathname);
const out = resolve(root, 'public/games/silk-board/pieces');
const browserPath = process.env.CHROMIUM_PATH
  ?? ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => existsSync(p));
if (!browserPath) throw new Error('No Chromium found. Set CHROMIUM_PATH to a Chromium or Chrome executable.');

await mkdir(resolve(root, 'scratch/.bundles'), { recursive: true });
const bundle = resolve(root, `scratch/.bundles/pieces-studio-${process.pid}.js`);
await build({ entryPoints: [resolve(root, 'src/games/silk-board/tools/pieces-studio.ts')], outfile: bundle, bundle: true, format: 'esm', logLevel: 'warning' });

// GPU rendering where available: the software renderer draws the enamel's reflection noticeably softer.
const browser = await chromium.launch({ executablePath: browserPath, args: ['--use-angle=gl', '--ignore-gpu-blocklist', '--enable-gpu'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('studio:', e.message));
  await page.route('http://pieces.local/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="margin:0"><script type="module" src="/studio.js"></script>' });
    if (path === '/studio.js') return route.fulfill({ contentType: 'text/javascript', body: await readFile(bundle) });
    return route.fulfill({ body: await readFile(resolve(root, 'public' + path)) });
  });
  await page.goto('http://pieces.local/');
  await page.waitForFunction(() => window.done, null, { timeout: 180_000 });
  const shots = await page.evaluate(() => window.shots);
  const names = new Set(Object.keys(shots).map((name) => `${name}.avif`));
  for (const [name, url] of Object.entries(shots)) {
    const png = Buffer.from(url.split(',')[1], 'base64');
    await sharp(png).trim({ threshold: 1 }).resize(320, 320, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .avif({ quality: 62, effort: 6 }).toFile(resolve(out, `${name}.avif`));
  }
  for (const file of await readdir(out)) if (file.endsWith('.avif') && !names.has(file)) await rm(resolve(out, file));
  console.log(`Wrote ${names.size} token pictures to ${out}.`);
} finally {
  await browser.close();
  await rm(bundle, { force: true });
}
