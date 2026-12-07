// Second step of `npm run build`, after `astro build`: writes dist/sw.js, a Workbox service
// worker that precaches every file the site serves from dist/ (pages, scripts, styles, images,
// fonts, the companions' PDFs and the CV and resume), so the games, the companions, Tools and
// About all work offline once the site has been visited or installed. The page side lives in src/shared/pwa.ts.
import { generateSW } from 'workbox-build';

const { count, size, warnings } = await generateSW({
  globDirectory: 'dist',
  globPatterns: ['**/*.{html,js,css,svg,png,webp,avif,jpg,txt,webmanifest,pdf,woff2}'],
  // Viewport's page (public/viewport/) is a separate site with its own screenshots, paintings and
  // video, about 11 MB: precaching it would make every visitor of the games download it too.
  globIgnores: ['sw.js', 'workbox-*.js', 'viewport/**'],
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
