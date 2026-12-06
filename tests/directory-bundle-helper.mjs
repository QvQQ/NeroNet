import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { createRequire, isBuiltin } from 'node:module';

export const SELF = '100000001';
export const PEER = '100000002';
export const GROUP = 100000003;
export const TIMESTAMP = 1700000000;
const BUNDLE = new URL('../app/index.mjs', import.meta.url);
const pure = new Set([
  'node:path', 'node:url', 'node:util', 'node:crypto', 'node:events',
  'node:stream', 'node:stream/promises', 'node:zlib', 'node:async_hooks',
  'node:buffer', 'node:assert',
]);
const nativeRequire = createRequire(import.meta.url);
const refuse = (name) => function () {
  throw new Error(`DIRECTORY_OFFLINE_REFUSED: ${name}`);
};
function blockedNamespace(namespace, name) {
  const blocked = (value, key) => typeof value === 'function'
    ? refuse(`${name}.${key}`)
    : value && typeof value === 'object' ? Object.freeze({}) : value;
  const out = Object.fromEntries(Object.entries(namespace).map(([key, value]) => [key, blocked(value, key)]));
  if (namespace.default && typeof namespace.default === 'object') {
    out.default = Object.fromEntries(Object.entries(namespace.default).map(([key, value]) => [key, blocked(value, key)]));
  }
  return out;
}

// Execute the actual release declarations, not a handwritten Directory replica.
// Built-in side effects, CLI startup, external/native requires and dynamic imports
// are refused. This is a test harness for this trusted bundle, not a security VM.
export async function loadDirectoryBundle(sourceUrl = BUNDLE) {
  assert.equal(typeof vm.SourceTextModule, 'function', 'Run Node with --experimental-vm-modules');
  const source = await readFile(sourceUrl, 'utf8');
  const boundaries = [...source.matchAll(/^init_product\(\);\r?\nvar \[command\] = process\.argv\.splice\(2, 1\);\r?$/gm)];
  assert.equal(boundaries.length, 1, 'Unique anchored CLI boundary');
  const safeProcess = {
    env: {}, argv: [], platform: process.platform, arch: process.arch,
    version: process.version, versions: { ...process.versions },
    stdout: { isTTY: false }, stderr: { isTTY: false },
    exit: refuse('process.exit'), cwd: refuse('process.cwd'),
  };
  const context = vm.createContext({
    Buffer, console, process: safeProcess, URL, URLSearchParams,
    AbortController, AbortSignal, TextEncoder, TextDecoder,
    setTimeout, clearTimeout, setInterval: refuse('setInterval'), clearInterval,
    queueMicrotask, fetch: refuse('fetch'),
  });
  const exportsCode = `
    init_contacts(); init_actions(); init_directory(); init_group_admin(); init_core(); init_action_policy();
    export { createActions, createDispatcher, fetchGroupList, GROUP_LIST, Envelope,
      Directory, UpperCore, GROUP_ADMIN_SERVICES, GroupMute, PushMsg, MSG_PUSH_COMMAND,
      resolveActionPolicy };
  `;
  const main = new vm.SourceTextModule(source.slice(0, boundaries[0].index) + exportsCode, {
    context, identifier: sourceUrl.href,
    initializeImportMeta(meta) { meta.url = sourceUrl.href; },
    importModuleDynamically: refuse('dynamic import'),
  });
  const linked = new Map();
  await main.link(async (specifier) => {
    assert.ok(specifier.startsWith('node:') && isBuiltin(specifier), `Only built-in imports: ${specifier}`);
    if (linked.has(specifier)) return linked.get(specifier);
    let namespace = await import(specifier);
    if (specifier === 'node:module') {
      namespace = { ...blockedNamespace(namespace, specifier), createRequire: () => (id) => {
        const normalized = id.startsWith('node:') ? id : `node:${id}`;
        if (!pure.has(normalized)) throw new Error(`DIRECTORY_OFFLINE_REFUSED: require(${id})`);
        return nativeRequire(normalized);
      } };
    } else if (specifier === 'node:process') {
      namespace = { ...blockedNamespace(namespace, specifier), ...safeProcess, default: safeProcess };
    } else if (!pure.has(specifier)) {
      namespace = blockedNamespace(namespace, specifier);
    }
    const mod = new vm.SyntheticModule(Object.keys(namespace), function () {
      for (const key of Object.keys(namespace)) this.setExport(key, namespace[key]);
    }, { context });
    linked.set(specifier, mod);
    return mod;
  });
  await main.evaluate({ timeout: 5000 });
  return main.namespace;
}
