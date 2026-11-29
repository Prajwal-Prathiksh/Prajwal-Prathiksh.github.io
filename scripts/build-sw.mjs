// Second step of `npm run build`, after `astro build`: writes dist/sw.js, a Workbox service
// worker that precaches every page, script, style and image in dist/, so the site and all the
// games work offline once visited or installed. PDFs (the CV and resume) are not precached; they
// load from the network as usual. The page side lives in src/shared/pwa.ts.
import { generateSW } from 'workbox-build';

const { count, size, warnings } = await generateSW({
  globDirectory: 'dist',
  globPatterns: ['**/*.{html,js,css,svg,png,webp,avif,jpg,txt,webmanifest}'],
  globIgnores: ['sw.js', 'workbox-*.js'],
  swDest: 'dist/sw.js',
  // Pages are served as /path/ -> /path/index.html.
  directoryIndex: 'index.html',
  // Query strings such as ?debug must still match the precached page.
  ignoreURLParametersMatching: [/.*/],
  // A new worker waits until the page posts SKIP_WAITING (src/shared/pwa.ts), so a game in
  // progress is never swapped to new code under the player.
  skipWaiting: false,
  clientsClaim: false,
  cleanupOutdatedCaches: true,
  sourcemap: false,
});

for (const w of warnings) console.warn(w);
console.log(`Service worker: ${count} files, ${(size / 1024).toFixed(0)} KB saved for offline use.`);
