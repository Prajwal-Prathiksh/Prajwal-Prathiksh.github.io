// An Astro integration that builds the technical companions (src/engines/<slug>/main.typ) with
// the Typst CLI, twice each: as HTML (Typst's HTML export) that src/pages/engines/[slug].astro
// places in the site's layout, and as the PDF the page offers for download. Both land in
// .engines/<slug>/ (git-ignored); the PDFs are copied into the build output.
//
// The companions are written with the epiphany package (@preview/epiphany, imported by
// arcade.typ). The pages also use its web half, the stylesheet and the live-figure runtime in its
// web/ directory, which this integration finds where Typst keeps the package and makes importable
// as `epiphany-web/...`. Typst looks in its local package directory before downloading, so a
// checkout linked there (epiphany's scripts/install.sh) is what both halves use.
//
// In the dev server a change to a companion's .typ or .json files rebuilds it (a change to
// arcade.typ or the package rebuilds every companion) and reloads the page, and the
// PDFs are served from .engines/. Needs `typst` (0.15 or newer) on the PATH; CI installs it.

import { execFile } from 'node:child_process';
import { copyFile, mkdir, readdir, readFile, stat } from 'node:fs/promises';
import { existsSync, createReadStream, realpathSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const ROOT = process.cwd();
const SOURCE = join(ROOT, 'src/engines');
const OUT = join(ROOT, '.engines');

/** The slugs of every companion: the directories under src/engines with a main.typ. */
export async function companionSlugs() {
  const entries = await readdir(SOURCE, { withFileTypes: true });
  return entries.filter((e) => e.isDirectory() && existsSync(join(SOURCE, e.name, 'main.typ'))).map((e) => e.name);
}

/** Where a companion's built files are: its HTML for the page, and its PDF. */
export const builtHtml = (slug) => join(OUT, slug, 'index.html');
export const builtPdf = (slug) => join(OUT, slug, `${slug}.pdf`);

// HTML export prints a standing "under active development" warning on every run; it says nothing
// about the document, so it is dropped and only the document's own warnings are shown.
function warnings(stderr) {
  return stderr.split(/\n(?=warning|error)/).filter((w) => w.trim() && !w.includes('html export is under active development')).join('\n');
}

/**
 * Builds one companion's HTML and PDF. Fonts come only from those embedded in Typst (Libertinus
 * Serif, New Computer Modern Math, DejaVu Sans Mono), never the machine's, so every build sets
 * the same type.
 * @throws Error with Typst's diagnostics when either build fails, or when Typst is missing.
 */
async function build(slug, logger) {
  await mkdir(join(OUT, slug), { recursive: true });
  const main = join(SOURCE, slug, 'main.typ');
  const common = ['compile', '--root', ROOT, '--ignore-system-fonts'];
  const started = performance.now();
  const jobs = [
    [...common, '--features', 'html', '--format', 'html', main, builtHtml(slug)],
    [...common, main, builtPdf(slug)],
  ].map(async (args) => {
    try {
      const { stderr } = await run('typst', args, { cwd: ROOT, maxBuffer: 16 << 20 });
      const said = warnings(stderr);
      if (said) logger.warn(`${slug}: ${said}`);
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error('Typst is not installed: the companions need the typst CLI (0.15 or newer) on the PATH. See https://typst.app/open-source/');
      throw new Error(`${slug}: Typst failed\n${warnings(error.stderr ?? '') || error.message}`);
    }
  });
  await Promise.all(jobs);
  logger.info(`${slug}: HTML and PDF in ${Math.round(performance.now() - started)} ms`);
}

/**
 * The directory of the epiphany version arcade.typ imports, as Typst resolves it: the local
 * package directory first, then the download cache. Call it after a build, which downloads the
 * package when neither has it. Symbolic links are resolved, so a linked checkout gives its own path.
 * @throws Error when the import cannot be read or the package is in neither place.
 */
async function epiphanyDir() {
  const arcade = await readFile(join(SOURCE, 'arcade.typ'), 'utf8');
  const version = /#import "@preview\/epiphany:([0-9.]+)"/.exec(arcade)?.[1];
  if (!version) throw new Error('src/engines/arcade.typ does not import @preview/epiphany');
  const { stdout } = await run('typst', ['info', '--format', 'json']);
  const { packages } = JSON.parse(stdout);
  const dir = [packages['package-path'], packages['package-cache-path']]
    .map((root) => join(root, 'preview', 'epiphany', version))
    .find((candidate) => existsSync(join(candidate, 'typst.toml')));
  if (!dir) throw new Error(`@preview/epiphany:${version} is in neither of Typst's package directories`);
  return realpathSync(dir);
}

/** Builds the companions named, or all of them, in parallel. */
async function buildAll(logger, slugs) {
  await Promise.all((slugs ?? (await companionSlugs())).map((slug) => build(slug, logger)));
}

/** The Astro integration; add it to astro.config.mjs's `integrations`. */
export default function companions() {
  /** The epiphany package's directory, found once the companions are built. */
  let packageDir;
  return {
    name: 'companions',
    hooks: {
      'astro:config:setup': async ({ logger, updateConfig }) => {
        await buildAll(logger);
        packageDir = await epiphanyDir();
        logger.info(`epiphany from ${packageDir}`);
        updateConfig({
          vite: {
            resolve: { alias: { 'epiphany-web': join(packageDir, 'web') } },
            // The dev server serves files outside the project only from the directories listed.
            server: { fs: { allow: [ROOT, packageDir] } },
          },
        });
      },
      'astro:server:setup': ({ server, logger }) => {
        server.watcher.add([SOURCE, packageDir]);
        let queued = null;
        server.watcher.on('change', (file) => {
          const inPackage = file.startsWith(packageDir + sep);
          if (!(inPackage || file.startsWith(SOURCE + sep)) || !/\.(typ|json)$/.test(file)) return;
          const top = relative(SOURCE, file).split(sep)[0];
          // A shared file (the package, arcade.typ) can change every companion.
          const slugs = inPackage || top.endsWith('.typ') ? undefined : [top];
          clearTimeout(queued);
          queued = setTimeout(() => {
            buildAll(logger, slugs)
              .then(() => server.ws.send({ type: 'full-reload' }))
              .catch((error) => logger.error(error.message));
          }, 120);
        });
        // The PDFs, at the address the built site gives them: /engines/<slug>/<slug>.pdf.
        server.middlewares.use(async (req, res, next) => {
          const m = /^\/engines\/([a-z0-9-]+)\/\1\.pdf$/.exec(req.url?.split('?')[0] ?? '');
          if (!m || !existsSync(builtPdf(m[1]))) return next();
          res.setHeader('Content-Type', 'application/pdf');
          res.setHeader('Content-Length', (await stat(builtPdf(m[1]))).size);
          createReadStream(builtPdf(m[1])).pipe(res);
        });
      },
      'astro:build:done': async ({ dir }) => {
        for (const slug of await companionSlugs()) {
          const target = new URL(`engines/${slug}/`, dir);
          await mkdir(target, { recursive: true });
          await copyFile(builtPdf(slug), new URL(`${slug}.pdf`, target));
        }
      },
    },
  };
}
