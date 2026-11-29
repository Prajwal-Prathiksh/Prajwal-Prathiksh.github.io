// @ts-check
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

// Astro configuration for the static site. `site` is the production origin, used for canonical
// URLs and the sitemap. Options: https://astro.build/config
export default defineConfig({
  site: 'https://prajwal-prathiksh.github.io',
  integrations: [sitemap()],
});
