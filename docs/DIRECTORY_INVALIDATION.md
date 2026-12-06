# Directory invalidation and whole-group mute regression notes

## Goal and implementation plan

Fix the 2.2.0 directory's post-invalidation stale reads without changing the public list/info/action/push contracts. Only edit the published bundle's Directory and allShut sections; no native build, QQ connection, media, or temporary-session changes.

- [x] Read the 2.2.0 audit and trace the bundled implementation.
- [x] Add `tests/directory-bundle-helper.mjs` and `tests/directory-invalidation.test.mjs`; run them against the untouched bundle and record expected failures.
- [x] Detach only the invalidated key's in-flight request and failed result. Guard success, error, and cleanup by current request ownership and generation, so old readers can settle without affecting new readers. Preserve same-generation request coalescing and unrelated keys.
- [x] Accept only integer numbers in `0..4294967295` for `group_all_shut`: zero is `0`, every nonzero value is `-1`, missing/invalid values are `null`. Do not interpret the scalar as an expiration time.
- [x] Verify mutation and push invalidation with synthetic protobuf/OIDB messages, both completion orders, concurrent fresh readers, cached errors, synchronous errors, independent keys, and generation-map eviction.
- [x] Run the complete new offline suite, check the bundle syntax and diff.

Delivery: one commit for the parent agent to cherry-pick; no push or deployment from this worktree.

## Design

The existing per-key generation check only protects successful cache writes. `invalidate` leaves the in-flight promise and failure cache attached; old success deletes newer failures, old failure writes a new failure, and old finally deletes a replacement request. The minimal fix detaches the invalidated key and checks promise ownership before any shared completion-side mutation. Ownership also prevents stale work becoming current if the bounded generation map evicts an entry. Load invocation must cross an asynchronous boundary before accessing its own promise, preserving synchronous exceptions as cached fetch failures.

Keeping an obsolete promise attached with a generation tag would also work, but adds another in-flight entry shape. Clearing every key would lose independent cache and concurrency behavior. Neither is needed here.

## Offline execution

```sh
node --experimental-vm-modules --test --test-reporter=spec tests/directory-invalidation.test.mjs
```

The helper loads the checked-out published bundle relative to itself, stops before the anchored CLI entry, and evaluates only explicitly selected initializers. Its linker admits built-ins only, blocks file/network/child-process/native operations, and refuses dynamic imports. Fixtures use invented IDs and protocol messages. No QQ/native component is loaded and no live account is contacted. The VM flag is required by Node's `SourceTextModule` API; the new suite has no npm dependencies.

## Baseline

Base: `3d1e026689f4af026b79c02dc0896251dcb51ba1` (official 2.2.0). Node: `v24.16.0`.

The release checkout has no root `package.json` or original root test suite. A baseline `node --test` recursively discovers integration adapter fixtures: **46 tests, 19 pass, 27 fail** (exit 1). The adapter payload lacks packages (`js-yaml`, `zod`, `@modelcontextprotocol/sdk`), source/helper files such as `src/preset-sync.js`, and runtime configuration. These pre-existing adapter failures are outside the requested Directory fix. Their names and final run are recorded below after verification.

The following adapter files failed before production edits (all paths are relative to `integrations/qq-bridge/adapter/files/`). No attempt was made to repair or execute these fixtures again as part of this patch:

```text
scripts/test-agent-preset-patches.mjs
scripts/test-audit-regressions.mjs
scripts/test-audit-security-mcp.mjs
scripts/test-audit-setup-guards.mjs
scripts/test-audit-setup.mjs
scripts/test-audit.mjs
scripts/test-console.mjs
scripts/test-delivery-regressions.mjs
scripts/test-issue-followup-bridge.mjs
scripts/test-issue-followup-mcp.mjs
scripts/test-issue-followup-runtime.mjs
scripts/test-mcp-exec.mjs
scripts/test-mcp-host.mjs
scripts/test-mcp-safe.mjs
scripts/test-mcp-servers-stdio.mjs
scripts/test-md-to-plain.mjs
scripts/test-onebot-conn.mjs
scripts/test-onebot-connection.mjs
scripts/test-preset-local-tools.mjs
scripts/test-qq-model-view.mjs
scripts/test-setup-dsh-idempotent.mjs
scripts/test-sticker-http-fallback.mjs
scripts/test-stickers.mjs
scripts/test-tool-surface.mjs
scripts/test-voice-system.mjs
scripts/test-voice.mjs
src/self-test.js
```

## RED / GREEN evidence

Before changing the bundle, the complete new suite ran against the official base: **50 tests, 20 pass, 30 fail, 0 cancelled, exit 1**. After correcting test-side rejection handling, this RED run contained only expected test assertion/errors and Node's VM experimental warning, with no unhandled-rejection warnings. Failures comprised 17 illegal scalar conversions and 13 directory/action/push boundaries. Representative evidence:

- Mutation success followed by a new query, for both `no_cache=false` and `true`: `0 !== -1`.
- Push invalidation: enable returned the old `0` (`0 !== -1`); disable returned the old `-1` (`-1 !== 0`).
- Two fresh queries after invalidation performed one load total rather than starting the new generation: `post-invalidation queries must start a new load`, `1 !== 2`.
- Cached failures survived invalidation (`CACHED_FAILED`); late old failures recreated cooldown (`OLD_FAILED`); late old success failed to preserve `CURRENT_FAILED`.
- `maxEntries: 1` evicted an invalidation generation and allowed old data to re-enter the cache (`0 !== 1`).
- A synchronous fetch throw also exposed an existing ordering bug: its finally ran before the rejected promise was registered, leaving that rejected promise attached even for a fresh retry (`SYNC_FAILED`). Scheduling the load after promise registration fixes this and makes promise-ownership checks safe.

After the four byte-local bundle replacements: **50 tests, 50 pass, 0 fail, 0 cancelled, exit 0**. Final verification repeated the entire root offline suite:

```sh
node --experimental-vm-modules --test --test-reporter=spec tests/*.test.mjs
node --check app/index.mjs
node --check tests/directory-bundle-helper.mjs
node --check tests/directory-invalidation.test.mjs
git diff --check
```

All commands exited 0. The sole expected runtime warning is Node's `ExperimentalWarning: VM Modules is an experimental feature and might change at any time`. The final test runtime was about 0.6 seconds on Node v24.16.0.

The reviewed production diff contains only the `allShut` conversion and Directory get/invalidate logic. Because the published bundle contains a pre-existing NUL, the editor refused it as a binary file; the replacement script asserted each original byte block was unique and preserved the original newline style and NUL. No bundle-wide formatting or unrelated app edits were performed.

## Verification limits

Synthetic protocol fixtures verify the published JavaScript's contracts and request ordering. They do not prove actual QQ server state, real push delivery, native/platform compatibility, or live deployment. The existing bundle checksum will need regeneration by the integrating agent after all bundle patches are combined.

## Integrated review regression coverage

Three additional old-profile/friend/member completion tests failed before moving UID learning into the current-owned completion hook. They now pass with the original 50 tests (53/53). An old caller may receive its result, but cannot change the shared UID index after invalidation.
