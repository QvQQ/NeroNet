/**
 * Offline regression tests for the distributed bundle, with no dependencies.
 * Run with Node.js 24: node --test tests/*.test.mjs
 * The unique, line-anchored CLI boundary is removed before importing explicit
 * internal initializers/exports. The CLI, gateway and native services never run.
 * A temporary file outside the repository is required because the bundle uses
 * createRequire(import.meta.url); it is removed even when the import fails.
 * Tests exercise real protobuf/core/action logic with in-memory transports and
 * synthetic fixtures, without loading application configuration or state.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const SELF = '100000001';
export const PEER = '100000002';
export const GROUP = 100000003;
export const SECOND_PEER = '100000004';
export const SECOND_GROUP = 100000005;
export const UID = 'u_abcdefghijklmnopqrstuv';
export const TIMESTAMP = 1700000000;

export async function loadBundle(exportsCode) {
  const source = await readFile(new URL('../app/index.mjs', import.meta.url), 'utf8');
  const boundaries = [...source.matchAll(/^init_product\(\);\r?\nvar \[command\] = process\.argv\.splice\(2, 1\);\r?$/gm)];
  assert.equal(boundaries.length, 1, 'The bundle must have one recognized, anchored CLI boundary');

  const repository = fileURLToPath(new URL('../', import.meta.url));
  const temporaryRoot = resolve(tmpdir());
  const location = relative(repository, temporaryRoot);
  assert.ok(location === '..' || location.startsWith('../') || location.startsWith('..\\') || isAbsolute(location),
    'The temporary directory must be outside the repository');

  const prefix = join(temporaryRoot, 'neronet-offline-test-');
  const scratch = await mkdtemp(prefix);
  const modulePath = join(scratch, 'bundle.mjs');
  try {
    await writeFile(modulePath, source.slice(0, boundaries[0].index) + '\n' + exportsCode);
    return await import(pathToFileURL(modulePath).href);
  } finally {
    assert.equal(resolve(scratch).startsWith(prefix), true, 'Only remove this test temporary directory');
    await rm(scratch, { recursive: true });
  }
}
