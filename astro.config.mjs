// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';
import companions from './src/engines/integration.mjs';

// Astro configuration for the static site. `site` is the production origin, used for canonical
// URLs and the sitemap. Options: https://astro.build/config
export default defineConfig({
  site: 'https://prajwal-prathiksh.github.io',
  // companions() builds the technical companions (Typst) into HTML and PDF before the pages.
  integrations: [companions(), sitemap()],
  // The dev toolbar floats over the bottom centre of the page, where full-screen games keep their controls.
  devToolbar: { enabled: false },
});
