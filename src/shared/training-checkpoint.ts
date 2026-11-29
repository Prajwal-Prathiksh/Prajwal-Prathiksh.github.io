// File helpers that let the Chowka Bhara training tools (Node only) stop at any point and carry
// on from the last finished step when run again. Checkpoints live under `.training/`, which is
// git-ignored.
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { deserialize, serialize } from 'node:v8';

/** Absolute path of `.training/`, resolved against the current working directory (the repository root when run through npm). */
export const CHECKPOINT_ROOT = resolve('.training');

/**
 * Writes `data` to `path`, creating parent directories. It writes a temporary file beside the
 * target and renames it over the target, so a crash mid-write leaves either the old file or the
 * new one, never a half-written one.
 */
export async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, data);
  await rename(temporary, path);
}

/** Atomically writes `value` as indented JSON with a trailing newline. */
export const writeJsonAtomic = (path: string, value: unknown) =>
  writeAtomic(path, `${JSON.stringify(value, null, 2)}\n`);

/**
 * Parses the JSON file at `path`, or returns null when it does not exist. The parsed value is
 * not validated against `T`.
 * @throws on any other read error and on invalid JSON, so a corrupt checkpoint is not mistaken for a missing one.
 */
export async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Atomically writes `value` with Node's V8 serializer, which keeps typed arrays, Maps and Sets
 * intact through a round trip, unlike JSON.
 */
export const writeBinaryAtomic = (path: string, value: unknown) => writeAtomic(path, serialize(value));

/**
 * Reads a file written by {@link writeBinaryAtomic}, or returns null when it does not exist.
 * @throws on any other read or deserialization error.
 */
export async function readBinary<T>(path: string): Promise<T | null> {
  try {
    return deserialize(await readFile(path)) as T;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** Deletes a checkpoint file or directory; succeeds when it is already gone. */
export const removeCheckpoint = (path: string) => rm(path, { recursive: true, force: true });

/**
 * An 8-hex-digit FNV-1a hash of `JSON.stringify(value)`, used to reuse a checkpoint only when the
 * settings that shaped it are unchanged. Key order matters, so build `value` the same way every
 * time.
 */
export function fingerprint(value: unknown): string {
  const text = JSON.stringify(value);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return (hash >>> 0).toString(16).padStart(8, '0');
}
