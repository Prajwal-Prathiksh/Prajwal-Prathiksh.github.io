// Bundles a TypeScript tool with esbuild and runs it, passing
// the remaining arguments through: node scripts/run-ts-tool.mjs <file> [...args]
import { build } from 'esbuild';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, rm } from 'node:fs/promises';

const entry = process.argv[2];
process.argv.splice(2, 1);
// The bundle lives in the project's git-ignored scratch/ (see AGENTS.md), never the system temp directory.
await mkdir('scratch/.bundles', { recursive: true });
const output = resolve(`scratch/.bundles/${basename(entry, '.ts')}-${process.pid}.mjs`);
await build({ entryPoints: [entry], outfile: output, bundle: true, format: 'esm', platform: 'node', target: 'node22', sourcemap: 'inline' });
try {
  await import(pathToFileURL(output).href);
} finally {
  await rm(output, { force: true });
}
