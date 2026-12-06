# Temporary-session boundary regressions

Run with the release's bundled Node.js (Node 24):

```sh
node --test tests/temporary-session.test.mjs
```

The suite imports the real bundled modules after cutting the uniquely matched CLI entry point. It never starts QQ or native binding and forbids real fetch, DNS and socket connections; transport responses and network waits use synthetic protobuf fixtures.

Coverage includes a single proven sender UID for temporary-image upload and final send; expiry/refresh/UID/account/pause/close invalidation during source download, OIDB and Highway; actual Highway session, endpoint approval and retries; default TCP connection completion; seven-day independent source groups; same-source quote isolation; bounded restoration from recorded SQLite sender provenance; ordinary private/group image routes and one-shot OIDB rejection. The original release produced 28 failures in the initial 32-test suite; an added account away/back notification case also failed before the lifecycle fix. The final temporary-session suite passes 43 tests. Native capacity queue dispatch and source DNS/redirect/body/Referer-fallback waits are also covered; invalidation is checked immediately before native writes and further source requests.

The official API still requires an explicit source `group_id` for temporary replies. It does not select an arbitrary recent source. Ordinary166 receipt does not revoke other proven peer/group records, and sessions retain the official seven-day duration. Unsupported temporary record/video/file/forward/node segments still reject before media reads. An invalidated in-flight operation fails with `NERONET_TEMPORARY_SESSION_INVALID`; no ordinary-private fallback or automatic resend is attempted.

Snapshots bind to the sender UID recorded on genuine temporary input. Historical sessions restore that UID from `sender_json`; missing or malformed provenance is skipped, and restored sessions obey the same 10,000-pair limit as live receipt. Account changes observed by input or network notifications clear retained sessions. Native account/generation validation remains in force separately. These offline regressions verify routing and cancellation boundaries, not recipient-side QQ delivery.
