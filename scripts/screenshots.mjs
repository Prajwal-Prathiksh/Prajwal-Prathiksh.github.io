// Screenshots of every built page at phone and laptop sizes, in light and dark, for checking
// layouts by eye: npm run build, then npm run screenshots [-- --only=playroom/friends].
//
// Serves dist/ itself on a spare port (a few lines below, so it never clashes with a preview or
// dev server you have open), opens each page in the Chromium already on
// this machine (playwright-core drives it; no browser download), and writes PNGs to
// scratch/screenshots/<page>-<size>-<theme>.png. The browser comes from CHROMIUM_PATH, or a
// common install location.
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const SIZES = { phone: { width: 390, height: 844 }, laptop: { width: 1440, height: 900 } };
const THEMES = ['light', 'dark'];
const PORT = 4398;
const OUT = 'scratch/screenshots';

const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const browserPath = process.env.CHROMIUM_PATH
  ?? ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!browserPath) throw new Error('No Chromium found. Set CHROMIUM_PATH to a Chromium or Chrome executable.');
if (!existsSync('dist/index.html')) throw new Error('No build in dist/. Run npm run build first.');

/** Every page in dist/ as a path like `playroom/wordling` ('' for the home page). */
function pages(dir = 'dist', base = '') {
  const found = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) found.push(...pages(path, base ? `${base}/${name}` : name));
    else if (name === 'index.html') found.push(base);
  }
  return found;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif', '.woff2': 'font/woff2', '.txt': 'text/plain' };
/** A plain static server for dist/: `/a/b/` serves dist/a/b/index.html; anything missing is a 404. */
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  const file = join('dist', path.endsWith('/') ? `${path}index.html` : path);
  if (!existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
try {
  const origin = `http://127.0.0.1:${PORT}`;
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch({ executablePath: browserPath });
  const list = pages().filter((p) => !only || p === only).sort();
  for (const page of list) {
    for (const [size, viewport] of Object.entries(SIZES)) {
      for (const theme of THEMES) {
        const tab = await browser.newPage({ viewport, colorScheme: theme });
        await tab.goto(`${origin}/${page}${page ? '/' : ''}`, { waitUntil: 'networkidle' });
        const file = `${OUT}/${page.replaceAll('/', '-') || 'home'}-${size}-${theme}.png`;
        await tab.screenshot({ path: file, fullPage: true });
        await tab.close();
      }
    }
    console.log(`${page || 'home'}: ${Object.keys(SIZES).length * THEMES.length} screenshots`);
  }
  await browser.close();
  console.log(`Saved in ${OUT}/.`);
} finally {
  server.close();
}
