// Renders Pocket Arcade's app icon (src/icons/pocket-arcade.svg) to the PNGs the site serves:
// the iPhone home-screen icon, and the manifest's install icons for Android and desktop. Run
// after changing the drawing: npm run icons. Chromium draws it (its blur and gradient filters
// are what the glass look depends on), from CHROMIUM_PATH or the first one found, and sharp
// scales it down. The browser tab's icon is public/favicon.svg, drawn flat by hand.
import { chromium } from 'playwright-core';
import sharp from 'sharp';
import { existsSync, readFileSync } from 'node:fs';

const browserPath = process.env.CHROMIUM_PATH
  ?? ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find((p) => existsSync(p));
if (!browserPath) throw new Error('No Chromium found. Set CHROMIUM_PATH to a Chromium or Chrome executable.');

const svg = readFileSync('src/icons/pocket-arcade.svg', 'utf8');
const browser = await chromium.launch({ executablePath: browserPath });
let master;
try {
  const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
  await page.setContent(`<!doctype html><body style="margin:0">${svg}</body>`);
  master = await page.screenshot({ clip: { x: 0, y: 0, width: 1024, height: 1024 } });
} finally {
  await browser.close();
}
// Opaque on purpose: iOS fills a home-screen icon's transparent pixels with black. The drawing
// keeps everything inside the central 80% circle, so the same picture serves as Android's
// maskable icon, which is cropped to a circle or squircle.
const out = [['apple-touch-icon.png', 180], ['icon-192.png', 192], ['icon-512.png', 512], ['maskable-512.png', 512]];
for (const [file, size] of out) {
  await sharp(master).resize(size, size, { kernel: 'lanczos3' }).flatten({ background: '#1e2633' }).png({ compressionLevel: 9 }).toFile(`public/icons/${file}`);
}
console.log(`Wrote ${out.map(([f]) => f).join(', ')} to public/icons/.`);
