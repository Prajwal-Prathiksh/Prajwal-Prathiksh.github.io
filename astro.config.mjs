// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Astro configuration for the static site. `site` is the production origin, used for canonical
// URLs and the sitemap. Options: https://astro.build/config
export default defineConfig({
  site: 'https://prajwal-prathiksh.github.io',
  integrations: [sitemap()],
  // The dev toolbar floats over the bottom centre of the page, where full-screen games keep their controls.
  devToolbar: { enabled: false },
});
