// Bundles a TypeScript tool with esbuild and runs it in this process, passing the remaining
// arguments through: node scripts/run-ts-tool.mjs <file> [...args]
// The npm commands for training and evaluation tools run through this, as do one-off scripts in
// scratch/. Run it from the repository root: the bundle path is relative to the working directory.
import { build } from 'esbuild';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdir, rm } from 'node:fs/promises';

const entry = process.argv[2];
// Drop the entry path so the tool finds its own arguments from process.argv[2], as if run directly.
process.argv.splice(2, 1);
// The bundle goes to the git-ignored scratch/, never the system temp directory, and is named by
// process id so concurrent runs do not overwrite each other. It is deleted once the tool's
// top-level code finishes, or fails; a tool that calls process.exit leaves it behind.
await mkdir('scratch/.bundles', { recursive: true });
const output = resolve(`scratch/.bundles/${basename(entry, '.ts')}-${process.pid}.mjs`);
await build({ entryPoints: [entry], outfile: output, bundle: true, format: 'esm', platform: 'node', target: 'node22', sourcemap: 'inline' });
try {
  await import(pathToFileURL(output).href);
} finally {
  await rm(output, { force: true });
}
